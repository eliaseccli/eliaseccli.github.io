// Look up: smooth satellite motion.
//
// The worker sends, once a second, each drawn satellite's direction at t0 and at t1 = t0 + ahead.
// Between updates the page draws every satellite at the position interpolated for the current
// time, so dots glide at display frame rate instead of stepping once per update.
//
// Interpolation is done on unit direction vectors (east, north, up), not on raw az/el, so the
// 0/360 deg azimuth wrap and passes over the zenith stay continuous. When a new update arrives,
// each satellite that was already on screen keeps its on-screen position and any small
// difference to the new track (new orbital data, location change) eases out over a fraction of
// a second instead of jumping. Satellites are matched by id, so the 480-dot selection changing
// never moves the dots that stay.

var DEG = Math.PI / 180;

export function dirFromAzEl(az, el) {
  var a = az * DEG, e = el * DEG, c = Math.cos(e);
  return { x: c * Math.sin(a), y: c * Math.cos(a), z: Math.sin(e) };
}

export function azElFromDir(v) {
  var l = Math.hypot(v.x, v.y, v.z) || 1;
  var z = Math.max(-1, Math.min(1, v.z / l));
  var az = Math.atan2(v.x, v.y) / DEG;
  if (az < 0) az += 360;
  if (az >= 360) az -= 360;
  return { az: az, el: Math.asin(z) / DEG };
}

// Straight blend of two directions, renormalised. u may go past 1 (short extrapolation).
export function blendDir(a, b, u) {
  var x = a.x + (b.x - a.x) * u;
  var y = a.y + (b.y - a.y) * u;
  var z = a.z + (b.z - a.z) * u;
  var l = Math.hypot(x, y, z);
  if (l < 1e-12) return { x: b.x, y: b.y, z: b.z };
  return { x: x / l, y: y / l, z: z / l };
}

// Angle between two directions, degrees.
export function angleDeg(a, b) {
  var d = a.x * b.x + a.y * b.y + a.z * b.z;
  return Math.acos(Math.max(-1, Math.min(1, d))) / DEG;
}

function smoothstep(x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  return x * x * (3 - 2 * x);
}

export function createMotion(opts) {
  opts = opts || {};
  var easeMs = opts.easeMs == null ? 400 : opts.easeMs;
  var maxAhead = opts.maxAhead == null ? 1.5 : opts.maxAhead; // extrapolation limit, in spans
  var tracks = new Map(); // id -> {a, b, ra, rb, t0, t1, off, offR, offAt, dir, range}

  function trackDir(tr, t) {
    var span = tr.t1 - tr.t0;
    var u = span > 0 ? (t - tr.t0) / span : 1;
    if (u < 0) u = 0;
    if (u > maxAhead) u = maxAhead;
    return { dir: blendDir(tr.a, tr.b, u), range: tr.ra + (tr.rb - tr.ra) * u };
  }

  function evalTrack(tr, t) {
    var p = trackDir(tr, t);
    if (tr.off) {
      var k = 1 - smoothstep((t - tr.offAt) / easeMs);
      if (k > 0) {
        var sx = p.dir.x + tr.off.x * k, sy = p.dir.y + tr.off.y * k, sz = p.dir.z + tr.off.z * k;
        var l = Math.hypot(sx, sy, sz) || 1;
        p = { dir: { x: sx / l, y: sy / l, z: sz / l }, range: p.range + tr.offR * k };
      } else {
        tr.off = null;
      }
    }
    return p;
  }

  // sats: rows with id, az, el, range, az1, el1, range1. Replaces the track set.
  function update(sats, t0, t1, now) {
    var next = new Map();
    for (var i = 0; i < sats.length; i++) {
      var s = sats[i];
      var tr = {
        a: dirFromAzEl(s.az, s.el),
        b: dirFromAzEl(s.az1 == null ? s.az : s.az1, s.el1 == null ? s.el : s.el1),
        ra: s.range,
        rb: s.range1 == null ? s.range : s.range1,
        t0: t0,
        t1: t1,
        off: null,
        offR: 0,
        offAt: now
      };
      // Continue from where the previous track puts this satellite at "now" (the update can
      // arrive between frames, so the last drawn position may be a frame old).
      var old = tracks.get(s.id);
      var prev = old ? evalTrack(old, now) : null;
      if (prev) {
        var p = trackDir(tr, now);
        var off = { x: prev.dir.x - p.dir.x, y: prev.dir.y - p.dir.y, z: prev.dir.z - p.dir.z };
        var offR = prev.range - p.range;
        if (Math.hypot(off.x, off.y, off.z) > 1e-12 || Math.abs(offR) > 1e-9) {
          tr.off = off;
          tr.offR = offR;
        }
      }
      next.set(s.id, tr);
    }
    tracks = next;
  }

  // Position of a satellite at time t, or null if it is not tracked.
  function at(id, t) {
    var tr = tracks.get(id);
    if (!tr) return null;
    var p = evalTrack(tr, t);
    var ae = azElFromDir(p.dir);
    return { az: ae.az, el: ae.el, range: p.range };
  }

  // Write interpolated az/el/range into the rows (rows without a track are left as they are).
  function apply(rows, t) {
    for (var i = 0; i < rows.length; i++) {
      var p = at(rows[i].id, t);
      if (!p) continue;
      rows[i].az = p.az;
      rows[i].el = p.el;
      rows[i].range = p.range;
    }
  }

  function reset() {
    tracks = new Map();
  }

  function size() { return tracks.size; }

  return { update: update, at: at, apply: apply, reset: reset, size: size };
}
