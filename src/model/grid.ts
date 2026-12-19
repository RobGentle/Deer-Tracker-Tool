// Raster grid over a lat/lon box, plus the raster tools the scorer needs:
// polygon and line burning, Euclidean distance transforms and box blurs.

export interface BBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

export type LatLon = [number, number];

const M_PER_DEG_LAT = 110_540;
const M_PER_DEG_LON_EQ = 111_320;

export function bboxAreaKm2(b: BBox): number {
  const midLat = (b.north + b.south) / 2;
  const h = (b.north - b.south) * M_PER_DEG_LAT;
  const w = (b.east - b.west) * M_PER_DEG_LON_EQ * Math.cos((midLat * Math.PI) / 180);
  return (h * w) / 1e6;
}

/** Grows a box by `meters` on every side. */
export function bufferBBox(b: BBox, meters: number): BBox {
  const midLat = (b.north + b.south) / 2;
  const dLat = meters / M_PER_DEG_LAT;
  const dLon = meters / (M_PER_DEG_LON_EQ * Math.cos((midLat * Math.PI) / 180));
  return { south: b.south - dLat, north: b.north + dLat, west: b.west - dLon, east: b.east + dLon };
}

/**
 * A north-up grid. Row 0 is the north edge, column 0 the west edge.
 * Cell (r, c) covers [north - (r+1)*dLat, north - r*dLat] x [west + c*dLon, west + (c+1)*dLon].
 */
export class Grid {
  readonly rows: number;
  readonly cols: number;
  readonly cellM: number;
  readonly bbox: BBox;
  readonly dLat: number;
  readonly dLon: number;

  constructor(bbox: BBox, cellM: number) {
    const midLat = (bbox.north + bbox.south) / 2;
    this.cellM = cellM;
    this.dLat = cellM / M_PER_DEG_LAT;
    this.dLon = cellM / (M_PER_DEG_LON_EQ * Math.cos((midLat * Math.PI) / 180));
    this.rows = Math.max(1, Math.ceil((bbox.north - bbox.south) / this.dLat));
    this.cols = Math.max(1, Math.ceil((bbox.east - bbox.west) / this.dLon));
    // Snap the box to whole cells so the overlay lines up exactly.
    this.bbox = {
      north: bbox.north,
      west: bbox.west,
      south: bbox.north - this.rows * this.dLat,
      east: bbox.west + this.cols * this.dLon,
    };
  }

  get size(): number {
    return this.rows * this.cols;
  }

  field(fill = 0): Float32Array {
    const f = new Float32Array(this.size);
    if (fill !== 0) f.fill(fill);
    return f;
  }

  /** Fractional column/row of a lat/lon (cell centers sit at .5). */
  toColRow(lat: number, lon: number): [number, number] {
    return [(lon - this.bbox.west) / this.dLon, (this.bbox.north - lat) / this.dLat];
  }

  cellCenter(i: number): LatLon {
    const r = Math.floor(i / this.cols);
    const c = i - r * this.cols;
    return [this.bbox.north - (r + 0.5) * this.dLat, this.bbox.west + (c + 0.5) * this.dLon];
  }

  indexOf(lat: number, lon: number): number {
    const [c, r] = this.toColRow(lat, lon);
    const ci = Math.floor(c);
    const ri = Math.floor(r);
    if (ci < 0 || ri < 0 || ci >= this.cols || ri >= this.rows) return -1;
    return ri * this.cols + ci;
  }

  /** Picks a cell size that keeps the grid under `maxCells`, never finer than `minCellM`. */
  static forBBox(b: BBox, maxCells = 45_000, minCellM = 20): Grid {
    const areaM2 = bboxAreaKm2(b) * 1e6;
    const cell = Math.max(minCellM, Math.sqrt(areaM2 / maxCells));
    return new Grid(b, Math.round(cell));
  }
}

/**
 * Burns polygons (outer and inner rings, even-odd rule) into `target`, keeping
 * the max of the existing value and `value` for every cell whose center is inside.
 */
