import assert from "node:assert/strict";
import { align, build, fxAt } from "./worker.js";

const chart = (timestamp, close, meta = {}) => ({ timestamp, indicators: { quote: [{ close }] }, meta });

const a = align(
  chart([1, 2, 3, 4], [100, null, 300, 400]),
  chart([1, 2, 4, 5], [50, 60, 200, 10]),
);
assert.deepEqual(a.t, [1, 4]);
assert.deepEqual(a.ratio, [2, 2]);
assert.deepEqual(a.tsla, [100, 400]);
assert.deepEqual(a.spcx, [50, 200]);

const reg = { start: 1000, end: 2000 };
const tsla = chart([1000, 1060], [300, 303], { chartPreviousClose: 290 });
const spcx = chart([1000, 1060], [100, 101], { chartPreviousClose: 98, currentTradingPeriod: { regular: reg }, dataGranularity: "1m", firstTradeDate: 5 });
const b = build("1d", tsla, spcx, null, 1500);
assert.equal(b.open, true);
assert.deepEqual(b.session, { start: 1000, end: 1000 + 23400 });
assert.equal(b.prevClose.ratio, Number((290 / 98).toFixed(5)));
assert.equal(build("1d", tsla, spcx, null, 2500).open, false);
assert.equal(build("1m", tsla, spcx, null, 1500).prevClose, null);
console.log("ok");

const fx = chart([100, 200, 300], [1.1, null, 1.3]);
assert.deepEqual(fxAt([50, 100, 150, 250, 400], fx), [1.1, 1.1, 1.1, 1.1, 1.3]);
assert.deepEqual(fxAt([1, 2], null), [null, null]);
console.log("fx ok");
