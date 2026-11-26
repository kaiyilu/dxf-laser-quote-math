import test from "node:test";
import assert from "node:assert/strict";
import {
  bulgeSegmentGeometry,
  computeLwPolylineLength,
  ocsToWcsPoint,
  analyzeLaserCutTopology,
  calculateLaserPartQuote,
} from "../src/index.mjs";

test("1. bulgeSegmentGeometry computes exact semicircular (bulge=1) and 90-deg fillet (tan(pi/8)) arc lengths", () => {
  const semi = bulgeSegmentGeometry({ x: 0, y: 0 }, { x: 40, y: 0 }, 1.0);
  assert.equal(semi.isArc, true);
  assert.ok(Math.abs(semi.radius - 20) < 1e-9);
  assert.ok(Math.abs(semi.arcLength - 20 * Math.PI) < 1e-9);
  assert.ok(Math.abs(semi.center.x - 20) < 1e-9);
  assert.ok(Math.abs(semi.center.y - 0) < 1e-9);

  // Quarter circle of radius 10 from (10,0) to (0,10): bulge = tan(pi/8) = sqrt(2) - 1
  const b90 = Math.SQRT2 - 1;
  const quarter = bulgeSegmentGeometry({ x: 10, y: 0 }, { x: 0, y: 10 }, b90);
  assert.ok(Math.abs(quarter.radius - 10) < 1e-9);
  assert.ok(Math.abs(quarter.arcLength - 5 * Math.PI) < 1e-9);
  assert.ok(Math.abs(quarter.center.x) < 1e-9);
  assert.ok(Math.abs(quarter.center.y) < 1e-9);
});

test("2. computeLwPolylineLength matches analytical stadium slot perimeter (2*L + pi*D)", () => {
  const perim = computeLwPolylineLength(
    [
      { x: 20, y: 0, bulge: 0 },
      { x: 80, y: 0, bulge: 1 },
      { x: 80, y: 40, bulge: 0 },
      { x: 20, y: 40, bulge: 1 },
    ],
    true
  );
  assert.ok(Math.abs(perim - (120 + 40 * Math.PI)) < 1e-9);
});

test("3. ocsToWcsPoint applies AutoCAD 1/64 Arbitrary Axis Algorithm on inverted Z=-1 flat patterns", () => {
  // For N = (0, 0, -1): |Nx| < 1/64 and |Ny| < 1/64 => Ax = Wy x N = (-1, 0, 0), Ay = N x Ax = (0, 1, 0)
  const wcs = ocsToWcsPoint({ x: 35, y: 18, z: 0 }, { x: 0, y: 0, z: -1 });
  assert.ok(Math.abs(wcs.x - -35) < 1e-9);
  assert.ok(Math.abs(wcs.y - 18) < 1e-9);
  assert.ok(Math.abs(wcs.z - 0) < 1e-9);
});

test("4. analyzeLaserCutTopology deduplicates stacked segments and peels T-junction tails via 2-core", () => {
  // 100x50 closed rectangle + 1 duplicate bottom edge + 1 T-junction 10mm open lead-in tail at (0,0)->(-10,0) + 1 closed bolt circle
  const segments = [
    { start: { x: 0, y: 0 }, end: { x: 100, y: 0 } },
    { start: { x: 100, y: 0 }, end: { x: 0, y: 0 } }, // duplicate reversed segment!
    { start: { x: 100, y: 0 }, end: { x: 100, y: 50 } },
    { start: { x: 100, y: 50 }, end: { x: 0, y: 50 } },
    { start: { x: 0, y: 50 }, end: { x: 0, y: 0 } },
    { start: { x: -10, y: 0 }, end: { x: 0, y: 0 } }, // T-junction open lead-in tail
    { start: { x: 50, y: 25 }, end: { x: 50, y: 25 }, lengthMm: 10 * Math.PI, closed: true },
  ];

  const topo = analyzeLaserCutTopology(segments, 0.05);
  assert.equal(topo.duplicateCount, 1);
  assert.equal(topo.closedLoopCount, 2); // outer 100x50 loop + inner Ø10 circle
  assert.equal(topo.openPathCount, 1); // T-junction tail peeled cleanly
  assert.equal(topo.pierceCount, 3);
  assert.ok(Math.abs(topo.cutLengthMm - (300 + 10 + 10 * Math.PI)) < 1e-9);
});

test("5. calculateLaserPartQuote enforces cent-exact unitPrice * qty === lineTotal reconciliation", () => {
  const quote = calculateLaserPartQuote(
    {
      cutLengthMm: 420,
      pierceCount: 5,
      bbox: { widthMm: 120, heightMm: 80 },
    },
    {
      quantity: 17,
      pricePerM2Usd: 42,
      nestGapMm: 5,
      scrapPercent: 15,
      cutSpeedMmPerMin: 3400,
      pierceTimeSec: 0.55,
      costPerPierceUsd: 0.05,
      shopHourlyRateUsd: 105,
      setupFeeUsd: 25,
      markupMode: "margin",
      markupPercent: 35,
    }
  );

  assert.equal(quote.quotedUnitPriceCents * 17, quote.quotedLineTotalCents);
  assert.equal(
    Math.round(quote.quotedUnitPriceUsd * 100) * 17,
    Math.round(quote.quotedLineTotalUsd * 100)
  );
  assert.ok(quote.grossProfitCents > 0);
});
