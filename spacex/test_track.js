import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseMission, buildTrajectory } from "./mission.js";
import {
  STARLINK_LEAD_ORBITS, STARLINK_LEAD_END_FRAC, STARLINK_FUTURE_A0, DEFAULT_FUTURE_A0,
  MAX_TRACK_PTS, trackStyle, trackSpan, trackPoints, futureFadeAlpha
} from "./track.js";

const F9 = { configuration: { id: 164, name: "Falcon 9" } };
const CAPE = { name: "SLC-40", latitude: 28.5619, longitude: -80.5774, location: { name: "Cape Canaveral SFS, FL, USA" } };
const NET = "2026-11-21T04:00:00Z";
const launch = (name, orbit, description = "") => ({
  name, net: NET, rocket: F9, pad: CAPE, status: { abbrev: "Success" },
  mission: { name: name.split("| ")[1], orbit: { abbrev: orbit }, description }
});
const SL = launch("Falcon 9 Block 5 | Starlink Group 10-30", "LEO");
const ISS = launch("Falcon 9 Block 5 | Dragon CRS-2 SpX-99", "LEO", "Cargo Dragon resupply mission to the International Space Station.");

function trajOf(raw) {
  const m = parseMission(raw);
  return { m, tr: buildTrajectory(m, null, {}) };
}

describe("Starlink launch track lead", () => {
  it("is exactly 1.75 of that trajectory's own period, in mission seconds", () => {
    const { m, tr } = trajOf(SL);
    assert.equal(m.starlinkLike, true);
    const st = trackStyle(tr, m.starlinkLike);
    assert.equal(st.lead, tr.period * STARLINK_LEAD_ORBITS);
    assert.equal(STARLINK_LEAD_ORBITS, 1.75);
    assert.equal(st.lead, tr.period * 1.75);
  });
  it("does not depend on playback rate", () => {
    const { m, tr } = trajOf(SL);
    const a = trackStyle(tr, m.starlinkLike).lead;
    for (const rate of [1, 10, 300]) {
      const tNow = 600 * rate / rate; // still mission seconds
      assert.equal(trackStyle(tr, m.starlinkLike).lead, a);
      assert.equal(trackSpan(tr, tNow, true).needUntil, tNow + tr.period * 1.75);
    }
  });
  it("leaves a long non-Starlink orbit at 0.45 period lead and the old fade", () => {
    const { m, tr } = trajOf(ISS);
    assert.equal(m.starlinkLike, false);
    const st = trackStyle(tr, m.starlinkLike);
    assert.equal(st.lead, tr.period * 0.45);
    assert.equal(st.leadA0, DEFAULT_FUTURE_A0);
    assert.equal(st.leadHold, 0.5);
    assert.equal(futureFadeAlpha(0, false), DEFAULT_FUTURE_A0);
    assert.equal(futureFadeAlpha(1, false), 0);
  });
});

describe("future fade", () => {
  it("is brightest at the sat and ~37% at the far end, linear in between", () => {
    assert.equal(futureFadeAlpha(0, true), STARLINK_FUTURE_A0);
    const end = futureFadeAlpha(1, true);
    assert.ok(Math.abs(end / STARLINK_FUTURE_A0 - STARLINK_LEAD_END_FRAC) < 1e-12);
    assert.ok(end / STARLINK_FUTURE_A0 >= 0.35 && end / STARLINK_FUTURE_A0 <= 0.40);
    const mid = futureFadeAlpha(0.5, true);
    assert.ok(Math.abs(mid - 0.5 * (STARLINK_FUTURE_A0 + end)) < 1e-12);
  });
});

describe("track geometry covers T .. T+1.75 period", () => {
  it("extends past tEnd via sample() without changing tEnd", () => {
    const { m, tr } = trajOf(SL);
    const tEnd = tr.tEnd;
    const times = [0, tr.tEnd * 0.5, tr.tEnd - 60, tr.tEnd, tr.tEnd + 3600, tr.tEnd + 3 * tr.period];
    for (const tNow of times) {
      const span = trackSpan(tr, tNow, m.starlinkLike);
      assert.ok(span.needUntil >= tNow + tr.period * 1.75 - 1e-9, `needUntil at T+${tNow}`);
      assert.ok(span.geomUntil >= span.needUntil - 1e-9, `geomUntil at T+${tNow}`);
      const { pts } = trackPoints(tr, tNow, m.starlinkLike);
      assert.ok(pts.length >= 2 && pts.length <= MAX_TRACK_PTS, `count ${pts.length} at T+${tNow}`);
      assert.ok(pts[pts.length - 1].t >= tNow + tr.period * 1.75 - 1e-6, `last sample at T+${tNow}`);
      assert.ok(pts[0].t <= Math.max(0, tNow - span.trail) + 1e-6, `first sample at T+${tNow}`);
    }
    assert.equal(tr.tEnd, tEnd);
  });
  it("does not extend a non-Starlink track past tEnd", () => {
    const { m, tr } = trajOf(ISS);
    const { pts, span } = trackPoints(tr, tr.tEnd + 7200, m.starlinkLike);
    assert.equal(span.geomUntil, tr.tEnd);
    assert.equal(pts[pts.length - 1].t, tr.tEnd);
  });
});
