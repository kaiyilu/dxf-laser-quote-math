import { fileURLToPath } from "node:url";

/**
 * 1. Autodesk DXF Group-Code 42 Bulge Arc Geometry
 * Given chord endpoints p1=(x1,y1), p2=(x2,y2) and bulge b = tan(theta / 4):
 * - b = 0: straight line segment
 * - b > 0: counter-clockwise (CCW) circular arc
 * - b < 0: clockwise (CW) circular arc
 * - |b| = 1: exact 180-degree semicircle (arc length = pi/2 * chord)
 */
export function bulgeSegmentGeometry(p1, p2, bulge = 0) {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const chord = Math.hypot(dx, dy);

  if (chord < 1e-12) {
    return {
      isArc: false,
      chordLength: 0,
      arcLength: 0,
      radius: 0,
      sweepRad: 0,
      sagitta: 0,
      center: { x: p1.x, y: p1.y },
    };
  }

  if (!Number.isFinite(bulge) || Math.abs(bulge) < 1e-9) {
    return {
      isArc: false,
      chordLength: chord,
      arcLength: chord,
      radius: Infinity,
      sweepRad: 0,
      sagitta: 0,
      center: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 },
    };
  }

  const absB = Math.abs(bulge);
  const sweepRad = 4 * Math.atan(absB);
  const radius = (chord * (1 + absB * absB)) / (4 * absB);
  const arcLength = radius * sweepRad;
  const sagitta = (chord * absB) / 2;

  // Signed distance from chord midpoint to circle center along left normal (-dy, dx)/chord
  // cot(theta/2) = (1 - b^2) / (2b), so center offset factor over chord vector is (1 - b^2) / (4b)
  const offsetFactor = (1 - bulge * bulge) / (4 * bulge);
  const midX = (p1.x + p2.x) / 2;
  const midY = (p1.y + p2.y) / 2;
  const center = {
    x: midX - dy * offsetFactor,
    y: midY + dx * offsetFactor,
  };

  return {
    isArc: true,
    direction: bulge > 0 ? "ccw" : "cw",
    chordLength: chord,
    arcLength,
    radius,
    sweepRad,
    sagitta,
    center,
  };
}

/**
 * Computes exact total perimeter/cut length of a 2D DXF LWPOLYLINE vertex array.
 * Each vertex has { x, y, bulge? } where vertex[i].bulge applies to segment i -> (i+1).
 */
export function computeLwPolylineLength(vertices, closed = false) {
  if (!Array.isArray(vertices) || vertices.length < 2) return 0;
  let total = 0;
  const segCount = closed ? vertices.length : vertices.length - 1;
  for (let i = 0; i < segCount; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    total += bulgeSegmentGeometry(a, b, a.bulge ?? 0).arcLength;
  }
  return total;
}

/**
 * 2. AutoCAD Arbitrary Axis Algorithm (DXF Group Codes 210 / 220 / 230 OCS -> WCS)
 * SolidWorks & Inventor sheet-metal flat patterns frequently emit arcs/circles on flipped faces
 * with extrusion normal N = (0, 0, -1), mirroring X -> -X in OCS unless transformed to WCS.
 */
export function ocsToWcsPoint(point, normal = { x: 0, y: 0, z: 1 }) {
  const mag = Math.hypot(normal.x ?? 0, normal.y ?? 0, normal.z ?? 1) || 1;
  const nx = (normal.x ?? 0) / mag;
  const ny = (normal.y ?? 0) / mag;
  const nz = (normal.z ?? 1) / mag;

  const THRESHOLD = 1 / 64;
  let axX, axY, axZ;

  if (Math.abs(nx) < THRESHOLD && Math.abs(ny) < THRESHOLD) {
    // Ax = Wy (0,1,0) x N = (nz, 0, -nx)
    axX = nz;
    axY = 0;
    axZ = -nx;
  } else {
    // Ax = Wz (0,0,1) x N = (-ny, nx, 0)
    axX = -ny;
    axY = nx;
    axZ = 0;
  }

  const axMag = Math.hypot(axX, axY, axZ) || 1;
  axX /= axMag;
  axY /= axMag;
  axZ /= axMag;

  // Ay = N x Ax
  let ayX = ny * axZ - nz * axY;
  let ayY = nz * axX - nx * axZ;
  let ayZ = nx * axY - ny * axX;
  const ayMag = Math.hypot(ayX, ayY, ayZ) || 1;
  ayX /= ayMag;
  ayY /= ayMag;
  ayZ /= ayMag;

  const px = point.x ?? 0;
  const py = point.y ?? 0;
  const pz = point.z ?? 0;

  return {
    x: px * axX + py * axX * 0 + py * ayX + pz * nx,
    y: px * axY + py * ayY + pz * ny,
    z: px * axZ + py * ayZ + pz * nz,
  };
}

