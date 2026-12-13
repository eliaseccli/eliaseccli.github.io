import * as C from "./ratio-core.js?v=4";
import * as K from "./kest.js?v=1";

const API = "https://ratio.eliaseccli.workers.dev/";
const STALE_MS = { "1d": 30e3, "1w": 30e3, "1m": 60e3, "3m": 60e3 };
const DAILY_STALE_MS = 300e3;
const MAX_DPR = 3;
const STORE = { on: "ratio.kest.on", inputs: "ratio.kest.inputs" };
const NET_COLOR = "#F2C879";

const $ = (sel) => document.querySelector(sel);
const el = {
  ranges: $("[data-ranges]"), chart: $("[data-chart]"), canvas: $("[data-canvas]"), tip: $("[data-tip]"),
  tipStamp: $("[data-tip-stamp]"), tipRatio: $("[data-tip-ratio]"), tipPrices: $("[data-tip-prices]"), tipNet: $("[data-tip-net]"),
  ratio: $("[data-ratio]"), change: $("[data-change]"), abs: $("[data-abs]"), pct: $("[data-pct]"),
  prices: $("[data-prices]"), caps: $("[data-caps]"), tipCaps: $("[data-tip-caps]"), stamp: $("[data-stamp]"), badge: $("[data-badge]"), title: $("[data-title]"),
  status: $("[data-status]"), retry: $("[data-retry]"), legend: $("[data-legend]"),
  kestToggle: $("[data-kest-toggle]"), kest: $("[data-kest]"), held: [...document.querySelectorAll("[data-held]")],
  shares: $("[data-shares]"), basis: $("[data-basis]"), clear: $("[data-clear]"),
  caption: $("[data-caption]"), results: $("[data-results]"), fine: $("[data-fine]"),
  outTax: $("[data-out-tax]"), outNet: $("[data-out-net]"), outTargetLabel: $("[data-out-target-label]"),
  outNetShares: $("[data-out-net-shares]"), outGrossShares: $("[data-out-gross-shares]"),
  outNetRatio: $("[data-out-net-ratio]"), outBreakeven: $("[data-out-breakeven]"),
};
const ctx = el.canvas.getContext("2d");
const base = document.createElement("canvas");

const cache = new Map();     // range -> { data, at }
const inflight = new Map();  // range -> Promise
const state = {
  range: "1d", data: null, lay: null, hover: -1, w: 0, h: 0, dpr: 1, raf: 0,
  kestOn: false, inputs: { held: "TSLA", shares: "", basis: "" },
  view: null,   // { dir, gross[], net[] | null, swaps[] | null }
};

const staleAfter = (range) => STALE_MS[range] ?? DAILY_STALE_MS;
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { value == null ? localStorage.removeItem(key) : localStorage.setItem(key, value); } catch {} },
};

/* ---------- data ---------- */

async function load(range) {
  if (inflight.has(range)) return inflight.get(range);
  const job = fetch(`${API}?range=${range}`)
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
    .then((data) => {
      if (!data.t?.length) throw new Error("no data");
      cache.set(range, { data, at: Date.now() });
      return data;
    })
    .finally(() => inflight.delete(range));
  inflight.set(range, job);
  return job;
}

async function show(range, { force = false } = {}) {
  state.range = range;
  for (const b of el.ranges.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.range === range));
  const hit = cache.get(range);
  if (hit) apply(hit.data);
  if (hit && !force && Date.now() - hit.at < staleAfter(range)) return;
  el.chart.classList.toggle("loading", !hit);
  el.retry.hidden = true;
  try {
    const data = await load(range);
    if (state.range === range) { apply(data); el.status.textContent = ""; }
  } catch (err) {
    if (state.range !== range) return;
    el.status.textContent = hit ? "Reconnecting…" : "Couldn't load prices.";
    el.retry.hidden = !!hit;
  } finally {
    if (state.range === range) el.chart.classList.remove("loading");
  }
}

function apply(data) {
  state.data = data;
  state.hover = -1;
  rebuild();
}

/* ---------- KeSt view ---------- */

const parsedInputs = () => ({
  held: state.inputs.held,
  shares: K.parseDecimal(state.inputs.shares),
  basis: K.parseDecimal(state.inputs.basis),
});

const fxAt = (data, i) => data.fx?.[i] ?? data.fxNow ?? null;

