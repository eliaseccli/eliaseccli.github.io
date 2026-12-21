import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseMission, buildTrajectory } from "./mission.js";
import {
  LEAD_ORBITS, LEAD_END_FRAC, FUTURE_A0, TRAIL_ORBITS, EXTRA_PTS_PER_ORBIT,
  MAX_TRACK_PTS, closedOrbit, trackStyle, trackSpan, trackPoints, futureFadeAlpha, trackNeedsRebuild
} from "./track.js";

const F9 = { configuration: { id: 164, name: "Falcon 9" } };
const SS = { configuration: { id: 522, name: "Starship", families: ["Starship"] } };
const CAPE = { name: "SLC-40", latitude: 28.5619, longitude: -80.5774, location: { name: "Cape Canaveral SFS, FL, USA" } };
const STARBASE = { name: "Orbital Launch Pad 2", latitude: 25.99677, longitude: -97.15799, location: { name: "SpaceX Starbase, TX, USA" } };
const NET = "2026-11-21T04:00:00Z";
const launch = (name, orbit, description = "", rocket = F9, pad = CAPE) => ({
  name, net: NET, rocket, pad, status: { abbrev: "Success" },
  mission: { name: name.split("| ")[1], orbit: { abbrev: orbit }, description }
});
const SL = launch("Falcon 9 Block 5 | Starlink Group 10-30", "LEO");
const ISS = launch("Falcon 9 Block 5 | Dragon CRS-2 SpX-99", "LEO", "Cargo Dragon resupply mission to the International Space Station.");
const GTO = launch("Falcon 9 Block 5 | Test GEO Sat", "GTO");
const SUB = launch("Starship | Starship Flight 98", "", "", SS, STARBASE);
const SSORB = launch("Starship | Starlink Group 31-9 (Starship Flight 99)", "LEO", "The ship is expected to fly at an altitude approximately 275 km above Earth and complete approximately 3 orbits.", SS, STARBASE);

function trajOf(raw) {
  const m = parseMission(raw);
  return { m, tr: buildTrajectory(m, null, {}) };
}

const ORBITALS = [
  ["Starlink", SL],
  ["Dragon/ISS", ISS],
  ["GTO", GTO]
];

describe("orbital track lead", () => {
  for (const [label, raw] of ORBITALS) {
    it(`${label}: is exactly 1.75 of that trajectory's own period, in mission seconds`, () => {
      const { tr } = trajOf(raw);
      assert.equal(closedOrbit(tr), true);
      const st = trackStyle(tr);
      assert.equal(LEAD_ORBITS, 1.75);
      assert.equal(st.lead, tr.period * LEAD_ORBITS);
      assert.equal(st.lead, tr.period * 1.75);
      assert.equal(st.trail, tr.period * TRAIL_ORBITS);
      assert.equal(st.leadA0, FUTURE_A0);
      assert.equal(st.leadHold, 0);
    });
  }
  it("does not depend on playback rate", () => {
    const { tr } = trajOf(ISS);
    const a = trackStyle(tr).lead;
    for (const rate of [1, 10, 300]) {
      const tNow = 600 * rate / rate; // still mission seconds
      assert.equal(trackStyle(tr).lead, a);
      assert.equal(trackSpan(tr, tNow).needUntil, tNow + tr.period * 1.75);
    }
  });
});

describe("future fade", () => {
  it("is brightest at the sat and ~37% at the far end, linear in between", () => {
    assert.equal(futureFadeAlpha(0), FUTURE_A0);
    const end = futureFadeAlpha(1);
    assert.ok(Math.abs(end / FUTURE_A0 - LEAD_END_FRAC) < 1e-12);
    assert.ok(end / FUTURE_A0 >= 0.35 && end / FUTURE_A0 <= 0.40);
    const mid = futureFadeAlpha(0.5);
    assert.ok(Math.abs(mid - 0.5 * (FUTURE_A0 + end)) < 1e-12);
    assert.ok(Math.abs(end - FUTURE_A0 * 0.37) < 1e-12);
  });
  it("futureFadeAlpha(1) == FUTURE_A0*LEAD_END_FRAC, futureFadeAlpha(1.01)==0, futureFadeAlpha(5)==0", () => {
    assert.equal(futureFadeAlpha(1), FUTURE_A0 * LEAD_END_FRAC);
    assert.equal(futureFadeAlpha(1.01), 0);
    assert.equal(futureFadeAlpha(5), 0);
  });
});

describe("track geometry covers T .. T+1.75 period", () => {
  for (const [label, raw] of ORBITALS) {
    it(`${label}: extends past tEnd via sample() without changing tEnd`, () => {
      const { tr } = trajOf(raw);
      const tEnd = tr.tEnd;
      const times = [0, tr.tEnd * 0.5, tr.tEnd - 60, tr.tEnd, tr.tEnd + 3600, tr.tEnd + 3 * tr.period];
      for (const tNow of times) {
        const span = trackSpan(tr, tNow);
        assert.ok(span.needUntil >= tNow + tr.period * 1.75 - 1e-9, `needUntil at T+${tNow}`);
        assert.ok(span.geomUntil >= span.needUntil - 1e-9, `geomUntil at T+${tNow}`);
        const { pts } = trackPoints(tr, tNow);
        assert.ok(pts.length >= 2 && pts.length <= MAX_TRACK_PTS, `count ${pts.length} at T+${tNow}`);
        assert.ok(pts[pts.length - 1].t >= tNow + tr.period * 1.75 - 1e-6, `last sample at T+${tNow}`);
        assert.ok(pts[0].t <= Math.max(0, tNow - span.trail) + 1e-6, `first sample at T+${tNow}`);
      }
      assert.equal(tr.tEnd, tEnd);
    });
  }
});