/**
 * 3. Segment Deduplication + 2-Core Leaf-Peeling Contour Chaining & Pierce Counting
 * - Deduplicates identical overlapping segments within toleranceMm (default 0.05 mm)
 * - Chains open endpoints while peeling degree-1 open tails (2-core decomposition) so T-junction
 *   lead-ins or stray construction ticks never corrupt closed loop pierce counts.
 * Each input segment is { start: {x, y}, end: {x, y}, lengthMm?, closed?: boolean }.
 */
export function analyzeLaserCutTopology(segments, toleranceMm = 0.05) {
  const tol = Math.max(1e-5, toleranceMm);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const updateBbox = (p) => {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  };

  const snapKey = (p) => `${Math.round(p.x / tol)},${Math.round(p.y / tol)}`;
  const seenUndirectedEdges = new Set();

  let duplicateCount = 0;
  let closedLoopCount = 0;
  let openPathCount = 0;
  let cutLengthMm = 0;

  const graphEdges = [];
  const vertices = new Map();

  const getVertexId = (p) => {
    const key = snapKey(p);
    if (!vertices.has(key)) {
      vertices.set(key, { id: key, x: p.x, y: p.y, edges: new Set() });
    }
    return key;
  };

  for (const seg of segments) {
    updateBbox(seg.start);
    updateBbox(seg.end);
    const len =
      typeof seg.lengthMm === "number" && seg.lengthMm >= 0
        ? seg.lengthMm
        : Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);

    if (len < 1e-9) continue;

    // Intrinsically closed entities (e.g. CIRCLE or closed LWPOLYLINE)
    if (seg.closed) {
      const closedSig = `closed:${snapKey(seg.start)}:${Math.round(len / tol)}`;
      if (seenUndirectedEdges.has(closedSig)) {
        duplicateCount++;
        continue;
      }
      seenUndirectedEdges.add(closedSig);
      closedLoopCount++;
      cutLengthMm += len;
      continue;
    }

    const u = getVertexId(seg.start);
    const v = getVertexId(seg.end);
    if (u === v) {
      closedLoopCount++;
      cutLengthMm += len;
      continue;
    }

    const canonicalPair = u < v ? `${u}|${v}|${Math.round(len / tol)}` : `${v}|${u}|${Math.round(len / tol)}`;
    if (seenUndirectedEdges.has(canonicalPair)) {
      duplicateCount++;
      continue;
    }
    seenUndirectedEdges.add(canonicalPair);
    cutLengthMm += len;

    const edgeIdx = graphEdges.length;
    graphEdges.push({ u, v, active: true });
    vertices.get(u).edges.add(edgeIdx);
    vertices.get(v).edges.add(edgeIdx);
  }

  // Peel degree-1 open chains iteratively (2-core decomposition preserves closed cycles at T-junctions)
  const degree = (vid) => vertices.get(vid).edges.size;
  const leafQueue = [];
  for (const [vid, node] of vertices) {
    if (node.edges.size === 1) leafQueue.push(vid);
  }

  while (leafQueue.length > 0) {
    const startLeaf = leafQueue.shift();
    if (degree(startLeaf) !== 1) continue;

    openPathCount++;
    let curr = startLeaf;
    while (degree(curr) === 1) {
      const edgeIdx = vertices.get(curr).edges.values().next().value;
      const edge = graphEdges[edgeIdx];
      edge.active = false;
      vertices.get(edge.u).edges.delete(edgeIdx);
      vertices.get(edge.v).edges.delete(edgeIdx);
      const next = edge.u === curr ? edge.v : edge.u;
      if (degree(next) === 0) break;
      if (degree(next) === 1) {
        curr = next;
      } else {
        // Reached a branch / cycle junction (T-junction): stop peeling this open tail,
        // and if junction dropped to degree 1 later it will be queued.
        break;
      }
    }
    for (const [vid, node] of vertices) {
      if (node.edges.size === 1 && !leafQueue.includes(vid)) {
        leafQueue.push(vid);
      }
    }
  }

  // Remaining active edges form Eulerian / 2-core closed cycles
  for (let i = 0; i < graphEdges.length; i++) {
    if (!graphEdges[i].active) continue;
    closedLoopCount++;
    // Traverse one cycle in the remaining 2-core
    let edgeIdx = i;
    const startVertex = graphEdges[edgeIdx].u;
    let curr = graphEdges[edgeIdx].v;
    graphEdges[edgeIdx].active = false;
    vertices.get(graphEdges[edgeIdx].u).edges.delete(edgeIdx);
    vertices.get(graphEdges[edgeIdx].v).edges.delete(edgeIdx);

    while (curr !== startVertex) {
      const nextIter = vertices.get(curr).edges.values().next();
      if (nextIter.done) break;
      const nextEdgeIdx = nextIter.value;
      const nextEdge = graphEdges[nextEdgeIdx];
      nextEdge.active = false;
      vertices.get(nextEdge.u).edges.delete(nextEdgeIdx);
      vertices.get(nextEdge.v).edges.delete(nextEdgeIdx);
      curr = nextEdge.u === curr ? nextEdge.v : nextEdge.u;
    }
  }

  const pierceCount = closedLoopCount + openPathCount;
  const hasGeometry = Number.isFinite(minX) && Number.isFinite(maxX);

  return {
    cutLengthMm,
    pierceCount,
    closedLoopCount,
    openPathCount,
    duplicateCount,
    bbox: hasGeometry
      ? {
          widthMm: maxX - minX,
          heightMm: maxY - minY,
          areaMm2: (maxX - minX) * (maxY - minY),
        }
      : { widthMm: 0, heightMm: 0, areaMm2: 0 },
  };
}