/* Direction of the trade: held company over target company, by market cap. Without KeSt mode it is always TSLA / SPCX.
   The KeSt net line sits on the same market-cap-ratio scale: gross market cap ratio x (net proceeds / gross proceeds). */
function buildView() {
  const { data } = state;
  if (!data) return null;
  const inputs = parsedInputs();
  const flip = state.kestOn && inputs.held === "SPCX";
  const caps = C.marketCaps(data);
  const gross = data.t.map((_, i) => (flip ? caps.spcx[i] / caps.tsla[i] : caps.tsla[i] / caps.spcx[i]));
  const view = { dir: flip ? "SPCX / TSLA" : "TSLA / SPCX", gross, caps, net: null, swaps: null, inputs };
  if (state.kestOn && inputs.shares > 0 && inputs.basis != null) {
    view.swaps = data.t.map((_, i) => K.swap(inputs, { tsla: data.tsla[i], spcx: data.spcx[i], fx: fxAt(data, i) }));
    if (view.swaps.some(Boolean)) view.net = view.swaps.map((s, i) => (s ? gross[i] * (s.net / s.proceeds) : null));
  }
  return view;
}

function rebuild() {
  state.view = buildView();
  relayout();
}

/* ---------- layout + painting ---------- */

function relayout() {
  if (!state.data || !state.w || !state.view) return;
  const { view } = state;
  state.lay = C.layout(state.data, state.range, state.w, state.h, view.gross, view.net ? [view.net] : []);
  paintBase();
  draw();
  renderReadout();
}

function resize() {
  const r = el.chart.getBoundingClientRect();
  state.w = Math.round(r.width);
  state.h = Math.round(r.height);
  state.dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
  for (const c of [el.canvas, base]) {
    c.width = Math.round(state.w * state.dpr);
    c.height = Math.round(state.h * state.dpr);
  }
  relayout();
}

function strokeSeries(g, xs, ys) {
  g.beginPath();
  let pen = false;
  for (let i = 0; i < xs.length; i++) {
    if (!Number.isFinite(ys[i])) { pen = false; continue; }
    if (pen) g.lineTo(xs[i], ys[i]); else g.moveTo(xs[i], ys[i]);
    pen = true;
  }
  g.stroke();
}

function paintBase() {
  const { data, lay, range, view } = state;
  const g = base.getContext("2d");
  const n = data.t.length;
  g.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
  g.clearRect(0, 0, state.w, state.h);
  g.font = "11px system-ui, -apple-system, sans-serif";
  g.fillStyle = "rgba(255,255,255,0.45)";
  g.strokeStyle = "rgba(255,255,255,0.07)";
  g.lineWidth = 1;

  const { ticks, decimals } = C.niceTicks(lay.yMin, lay.yMax, Math.max(3, Math.floor(lay.box.h / 55)));
  g.textAlign = "right";
  g.textBaseline = "middle";
  for (const v of ticks) {
    const y = Math.round(C.yOf(lay, v)) + 0.5;
    g.beginPath(); g.moveTo(lay.box.x, y); g.lineTo(lay.box.x + lay.box.w, y); g.stroke();
    g.fillText(v.toFixed(decimals), lay.box.x - 8, y);
  }

  if (C.INTRADAY.includes(range) && range !== "1d") {
    g.strokeStyle = "rgba(255,255,255,0.06)";
    for (const i of C.dayStarts(data.t).slice(1)) {
      const x = Math.round(lay.xs[i]) + 0.5;
      g.beginPath(); g.moveTo(x, lay.box.y); g.lineTo(x, lay.base); g.stroke();
    }
  }

  g.textAlign = "center";
  g.textBaseline = "top";
  for (const l of C.xLabels(data, range, lay, 58)) g.fillText(l.text, l.x, lay.base + 10);

  const fill = g.createLinearGradient(0, lay.box.y, 0, lay.base);
  fill.addColorStop(0, "rgba(47,107,255,0.38)");
  fill.addColorStop(1, "rgba(47,107,255,0)");
  g.beginPath();
  g.moveTo(lay.xs[0], lay.ys[0]);
  for (let i = 1; i < n; i++) g.lineTo(lay.xs[i], lay.ys[i]);
  g.lineTo(lay.xs[n - 1], lay.base); g.lineTo(lay.xs[0], lay.base); g.closePath();
  g.fillStyle = fill; g.fill();

  g.lineJoin = "round"; g.lineCap = "round";
  g.shadowColor = "rgba(47,107,255,0.7)"; g.shadowBlur = 14;
  g.strokeStyle = "#82B4FF"; g.lineWidth = 2;
  strokeSeries(g, lay.xs, lay.ys);
  g.shadowBlur = 0;

  const ysNet = lay.ysOthers[0];
  if (ysNet) {
    g.strokeStyle = NET_COLOR; g.lineWidth = 1.8;
    g.setLineDash([5, 4]);
    strokeSeries(g, lay.xs, ysNet);
    g.setLineDash([]);
  }

  g.fillStyle = "#DCEBFF";
  g.beginPath(); g.arc(lay.xs[n - 1], lay.ys[n - 1], 3, 0, Math.PI * 2); g.fill();
}

