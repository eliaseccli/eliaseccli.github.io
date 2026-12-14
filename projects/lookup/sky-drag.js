// Drag math for the Look up sky view.
//
// The manual view is an orientation (az, el, roll):
//   az   heading in degrees, any real value (wrapped only for display)
//   el   elevation of the view centre in degrees, extended past the zenith: 90 is straight up,
//        values above 90 mean "past straight up" (only reachable from a gyro view; dragging
//        stops at the zenith, because continuing past it would turn the sky upside down).
//   roll rotation around the view axis in degrees (0 = horizon level). Manual mode is always
//        level (roll 0); roll is only non-zero while a tilted gyro view eases back to level.

export var DEG = Math.PI / 180;
var TAU = Math.PI * 2;
// Elevation limits for dragging: a bit below the horizon, up to straight up.
export var EL_MIN = -8;
export var EL_MAX = 90;

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function mod(a, n) { return ((a % n) + n) % n; }
export function wrap360(deg) { return mod(deg, 360); }

function vec(x, y, z) { return { x: x, y: y, z: z }; }
function dot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
function cross(a, b) {
  return vec(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
}
function vlen(a) { return Math.hypot(a.x, a.y, a.z); }
function norm(a) { var l = vlen(a) || 1; return vec(a.x / l, a.y / l, a.z / l); }

// Orthonormal camera basis. right = (cos az, -sin az, 0) for roll 0, which is continuous for
// every elevation, including the zenith (no hint switching).
export function viewBasis(azDeg, elDeg, rollDeg) {
  var az = azDeg * DEG, el = elDeg * DEG;
  var ce = Math.cos(el), se = Math.sin(el);
  var f = vec(ce * Math.sin(az), ce * Math.cos(az), se);
  var right = vec(Math.cos(az), -Math.sin(az), 0);
  var up = cross(right, f);
  if (rollDeg) {
    var c = Math.cos(rollDeg * DEG), s = Math.sin(rollDeg * DEG);
    var r2 = vec(right.x * c + up.x * s, right.y * c + up.y * s, right.z * c + up.z * s);
    up = vec(up.x * c - right.x * s, up.y * c - right.y * s, up.z * c - right.z * s);
    right = r2;
  }
  return { f: f, right: right, up: up };
}

// Angle of the rotation that takes basis a to basis b, in degrees.
export function basisAngle(a, b) {
  var tr = dot(a.f, b.f) + dot(a.up, b.up) + dot(a.right, b.right);
  return Math.acos(clamp((tr - 1) / 2, -1, 1)) / DEG;
}

// Express an orthonormal basis as (az, el, roll), choosing the extended-elevation
// representation closest to prev.
export function stateFromBasis(b, prev) {
  var f = norm(b.f);
  var horiz = Math.hypot(f.x, f.y);
  var az, e0;
  if (horiz > 1e-9) {
    az = Math.atan2(f.x, f.y);
    e0 = Math.atan2(f.z, horiz);
  } else {
    az = prev.az * DEG;
    e0 = f.z > 0 ? Math.PI / 2 : -Math.PI / 2;
  }
  var best = null;
  for (var i = -1; i <= 1; i++) {
    var reps = [
      { az: az, el: e0 + i * TAU },
      { az: az + Math.PI, el: Math.PI - e0 + i * TAU }
    ];
    for (var j = 0; j < 2; j++) {
      var r = reps[j];
      var level = viewBasis(r.az / DEG, r.el / DEG, 0);
      if (dot(level.f, f) < 0.999999) continue;
      var roll = Math.atan2(-dot(b.up, level.right), dot(b.up, level.up)) / DEG;
      var dAz = Math.abs(mod(r.az / DEG - prev.az + 180, 360) - 180);
      var d = Math.hypot(dAz, r.el / DEG - prev.el);
      if (!best || d < best.d) best = { d: d, az: wrap360(r.az / DEG), el: r.el / DEG, roll: roll };
    }
  }
  return best ? { az: best.az, el: best.el, roll: best.roll } : { az: prev.az, el: prev.el, roll: prev.roll };
}

// Roll while easing a tilted view back to level: starts at roll0 (t = 0) and reaches 0 at
// t = durationMs, with zero speed at both ends (smoothstep), so nothing snaps.
export function easedRoll(roll0, tMs, durationMs) {
  if (!(durationMs > 0) || tMs >= durationMs) return 0;
  if (tMs <= 0) return roll0;
  var u = tMs / durationMs;
  return roll0 * (1 - u * u * (3 - 2 * u));
}

// Drag by offset from where the drag started (absolute, so no drift).
//   vertical:   the elevation follows the pointer 1:1 with the projection scale at the centre,
//               clamped to [EL_MIN, 90]
//   horizontal: the sky follows the pointer horizontally at the centre; turning by d(az) moves
//               the centre by d(az) * cos(altitude), so divide by cos, capped near the zenith
//               where a horizontal drag turns into a spin around the centre
export function dragByOffset(start, dx, dy, degPerPx) {
  var k = Math.cos(start.el * DEG);
  var ck = Math.max(Math.abs(k), 0.5) * (k < 0 ? -1 : 1);
  return {
    az: wrap360(start.az - dx * degPerPx / ck),
    el: clamp(start.el + dy * degPerPx, Math.min(EL_MIN, start.el), Math.max(EL_MAX, start.el)),
    roll: 0 // manual mode is level
  };
}

// Degrees of sky angle per screen pixel at the view centre.
export function degPerPixel(w, h, cam, vfovDeg) {
  if (cam) return vfovDeg / h;
  return 90 / (Math.min(w, h) * 0.46);
}
