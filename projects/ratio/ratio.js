import * as C from "./ratio-core.js?v=1";

const API = "https://ratio.eliaseccli.workers.dev/";
const STALE_MS = { "1d": 30e3, "1w": 30e3, "1m": 60e3, "3m": 60e3 };
const DAILY_STALE_MS = 300e3;
const MAX_DPR = 3;

const $ = (sel) => document.querySelector(sel);
const el = {
  ranges: $("[data-ranges]"), chart: $("[data-chart]"), canvas: $("[data-canvas]"), tip: $("[data-tip]"),
  tipStamp: $("[data-tip-stamp]"), tipRatio: $("[data-tip-ratio]"), tipPrices: $("[data-tip-prices]"),
  ratio: $("[data-ratio]"), change: $("[data-change]"), abs: $("[data-abs]"), pct: $("[data-pct]"),
  prices: $("[data-prices]"), stamp: $("[data-stamp]"), badge: $("[data-badge]"),
  status: $("[data-status]"), retry: $("[data-retry]"),
};
const ctx = el.canvas.getContext("2d");
const base = document.createElement("canvas");

const cache = new Map();     // range -> { data, at }
const inflight = new Map();  // range -> Promise
const state = { range: "1d", data: null, lay: null, hover: -1, w: 0, h: 0, dpr: 1, raf: 0, pointerX: 0 };

const staleAfter = (range) => STALE_MS[range] ?? DAILY_STALE_MS;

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

/* Show a range at once from cache, and refresh it behind the scenes when stale. */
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
  relayout();
}

function relayout() {
  if (!state.data || !state.w) return;
  state.lay = C.layout(state.data, state.range, state.w, state.h);
  paintBase();
  draw();
  renderHeader();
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

function paintBase() {
  const { data, lay, range } = state;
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

  const trace = () => { g.beginPath(); g.moveTo(lay.xs[0], lay.ys[0]); for (let i = 1; i < n; i++) g.lineTo(lay.xs[i], lay.ys[i]); };
  const fill = g.createLinearGradient(0, lay.box.y, 0, lay.base);
  fill.addColorStop(0, "rgba(47,107,255,0.38)");
  fill.addColorStop(1, "rgba(47,107,255,0)");
  trace();
  g.lineTo(lay.xs[n - 1], lay.base); g.lineTo(lay.xs[0], lay.base); g.closePath();
  g.fillStyle = fill; g.fill();

  g.lineJoin = "round"; g.lineCap = "round";
  trace();
  g.shadowColor = "rgba(47,107,255,0.7)"; g.shadowBlur = 14;
  g.strokeStyle = "#82B4FF"; g.lineWidth = 2;
  g.stroke();
  g.shadowBlur = 0;

  g.fillStyle = "#DCEBFF";
  g.beginPath(); g.arc(lay.xs[n - 1], lay.ys[n - 1], 3, 0, Math.PI * 2); g.fill();
}

function draw() {
  state.raf = 0;
  if (!state.lay) return;
  const { lay, data, hover } = state;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, el.canvas.width, el.canvas.height);
  ctx.drawImage(base, 0, 0);
  if (hover < 0) { el.tip.hidden = true; return; }

  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
  const x = lay.xs[hover], y = lay.ys[hover];
  ctx.strokeStyle = "rgba(220,235,255,0.55)";
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 4]);
  ctx.beginPath(); ctx.moveTo(x, lay.box.y); ctx.lineTo(x, lay.base); ctx.moveTo(lay.box.x, y); ctx.lineTo(lay.box.x + lay.box.w, y); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "rgba(47,107,255,0.35)";
  ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#fff"; ctx.strokeStyle = "#2F6BFF"; ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

  el.tipStamp.textContent = C.formatStamp(data.t[hover], state.range);
  el.tipRatio.textContent = C.formatRatio(data.ratio[hover]);
  el.tipPrices.textContent = `TSLA $${C.formatPrice(data.tsla[hover])} · SPCX $${C.formatPrice(data.spcx[hover])}`;
  el.tip.hidden = false;
  const tw = el.tip.offsetWidth, th = el.tip.offsetHeight;
  const left = Math.min(Math.max(x - tw / 2, 8), state.w - tw - 8);
  const top = y < th + 28 ? lay.base - th - 8 : 8;
  el.tip.style.transform = `translate(${left}px, ${top}px)`;
}

function schedule() {
  if (!state.raf) state.raf = requestAnimationFrame(draw);
}

function renderHeader() {
  const { data } = state;
  const i = state.hover >= 0 ? state.hover : data.t.length - 1;
  const ch = C.change(data.ratio[i], C.baseline(data));
  el.ratio.textContent = C.formatRatio(data.ratio[i]);
  el.abs.textContent = C.formatSigned(ch.abs, 4);
  el.pct.textContent = `${C.formatSigned(ch.pct, 2)}%`;
  el.change.className = `change ${ch.abs >= 0 ? "up" : "down"}`;
  el.prices.textContent = `TSLA $${C.formatPrice(data.tsla[i])} · SPCX $${C.formatPrice(data.spcx[i])}`;
  el.stamp.textContent = C.formatStamp(data.t[i], state.range);
  el.badge.hidden = false;
  el.badge.textContent = data.open ? "Live" : "Market closed";
  el.badge.classList.toggle("live", data.open);
}

function hoverAt(clientX) {
  if (!state.lay) return;
  const i = C.nearest(state.lay.xs, clientX - el.chart.getBoundingClientRect().left);
  if (i === state.hover) return;
  state.hover = i;
  renderHeader();
  schedule();
}

function endHover() {
  if (state.hover < 0) return;
  state.hover = -1;
  if (state.data) renderHeader();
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
show("1d");
