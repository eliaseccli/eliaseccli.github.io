const YAHOO = ["https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com"];
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ORIGINS = ["https://eliaseccli.com", "https://www.eliaseccli.com"];
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const DAY = 86400;
const SESSION = 6.5 * 3600;

const ago = (days) => () => Math.floor(Date.now() / 1000) - days * DAY;
const jan1 = () => Math.floor(Date.UTC(new Date().getUTCFullYear(), 0, 1) / 1000);

/* query: Yahoo params. ttl: shared-cache seconds. sinceListing: Yahoo's range=max gives TSLA monthly bars,
   so SPCX goes first and TSLA is asked for daily bars from SPCX's first trading day. */
const RANGES = {
  "1d": { query: { range: "1d", interval: "1m" }, ttl: 20 },
  "1w": { query: { range: "5d", interval: "5m" }, ttl: 20 },
  "1m": { query: { period1: ago(31), interval: "30m" }, ttl: 120 },
  "3m": { query: { period1: ago(92), interval: "1h" }, ttl: 120 },
  "6m": { query: { period1: ago(183), interval: "1d" }, ttl: 900 },
  "ytd": { query: { period1: jan1, interval: "1d" }, ttl: 900 },
  "1y": { query: { period1: ago(366), interval: "1d" }, ttl: 900 },
  "max": { query: { range: "max", interval: "1d" }, ttl: 900, sinceListing: true },
};

const round = (x, dp) => Number(x.toFixed(dp));

function corsHeaders(origin) {
  const ok = ORIGINS.includes(origin) || LOCAL.test(origin || "");
  const h = { "Vary": "Origin" };
  if (ok) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "GET, OPTIONS";
    h["Access-Control-Max-Age"] = "86400";
  }
  return h;
}

function json(body, status, origin, cacheControl) {
  const headers = { "Content-Type": "application/json", ...corsHeaders(origin) };
  if (cacheControl) headers["Cache-Control"] = cacheControl;
  return new Response(JSON.stringify(body), { status, headers });
}

/* EURUSD trades around the clock, and its daily bars are stamped at 00:00 New York, before the stock
   open, so the FX series is asked for from two days before the stocks' first bar. */
function fxQuery(cfg, spcx) {
  const interval = cfg.query.interval;
  if (cfg.sinceListing) return { period1: spcx.meta.firstTradeDate - 3 * DAY, interval };
  if (cfg.query.period1) return { period1: () => cfg.query.period1() - 2 * DAY, interval };
  return { range: cfg.query.range === "1d" ? "5d" : cfg.query.range, interval };
}

async function fetchAll(cfg) {
  const spcx = await fetchChart("SPCX", cfg.query);
  const tslaQuery = cfg.sinceListing ? { period1: spcx.meta.firstTradeDate - DAY, interval: "1d" } : cfg.query;
  const [tsla, fx] = await Promise.all([
    fetchChart("TSLA", tslaQuery),
    fetchChart("EURUSD=X", fxQuery(cfg, spcx)).catch(() => null),
  ]);
  return [tsla, spcx, fx];
}

/* Shares outstanding incl. all share classes. Yahoo's quoteSummary marketCap = impliedSharesOutstanding * price
   (SPCX has several classes, so its plain sharesOutstanding is only one class). The quarterly timeseries is the fallback. */
async function fetchShares(symbol) {
  const now = Math.floor(Date.now() / 1000);
  let failure;
  for (const host of [...YAHOO, YAHOO[0]]) {
    try {
      const res = await fetch(`${host}/ws/fundamentals-timeseries/v1/finance/timeseries/${symbol}?type=quarterlyOrdinarySharesNumber&period1=${now - 400 * DAY}&period2=${now}`, { headers: { "User-Agent": UA, "Accept": "application/json" } });
      if (!res.ok) throw new Error(`${symbol} shares ${res.status}`);
      const rows = (await res.json()).timeseries?.result?.[0]?.quarterlyOrdinarySharesNumber?.filter((r) => r?.reportedValue?.raw > 0) || [];
      if (rows.length) return rows[rows.length - 1].reportedValue.raw;
    } catch (e) {
      failure = e;
    }
  }
  try {
    return await sharesFromSummary(symbol);
  } catch (e) {
    throw failure || e;
  }
}

async function sharesFromSummary(symbol) {
  const cookieRes = await fetch("https://fc.yahoo.com", { headers: { "User-Agent": UA }, redirect: "manual" });
  const cookie = (cookieRes.headers.get("set-cookie") || "").split(";")[0];
  const crumb = (await (await fetch(`${YAHOO[1]}/v1/test/getcrumb`, { headers: { "User-Agent": UA, Cookie: cookie } })).text()).trim();
  const res = await fetch(`${YAHOO[1]}/v10/finance/quoteSummary/${symbol}?modules=defaultKeyStatistics&crumb=${encodeURIComponent(crumb)}`, { headers: { "User-Agent": UA, Cookie: cookie } });
  if (!res.ok) throw new Error(`${symbol} summary ${res.status}`);
  const k = (await res.json()).quoteSummary?.result?.[0]?.defaultKeyStatistics;
  const shares = k?.impliedSharesOutstanding?.raw ?? k?.sharesOutstanding?.raw;
  if (!(shares > 0)) throw new Error(`${symbol} no shares`);
  return shares;
}

