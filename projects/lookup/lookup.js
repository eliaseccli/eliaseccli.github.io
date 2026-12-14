import { isUsable, obstructionBins, isNearHome, MIN_ELEVATION, maskTop, BIN } from "./dish-mask.js?v=lookup13";
import { viewBasis, stateFromBasis, dragByOffset, degPerPixel, easedRoll, wrap360 } from "./sky-drag.js?v=lookup13";
import { createMotion } from "./sky-motion.js?v=lookup12";

(function () {
  "use strict";
  var KEY = "projects.ok";
  try {
    if (!(window.ProjectsUnlock ? window.ProjectsUnlock.get() : sessionStorage.getItem(KEY))) {
      try { sessionStorage.setItem("projects.next", location.pathname); } catch (e) {}
      location.replace("../?next=" + encodeURIComponent(location.pathname));
      return;
    }
  } catch (err) {
    location.replace("../");
    return;
  }
  document.documentElement.classList.add("is-open");

  var FALLBACK = { lat: 47.3644, lon: 9.6916, altKm: 0.408, name: "Hohenems" };
  var DEG = Math.PI / 180;

  var nav = document.querySelector("[data-nav]"); // menu itself: /nav.js

  var sky = document.querySelector("[data-sky]");
  var sctx = sky && sky.getContext("2d");
  var satsEl = document.querySelector("[data-sats]");
  var issEl = document.querySelector("[data-iss]");
  var placeEl = document.querySelector("[data-place]");
  var headEl = document.querySelector("[data-heading]");
  var locBtn = document.querySelector("[data-loc]");
  var compassBtn = document.querySelector("[data-compass]");
  var camBtn = document.querySelector("[data-cam-btn]");
  var camVideo = document.querySelector("[data-cam]");
  var dishBtn = document.querySelector("[data-dish-btn]");
  var dishMetaEl = document.querySelector("[data-dish]");
  var camOn = false;
  var camStream = null;
  var VFOV = 58 * DEG;

  var dishOn = false;
  try {
    dishOn = localStorage.getItem("lookup.dish") === "1";
  } catch (e) {}

  var observer = {
    lat: FALLBACK.lat,
    lon: FALLBACK.lon,
    altKm: FALLBACK.altKm,
    fallback: true,
    asked: false
  };
  var atHome = true; // starts at FALLBACK
  var view = { az: 180, el: 90, roll: 0 };
  var gyroOn = false;
  var hasCompass = false;
  var skySats = [];
  var skyIss = null;
  var nInSky = 0;
  var catalogN = 0;
  var catalogSource = "";
  var needsDraw = true;
  var drag = null;

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }
  function vec(x, y, z) { return { x: x, y: y, z: z }; }
  function vlen(a) { return Math.hypot(a.x, a.y, a.z); }
  function vnorm(a) {
    var l = vlen(a) || 1;
    return vec(a.x / l, a.y / l, a.z / l);
  }
  function vdot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
  function vcross(a, b) {
    return vec(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
  }
  function azElToVec(azDeg, elDeg) {
    var az = azDeg * DEG;
    var el = elDeg * DEG;
    var ce = Math.cos(el);
    return vec(ce * Math.sin(az), ce * Math.cos(az), Math.sin(el));
  }

  function vlerp(a, b, t) {
    return vec(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
  }
  function nlerp(a, b, t) {
    if (vdot(a, b) < 0) b = vec(-b.x, -b.y, -b.z);
    return vnorm(vlerp(a, b, t));
  }
  function yawVec(v, biasDeg) {
    var a = biasDeg * DEG;
    var c = Math.cos(a);
    var s = Math.sin(a);
    return vec(v.x * c + v.y * s, v.y * c - v.x * s, v.z);
  }
  function orthonormal(f, upHint) {
    f = vnorm(f);
    var right = vcross(f, upHint);
    if (vlen(right) < 1e-5) right = vcross(f, vec(0, 1, 0));
    right = vnorm(right);
    return { f: f, right: right, up: vnorm(vcross(right, f)) };
  }

  function projectDome(az, el, basis, cx, cy, half) {
    var s = azElToVec(az, el);
    var z = vdot(s, basis.f);
    var ang = Math.acos(clamp(z, -1, 1));
    if (ang > 1.85) return null;
    var x = vdot(s, basis.right);
    var y = vdot(s, basis.up);
    var len = Math.hypot(x, y);
    var r = (ang / (Math.PI / 2)) * half;
    if (len < 1e-9) return { x: cx, y: cy, z: z };
    return { x: cx + (x / len) * r, y: cy - (y / len) * r, z: z };
  }

  function projectPinhole(az, el, basis, w, h) {
    var s = azElToVec(az, el);
    var z = vdot(s, basis.f);
    if (z < 0.05) return null;
    var x = vdot(s, basis.right);
    var y = vdot(s, basis.up);
    var f = (h * 0.5) / Math.tan(VFOV / 2);
    var px = w * 0.5 + f * (x / z);
    var py = h * 0.5 - f * (y / z);
    if (px < -80 || px > w + 80 || py < -80 || py > h + 80) return null;
    return { x: px, y: py, z: z };
  }

  function project(az, el, basis, w, h) {
    if (camOn) return projectPinhole(az, el, basis, w, h);
    return projectDome(az, el, basis, w * 0.5, h * 0.5, Math.min(w, h) * 0.46);
  }

  function cardinal(az) {
    var dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    return dirs[Math.round(az / 45) % 8];
  }

  function satUsable(sat) {
    return atHome ? isUsable(sat.az, sat.el) : sat.el >= MIN_ELEVATION;
  }

  function drawSats(basis, w, h, grey) {
    var i, p, sat, r, a;
    for (i = 0; i < skySats.length; i++) {
      sat = skySats[i];
      if (sat.kind === "iss") continue;
      if (dishOn && !satUsable(sat) !== grey) continue;
      p = project(sat.az, sat.el, basis, w, h);
      if (!p) continue;
      r = clamp(1800 / Math.max(sat.range, 280), 1.15, 2.7);
      a = clamp(0.42 + (sat.el / 90) * 0.45, 0.38, 0.92);
      sctx.beginPath();
      if (grey) {
        sctx.fillStyle = "rgba(135,135,135,0.38)";
      } else {
        sctx.fillStyle = "rgba(196, 72, 64," + a.toFixed(3) + ")";
      }
      sctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      sctx.fill();
    }
  }

  function ringPath(c, el, basis, w, h) {
    c.beginPath();
    var first = true;
    for (var i = 0; i <= 72; i++) {
      var p = project(i * 5, el, basis, w, h);
      if (!p) {
        first = true;
        continue;
      }
      if (first) {
        c.moveTo(p.x, p.y);
        first = false;
      } else {
        c.lineTo(p.x, p.y);
      }
    }
  }

  function fmtCoord(lat, lon) {
    var ns = lat >= 0 ? "N" : "S";
    var ew = lon >= 0 ? "E" : "W";
    return Math.abs(lat).toFixed(2) + "°" + ns + " " + Math.abs(lon).toFixed(2) + "°" + ew;
  }

  function screenAngle() {
    if (screen.orientation && typeof screen.orientation.angle === "number") return screen.orientation.angle;
    if (typeof window.orientation === "number") return window.orientation;
    return 0;
  }

  function deviceMatrix(alpha, beta, gamma) {
    var a = alpha * DEG;
    var b = beta * DEG;
    var g = gamma * DEG;
    var ca = Math.cos(a), sa = Math.sin(a);
    var cb = Math.cos(b), sb = Math.sin(b);
    var cg = Math.cos(g), sg = Math.sin(g);
    return [
      ca * cg - sa * sb * sg, -sa * cb, ca * sg + sa * sb * cg,
      sa * cg + ca * sb * sg, ca * cb, sa * sg - ca * sb * cg,
      -cb * sg, sb, cb * cg
    ];
  }

  function shortestDelta(from, to) {
    var d = (to - from) % 360;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    return d;
  }

  var yawBias = 0;
  var wantAbsolute = false;
  var gyroBasis = null;
  var smoothF = null;
  var smoothUp = null;

  function basisFromDevice(alpha, beta, gamma, orientDeg) {
    var R = deviceMatrix(alpha, beta, gamma);
    var f = vec(-R[2], -R[5], -R[8]);
    var up = vec(R[1], R[4], R[7]);
    if (orientDeg) {
      var o = -orientDeg * DEG;
      var c = Math.cos(o);
      var s = Math.sin(o);
      var right0 = vec(R[0], R[3], R[6]);
      up = vec(up.x * c - right0.x * s, up.y * c - right0.y * s, up.z * c - right0.z * s);
    }
    f = yawVec(f, yawBias);
    up = yawVec(up, yawBias);
    return orthonormal(f, up);
  }

  function onOrient(ev) {
    if (!gyroOn) return;
    if (wantAbsolute && ev.type === "deviceorientation") return;
    if (ev.alpha == null || ev.beta == null || ev.gamma == null) return;
    if (!isFinite(ev.alpha) || !isFinite(ev.beta) || !isFinite(ev.gamma)) return;
    var raw = basisFromDevice(ev.alpha, ev.beta, ev.gamma, screenAngle());
    var az = wrap360(Math.atan2(raw.f.x, raw.f.y) / DEG);
    var heading = ev.webkitCompassHeading;
    if (heading != null && isFinite(heading)) {
      hasCompass = true;
      if (Math.abs(raw.f.z) < 0.72) {
        yawBias += shortestDelta(az, heading) * 0.12;
        raw = basisFromDevice(ev.alpha, ev.beta, ev.gamma, screenAngle());
      }
    } else if (ev.absolute) {
      hasCompass = true;
    }
    if (!smoothF) {
      smoothF = raw.f;
      smoothUp = raw.up;
    } else {
      var k = 0.38;
      smoothF = nlerp(smoothF, raw.f, k);
      smoothUp = nlerp(smoothUp, raw.up, k);
    }
    gyroBasis = orthonormal(smoothF, smoothUp);
    view.az = wrap360(Math.atan2(gyroBasis.f.x, gyroBasis.f.y) / DEG);
    view.el = Math.asin(clamp(gyroBasis.f.z, -1, 1)) / DEG;
    needsDraw = true;
  }

  function canOrient() {
    return typeof window.DeviceOrientationEvent !== "undefined";
  }

  function startGyro() {
    function arm() {
      gyroOn = true;
      hasCompass = false;
      yawBias = 0;
      gyroBasis = null;
      smoothF = null;
      smoothUp = null;
      window.removeEventListener("deviceorientation", onOrient, true);
      window.removeEventListener("deviceorientationabsolute", onOrient, true);
      wantAbsolute = "ondeviceorientationabsolute" in window;
      if (wantAbsolute) {
        window.addEventListener("deviceorientationabsolute", onOrient, true);
      } else {
        window.addEventListener("deviceorientation", onOrient, true);
      }
      if (compassBtn) compassBtn.hidden = true;
    }
    if (typeof DeviceOrientationEvent !== "undefined" &&
        typeof DeviceOrientationEvent.requestPermission === "function") {
      DeviceOrientationEvent.requestPermission().then(function (state) {
        if (state === "granted") arm();
        else if (compassBtn) compassBtn.hidden = false;
      }).catch(function () {
        if (compassBtn) compassBtn.hidden = false;
      });
      return;
    }
    if (canOrient()) arm();
  }

  function stopGyro() {
    gyroOn = false;
    window.removeEventListener("deviceorientation", onOrient, true);
    window.removeEventListener("deviceorientationabsolute", onOrient, true);
    if (canOrient() && compassBtn) compassBtn.hidden = false;
  }

  function canCamera() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  function startCamera() {
    if (!canCamera() || !camVideo) return;
    if (camOn) {
      stopCamera();
      return;
    }
    navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }
    }).then(function (stream) {
      camStream = stream;
      camOn = true;
      camVideo.srcObject = stream;
      camVideo.setAttribute("playsinline", "");
      camVideo.muted = true;
      var play = camVideo.play();
      if (play && play.catch) play.catch(function () {});
      document.body.classList.add("is-cam");
      if (camBtn) camBtn.textContent = "Camera off";
      needsDraw = true;
    }).catch(function () {
      camOn = false;
      document.body.classList.remove("is-cam");
      if (camBtn) camBtn.textContent = "Camera";
    });
  }

  function stopCamera() {
    camOn = false;
    document.body.classList.remove("is-cam");
    if (camStream) {
      camStream.getTracks().forEach(function (t) { t.stop(); });
      camStream = null;
    }
    if (camVideo) camVideo.srcObject = null;
    if (camBtn) camBtn.textContent = "Camera";
    needsDraw = true;
    levelHorizon();
  }

  function applyGeo(pos) {
    if (!pos || !pos.coords) return;
    observer.lat = pos.coords.latitude;
    observer.lon = pos.coords.longitude;
    observer.altKm = (pos.coords.altitude || 0) / 1000;
    observer.fallback = false;
    observer.asked = true;
    if (locBtn) locBtn.hidden = true;
    atHome = isNearHome(observer.lat, observer.lon, FALLBACK);
    updateHud();
    requestTick();
  }

  function useFallback(reason) {
    observer.lat = FALLBACK.lat;
    observer.lon = FALLBACK.lon;
    observer.altKm = FALLBACK.altKm;
    observer.fallback = true;
    observer.asked = true;
    if (locBtn) locBtn.hidden = false;
    atHome = true;
    updateHud();
    requestTick();
  }

  function askLocation() {
    if (!navigator.geolocation) {
      useFallback("unavailable");
      return;
    }
    navigator.geolocation.getCurrentPosition(applyGeo, function () {
      useFallback("denied");
    }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 });
  }

  function sizeSky() {
    if (!sctx) return;
    var w = window.innerWidth;
    var h = window.innerHeight;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    sky.width = Math.round(w * dpr);
    sky.height = Math.round(h * dpr);
    sky.style.width = w + "px";
    sky.style.height = h + "px";
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // Static sky (horizon, cardinal labels, Dish guides) on its own canvas. While the view is
  // still and only the satellites move, each frame just copies it instead of re-stroking it.
  var bg = document.createElement("canvas");
  var bgctx = bg.getContext("2d");
  var bgKey = "";

  function drawBackground(c, basis, w, h) {
    var i, p;
    c.strokeStyle = "rgba(255,255,255,0.16)";
    c.lineWidth = 1;
    c.setLineDash([4, 8]);
    c.beginPath();
    var first = true;
    for (i = 0; i <= 72; i++) {
      p = project(i * 5, 0, basis, w, h);
      if (!p) {
        first = true;
        continue;
      }
      if (first) {
        c.moveTo(p.x, p.y);
        first = false;
      } else c.lineTo(p.x, p.y);
    }
    c.stroke();
    c.setLineDash([]);

    c.font = "600 11px SF Pro Text, system-ui, sans-serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    var labels = [["N", 0], ["E", 90], ["S", 180], ["W", 270]];
    for (i = 0; i < labels.length; i++) {
      p = project(labels[i][1], 1.2, basis, w, h);
      if (!p) continue;
      c.fillStyle = "rgba(255,255,255,0.28)";
      c.fillText(labels[i][0], p.x, p.y);
    }

    if (dishOn) drawDishGuides(c, basis, w, h);
  }

  function draw() {
    if (!sctx) return;
    var w = window.innerWidth;
    var h = window.innerHeight;
    var basis = currentBasis();
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var key = [w, h, dpr, camOn, dishOn, atHome].concat(
      [basis.f, basis.right, basis.up].map(function (v) { return v.x + "," + v.y + "," + v.z; })
    ).join("|");
    if (bgctx && key !== bgKey) {
      if (bg.width !== sky.width || bg.height !== sky.height) {
        bg.width = sky.width;
        bg.height = sky.height;
      }
      bgctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      bgctx.clearRect(0, 0, w, h);
      drawBackground(bgctx, basis, w, h);
      bgKey = key;
    }
    sctx.clearRect(0, 0, w, h);
    if (bgctx) {
      sctx.save();
      sctx.setTransform(1, 0, 0, 1, 0, 0);
      sctx.drawImage(bg, 0, 0);
      sctx.restore();
    } else {
      drawBackground(sctx, basis, w, h);
    }
    var i, p, sat, r, a;

    if (dishOn) drawSats(basis, w, h, true);
    drawSats(basis, w, h, false);

    if (skyIss && skyIss.el >= -2.5) {
      p = project(skyIss.az, skyIss.el, basis, w, h);
      if (p) {
        sctx.beginPath();
        sctx.fillStyle = "rgba(196, 72, 64, 0.22)";
        sctx.arc(p.x, p.y, 11, 0, Math.PI * 2);
        sctx.fill();
        sctx.beginPath();
        sctx.fillStyle = "rgba(220, 86, 74, 0.9)";
        sctx.arc(p.x, p.y, 3.4, 0, Math.PI * 2);
        sctx.fill();
      }
    }
    needsDraw = false;
  }

  function drawDishGuides(c, basis, w, h) {
    c.lineWidth = 1;

    // 25 deg elevation ring (faint dashed)
    c.strokeStyle = "rgba(255,255,255,0.10)";
    c.setLineDash([2, 6]);
    ringPath(c, MIN_ELEVATION, basis, w, h);
    c.stroke();
    c.setLineDash([]);

    if (!atHome) return;

    var bins = obstructionBins();
    c.fillStyle = "rgba(255,255,255,0.05)";
    c.strokeStyle = "rgba(255,255,255,0.14)";
    c.lineWidth = 1;

    // filled closed subpaths for obstruction zones (one path, no seams)
    c.beginPath();
    for (var b = 0; b < bins.length; b++) {
      var bin = bins[b];
      var top = bin.top;
      if (top <= MIN_ELEVATION) continue;
      var pbl = project(bin.az0, MIN_ELEVATION, basis, w, h);
      var pbr = project(bin.az1, MIN_ELEVATION, basis, w, h);
      if (!pbl || !pbr) continue;
      c.moveTo(pbl.x, pbl.y);
      c.lineTo(pbr.x, pbr.y);
      for (var k = 4; k >= 0; k--) {
        var azs = bin.az0 + (bin.az1 - bin.az0) * (k / 4);
        var pt = project(azs, top, basis, w, h);
        if (pt) c.lineTo(pt.x, pt.y);
      }
      c.closePath();
    }
    c.fill();

    // separate stroked path: only top edges (polyline, break on null) + vertical sides where height steps
    c.beginPath();
    for (var b = 0; b < bins.length; b++) {
      var bin = bins[b];
      var top = bin.top;
      if (top <= MIN_ELEVATION) continue;
      var tLeft = Math.max(MIN_ELEVATION, maskTop(bin.az0 - BIN));
      var tRight = Math.max(MIN_ELEVATION, maskTop(bin.az1));

      // top edge (subdiv for curvature)
      var firstTop = true;
      for (var k = 0; k <= 4; k++) {
        var azs = bin.az0 + (bin.az1 - bin.az0) * (k / 4);
        var pt = project(azs, top, basis, w, h);
        if (!pt) { firstTop = true; continue; }
        if (firstTop) {
          c.moveTo(pt.x, pt.y);
          firstTop = false;
        } else {
          c.lineTo(pt.x, pt.y);
        }
      }

      // left side if step up from left neighbour
      if (top > tLeft) {
        var p1 = project(bin.az0, tLeft, basis, w, h);
        var p2 = project(bin.az0, top, basis, w, h);
        if (p1 && p2) {
          c.moveTo(p1.x, p1.y);
          c.lineTo(p2.x, p2.y);
        }
      }

      // right side if step up from right neighbour
      if (top > tRight) {
        var p3 = project(bin.az1, tRight, basis, w, h);
        var p4 = project(bin.az1, top, basis, w, h);
        if (p3 && p4) {
          c.moveTo(p3.x, p3.y);
          c.lineTo(p4.x, p4.y);
        }
      }
    }
    c.stroke();
  }

  function updateHud() {
    var n = nInSky;
    if (!catalogN) satsEl.textContent = "Loading orbits…";
    else if (!n && skySats) satsEl.textContent = "0 Starlink above the horizon";
    else satsEl.textContent = n + " Starlink in the sky";

    if (skyIss && skyIss.el >= -2.5) {
      issEl.hidden = false;
      issEl.textContent = "ISS · " + Math.round(skyIss.el) + "° " + cardinal(skyIss.az);
    } else {
      issEl.hidden = true;
      issEl.textContent = "";
    }

    if (observer.fallback) {
      placeEl.textContent = "Hohenems fallback · " + fmtCoord(observer.lat, observer.lon);
    } else {
      placeEl.textContent = fmtCoord(observer.lat, observer.lon);
    }

    if (dishMetaEl) {
      var metaText = "";
      if (dishOn && skySats.length > 0) {
        var usableCount = 0;
        var nonIssCount = 0;
        for (var i = 0; i < skySats.length; i++) {
          var sat = skySats[i];
          if (sat.kind === "iss") continue;
          nonIssCount++;
          if (satUsable(sat)) usableCount++;
        }
        metaText = usableCount + " usable / " + nonIssCount;
        if (!atHome) metaText += " · Mask is for home";
      }
      if (metaText) {
        dishMetaEl.textContent = metaText;
        dishMetaEl.hidden = false;
      } else {
        dishMetaEl.hidden = true;
      }
    }

    var lookEl = Math.asin(clamp(currentBasis().f.z, -1, 1)) / DEG;
    var lookWord = lookEl > 75 ? "looking up" : lookEl < 8 ? "horizon" : Math.round(lookEl) + "° elev";
    var compassBit = gyroOn
      ? (hasCompass ? cardinal(view.az) + " " + Math.round(view.az) + "°" : "no compass · " + cardinal(view.az) + " " + Math.round(view.az) + "°")
      : cardinal(lookAz()) + " " + Math.round(lookAz()) % 360 + "°";
    headEl.textContent = compassBit + " · " + lookWord;
  }

  // Leaving the gyro/compass (by dragging, or when the camera view closes) keeps the heading and
  // elevation on screen but eases any device roll back to level, so manual mode is never tilted.
  var LEVEL_MS = 320;
  var leveling = null; // { roll0, t0 } while the roll eases to 0

  function levelHorizon() {
    if (gyroOn || !view.roll) {
      leveling = null;
      return;
    }
    leveling = { roll0: view.roll, t0: performance.now() };
    needsDraw = true;
  }

  function advanceLeveling(now) {
    if (!leveling) return;
    if (gyroOn) {
      leveling = null; // the compass took over again
      return;
    }
    view.roll = easedRoll(leveling.roll0, now - leveling.t0, LEVEL_MS);
    if (!view.roll) leveling = null;
    needsDraw = true;
  }

  // Manual navigation: offsets from the drag start, scaled to the projection, so the sky follows
  // the pointer smoothly and predictably.
  // One pointer drags; extra fingers are ignored until it lifts. A drag takes over from
  // the gyro/compass (which stays off until "Use compass" is tapped again).
  function currentBasis() {
    return (gyroOn && gyroBasis) ? gyroBasis : viewBasis(view.az, view.el, view.roll);
  }

  // Heading the view centre faces (differs from view.az past the zenith).
  function lookAz() {
    var f = currentBasis().f;
    if (Math.hypot(f.x, f.y) < 1e-6) return wrap360(view.el > 135 || view.el < -45 ? view.az + 180 : view.az);
    return wrap360(Math.atan2(f.x, f.y) / DEG);
  }

  function onDown(e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (nav.contains(e.target)) return;
    if (e.target.closest && e.target.closest("a, button")) return;
    if (drag) return; // second finger: ignore, keep the first one's drag
    if (gyroOn) {
      // adopt exactly what is on screen, including any device roll, so nothing jumps;
      // the roll is then eased to level
      if (gyroBasis) {
        var s = stateFromBasis(gyroBasis, view);
        view.az = s.az;
        view.el = s.el;
        view.roll = s.roll;
      }
      stopGyro();
      levelHorizon();
    }
    drag = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      start: { az: view.az, el: view.el, roll: view.roll },
      degPerPx: degPerPixel(window.innerWidth, window.innerHeight, camOn, VFOV / DEG)
    };
    document.body.classList.add("is-drag");
    try { sky.setPointerCapture(e.pointerId); } catch (err) {}
    e.preventDefault();
  }

  function onMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    var next = dragByOffset(drag.start, e.clientX - drag.x, e.clientY - drag.y, drag.degPerPx);
    view.az = next.az;
    view.el = next.el;
    needsDraw = true;
    updateHud();
    e.preventDefault();
  }

  function onUp(e) {
    if (!drag || e.pointerId !== drag.id) return;
    try { sky.releasePointerCapture(drag.id); } catch (err) {}
    drag = null;
    document.body.classList.remove("is-drag");
  }

  sky.addEventListener("pointerdown", onDown);
  sky.addEventListener("pointermove", onMove);
  sky.addEventListener("pointerup", onUp);
  sky.addEventListener("pointercancel", onUp);
  sky.addEventListener("lostpointercapture", onUp);

  if (locBtn) {
    locBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      askLocation();
    });
  }
  if (compassBtn) {
    compassBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      startGyro();
    });
    if (canOrient()) compassBtn.hidden = false;
  }
  if (camBtn && canCamera()) {
    camBtn.hidden = false;
    camBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      startCamera();
    });
  }

  function setDish(on) {
    dishOn = on;
    try {
      if (dishOn) localStorage.setItem("lookup.dish", "1");
      else localStorage.removeItem("lookup.dish");
    } catch (err) {}
    if (dishBtn) {
      dishBtn.setAttribute("aria-pressed", dishOn ? "true" : "false");
      if (dishOn) dishBtn.classList.add("is-on");
      else dishBtn.classList.remove("is-on");
    }
    needsDraw = true;
    updateHud();
  }

  if (dishBtn) {
    setDish(dishOn); // init state, no extra storage write
    dishBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      setDish(!dishOn);
    });
  }

  var worker = null;
  var tickTimer = 0;
  var TICK_MS = 1000;
  // Each update carries positions for t0 and t0 + AHEAD_MS; the extra half second covers a
  // late update before the motion has to extrapolate.
  var AHEAD_MS = 1500;
  var motion = createMotion({ easeMs: 400 });
  var skyObs = "";
  var inFlight = false;
  var inFlightAt = 0;
  var tickPending = false;

  function obsKey() {
    return observer.lat.toFixed(5) + "," + observer.lon.toFixed(5) + "," + observer.altKm.toFixed(3);
  }

  // Move every drawn satellite (and the ISS) to its interpolated position for "now".
  // Drawing, the Dish mask, the usable count and the ISS readout all read these values.
  function advanceSats(now) {
    if (!motion.size()) return;
    motion.apply(skySats, now);
    if (skyIss && skySats.indexOf(skyIss) < 0) motion.apply([skyIss], now);
  }

  function requestTick() {
    if (!worker || document.hidden) return;
    if (inFlight && Date.now() - inFlightAt < 5000) {
      tickPending = true; // e.g. a new location while a tick runs: redo right after it
      return;
    }
    inFlight = true;
    inFlightAt = Date.now();
    worker.postMessage({
      type: "tick",
      t: Date.now(),
      ahead: AHEAD_MS,
      lat: observer.lat,
      lon: observer.lon,
      altKm: observer.altKm
    });
  }

  function armWorker() {
    try {
      worker = new Worker("./sky-worker.js?v=lookup3");
    } catch (err) {
      satsEl.textContent = "Sky worker failed to start.";
      return;
    }
    worker.onmessage = function (ev) {
      var msg = ev.data || {};
      if (msg.type === "ready") {
        catalogN = msg.n || 0;
        catalogSource = msg.source || "";
        updateHud();
        requestTick();
      } else if (msg.type === "sky") {
        inFlight = false;
        if (tickPending) {
          tickPending = false;
          setTimeout(requestTick, 0);
        }
        var now = Date.now();
        var key = obsKey();
        // A new observer position shifts every satellite: start fresh tracks there.
        if (skyObs && key !== skyObs) motion.reset();
        skyObs = key;
        skySats = msg.sats || [];
        skyIss = msg.iss || null;
        var rows = skySats.slice();
        if (skyIss && rows.indexOf(skyIss) < 0) rows.push(skyIss);
        if (msg.t0 != null && msg.t1 > msg.t0) motion.update(rows, msg.t0, msg.t1, now);
        else motion.reset();
        advanceSats(now);
        nInSky = msg.nInSky || skySats.length;
        catalogN = msg.n || catalogN;
        catalogSource = msg.source || catalogSource;
        needsDraw = true;
        updateHud();
      } else if (msg.type === "error") {
        inFlight = false;
        if (!catalogN) satsEl.textContent = "No orbital data.";
      }
    };
    worker.onerror = function () {
      inFlight = false;
      if (!catalogN) satsEl.textContent = "No orbital data.";
    };
    worker.postMessage({
      type: "boot",
      dumpUrl: "/starlink/gp.json?v=lookup1"
    });
  }

  function loop() {
    advanceLeveling(performance.now());
    if (!document.hidden && motion.size()) {
      advanceSats(Date.now());
      needsDraw = true; // satellites glide every frame
    }
    if (needsDraw || gyroOn) {
      draw();
      if (dishOn) {
        updateHud(); // usable count follows the interpolated positions
      }
    }
    requestAnimationFrame(loop);
  }

  // Hidden tab: stop requesting orbits; on return, start again from a fresh update.
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      clearInterval(tickTimer);
      tickTimer = 0;
    } else {
      motion.reset();
      inFlight = false;
      requestTick();
      if (!tickTimer) tickTimer = setInterval(requestTick, TICK_MS);
      needsDraw = true;
    }
  });

  sizeSky();
  window.addEventListener("resize", function () {
    sizeSky();
    needsDraw = true;
  });

  askLocation();
  armWorker();
  updateHud();
  tickTimer = setInterval(requestTick, TICK_MS);
  requestAnimationFrame(loop);
})();
