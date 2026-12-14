import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  MASK_SOURCE,
  MIN_ELEVATION,
  BIN,
  CELL_HALF_DEG,
  OUTLIER_CELLS,
  maskFromCells,
  maskTop,
  isUsable,
  obstructionBins,
  isNearHome,
  MASK
} from "./dish-mask.js";

const FALLBACK = { lat: 47.3644, lon: 9.6916 };

describe("dish-mask", () => {
  it("has correct constants, source, and MASK", () => {
    assert.equal(MIN_ELEVATION, 25);
    assert.equal(BIN, 5);
    assert.equal(CELL_HALF_DEG, 0.65);
    assert.equal(typeof MASK_SOURCE, "string");
    assert.ok(MASK_SOURCE.includes("Starlink dish gRPC obstruction map"));
    assert.ok(MASK[0] > 30 && MASK[0] < 40);
    assert.ok(Object.keys(MASK).length === 36);
  });

  it("maskFromCells produces expected MASK (no drift)", () => {
    const cells = JSON.parse(fs.readFileSync(new URL("./dish-obstruction-cells.json", import.meta.url)));
    assert.deepEqual(maskFromCells(cells), MASK);
  });

  it("maskTop normalises azimuth, excludes outliers, every top >= MIN_ELEVATION", () => {
    assert.equal(maskTop(84.9), 40.8); // bin 80:40.8
    assert.equal(maskTop(90), 0); // clear
    assert.equal(maskTop(0), 38.4);
    assert.equal(maskTop(355), 36.1);
    assert.equal(maskTop(359.99), 36.1); // bin 355
    assert.equal(maskTop(-1), 36.1); // wraps to 355
    assert.equal(maskTop(360), 38.4); // bin 0
    assert.equal(maskTop(725), maskTop(5)); // bin 5
    assert.equal(maskTop(120), 0);
    assert.equal(maskTop(300), 0);

    // no obstructed bin below 29 or above 60; only specific ranges; 36 bins (18 NE-ish + 18 SW)
    const bins = obstructionBins();
    const binSet = new Set(bins.map(b => b.az0));
    for (let a = 350; a <= 355; a += 5) assert.ok(binSet.has(a));
    for (let a = 0; a <= 85; a += 5) assert.ok(binSet.has(a));
    for (let a = 215; a <= 290; a += 5) assert.ok(binSet.has(a));
    assert.equal(bins.length, 36);
    assert.equal(bins.filter(b => b.az0 === 315 || b.az0 === 320).length, 0); // outliers excluded
    assert.ok(bins.some(b => b.az0 === 0 && b.top < 40));
    assert.ok(bins.every(b => b.top >= MIN_ELEVATION));
  });

  it("isUsable wrap/edges/MIN/clear (exactly at top usable, below not)", () => {
    assert.ok(isUsable(359.99, 36.1)); // at top of bin 355
    assert.equal(isUsable(359.99, 36.0), false);
    assert.equal(isUsable(-1, 36.2), true);
    assert.equal(isUsable(0, 38.3), false);
    assert.equal(isUsable(0, 38.4), true);
    assert.equal(isUsable(120, 25), true); // clear at MIN
    assert.equal(isUsable(120, 24.9), false);
    assert.equal(isUsable(0, 24.9), false);
    // high mask example
    assert.equal(isUsable(230, 57.0), false);
    assert.ok(isUsable(230, 57.2));
  });

  it("obstructionBins sorted, every top >= MIN_ELEVATION", () => {
    const bins = obstructionBins();
    assert.equal(bins.length, 36);
    assert.ok(bins.every((b, i, arr) => i === 0 || b.az0 > arr[i - 1].az0));
    assert.ok(bins.every(b => b.top >= MIN_ELEVATION));
  });

  it("isNearHome uses haversine", () => {
    assert.ok(isNearHome(FALLBACK.lat, FALLBACK.lon, FALLBACK));
    assert.ok(isNearHome(FALLBACK.lat + 0.0045, FALLBACK.lon + 0.0045, FALLBACK)); // ~0.5km
    assert.ok(isNearHome(FALLBACK.lat + 0.018, FALLBACK.lon + 0.018, FALLBACK)); // ~2.4 km, inside the 3 km home radius
    assert.ok(isNearHome(47.37, 9.70, FALLBACK)); // displayed as 47.37N 9.70E, ~0.9 km from the fallback
    assert.ok(isNearHome(FALLBACK.lat + 0.02, FALLBACK.lon, FALLBACK)); // ~2.2 km
    assert.equal(isNearHome(FALLBACK.lat + 0.03, FALLBACK.lon, FALLBACK), false); // ~3.3 km
    assert.equal(isNearHome(47.0, 9.0, FALLBACK), false);
  });
});