function dot(x, y, color) {
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5; ctx.stroke();
}

function draw() {
  state.raf = 0;
  if (!state.lay) return;
  const { lay, data, hover, view } = state;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, el.canvas.width, el.canvas.height);
  ctx.drawImage(base, 0, 0);
  if (hover < 0) { el.tip.hidden = true; return; }

  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
  const x = lay.xs[hover], y = lay.ys[hover];
  ctx.strokeStyle = "rgba(220,235,255,0.55)";
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 4]);
  ctx.beginPath(); ctx.moveTo(x, lay.box.y); ctx.lineTo(x, lay.base); ctx.stroke();
  ctx.setLineDash([]);
  dot(x, y, "#4F86FF");
  const ysNet = lay.ysOthers[0];
  if (ysNet && Number.isFinite(ysNet[hover])) dot(x, ysNet[hover], NET_COLOR);

  el.tipStamp.textContent = C.formatStamp(data.t[hover], state.range);
  el.tipRatio.textContent = `${C.formatRatio(view.gross[hover])}×`;
  el.tipCaps.textContent = capsText(view.caps, hover);
  el.tipPrices.textContent = `TSLA $${C.formatPrice(data.tsla[hover])} · SPCX $${C.formatPrice(data.spcx[hover])}`;
  const s = view.swaps?.[hover];
  el.tipNet.hidden = !s;
  if (s) el.tipNet.textContent = `Net of KeSt ${C.formatRatio(view.net[hover])}× · ${K.formatShares(s.netShares)} ${target()} shares`;
  el.tip.hidden = false;
  const tw = el.tip.offsetWidth, th = el.tip.offsetHeight;
  const left = Math.min(Math.max(x - tw / 2, 8), state.w - tw - 8);
  const top = y < th + 28 ? lay.base - th - 8 : 8;
  el.tip.style.transform = `translate(${left}px, ${top}px)`;
}

function schedule() {
  if (!state.raf) state.raf = requestAnimationFrame(draw);
}

/* ---------- readouts ---------- */

const target = () => K.OTHER[state.inputs.held];
const capsText = (caps, i) => `TSLA ${C.formatMarketCap(caps.tsla[i])} · SPCX ${C.formatMarketCap(caps.spcx[i])}`;
const pct = (v) => `${v.toFixed(2).replace(".", ",")} %`;

function renderReadout() {
  const { data, view } = state;
  if (!data || !view) return;
  const n = data.t.length;
  const i = state.hover >= 0 ? state.hover : n - 1;

  const { caps } = view;
  const pc = data.prevClose;
  let baseValue = pc ? (pc.tsla * caps.tslaShares) / (pc.spcx * caps.spcxShares) : view.gross[0];
  if (view.dir !== "TSLA / SPCX") baseValue = pc ? (pc.spcx * caps.spcxShares) / (pc.tsla * caps.tslaShares) : view.gross[0];
  const ch = C.change(view.gross[i], baseValue);
  el.title.textContent = view.dir;
  el.ratio.textContent = `${C.formatRatio(view.gross[i])}×`;
  el.caps.textContent = capsText(caps, i);
  el.abs.textContent = C.formatSigned(ch.abs, 4);
  el.pct.textContent = `(${C.formatSigned(ch.pct, 2)}%)`;
  el.change.className = `change ${ch.abs >= 0 ? "up" : "down"}`;
  el.prices.textContent = `TSLA $${C.formatPrice(data.tsla[i])} · SPCX $${C.formatPrice(data.spcx[i])}`;
  el.stamp.textContent = C.formatStamp(data.t[i], state.range);
  el.badge.hidden = false;
  el.badge.textContent = data.open ? "Live" : "Market closed";
  el.badge.classList.toggle("live", data.open);
  el.legend.hidden = !view.net;

  renderKest(i);
}