export function burnPolygon(grid: Grid, rings: LatLon[][], value: number, target: Float32Array): void {
  // Convert to fractional grid coords once.
  const pts = rings.map((ring) => ring.map(([lat, lon]) => grid.toColRow(lat, lon)));
  let minR = Infinity;
  let maxR = -Infinity;
  for (const ring of pts)
    for (const [, r] of ring) {
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
    }
  const r0 = Math.max(0, Math.floor(minR));
  const r1 = Math.min(grid.rows - 1, Math.ceil(maxR));
  const xs: number[] = [];
  for (let r = r0; r <= r1; r++) {
    const y = r + 0.5;
    xs.length = 0;
    for (const ring of pts) {
      const n = ring.length;
      for (let k = 0; k < n; k++) {
        const [xa, ya] = ring[k];
        const [xb, yb] = ring[(k + 1) % n];
        if (ya <= y !== yb <= y) xs.push(xa + ((y - ya) / (yb - ya)) * (xb - xa));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const c0 = Math.max(0, Math.ceil(xs[k] - 0.5));
      const c1 = Math.min(grid.cols - 1, Math.floor(xs[k + 1] - 0.5));
      const base = r * grid.cols;
      for (let c = c0; c <= c1; c++) if (target[base + c] < value) target[base + c] = value;
    }
  }
}

/** Burns a polyline into `target` (cells it passes through), max-combining `value`. */
export function burnLine(grid: Grid, line: LatLon[], value: number, target: Float32Array): void {
  for (let k = 0; k + 1 < line.length; k++) {
    const [x0, y0] = grid.toColRow(line[k][0], line[k][1]);
    const [x1, y1] = grid.toColRow(line[k + 1][0], line[k + 1][1]);
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const c = Math.floor(x0 + (x1 - x0) * t);
      const r = Math.floor(y0 + (y1 - y0) * t);
      if (c < 0 || r < 0 || c >= grid.cols || r >= grid.rows) continue;
      const i = r * grid.cols + c;
      if (target[i] < value) target[i] = value;
    }
  }
}

export function burnPoint(grid: Grid, p: LatLon, value: number, target: Float32Array): void {
  const i = grid.indexOf(p[0], p[1]);
  if (i >= 0 && target[i] < value) target[i] = value;
}

export interface DistanceResult {
  /** Distance in meters to the nearest source cell (Infinity when there is none). */
  dist: Float32Array;
  /** Index of the nearest source cell, or -1. */
  nearest: Int32Array;
}

/**
 * Euclidean distance transform by nearest-source propagation (two raster passes,
 * repeated once). Sources are cells where `isSource(i)` is true.
 */
export function distanceTransform(grid: Grid, isSource: (i: number) => boolean): DistanceResult {
  const { rows, cols, cellM } = grid;
  const n = rows * cols;
  const nearest = new Int32Array(n).fill(-1);
  const d2 = new Float64Array(n).fill(Infinity);
  for (let i = 0; i < n; i++)
    if (isSource(i)) {
      nearest[i] = i;
      d2[i] = 0;
    }
  const tryFrom = (i: number, r: number, c: number, j: number) => {
    const s = nearest[j];
    if (s < 0) return;
    const sr = Math.floor(s / cols);
    const sc = s - sr * cols;
    const dd = (sr - r) * (sr - r) + (sc - c) * (sc - c);
    if (dd < d2[i]) {
      d2[i] = dd;
      nearest[i] = s;
    }
  };
  for (let iter = 0; iter < 2; iter++) {
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (c > 0) tryFrom(i, r, c, i - 1);
        if (r > 0) {
          tryFrom(i, r, c, i - cols);
          if (c > 0) tryFrom(i, r, c, i - cols - 1);
          if (c < cols - 1) tryFrom(i, r, c, i - cols + 1);
        }
      }
      for (let c = cols - 2; c >= 0; c--) tryFrom(r * cols + c, r, c, r * cols + c + 1);
    }
    for (let r = rows - 1; r >= 0; r--) {
      for (let c = cols - 1; c >= 0; c--) {
        const i = r * cols + c;
        if (c < cols - 1) tryFrom(i, r, c, i + 1);
        if (r < rows - 1) {
          tryFrom(i, r, c, i + cols);
          if (c > 0) tryFrom(i, r, c, i + cols - 1);
          if (c < cols - 1) tryFrom(i, r, c, i + cols + 1);
        }
      }
      for (let c = 1; c < cols; c++) tryFrom(r * cols + c, r, c, r * cols + c - 1);
    }
  }
  const dist = new Float32Array(n);
  for (let i = 0; i < n; i++) dist[i] = Math.sqrt(d2[i]) * cellM;
  return { dist, nearest };
}

