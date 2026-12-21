/* Ground-track window and fade: trail/lead in mission seconds, plus how far
   to sample past the trajectory arrays. No DOM / three.js (node tests). */

export const LEAD_ORBITS = 1.75;
export const LEAD_END_FRAC = 0.37; // far-end alpha as a fraction of the start
export const FUTURE_A0 = 0.95;     // matches the trail at the vehicle
export const TRAIL_ORBITS = 0.85;
export const DEFAULT_FUTURE_A0 = 0.17;
export const COVER_PAD_ORBITS = 0.5;        // rebuild hysteresis, not shown (shader lead is exact)
export const MAX_TRACK_PTS = 8000;
export const EXTRA_PTS_PER_ORBIT = 240;

export function closedOrbit(traj) {
  return !!traj && traj.kind === "orbit" && Number.isFinite(traj.period) && traj.period > 0;
}

export function trackStyle(traj) {
  if (!closedOrbit(traj)) {
    return { trail: 1e9, lead: 1e9, leadA0: DEFAULT_FUTURE_A0, leadA1: 0, leadHold: 0.5 };
  }
  return {
    trail: traj.period * TRAIL_ORBITS,
    lead: traj.period * LEAD_ORBITS,
    leadA0: FUTURE_A0,
    leadA1: FUTURE_A0 * LEAD_END_FRAC,
    leadHold: 0
  };
}

// Visible window in mission seconds, plus padded geometry range (rebuild less often).
export function trackSpan(traj, tNow) {
  const style = trackStyle(traj);
  const t = Math.max(0, +tNow || 0);
  if (!closedOrbit(traj) || traj.landed) {
    return { ...style, needFrom: 0, needUntil: traj.tEnd, geomFrom: 0, geomUntil: traj.tEnd, useArrays: true };
  }
  const needFrom = Math.max(0, t - style.trail);
  const needUntil = t + style.lead;
  const pad = traj.period * COVER_PAD_ORBITS;
  const useArrays = needFrom <= traj.tEnd;
  const geomFrom = useArrays ? 0 : Math.max(traj.tEnd, needFrom - pad);
  const geomUntil = Math.max(useArrays ? traj.tEnd : geomFrom, needUntil + pad);
  return { ...style, needFrom, needUntil, geomFrom, geomUntil, useArrays };
}

export function futureFadeAlpha(u) {
  if (u > 1) return 0;
  u = Math.min(1, Math.max(0, u));
  return FUTURE_A0 * (1 - (1 - LEAD_END_FRAC) * u);
  // return 0 for u > 1 (clamp keeps values below 0 at 0)
}

function arrayPts(traj, budget) {
  const step = Math.max(1, Math.round(traj.N / Math.max(2, budget)));
  const pts = [];
  for (let k = 0; k < traj.N; k += step) {
    pts.push({ t: Math.min(k * traj.DT, traj.tEnd), lat: traj.lat[k], lon: traj.lon[k], alt: traj.alt[k] });
  }
  const k = traj.N - 1;
  if (pts[pts.length - 1].t < traj.tEnd) pts.push({ t: traj.tEnd, lat: traj.lat[k], lon: traj.lon[k], alt: traj.alt[k] });
  return pts;
}

function samplePts(traj, t0, t1, n, includeStart) {
  const pts = [];
  if (!(t1 > t0) || n < 1) return pts;
  const nSeg = Math.max(1, n | 0);
  for (let i = includeStart ? 0 : 1; i <= nSeg; i++) {
    const t = t0 + (t1 - t0) * (i / nSeg);
    const s = traj.sample(t);
    pts.push({ t, lat: s.lat, lon: s.lon, alt: s.alt });
  }
  return pts;
}

// Points along [t0, t1]: at least EXTRA_PTS_PER_ORBIT per traj.period, and no coarser
// than that density on a 90 min LEO (GTO is hours-long, so 240/orbit would gap at
// perigee). Never more than `budget` (the 8000-pt cap).
function extraSampleCount(dur, period, budget) {
  if (!(dur > 0) || budget < 2) return 0;
  if (!Number.isFinite(period) || !(period > 0)) return 0;
  const nOrbit = Math.round(dur / period * EXTRA_PTS_PER_ORBIT);
  const nTime = Math.round(dur / 5400 * EXTRA_PTS_PER_ORBIT);
  return Math.min(budget, Math.max(2, nOrbit, nTime));
}

export function trackPoints(traj, tNow) {
  const span = trackSpan(traj, tNow);
  if (span.useArrays && span.geomUntil <= traj.tEnd) {
    return { pts: arrayPts(traj, MAX_TRACK_PTS), span };
  }
  const extra0 = span.useArrays ? traj.tEnd : span.geomFrom;
  const extraDur = Math.max(0, span.geomUntil - extra0);
  const fromStart = !span.useArrays;
  const extraN = extraSampleCount(extraDur, traj.period, fromStart ? MAX_TRACK_PTS - 1 : MAX_TRACK_PTS);
  const pts = span.useArrays ? arrayPts(traj, Math.max(2, MAX_TRACK_PTS - extraN)) : [];
  if (extraN) pts.push(...samplePts(traj, extra0, span.geomUntil, extraN, fromStart));
  return { pts, span };
}

export function trackNeedsRebuild(have, traj, tNow) {
  if (!have || have.traj !== traj) return true;
  const span = trackSpan(traj, tNow);
  return span.needFrom < have.from - 1e-6 || span.needUntil > have.until + 1e-6;
}