/**
 * 4. Cent-Exact Job-Shop Laser Cutting Quote Engine
 * Reconciles integer cents (unitPriceCents * quantity === lineTotalCents) so client PDFs,
 * HTML quotes, and accounting CSVs never disagree by $0.01.
 */
export function calculateLaserPartQuote(geometry, params) {
  const qty = Math.max(1, Math.round(params.quantity ?? 1));
  const nestGapMm = Math.max(0, params.nestGapMm ?? 5);
  const scrapPercent = Math.max(0, params.scrapPercent ?? 15);
  const pricePerM2Usd = Math.max(0, params.pricePerM2Usd ?? 42);
  const cutSpeedMmPerMin = Math.max(0.5, params.cutSpeedMmPerMin ?? 3400);
  const pierceTimeSec = Math.max(0, params.pierceTimeSec ?? 0.55);
  const costPerPierceUsd = Math.max(0, params.costPerPierceUsd ?? 0.05);
  const shopHourlyRateUsd = Math.max(0, params.shopHourlyRateUsd ?? 105);
  const setupFeeUsd = Math.max(0, params.setupFeeUsd ?? 0);
  const markupMode = params.markupMode === "margin" ? "margin" : "markup";
  const markupPercent = Math.max(0, params.markupPercent ?? 35);

  const blankWidthMm = geometry.bbox.widthMm > 0 ? geometry.bbox.widthMm + nestGapMm : 0;
  const blankHeightMm = geometry.bbox.heightMm > 0 ? geometry.bbox.heightMm + nestGapMm : 0;
  const nestedAreaM2PerPart =
    ((blankWidthMm * blankHeightMm) / 1_000_000) * (1 + scrapPercent / 100);

  const materialCostPerPartUsd = nestedAreaM2PerPart * pricePerM2Usd;
  const cutTimeSecPerPart = (geometry.cutLengthMm / cutSpeedMmPerMin) * 60;
  const pierceTimeSecPerPart = geometry.pierceCount * pierceTimeSec;
  const machineTimeSecPerPart = cutTimeSecPerPart + pierceTimeSecPerPart;

  const machineCostPerPartUsd = (machineTimeSecPerPart / 3600) * shopHourlyRateUsd;
  const pierceConsumablePerPartUsd = geometry.pierceCount * costPerPierceUsd;
  const setupSharePerPartUsd = setupFeeUsd / qty;

  const directShopCostPerPartUsd =
    materialCostPerPartUsd +
    machineCostPerPartUsd +
    pierceConsumablePerPartUsd +
    setupSharePerPartUsd;

  const totalDirectShopCostCents = Math.round(directShopCostPerPartUsd * qty * 100);
  const rawSuggestedUnitUsd =
    markupMode === "margin"
      ? directShopCostPerPartUsd / (1 - Math.min(95, markupPercent) / 100)
      : directShopCostPerPartUsd * (1 + markupPercent / 100);

  const quotedUnitPriceCents = Math.round(rawSuggestedUnitUsd * 100);
  const quotedLineTotalCents = quotedUnitPriceCents * qty;
  const grossProfitCents = quotedLineTotalCents - totalDirectShopCostCents;

  return {
    quantity: qty,
    nestedAreaM2PerPart,
    cutTimeSecPerPart,
    pierceTimeSecPerPart,
    machineTimeSecPerPart,
    directShopCostPerPartUsd,
    totalDirectShopCostCents,
    totalDirectShopCostUsd: totalDirectShopCostCents / 100,
    quotedUnitPriceCents,
    quotedUnitPriceUsd: quotedUnitPriceCents / 100,
    quotedLineTotalCents,
    quotedLineTotalUsd: quotedLineTotalCents / 100,
    grossProfitCents,
    grossProfitUsd: grossProfitCents / 100,
  };
}

