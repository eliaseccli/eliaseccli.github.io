/* TSLA / SPCX chart maths: layout, axis ticks, labels, formatting. No DOM, so node tests can run it. */

export const TZ = "Europe/Vienna";
export const INTRADAY = ["1d", "1w", "1m", "3m"];
export const PAD = { top: 16, right: 14, bottom: 30, left: 44 };

const fmt = (opts) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, ...opts });
const F = {
  day: fmt({ year: "numeric", month: "numeric", day: "numeric" }),
  hm: fmt({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
  hour: fmt({ hour: "numeric", hourCycle: "h23" }),
  wd: fmt({ weekday: "short" }),
  dayNum: fmt({ day: "numeric" }),
  month: fmt({ month: "short" }),
  year: fmt({ year: "2-digit" }),
};
const at = (f, t) => f.format(new Date(t * 1000));

export const dayKey = (t) => at(F.day, t);
export const formatRatio = (r) => (Number.isFinite(r) ? r.toFixed(4) : "-");
export const formatPrice = (p) => (Number.isFinite(p) ? p.toFixed(2) : "-");
export const formatSigned = (v, dp) => (v >= 0 ? "+" : "-") + Math.abs(v).toFixed(dp);

export function formatStamp(t, range) {
  const day = `${at(F.wd, t)}, ${at(F.dayNum, t)} ${at(F.month, t)} 20${at(F.year, t)}`;
  return INTRADAY.includes(range) ? `${day}, ${at(F.hm, t)}` : day;
}

/* Market caps at each point = price * current shares outstanding (all share classes). */
export function marketCaps(data) {
  const tslaShares = data.tslaShares > 0 ? data.tslaShares : 1;
  const spcxShares = data.spcxShares > 0 ? data.spcxShares : 1;
  return {
    tsla: data.tsla.map((p) => p * tslaShares),
    spcx: data.spcx.map((p) => p * spcxShares),
    tslaShares, spcxShares,
    known: data.tslaShares > 0 && data.spcxShares > 0,
  };
}

export function formatMarketCap(v) {
  if (!Number.isFinite(v)) return "-";
  if (v >= 1e12) return `$${(v / 1e12).toFixed(2)}T`;
  if (v >= 1e9) return `$${(v / 1e9).toFixed(1)}B`;
  return `$${(v / 1e6).toFixed(0)}M`;
}

/* Change shown next to the big number: against the previous close on 1D/1W, else the first point of the range. */
export function baseline(data) {
  return data.prevClose ? data.prevClose.ratio : data.ratio[0];
}

export function change(value, base) {
  const abs = value - base;
  return { abs, pct: base ? (abs / base) * 100 : 0 };
}

/* Axis ticks on 1/2/5 steps, all inside [min, max]. */
export function niceTicks(min, max, target = 5) {
  const raw = (max - min) / Math.max(1, target - 1);
  if (!(raw > 0)) return { ticks: [min], decimals: 2 };
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const ticks = [];
  for (let v = Math.ceil(min / step - 1e-9) * step; v <= max + 1e-9; v += step) ticks.push(Number(v.toFixed(10)));
  return { ticks, decimals: Math.min(4, Math.max(0, Math.ceil(-Math.log10(step) - 1e-9))) };
}

/* Pixel positions for every point. 1D is time-based over the whole session so an open day fills in from the left;
   every other range is index-based, which squeezes nights and weekends out (no fake flat lines). */
/* values: the series that set the y-scale and the main line (defaults to data.ratio).
   others: extra series (e.g. the net-of-KeSt line) that must also fit in the y-scale. */
export function layout(data, range, w, h, values = data.ratio, others = []) {
  const box = { x: PAD.left, y: PAD.top, w: w - PAD.left - PAD.right, h: h - PAD.top - PAD.bottom };
  const n = data.t.length;
  const timed = range === "1d" && data.session;
  const span = timed ? data.session.end - data.session.start : 0;
  const xs = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const f = timed ? (data.t[i] - data.session.start) / span : n > 1 ? i / (n - 1) : 0.5;
    xs[i] = box.x + f * box.w;
  }
  let lo = Infinity, hi = -Infinity;
  for (const series of [values, ...others]) {
    for (const r of series) { if (r == null || !isFinite(r)) continue; if (r < lo) lo = r; if (r > hi) hi = r; }
  }
  const pad = (hi - lo || 0.01) * 0.1;
  const yMin = lo - pad, yMax = hi + pad;
  const ys = yPositions(values, box, yMin, yMax);
  const ysOthers = others.map((o) => yPositions(o, box, yMin, yMax));
  return { box, xs, ys, ysOthers, yMin, yMax, timed, base: box.y + box.h };
}

const yPositions = (values, box, yMin, yMax) =>
  Float64Array.from(values, (r) => (r == null ? NaN : box.y + box.h * (1 - (r - yMin) / (yMax - yMin))));

export function yOf(lay, value) {
  return lay.box.y + lay.box.h * (1 - (value - lay.yMin) / (lay.yMax - lay.yMin));
}

/* Index of the point nearest to pixel x (xs ascending). */
export function nearest(xs, x) {
  let lo = 0, hi = xs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid; else hi = mid;
  }
  return Math.abs(xs[lo] - x) <= Math.abs(xs[hi] - x) ? lo : hi;
}

/* Index of the first point of each Vienna calendar day. */
export function dayStarts(t) {
  const out = [];
  let last = "";
  t.forEach((ts, i) => { const k = dayKey(ts); if (k !== last) { out.push(i); last = k; } });
  return out;
}

function candidates(data, range, lay) {
  const t = data.t;
  if (range === "1d") {
    const { start, end } = data.session;
    const out = [];
    for (let s = Math.ceil(start / 3600) * 3600; s < end; s += 3600) {
      out.push({ x: lay.box.x + ((s - start) / (end - start)) * lay.box.w, text: `${at(F.hour, s).padStart(2, "0")}:00` });
    }
    return out;
  }
  const starts = dayStarts(t);
  const mk = (i, text) => ({ x: lay.xs[i], text });
  if (range === "1w") return starts.map((i) => mk(i, `${at(F.wd, t[i])} ${at(F.dayNum, t[i])}`));
  if (range === "1m" || range === "3m") {
    return starts.filter((i, k) => k === 0 || at(F.wd, t[i]) === "Mon").map((i) => mk(i, `${at(F.month, t[i])} ${at(F.dayNum, t[i])}`));
  }
  const monthOf = (i) => at(F.month, t[i]) + at(F.year, t[i]);
  return starts.filter((i, k) => k === 0 || monthOf(i) !== monthOf(starts[k - 1]))
    .map((i) => mk(i, at(F.month, t[i]) === "Jan" ? `Jan '${at(F.year, t[i])}` : at(F.month, t[i])));
}

/* Axis labels left to right, dropping any that would sit closer than minGap px to the previous one. */
export function xLabels(data, range, lay, minGap) {
  const out = [];
  let last = -Infinity;
  for (const c of candidates(data, range, lay)) {
    if (c.x - last >= minGap && c.x >= lay.box.x - 1 && c.x <= lay.box.x + lay.box.w + 1) { out.push(c); last = c.x; }
  }
  return out;
}