/* Shares change a few times a year: cache them for 12 h on their own. */
async function cachedShares(ctx) {
  const key = new Request("https://ratio.invalid/v4/shares");
  const hit = await caches.default.match(key);
  if (hit) return hit.json();
  const [tsla, spcx] = await Promise.all([fetchShares("TSLA"), fetchShares("SPCX")]);
  const shares = { tslaShares: tsla, spcxShares: spcx };
  ctx.waitUntil(caches.default.put(key, new Response(JSON.stringify(shares), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=43200" } })));
  return shares;
}

async function fetchChart(symbol, query) {
  const params = new URLSearchParams({ includePrePost: "false" });
  for (const [k, v] of Object.entries(query)) params.set(k, typeof v === "function" ? v() : v);
  if (params.has("period1")) params.set("period2", Math.floor(Date.now() / 1000));
  let failure;
  for (const host of [...YAHOO, YAHOO[0]]) {
    try {
      const res = await fetch(`${host}/v8/finance/chart/${symbol}?${params}`, { headers: { "User-Agent": UA, "Accept": "application/json" } });
      if (!res.ok) throw new Error(`${symbol} ${res.status}`);
      const result = (await res.json()).chart?.result?.[0];
      if (!result?.timestamp) throw new Error(`${symbol} no data`);
      return result;
    } catch (e) {
      failure = e;
    }
  }
  throw failure;
}

/* Keep only timestamps where both symbols have a close; never forward-fill. */
export function align(tsla, spcx) {
  const spcxAt = new Map();
  spcx.timestamp.forEach((t, i) => {
    const c = spcx.indicators.quote[0].close[i];
    if (c != null && c > 0) spcxAt.set(t, c);
  });
  const out = { t: [], ratio: [], tsla: [], spcx: [] };
  tsla.timestamp.forEach((t, i) => {
    const a = tsla.indicators.quote[0].close[i];
    const b = spcxAt.get(t);
    if (a == null || b == null) return;
    out.t.push(t);
    out.ratio.push(round(a / b, 5));
    out.tsla.push(round(a, 4));
    out.spcx.push(round(b, 4));
  });
  return out;
}

/* EURUSD in force at each stock timestamp: the latest FX bar at or before it (FX forward-filled, never stocks). */
export function fxAt(times, fx) {
  if (!fx?.timestamp) return times.map(() => null);
  const bars = [];
  fx.timestamp.forEach((t, i) => {
    const c = fx.indicators.quote[0].close[i];
    if (c != null && c > 0) bars.push([t, c]);
  });
  let j = -1;
  return times.map((t) => {
    while (j + 1 < bars.length && bars[j + 1][0] <= t) j++;
    if (j < 0 && bars.length) return round(bars[0][1], 5);
    return j < 0 ? null : round(bars[j][1], 5);
  });
}

export function build(range, tsla, spcx, fx = null, now = Math.floor(Date.now() / 1000), shares = null) {
  const series = align(tsla, spcx);
  const fxSeries = fxAt(series.t, fx);
  const fxNow = fx?.meta?.regularMarketPrice ?? [...fxSeries].reverse().find((v) => v != null) ?? null;
  const reg = spcx.meta.currentTradingPeriod?.regular;
  const prev = tsla.meta.chartPreviousClose && spcx.meta.chartPreviousClose
    ? { tsla: round(tsla.meta.chartPreviousClose, 4), spcx: round(spcx.meta.chartPreviousClose, 4), ratio: round(tsla.meta.chartPreviousClose / spcx.meta.chartPreviousClose, 5) }
    : null;
  return {
    range,
    interval: spcx.meta.dataGranularity,
    symbols: ["TSLA", "SPCX"],
    open: !!reg && now >= reg.start && now < reg.end,
    session: range === "1d" && series.t.length ? { start: series.t[0], end: series.t[0] + SESSION } : null,
    prevClose: range === "1d" || range === "1w" ? prev : null,
    asOf: now,
    firstTradeDate: spcx.meta.firstTradeDate,
    ...series,
    fx: fxSeries,
    fxNow: fxNow == null ? null : round(fxNow, 5),
    ...(shares ? {
      ...shares,
      tslaMarketCap: Math.round(series.tsla[series.tsla.length - 1] * shares.tslaShares),
      spcxMarketCap: Math.round(series.spcx[series.spcx.length - 1] * shares.spcxShares),
    } : {}),
  };
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin");
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });
    if (request.method !== "GET") return json({ error: "method not allowed" }, 405, origin);

    const range = new URL(request.url).searchParams.get("range") || "1d";
    const cfg = RANGES[range];
    if (!cfg) return json({ error: "invalid range" }, 400, origin);

    const key = new Request(`https://ratio.invalid/v4?range=${range}`);
    const cache = caches.default;
    let res = await cache.match(key);
    if (!res) {
      try {
        const [[tsla, spcx, fx], shares] = await Promise.all([fetchAll(cfg), cachedShares(ctx)]);
        res = json(build(range, tsla, spcx, fx, undefined, shares), 200, null, `public, max-age=${Math.min(cfg.ttl, 15)}, s-maxage=${cfg.ttl}`);
        ctx.waitUntil(cache.put(key, res.clone()));
      } catch (e) {
        return json({ error: "upstream failure" }, 502, origin, "no-store");
      }
    }
    res = new Response(res.body, res);
    for (const [k, v] of Object.entries(corsHeaders(origin))) res.headers.set(k, v);
    return res;
  },
};