function renderKest(i) {
  const { view } = state;
  el.kest.hidden = !state.kestOn;
  if (!state.kestOn) return;
  const held = state.inputs.held;
  el.caption.textContent = `Sell ${held} → buy ${K.OTHER[held]}`;
  for (const b of el.held) b.setAttribute("aria-pressed", String(b.dataset.held === held));

  const ready = view.inputs.shares > 0 && view.inputs.basis != null;
  el.results.hidden = !ready;
  if (!ready) return;
  const s = view.swaps?.[i];
  if (!s) {
    for (const o of [el.outTax, el.outNet, el.outNetShares, el.outGrossShares, el.outNetRatio, el.outBreakeven]) o.textContent = "-";
    el.caption.textContent = "EUR/USD rate unavailable.";
    return;
  }
  el.outTax.textContent = K.formatEUR(s.tax);
  el.outNet.textContent = K.formatEUR(s.net);
  el.outTargetLabel.textContent = `${K.OTHER[held]} shares after tax`;
  el.outNetShares.textContent = K.formatShares(s.netShares);
  el.outGrossShares.textContent = K.formatShares(s.grossShares);
  el.outNetRatio.textContent = C.formatRatio(s.netRatio);
  el.outBreakeven.textContent = s.tax > 0 ? `+${pct(s.breakEvenPct)}` : "0 %";
}

/* ---------- KeSt controls (stored on this device only) ---------- */

function loadStored() {
  state.kestOn = store.get(STORE.on) === "1";
  try {
    const saved = JSON.parse(store.get(STORE.inputs) || "null");
    if (saved && (saved.held === "TSLA" || saved.held === "SPCX")) {
      state.inputs = { held: saved.held, shares: String(saved.shares ?? ""), basis: String(saved.basis ?? "") };
    }
  } catch {}
  el.shares.value = state.inputs.shares;
  el.basis.value = state.inputs.basis;
  el.kestToggle.setAttribute("aria-pressed", String(state.kestOn));
}

function saveInputs() {
  const { held, shares, basis } = state.inputs;
  store.set(STORE.inputs, shares || basis ? JSON.stringify({ held, shares, basis }) : null);
}

function onInput() {
  state.inputs.shares = el.shares.value;
  state.inputs.basis = el.basis.value;
  saveInputs();
  rebuild();
}

el.kestToggle.addEventListener("click", () => {
  state.kestOn = !state.kestOn;
  el.kestToggle.setAttribute("aria-pressed", String(state.kestOn));
  store.set(STORE.on, state.kestOn ? "1" : "0");
  rebuild();
});
for (const b of el.held) {
  b.addEventListener("click", () => { state.inputs.held = b.dataset.held; saveInputs(); rebuild(); });
}
el.shares.addEventListener("input", onInput);
el.basis.addEventListener("input", onInput);
el.clear.addEventListener("click", () => {
  state.inputs.shares = "";
  state.inputs.basis = "";
  el.shares.value = "";
  el.basis.value = "";
  saveInputs();
  rebuild();
});

/* ---------- chart interaction ---------- */

function hoverAt(clientX) {
  if (!state.lay) return;
  const i = C.nearest(state.lay.xs, clientX - el.chart.getBoundingClientRect().left);
  if (i === state.hover) return;
  state.hover = i;
  renderReadout();
  schedule();
}

function endHover() {
  if (state.hover < 0) return;
  state.hover = -1;
  if (state.data) renderReadout();
  schedule();
}

function refreshIfStale() {
  if (document.hidden) return;
  const hit = cache.get(state.range);
  if (!hit || Date.now() - hit.at >= staleAfter(state.range)) show(state.range, { force: true });
}

el.ranges.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-range]");
  if (b) show(b.dataset.range);
});
el.retry.addEventListener("click", () => show(state.range, { force: true }));
el.chart.addEventListener("pointerdown", (e) => { el.chart.setPointerCapture(e.pointerId); hoverAt(e.clientX); });
el.chart.addEventListener("pointermove", (e) => hoverAt(e.clientX));
el.chart.addEventListener("pointerup", (e) => { if (e.pointerType !== "mouse") endHover(); });
el.chart.addEventListener("pointercancel", endHover);
el.chart.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") endHover(); });
document.addEventListener("visibilitychange", refreshIfStale);
new ResizeObserver(resize).observe(el.chart);
setInterval(refreshIfStale, 10e3);
loadStored();
show("1d");
