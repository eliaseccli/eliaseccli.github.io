export const MASK_SOURCE = "Starlink dish gRPC obstruction map, 14 Dec 2026";
// Derived from dish_get_obstruction_map (123x123 grid, Earth frame north-up) via maskFromCells().
// Raw obstructed cells (243) committed in dish-obstruction-cells.json for reprocessing. No screenshot.

export const MIN_ELEVATION = 25;
export const BIN = 5;
export const CELL_HALF_DEG = 0.65;
export const OUTLIER_CELLS = [[0,80.9],[281.3,70.1],[315.0,58.7],[316.7,59.6],[320.2,59.5]];

export const MASK = {
  0: 38.4, 5: 39.4, 10: 41.4, 15: 44.2, 20: 44.1, 25: 44.7, 30: 45.6,
  35: 47.8, 40: 46.4, 45: 46.4, 50: 45.9, 55: 46.3, 60: 45.8, 65: 44.6,
  70: 43.8, 75: 42.4, 80: 40.8, 85: 39.9, 215: 57.1, 220: 56.6, 225: 56.7,
  230: 57.1, 235: 56.1, 240: 55.8, 245: 55.2, 250: 54.9, 255: 53.2,
  260: 52.6, 265: 49.1, 270: 47.8, 275: 44.9, 280: 42.9, 285: 39.2,
  290: 37.1, 350: 33.2, 355: 36.1
};

// binStart azimuth (0=N, clockwise) -> highest obstructed elevation (rounded).
// Obstruction runs from MIN_ELEVATION up to this top; maskTop returns 0 for clear bins.
export function maskTop(az) {
  az = ((az % 360) + 360) % 360;
  const binStart = Math.floor(az / BIN) * BIN;
  return MASK[binStart] || 0;
}

export function maskFromCells(cells) {
  const filtered = cells.filter(c => !OUTLIER_CELLS.some(o =>
    Math.abs(c[0] - o[0]) < 1e-3 && Math.abs(c[1] - o[1]) < 1e-3));
  const bins = {};
  for (let [az, el] of filtered) {
    az = ((az % 360) + 360) % 360;
    const binStart = Math.floor(az / BIN) * BIN;
    if (!bins[binStart] || el > bins[binStart]) bins[binStart] = el;
  }
  const mask = {};
  for (let bs in bins) {
    let top = Math.round((bins[bs] + CELL_HALF_DEG) * 10) / 10;
    mask[bs] = top;
  }
  return mask;
}

export function isUsable(az, el) {
  if (el < MIN_ELEVATION) return false;
  return el >= maskTop(az);
}

export function obstructionBins() {
  const bins = [];
  for (const [k, top] of Object.entries(MASK)) {
    const az0 = parseFloat(k);
    bins.push({ az0, az1: az0 + BIN, top });
  }
  bins.sort((a, b) => a.az0 - b.az0);
  return bins;
}

export function isNearHome(lat, lon, home, maxKm = 1) {
  const R = 6371;
  const dLat = (lat - home.lat) * Math.PI / 180;
  const dLon = (lon - home.lon) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(home.lat * Math.PI / 180) * Math.cos(lat * Math.PI / 180) *
            Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c <= maxKm;
}
