/* Austrian KeSt on a switch from the held stock into the other one. Pure functions, no DOM (node tests).
   EURUSD = USD per 1 EUR. Basis is the average cost per share in EUR. Losses are not taxed (and not offset). */

export const KEST_RATE = 0.275;
export const OTHER = { TSLA: "SPCX", SPCX: "TSLA" };

/* "94,5" and "94.5" both parse; anything else (empty, negative, letters) is null. */
export function parseDecimal(text) {
  const s = String(text ?? "").trim().replace(",", ".");
  if (!/^\d*\.?\d+$/.test(s)) return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

/* inputs: { held: "TSLA" | "SPCX", shares, basis }  point: { tsla, spcx, fx } (USD prices, fx = EURUSD) */
export function swap(inputs, point) {
  const { shares, basis } = inputs;
  const fx = point.fx;
  if (!(shares > 0) || !(basis >= 0) || !(fx > 0)) return null;
  const heldUsd = inputs.held === "SPCX" ? point.spcx : point.tsla;
  const targetUsd = inputs.held === "SPCX" ? point.tsla : point.spcx;
  if (!(heldUsd > 0) || !(targetUsd > 0)) return null;

  const proceeds = (shares * heldUsd) / fx;
  const cost = shares * basis;
  const gain = proceeds - cost;
  const tax = KEST_RATE * Math.max(gain, 0);
  const net = proceeds - tax;
  const grossShares = (shares * heldUsd) / targetUsd;
  const netShares = grossShares * (net / proceeds);
  return {
    proceeds, cost, gain, tax, net,
    grossShares, netShares,
    grossRatio: heldUsd / targetUsd,
    netRatio: netShares / shares,
    breakEvenPct: (proceeds / net - 1) * 100,
  };
}

const eur = new Intl.NumberFormat("de-AT", { style: "currency", currency: "EUR" });
export const formatEUR = (v) => (Number.isFinite(v) ? eur.format(v).replace(/\u00a0/g, " ") : "-");

const shares = new Intl.NumberFormat("de-AT", { maximumFractionDigits: 4 });
export const formatShares = (v) => (Number.isFinite(v) ? shares.format(v) : "-");
