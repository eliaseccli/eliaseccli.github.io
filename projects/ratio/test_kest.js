import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseDecimal, swap, formatEUR } from "./kest.js";

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

describe("parseDecimal", () => {
  it("accepts dot and comma decimals", () => {
    assert.equal(parseDecimal("94.982287"), 94.982287);
    assert.equal(parseDecimal("94,982287"), 94.982287);
    assert.equal(parseDecimal(" 12 "), 12);
  });
  it("rejects junk", () => {
    for (const s of ["", "abc", "-3", "1.2.3", null]) assert.equal(parseDecimal(s), null);
  });
});

describe("swap", () => {
  // 10 TSLA at $400, EURUSD 1.25 -> proceeds 4000 USD = 3200 EUR; basis 10 x 200 EUR = 2000; gain 1200; tax 330
  const r = swap({ held: "TSLA", shares: 10, basis: 200 }, { tsla: 400, spcx: 100, fx: 1.25 });
  it("taxes 27.5% of the gain in EUR", () => {
    close(r.proceeds, 3200); close(r.cost, 2000); close(r.gain, 1200);
    close(r.tax, 330); close(r.net, 2870);
  });
  it("gives target shares with and without tax", () => {
    close(r.grossShares, 40);
    close(r.netShares, 40 * 2870 / 3200);
  });
  it("effective net ratio and break-even", () => {
    close(r.grossRatio, 4);
    close(r.netRatio, 4 * 2870 / 3200);
    close(r.breakEvenPct, (3200 / 2870 - 1) * 100);
  });
  it("works in the other direction (hold SPCX, buy TSLA)", () => {
    const s = swap({ held: "SPCX", shares: 10, basis: 50 }, { tsla: 400, spcx: 100, fx: 1.25 });
    close(s.proceeds, 800);
    close(s.grossRatio, 0.25);
    close(s.tax, 0.275 * 300);
  });
  it("no tax on a loss, and no break-even", () => {
    const l = swap({ held: "TSLA", shares: 10, basis: 500 }, { tsla: 400, spcx: 100, fx: 1.25 });
    assert.ok(l.gain < 0);
    assert.equal(l.tax, 0);
    close(l.net, l.proceeds);
    close(l.breakEvenPct, 0);
    close(l.netShares, l.grossShares);
  });
  it("basis of zero is allowed", () => {
    const z = swap({ held: "TSLA", shares: 1, basis: 0 }, { tsla: 100, spcx: 50, fx: 1 });
    close(z.tax, 27.5);
  });
  it("returns null for invalid input or missing FX", () => {
    assert.equal(swap({ held: "TSLA", shares: 0, basis: 1 }, { tsla: 1, spcx: 1, fx: 1 }), null);
    assert.equal(swap({ held: "TSLA", shares: 1, basis: 1 }, { tsla: 1, spcx: 1, fx: null }), null);
  });
});

describe("formatEUR", () => {
  it("uses Austrian style", () => assert.match(formatEUR(1234.5), /1\.234,50/));
});

describe("net-of-KeSt line on the market cap scale", () => {
  it("is the gross market cap ratio scaled by net / gross proceeds", () => {
    const s = swap({ held: "TSLA", shares: 10, basis: 200 }, { tsla: 400, spcx: 100, fx: 1.25 });
    const grossCapRatio = (400 * 4e9) / (100 * 1e10); // 1.6
    const netLine = grossCapRatio * (s.net / s.proceeds);
    close(netLine, 1.6 * 2870 / 3200);
    close(1 - netLine / grossCapRatio, s.tax / s.proceeds);
  });
});