describe("suborbital and invalid period", () => {
  it("does not use the 1.75 lead and keeps the built path to tEnd", () => {
    const { tr } = trajOf(SUB);
    assert.equal(tr.kind, "sub");
    assert.equal(closedOrbit(tr), false);
    const st = trackStyle(tr);
    assert.ok(st.lead >= 1e8);
    assert.ok(st.trail >= 1e8);
    const tEnd = tr.tEnd;
    for (const tNow of [0, tEnd * 0.5, tEnd, tEnd + 7200]) {
      const { pts, span } = trackPoints(tr, tNow);
      assert.equal(span.geomUntil, tEnd);
      assert.equal(span.needUntil, tEnd);
      assert.equal(pts[pts.length - 1].t, tEnd);
      assert.ok(pts.length >= 2 && pts.length <= MAX_TRACK_PTS);
    }
    assert.equal(tr.tEnd, tEnd);
  });
  it("does not break when period is missing, zero, or non-finite", () => {
    const { tr } = trajOf(ISS);
    for (const period of [0, -1, NaN, Infinity, undefined]) {
      const bad = { ...tr, kind: "orbit", period };
      assert.equal(closedOrbit(bad), false);
      assert.ok(trackStyle(bad).lead >= 1e8);
      const { pts, span } = trackPoints(bad, tr.tEnd + 7200);
      assert.equal(span.geomUntil, tr.tEnd);
      assert.ok(pts.length >= 2 && pts.length <= MAX_TRACK_PTS);
      assert.equal(pts[pts.length - 1].t, tr.tEnd);
    }
  });
  it("does not extend a landed track past landing", () => {
    const { tr } = trajOf(SSORB);
    assert.equal(tr.kind, "orbit");
    assert.equal(tr.landed, true);
    assert.equal(trackStyle(tr).lead, tr.period * 1.75);
    const { pts, span } = trackPoints(tr, tr.tEnd + 7200);
    assert.equal(span.geomUntil, tr.tEnd);
    assert.equal(pts[pts.length - 1].t, tr.tEnd);
  });
});

describe("GTO sampling", () => {
  it("stays within the point budget and covers T .. T+1.75 period", () => {
    const { tr } = trajOf(GTO);
    assert.ok(tr.period > 0 && Number.isFinite(tr.period));
    const times = [0, tr.tEnd, tr.tEnd + 2 * tr.period];
    for (const tNow of times) {
      const { pts, span } = trackPoints(tr, tNow);
      assert.ok(pts.length >= 2 && pts.length <= MAX_TRACK_PTS, `count ${pts.length}`);
      assert.ok(pts[pts.length - 1].t >= tNow + tr.period * 1.75 - 1e-6);
      const extra = pts.filter((p) => p.t >= Math.max(tr.tEnd, tNow));
      if (extra.length >= 2) {
        let maxDt = 0;
        for (let i = 1; i < extra.length; i++) maxDt = Math.max(maxDt, extra[i].t - extra[i - 1].t);
        const cap = Math.max(tr.period / EXTRA_PTS_PER_ORBIT, 5400 / EXTRA_PTS_PER_ORBIT) * 1.5;
        assert.ok(maxDt <= cap, `GTO extra dt ${maxDt} > ${cap}`);
      }
      assert.ok(span.geomUntil >= span.needUntil - 1e-9);
    }
  });
  it("a 10-hour period stays in budget, covers the window, and does not rebuild every frame", () => {
    const period = 10 * 3600, tEnd = period * 1.2, DT = 10, N = Math.ceil(tEnd / DT) + 1;
    const lat = new Float32Array(N), lon = new Float32Array(N), alt = new Float32Array(N);
    const traj = {
      kind: "orbit", period, tEnd, landed: false, N, DT, lat, lon, alt,
      sample(t) { return { lat: 0, lon: (t / period) * 360, alt: 200 }; }
    };
    const tNow = tEnd + period;
    const { pts, span } = trackPoints(traj, tNow);
    assert.ok(pts.length >= 2 && pts.length <= MAX_TRACK_PTS, `count ${pts.length}`);
    assert.ok(pts[pts.length - 1].t >= tNow + period * 1.75 - 1e-6);
    assert.equal(span.lead, period * 1.75);
    const have = { traj, from: span.geomFrom, until: span.geomUntil };
    assert.equal(trackNeedsRebuild(have, traj, tNow), false);
    assert.equal(trackNeedsRebuild(have, traj, tNow + period * 0.1), false);
    assert.equal(trackNeedsRebuild(have, traj, tNow + period * 0.6), true);
  });
});
