# DXF Laser Quote Math: `LWPOLYLINE` Bulge Arcs, AutoCAD OCS Transforms & 2-Core Pierce Counting

Zero-dependency JavaScript / Node.js computational geometry and cost-accounting solvers for **2D DXF sheet-metal laser cutting**, **Autodesk group-code `42` bulge arc integration**, **Arbitrary Axis (`210/220/230` OCS → WCS) flat-pattern normalization**, **2-core contour pierce counting**, and **cent-exact RFQ quote reconciliation**.

- **Interactive Field Guide & Live Verifier**: [https://kaiyilu.github.io/dxf-laser-quote-math/](https://kaiyilu.github.io/dxf-laser-quote-math/)
- **Source Module**: [`./src/index.mjs`](./src/index.mjs) (Pure ES Module, `0` npm dependencies, browser & Node.js 18+)
- **Run Unit Tests**: `node --test` (`5` passing `node:test` suites)
- **Run CLI Demo**: `node ./src/index.mjs`

---

## Why Naive 2D DXF Parsers Misquote Sheet-Metal Parts by 20%–57%

Job shops and hardware engineers estimating fiber or $\text{CO}_2$ laser cycle time directly from `.dxf` drawings routinely hit four geometric traps:

1. **`LWPOLYLINE` Group-Code `42` Bulge Omission**: CAD packages export stadium slots, rounded mounting tabs, and filleted cutouts as two-vertex `LWPOLYLINE` spans carrying a scalar **bulge** $b = \tan(\theta / 4)$ rather than discrete `ARC` entities. Summing Euclidean vertex distances measures the straight chord $c$ instead of the arc $\frac{\pi}{2}c$, under-quoting a `bulge = 1` semicircle by **57.08%**.
2. **Inverted Extrusion Normals (`210/220/230` OCS)**: Exporting the bottom face of a SolidWorks or Inventor sheet-metal part emits circles and arcs in an **Object Coordinate System (OCS)** with normal $\mathbf{N} = (0, 0, -1)$, flipping $X \mapsto -X$. Skipping AutoCAD's `1/64` Arbitrary Axis Algorithm teleports bolt holes outside the perimeter and doubles bounding-box material cost.
3. **Stacked Duplicate Lines & T-Junction Tails**: Exported drawings often contain overlapping construction lines (`2×` cut length) or T-junction lead-in ticks. Naive greedy endpoint chaining turns into a random walk at degree-3 junctions, breaking closed perimeter loops into extra false pierces.
4. **Floating-Point Quote Rounding Drift**: Multiplying unrounded unit prices by batch quantity `Qty = 17` produces invoices where `$4.13 × 17` prints as `$70.27` instead of `$70.21`, failing buyer AP validation.

---

## Core Mathematical Solvers (`src/index.mjs`)

### 1. Exact DXF `LWPOLYLINE` Bulge Arc Length & Center (`bulgeSegmentGeometry`)

Given consecutive polyline vertices $P_1 = (x_1, y_1)$, $P_2 = (x_2, y_2)$ separated by chord $c = \|P_2 - P_1\|_2$ and DXF group-code `42` bulge $b = \tan(\theta / 4)$:

$$\theta = 4 \arctan(|b|), \qquad R = \frac{c(1 + b^2)}{4|b|}, \qquad L_{\text{arc}} = R \cdot \theta$$

Using the half-angle cotangent identity $\cot(\theta / 2) = \frac{1 - b^2}{2b}$, the signed circle center offset from chord midpoint $M = \frac{1}{2}(P_1 + P_2)$ along the left normal $(-d_y, d_x)$ requires zero trigonometric evaluations:

$$C = M + \frac{1 - b^2}{4b} \begin{pmatrix} -d_y \\ d_x \end{pmatrix}$$

### 2. AutoCAD `1/64` Arbitrary Axis Algorithm (`ocsToWcsPoint`)

Given unit extrusion normal $\mathbf{N} = (N_x, N_y, N_z)$ from DXF group codes `210`, `220`, `230`:

$$\mathbf{A}_x = \begin{cases} \dfrac{\mathbf{W}_y \times \mathbf{N}}{\|\mathbf{W}_y \times \mathbf{N}\|_2} & \text{if } |N_x| < \frac{1}{64} \land |N_y| < \frac{1}{64} \\[8pt] \dfrac{\mathbf{W}_z \times \mathbf{N}}{\|\mathbf{W}_z \times \mathbf{N}\|_2} & \text{otherwise} \end{cases}, \qquad \mathbf{A}_y = \mathbf{N} \times \mathbf{A}_x$$

Every OCS coordinate $(x, y, z)$ maps deterministically to World Coordinates via $\mathbf{P}_{\text{wcs}} = x\mathbf{A}_x + y\mathbf{A}_y + z\mathbf{N}$. For $\mathbf{N} = (0, 0, -1)$, $\mathbf{A}_x = (-1, 0, 0)$ and $\mathbf{A}_y = (0, 1, 0)$, restoring mirrored bottom-face cutouts into alignment with top-face WCS geometry.

### 3. Duplicate Pruning & 2-Core Leaf-Peeling Pierce Count (`analyzeLaserCutTopology`)

1. **Snap-Grid Undirected Edge Hashing**: Endpoints quantize to tolerance grid $\tau = 0.05\text{ mm}$ so stacked forward/reverse CAD segments collapse in $O(E)$ before cycle time calculation.
2. **2-Core Leaf Peeling**: All degree-1 vertices are iteratively peeled up to their first degree-$\ge 3$ junction (`openPathCount++`), leaving clean Eulerian `2`-core closed contours (`closedLoopCount++`). Total beam pierces equal `closedLoopCount + openPathCount`.

### 4. Job-Shop Cycle Time & Cent-Exact RFQ Reconciliation (`calculateLaserPartQuote`)

$$t_{\text{part}} = \frac{L_{\text{mm}}}{v_{\text{mm/min}}} \cdot 60 + N_{\text{pierce}} \cdot t_{\text{pierce}}, \qquad C_{\text{direct}} = A_{\text{nested}} \cdot P_{\text{m}^2} + \frac{t_{\text{part}}}{3600} R_{\text{hr}} + N_{\text{pierce}} C_{\text{pierce}} + \frac{C_{\text{setup}}}{Q}$$

Unit sell price rounds once to integer cents (`unitPriceCents = round(rawUnit * 100)`), and line totals derive strictly as `lineTotalCents = unitPriceCents * Q`, guaranteeing zero penny discrepancy across UI tables, PDFs, and ERP CSVs.

| Material & Gauge | Laser Source | Typical Cut Speed | Pierce Dwell | Primary Cost Driver |
| :--- | :--- | :--- | :--- | :--- |
| Mild Steel `1.5 mm` (`16 ga`) | `3 kW` Fiber ($\text{N}_2$ / Air) | `6,800 mm/min` (`268 in/min`) | `0.25 s` | Sheet blank area & hole density |
| Mild Steel `3.0 mm` (`11 ga`) | `3 kW` Fiber ($\text{O}_2$ / $\text{N}_2$) | `3,400 mm/min` (`134 in/min`) | `0.55 s` | Balanced linear kerf + pierce dwell |
| Mild Steel `6.0 mm` (`1/4 in`) | `3–6 kW` Fiber ($\text{O}_2$) | `1,650 mm/min` (`65 in/min`) | `1.20 s` | Heavy $\text{O}_2$ pre-heat pierce cycle |
| `304` Stainless `2.0 mm` (`14 ga`) | `3 kW` Fiber (High-PSI $\text{N}_2$) | `4,600 mm/min` (`181 in/min`) | `0.40 s` | Alloy sheet cost & $\text{N}_2$ gas consumption |
| `5052-H32` Aluminum `3.0 mm` | `3–6 kW` Fiber ($\text{N}_2$) | `3,800 mm/min` (`150 in/min`) | `0.50 s` | Reflective pierce guard & $\text{N}_2$ assist |
| Cast Acrylic `3.0 mm` (`1/8 in`) | `130 W` $\text{CO}_2$ (Low Air) | `1,500 mm/min` (`59 in/min`) | `0.20 s` | Flame-polished slow linear feed |

---

## Production Browser Implementation (100% Client-Side CAD Parsing, Zero Signup)

- **[Laser Cutting Cost Calculator (DXF & SVG)](https://lasercuttingcostcalculator.com/)** — Drop 2D `.dxf` (`LINE`, `ARC`, `CIRCLE`, `LWPOLYLINE` bulge, `ELLIPSE`, `SPLINE`, `BLOCK`/`INSERT` OCS) and `.svg` files directly in your browser to inspect true cut path length, pierce count, open-loop kerf warnings, dark CAD blueprint previews, and instant sheet-metal or acrylic quotes without uploading CAD files to a cloud queue.
- **[Multi-Part Batch RFQ & White-Label Quote Exporter](https://lasercuttingcostcalculator.com/pricing/)** — Batch-quote up to 50 CAD parts with custom browser machine presets, client-facing White-Label PDF/HTML proposals (internal hourly rates & markup hidden), and formula-safe gross-margin CSV exports.

---

## Quick Start

```bash
git clone https://github.com/kaiyilu/dxf-laser-quote-math.git
cd dxf-laser-quote-math
npm test
npm run demo
```

## License

MIT © Kaiyi Lu