/** Mean of `f` over a (2r+1)x(2r+1) window, edges handled by shrinking the window. */
export function boxMean(grid: Grid, f: Float32Array, r: number): Float32Array {
  const { rows, cols } = grid;
  const W = cols + 1;
  const sat = new Float64Array((rows + 1) * W);
  for (let y = 0; y < rows; y++) {
    let rowSum = 0;
    for (let x = 0; x < cols; x++) {
      rowSum += f[y * cols + x];
      sat[(y + 1) * W + x + 1] = sat[y * W + x + 1] + rowSum;
    }
  }
  const out = new Float32Array(rows * cols);
  for (let y = 0; y < rows; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(rows, y + r + 1);
    for (let x = 0; x < cols; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(cols, x + r + 1);
      const s = sat[y1 * W + x1] - sat[y0 * W + x1] - sat[y1 * W + x0] + sat[y0 * W + x0];
      out[y * cols + x] = s / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}

/** Approximate Gaussian blur with standard deviation `sigmaM` meters (three box passes). */
export function blur(grid: Grid, f: Float32Array, sigmaM: number): Float32Array {
  const sigma = sigmaM / grid.cellM;
  const r = Math.max(1, Math.round(Math.sqrt((12 * sigma * sigma) / 3 + 1) / 2));
  return boxMean(grid, boxMean(grid, boxMean(grid, f, r), r), r);
}

/** Max of `f` within radius `rM` meters (square window). */
export function localMax(grid: Grid, f: Float32Array, rM: number): Float32Array {
  const r = Math.max(0, Math.round(rM / grid.cellM));
  const { rows, cols } = grid;
  const tmp = new Float32Array(rows * cols);
  const out = new Float32Array(rows * cols);
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      let m = -Infinity;
      for (let k = Math.max(0, x - r); k <= Math.min(cols - 1, x + r); k++) m = Math.max(m, f[y * cols + k]);
      tmp[y * cols + x] = m;
    }
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      let m = -Infinity;
      for (let k = Math.max(0, y - r); k <= Math.min(rows - 1, y + r); k++) m = Math.max(m, tmp[k * cols + x]);
      out[y * cols + x] = m;
    }
  return out;
}

/** Value at quantile q (0..1) of the given cells, ignoring NaN. */
export function quantile(f: Float32Array, q: number, mask?: (i: number) => boolean): number {
  const vals: number[] = [];
  for (let i = 0; i < f.length; i++) if ((!mask || mask(i)) && !Number.isNaN(f[i])) vals.push(f[i]);
  if (!vals.length) return 0;
  vals.sort((a, b) => a - b);
  return vals[Math.min(vals.length - 1, Math.floor(q * vals.length))];
}

/** Scales `f` in place so its q-quantile becomes 1, then clamps to [0, 1]. */
export function normalize(f: Float32Array, q = 0.98, mask?: (i: number) => boolean): Float32Array {
  const top = quantile(f, q, mask);
  const s = top > 1e-9 ? 1 / top : 0;
  for (let i = 0; i < f.length; i++) f[i] = Math.min(1, Math.max(0, f[i] * s));
  return f;
}

export const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
