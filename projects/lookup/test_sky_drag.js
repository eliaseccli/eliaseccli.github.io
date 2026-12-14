// node --test projects/lookup/test_sky_drag.js
import test from "node:test";
import assert from "node:assert/strict";
import {
  viewBasis, stateFromBasis, dragByOffset, degPerPixel, basisAngle, wrap360
} from "./sky-drag.js";

const W = 1280, H = 800;
const K = degPerPixel(W, H, false, 58);
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;

test("basis is continuous across 70° and through the zenith", () => {
  let prev = viewBasis(123, -8, 0);
  for (let el = -7.5; el <= 188; el += 0.5) {
    const b = viewBasis(123, el, 0);
    assert.ok(basisAngle(prev, b) < 0.51, "jump at el " + el);
    prev = b;
  }
});

test("old hint switch flipped the view at 70°; the new basis does not", () => {
  const a = viewBasis(180, 69.5, 0), b = viewBasis(180, 70.5, 0);
  assert.ok(dot(a.up, b.up) > 0.99);
  // continuous with the view below: at the zenith, az 180 has north at the top? no: matches el<70 branch
  const low = viewBasis(180, 60, 0), zen = viewBasis(180, 90, 0);
  assert.ok(dot(low.right, zen.right) > 0.99);
});

test("stateFromBasis round-trips az, extended el and roll", () => {
  for (const az of [0, 77, 180, 359]) for (const el of [-8, 10, 70, 90, 130, 180]) for (const roll of [0, 25, -60]) {
    const s = stateFromBasis(viewBasis(az, el, roll), { az, el, roll });
    assert.ok(basisAngle(viewBasis(s.az, s.el, s.roll), viewBasis(az, el, roll)) < 1e-3, [az, el, roll, s].join(" "));
  }
});

function sweep(start, dx, dy, n = 100) {
  let prev = viewBasis(start.az, start.el, start.roll);
  let maxStep = 0, st = start;
  for (let i = 1; i <= n; i++) {
    st = dragByOffset(start, dx * i / n, dy * i / n, K);
    const b = viewBasis(st.az, st.el, st.roll);
    maxStep = Math.max(maxStep, basisAngle(prev, b));
    prev = b;
  }
  return { st, maxStep };
}

test("drags move the view continuously, also across the zenith and north", () => {
  const cases = [
    [{ az: 180, el: 90, roll: 0 }, 0, 300],    // down from zenith
    [{ az: 180, el: 90, roll: 0 }, 0, -300],
    [{ az: 180, el: 90, roll: 0 }, 400, 0],
    [{ az: 180, el: 40, roll: 0 }, 0, 500],    // up over the zenith
    [{ az: 180, el: 40, roll: 0 }, 700, 0],
    [{ az: 2, el: 20, roll: 0 }, 700, 20],     // across north
    [{ az: 358, el: 20, roll: 0 }, -700, 0],
    [{ az: 180, el: 40, roll: 30 }, 500, 200], // rolled start keeps roll
  ];
  for (const [start, dx, dy] of cases) {
    const r = sweep(start, dx, dy);
    const px = Math.hypot(dx, dy) / 100;
    assert.ok(r.maxStep < px * K * 2.2 + 0.01, "step " + r.maxStep.toFixed(2) + " for " + px.toFixed(1) + " px from " + JSON.stringify(start));
    assert.equal(r.st.roll, start.roll);
  }
});

test("dragging stops at the zenith; dragging up from it tilts down", () => {
  const r = dragByOffset({ az: 180, el: 90, roll: 0 }, 0, 100, K);
  assert.equal(r.el, 90);
  const up = dragByOffset({ az: 180, el: 90, roll: 0 }, 0, -100, K);
  assert.ok(up.el < 90 - 20, "el " + up.el);
  // a gyro view past the zenith is not snapped back when a drag starts
  const g = dragByOffset({ az: 180, el: 120, roll: 10 }, 0, 0, K);
  assert.equal(g.el, 120);
  assert.equal(dragByOffset({ az: 180, el: 120, roll: 10 }, 0, 50, K).el, 120);
  assert.ok(dragByOffset({ az: 180, el: 120, roll: 10 }, 0, -50, K).el < 120);
});

test("horizontal drag moves the sky with the pointer (drag right turns left)", () => {
  const r = dragByOffset({ az: 180, el: 30, roll: 0 }, 100, 0, K);
  assert.ok(r.az < 180 && r.az > 140, "az " + r.az);
});

test("elevation is clamped and azimuth wraps", () => {
  assert.equal(dragByOffset({ az: 180, el: 20, roll: 0 }, 0, -5000, K).el, -8);
  assert.equal(dragByOffset({ az: 180, el: 40, roll: 0 }, 0, 5000, K).el, 90);
  const a = dragByOffset({ az: 1, el: 20, roll: 0 }, 400, 0, K);
  assert.ok(a.az > 180 && a.az < 360, "az " + a.az);
});

test("wrap360", () => {
  assert.equal(wrap360(-10), 350);
  assert.equal(wrap360(370), 10);
});
