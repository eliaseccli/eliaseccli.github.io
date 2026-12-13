import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { baseline, change, niceTicks, layout, nearest, dayStarts, xLabels, formatStamp, formatRatio } from "./ratio-core.js";

const T0 = Date.UTC(2026, 11, 7, 14, 30) / 1000; // Mon 7 Dec 2026 15:30 Vienna (09:30 New York)
const DAY = 86400;

describe("niceTicks", () => {
  it("steps on 1/2/5 inside the range", () => {
    assert.deepEqual(niceTicks(2.43, 3.07, 5), { ticks: [2.6, 2.8, 3], decimals: 1 });
    assert.deepEqual(niceTicks(2.8, 2.9, 5), { ticks: [2.8, 2.85, 2.9], decimals: 2 });
  });
  it("copes with a flat range", () => assert.deepEqual(niceTicks(3, 3).ticks, [3]));
});

describe("change", () => {
  it("uses previous close when the worker sends it, else the first point", () => {
    assert.equal(baseline({ prevClose: { ratio: 3 }, ratio: [2] }), 3);
    assert.equal(baseline({ ratio: [2, 4] }), 2);
    const c = change(2.2, 2);
    assert.ok(Math.abs(c.abs - 0.2) < 1e-9 && Math.abs(c.pct - 10) < 1e-9);
  });
});

describe("layout", () => {
  const data = { t: [T0, T0 + 60, T0 + 120], ratio: [2, 3, 2.5], session: { start: T0, end: T0 + 23400 } };
  it("1D places points by time across the full session", () => {
    const lay = layout(data, "1d", 400, 300);
    assert.equal(lay.xs[0], lay.box.x);
    assert.ok(lay.xs[2] < lay.box.x + lay.box.w * 0.01);
  });
  it("other ranges are index based and span the plot", () => {
    const lay = layout(data, "1w", 400, 300);
    assert.equal(lay.xs[0], lay.box.x);
    assert.ok(Math.abs(lay.xs[2] - (lay.box.x + lay.box.w)) < 1e-9);
    assert.ok(lay.ys[1] < lay.ys[0] && lay.ys[0] < lay.box.y + lay.box.h);
  });
});

describe("nearest", () => {
  it("snaps to the closest point", () => {
    const xs = Float64Array.from([10, 20, 40, 80]);
    assert.equal(nearest(xs, 0), 0);
    assert.equal(nearest(xs, 31), 2);
    assert.equal(nearest(xs, 29), 1);
    assert.equal(nearest(xs, 500), 3);
  });
});

describe("axis labels", () => {
  const t = [], ratio = [];
  for (let d = 0; d < 5; d++) for (let m = 0; m < 5; m++) { t.push(T0 + d * DAY + m * 300); ratio.push(2.8); }
  const data = { t, ratio };
  it("finds the first point of each Vienna day", () => assert.deepEqual(dayStarts(t), [0, 5, 10, 15, 20]));
  it("1W labels days; minGap thins them", () => {
    const lay = layout(data, "1w", 400, 300);
    assert.deepEqual(xLabels(data, "1w", lay, 10).map((l) => l.text), ["Mon 7", "Tue 8", "Wed 9", "Thu 10", "Fri 11"]);
    assert.ok(xLabels(data, "1w", lay, 120).length < 5);
  });
  it("1D labels full hours in Vienna time", () => {
    const d1 = { t: [T0], ratio: [2.8], session: { start: T0, end: T0 + 23400 } };
    const labels = xLabels(d1, "1d", layout(d1, "1d", 600, 300), 10).map((l) => l.text);
    assert.deepEqual(labels, ["16:00", "17:00", "18:00", "19:00", "20:00", "21:00"]);
  });
});

describe("formatting", () => {
  it("stamps in Vienna time", () => {
    assert.equal(formatStamp(T0, "1d"), "Mon, 7 Dec 2026, 15:30");
    assert.equal(formatStamp(T0, "6m"), "Mon, 7 Dec 2026");
    assert.equal(formatRatio(2.5), "2.5000");
  });
});

import { marketCaps, formatMarketCap } from "./ratio-core.js";

describe("market caps", () => {
  const data = { tsla: [400, 420], spcx: [100, 105], tslaShares: 4e9, spcxShares: 1e10 };
  it("multiplies prices by the current share counts", () => {
    const c = marketCaps(data);
    assert.deepEqual(c.tsla, [1.6e12, 1.68e12]);
    assert.deepEqual(c.spcx, [1e12, 1.05e12]);
    assert.equal(c.known, true);
  });
  it("falls back to the price ratio when share counts are missing", () => {
    const c = marketCaps({ tsla: [400], spcx: [100] });
    assert.equal(c.tsla[0] / c.spcx[0], 4);
    assert.equal(c.known, false);
  });
  it("formats trillions and billions", () => {
    assert.equal(formatMarketCap(1.3801e12), "$1.38T");
    assert.equal(formatMarketCap(9.65e11), "$965.0B");
  });
});
