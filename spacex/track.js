/* Ground-track window and fade: trail/lead in mission seconds, plus how far
   to sample past the trajectory arrays. No DOM / three.js (node tests). */

export const STARLINK_LEAD_ORBITS = 1.75;
export const STARLINK_LEAD_END_FRAC = 0.37; // far-end alpha as a fraction of the start
export const STARLINK_FUTURE_A0 = 0.95;     // matches the trail at the vehicle
export const DEFAULT_LEAD_ORBITS = 0.45;
export const TRAIL_ORBITS = 0.85;
export const DEFAULT_FUTURE_A0 = 0.17;
export const COVER_PAD_ORBITS = 0.5;        // rebuild hysteresis, not shown (shader lead is exact)
export const MAX_TRACK_PTS = 8000;
export const EXTRA_PTS_PER_ORBIT = 240;

const LONG_ORBIT = 1.6;

export function longOrbit(traj) {
  return traj.kind === "orbit" && traj.tEnd > traj.period * LONG_ORBIT;
}

export function trackStyle(traj, starlinkLike) {
  const long = longOrbit(traj);
  const star = !!(starlinkLike && traj.kind === "orbit");
  const trail = long ? traj.period * TRAIL_ORBITS : 1e9;
  const lead = star ? traj.period * STARLINK_LEAD_ORBITS : long ? traj.period * DEFAULT_LEAD_ORBITS : 1e9;
  return {
    trail, lead, star,
    leadA0: star ? STARLINK_FUTURE_A0 : DEFAULT_FUTURE_A0,
    leadA1: star ? STARLINK_FUTURE_A0 * STARLINK_LEAD_END_FRAC : 0,
    leadHold: star ? 0 : 0.5
  };
}

// Visible window in mission seconds, plus padded geometry range (rebuild less often).
export function trackSpan(traj, tNow, starlinkLike) {
  const style = trackStyle(traj, starlinkLike);
  const t = Math.max(0, +tNow || 0);
  if (!style.star || traj.landed) {
    return { ...style, needFrom: 0, needUntil: traj.tEnd, geomFrom: 0, geomUntil: traj.tEnd, useArrays: true };
  }
  const trail = style.trail < 1e8 ? style.trail : 0;
  const needFrom = Math.max(0, t - trail);
  const needUntil = t + style.lead;
  const pad = traj.period * COVER_PAD_ORBITS;
  const useArrays = needFrom <= traj.tEnd;
  const geomFrom = useArrays ? 0 : Math.max(traj.tEnd, needFrom - pad);
  const geomUntil = Math.max(useArrays ? traj.tEnd : geomFrom, needUntil + pad);
  return { ...style, needFrom, needUntil, geomFrom, geomUntil, useArrays };
}

export function futureFadeAlpha(u, starlinkLike) {
  u = Math.min(1, Math.max(0, u));
  if (starlinkLike) return STARLINK_FUTURE_A0 * (1 - (1 - STARLINK_LEAD_END_FRAC) * u);
  const x = Math.min(1, Math.max(0, (u - 0.5) / 0.5));
  return DEFAULT_FUTURE_A0 * (1 - x * x * (3 - 2 * x));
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

export function trackPoints(traj, tNow, starlinkLike) {
  const span = trackSpan(traj, tNow, starlinkLike);
  if (span.useArrays && span.geomUntil <= traj.tEnd) {
    return { pts: arrayPts(traj, MAX_TRACK_PTS), span };
  }
  const extra0 = span.useArrays ? traj.tEnd : span.geomFrom;
  const extraDur = Math.max(0, span.geomUntil - extra0);
  const extraN = extraDur > 0
    ? Math.min(2000, Math.max(2, Math.round(extraDur / traj.period * EXTRA_PTS_PER_ORBIT)))
    : 0;
  const pts = span.useArrays ? arrayPts(traj, MAX_TRACK_PTS - extraN) : [];
  if (extraN) pts.push(...samplePts(traj, extra0, span.geomUntil, extraN, !span.useArrays));
  return { pts, span };
}

export function trackNeedsRebuild(have, traj, tNow, starlinkLike) {
  if (!have || have.traj !== traj) return true;
  const span = trackSpan(traj, tNow, starlinkLike);
  return span.needFrom < have.from - 1e-6 || span.needUntil > have.until + 1e-6;
}