// Self-contained CLI demo when executed directly
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // Stadium slot (100 x 40 mm overall: two 60 mm straight sides + two bulge=1 semicircular endcaps of dia 40 mm)
  const slotPerimeter = computeLwPolylineLength(
    [
      { x: 20, y: 0, bulge: 0 },
      { x: 80, y: 0, bulge: 1 },
      { x: 80, y: 40, bulge: 0 },
      { x: 20, y: 40, bulge: 1 },
    ],
    true
  );

  const quote = calculateLaserPartQuote(
    {
      cutLengthMm: slotPerimeter + 4 * Math.PI * 10, // outer stadium + 4 x Ø10 mm bolt holes
      pierceCount: 5,
      bbox: { widthMm: 100, heightMm: 40 },
    },
    {
      quantity: 25,
      pricePerM2Usd: 42,
      nestGapMm: 5,
      scrapPercent: 15,
      cutSpeedMmPerMin: 3400,
      pierceTimeSec: 0.55,
      costPerPierceUsd: 0.05,
      shopHourlyRateUsd: 105,
      setupFeeUsd: 25,
      markupMode: "markup",
      markupPercent: 35,
    }
  );

  console.log("DXF Laser Quote Math Demo:");
  console.log(`  Stadium LWPOLYLINE cut length: ${slotPerimeter.toFixed(3)} mm (exact 120 + 40π = ${(120 + 40 * Math.PI).toFixed(3)} mm)`);
  console.log(`  25 pcs 3.0mm Mild Steel unit quote: $${quote.quotedUnitPriceUsd.toFixed(2)} | Line total: $${quote.quotedLineTotalUsd.toFixed(2)}`);
}
