// Terrain derivatives from an elevation grid: slope, aspect and topographic position.

import { Grid, boxMean } from "./grid";

export interface Terrain {
  /** Slope in degrees. */
  slope: Float32Array;
  /** Direction the slope faces (downhill), degrees clockwise from north. NaN on flat ground. */
  aspect: Float32Array;
  /** Topographic position at ~150 m (z-score): + ridges, knobs and upper slopes, - draws and bottoms. */
  tpiSmall: Float32Array;
  /** Topographic position at ~500 m (z-score). */
  tpiLarge: Float32Array;
  /** Mean slope over ~100 m (degrees), used to find benches. */
  slopeAround: Float32Array;
  /** 0..1, how much the terrain varies in this area (flat Illinois farm country ~0, river bluffs ~1). */
  relief: number;
}

export function analyzeTerrain(grid: Grid, elev: Float32Array): Terrain {
  const { rows, cols, cellM } = grid;
  const n = rows * cols;
  const slope = new Float32Array(n);
  const aspect = new Float32Array(n);
  const at = (r: number, c: number) => elev[Math.min(rows - 1, Math.max(0, r)) * cols + Math.min(cols - 1, Math.max(0, c))];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      // Horn's method; dzdx positive = rises to the east, dzdy positive = rises to the north.
      const a = at(r - 1, c - 1), b = at(r - 1, c), cc = at(r - 1, c + 1);
      const d = at(r, c - 1), f = at(r, c + 1);
      const g = at(r + 1, c - 1), h = at(r + 1, c), k = at(r + 1, c + 1);
      const dzdx = (cc + 2 * f + k - (a + 2 * d + g)) / (8 * cellM);
      const dzdy = (a + 2 * b + cc - (g + 2 * h + k)) / (8 * cellM);
      const i = r * cols + c;
      const grad = Math.hypot(dzdx, dzdy);
      slope[i] = (Math.atan(grad) * 180) / Math.PI;
      // Downhill direction is opposite the gradient.
      aspect[i] = grad < 0.01 ? NaN : ((Math.atan2(-dzdx, -dzdy) * 180) / Math.PI + 360) % 360;
    }

  const tpi = (radiusM: number) => {
    const r = Math.max(1, Math.round(radiusM / cellM));
    const mean = boxMean(grid, elev, r);
    const diff = new Float32Array(n);
    let ss = 0;
    for (let i = 0; i < n; i++) {
      diff[i] = elev[i] - mean[i];
      ss += diff[i] * diff[i];
    }
    const sd = Math.max(0.5, Math.sqrt(ss / n));
    for (let i = 0; i < n; i++) diff[i] = Math.max(-3, Math.min(3, diff[i] / sd));
    return { z: diff, sd };
  };
  const small = tpi(150);
  const large = tpi(500);
  const slopeAround = boxMean(grid, slope, Math.max(1, Math.round(100 / cellM)));

  // Relief: spread of elevation in meters. Under ~3 m is flat; 25 m+ is real terrain.
  let lo = Infinity, hi = -Infinity;
  const sorted = Array.from(elev).filter((v) => !Number.isNaN(v)).sort((x, y) => x - y);
  if (sorted.length) {
    lo = sorted[Math.floor(sorted.length * 0.05)];
    hi = sorted[Math.floor(sorted.length * 0.95)];
  }
  const relief = Number.isFinite(hi - lo) ? Math.min(1, Math.max(0, (hi - lo - 3) / 22)) : 0;
  return { slope, aspect, tpiSmall: small.z, tpiLarge: large.z, slopeAround, relief };
}
