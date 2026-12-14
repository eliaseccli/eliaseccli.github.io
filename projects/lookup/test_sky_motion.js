// node --test projects/lookup/test_sky_motion.js
import test from "node:test";
import assert from "node:assert/strict";
import { dirFromAzEl, azElFromDir, blendDir, angleDeg, createMotion } from "./sky-motion.js";

const row = (id, az, el, az1, el1, range = 1000, range1 = 1000) => ({ id, az, el, range, az1, el1, range1 });
const sep = (p, az, el) => angleDeg(dirFromAzEl(p.az, p.el), dirFromAzEl(az, el));

test("az/el <-> direction round-trips", () => {
  for (const az of [0, 45, 180, 359.9]) for (const el of [-2, 0, 30, 89.99, 90]) {
    const r = azElFromDir(dirFromAzEl(az, el));
    assert.ok(Math.abs(r.el - el) < 1e-9);
    if (el < 89.99) assert.ok(Math.abs(((r.az - az + 540) % 360) - 180) < 1e-9, az + " " + el + " -> " + r.az);
  }
});

test("interpolating across the 0/360 azimuth wrap goes the short way", () => {
  const m = createMotion();
  m.update([row(1, 359, 20, 1, 20)], 0, 1000, 0);
  const mid = m.at(1, 500);
  assert.ok(sep(mid, 0, 20) < 0.01, JSON.stringify(mid));
  const q = m.at(1, 250);
  assert.ok(q.az > 359.4 && q.az < 360, "quarter " + q.az);
});

test("a pass over the zenith stays near the zenith", () => {
  const m = createMotion();
  m.update([row(1, 0, 89, 180, 89)], 0, 1000, 0);
  for (let t = 0; t <= 1000; t += 50) {
    const p = m.at(1, t);
    assert.ok(p.el > 88.99, "t " + t + " el " + p.el);
  }
  assert.ok(m.at(1, 500).el > 89.999);
});

test("positions are exact at the sample times and linear in between", () => {
  const m = createMotion();
  m.update([row(1, 100, 30, 101, 31, 900, 800)], 10000, 11500, 10000);
  const a = m.at(1, 10000), b = m.at(1, 11500);
  assert.ok(sep(a, 100, 30) < 1e-9 && Math.abs(a.range - 900) < 1e-9);
  assert.ok(sep(b, 101, 31) < 1e-9 && Math.abs(b.range - 800) < 1e-9);
  const h = m.at(1, 10750);
  assert.ok(Math.abs(h.range - 850) < 1e-9);
  const da = angleDeg(dirFromAzEl(100, 30), dirFromAzEl(h.az, h.el));
  const db = angleDeg(dirFromAzEl(h.az, h.el), dirFromAzEl(101, 31));
  assert.ok(Math.abs(da - db) < 1e-6);
});

test("late updates extrapolate a little, then hold", () => {
  const m = createMotion();
  m.update([row(1, 100, 30, 101, 30)], 0, 1000, 0);
  const e = m.at(1, 1200);
  assert.ok(sep(e, 101.2, 30) < 2e-3, JSON.stringify(e));
  const far = m.at(1, 5000), cap = m.at(1, 1500);
  assert.ok(sep(far, cap.az, cap.el) < 1e-9);
  const before = m.at(1, -500);
  assert.ok(sep(before, 100, 30) < 1e-9);
});

test("frame-to-frame steps are even across an update boundary", () => {
  const m = createMotion();
  const pts = [[100, 30], [100.8, 30.5], [101.6, 31.0], [102.4, 31.5]];
  const path = [];
  for (let k = 0; k < 3; k++) {
    m.update([row(1, pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1])], k * 1000, k * 1000 + 1000, k * 1000 + 20);
    for (let j = 0; j < 60; j++) {
      const t = k * 1000 + 20 + j * (1000 / 60);
      const p = m.at(1, t);
      path.push(dirFromAzEl(p.az, p.el));
    }
  }
  const steps = [];
  for (let i = 1; i < path.length; i++) steps.push(angleDeg(path[i - 1], path[i]));
  const max = Math.max(...steps), min = Math.min(...steps);
  assert.ok(max < min * 1.6, "max " + max + " min " + min);
});

test("a satellite keeps its on-screen position when a new update arrives (no jump), then rejoins the new track", () => {
  const m = createMotion();
  m.update([row(1, 100, 30, 101, 30)], 0, 1500, 0);
  const before = m.at(1, 1000);
  m.update([row(1, 100.97, 30.3, 101.97, 30.3)], 1000, 2500, 1000);
  const after = m.at(1, 1000);
  assert.ok(sep(after, before.az, before.el) < 1e-5, "jumped on update");
  let prev = dirFromAzEl(after.az, after.el), maxStep = 0;
  for (let t = 1008; t <= 1400; t += 8) {
    const p = m.at(1, t);
    const d = dirFromAzEl(p.az, p.el);
    maxStep = Math.max(maxStep, angleDeg(prev, d));
    prev = d;
  }
  assert.ok(maxStep < 0.02, "max step " + maxStep);
  const end = m.at(1, 1400);
  const track = blendDir(dirFromAzEl(100.97, 30.3), dirFromAzEl(101.97, 30.3), 400 / 1500);
  assert.ok(angleDeg(dirFromAzEl(end.az, end.el), track) < 1e-5, "did not rejoin");
});

test("satellites are matched by id; new ones start on their own track, gone ones are forgotten", () => {
  const m = createMotion();
  m.update([row(1, 100, 30, 101, 30), row(2, 200, 40, 201, 40)], 0, 1500, 0);
  m.at(1, 1000); m.at(2, 1000);
  const b1 = m.at(1, 1000);
  m.update([row(3, 10, 50, 11, 50), row(1, 100.67, 30, 101.67, 30)], 1000, 2500, 1000);
  assert.equal(m.size(), 2);
  assert.equal(m.at(2, 1000), null);
  const a1 = m.at(1, 1000);
  assert.ok(sep(a1, b1.az, b1.el) < 1e-5);
  const n3 = m.at(3, 1000);
  assert.ok(sep(n3, 10, 50) < 1e-9, "new sat should be at its own position");
});

test("reset drops continuity (fresh start after returning to the tab or moving)", () => {
  const m = createMotion();
  m.update([row(1, 100, 30, 101, 30)], 0, 1500, 0);
  m.at(1, 1000);
  m.reset();
  m.update([row(1, 150, 30, 151, 30)], 60000, 61500, 60000);
  assert.ok(sep(m.at(1, 60000), 150, 30) < 1e-9);
});

test("apply writes interpolated az/el/range into the rows", () => {
  const m = createMotion();
  const rows = [row(1, 100, 30, 102, 32, 1000, 800)];
  m.update(rows, 0, 1000, 0);
  m.apply(rows, 500);
  assert.ok(rows[0].az > 100.9 && rows[0].az < 101.1);
  assert.ok(rows[0].el > 30.9 && rows[0].el < 31.1);
  assert.ok(Math.abs(rows[0].range - 900) < 1e-9);
  const unknown = [{ id: 9, az: 5, el: 5, range: 1 }];
  m.apply(unknown, 500);
  assert.equal(unknown[0].az, 5);
});
