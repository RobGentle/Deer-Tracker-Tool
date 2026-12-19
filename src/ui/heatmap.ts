// Paints a score layer into a canvas image for a Leaflet image overlay.

import type { Grid } from "../model/grid";

type RGB = [number, number, number];

// One-hue ramps, light (low) to dark (high).
const ORANGE: RGB[] = [
  [253, 224, 204],
  [249, 170, 120],
  [244, 114, 48],
  [196, 78, 20],
  [138, 50, 7],
];
const BLUE: RGB[] = [
  [204, 227, 253],
  [132, 185, 243],
  [51, 140, 237],
  [27, 100, 190],
  [14, 61, 126],
];

export const RAMPS = { orange: ORANGE, blue: BLUE };

export function rampColor(ramp: RGB[], t: number): RGB {
  const x = Math.min(1, Math.max(0, t)) * (ramp.length - 1);
  const k = Math.min(ramp.length - 2, Math.floor(x));
  const f = x - k;
  const a = ramp[k];
  const b = ramp[k + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

export function rampCss(ramp: RGB[]): string {
  return `linear-gradient(to right, ${ramp.map((c) => `rgb(${c.join(",")})`).join(", ")})`;
}

/**
 * Returns a PNG data URL. Values below `floor` are transparent so the imagery
 * shows through; `mask` hides cells (e.g. outside the box).
 */
export function renderLayer(
  grid: Grid,
  values: Float32Array,
  ramp: RGB[],
  opts: { floor?: number; mask?: (i: number) => boolean; gamma?: number } = {},
): string {
  const floor = opts.floor ?? 0.15;
  const gamma = opts.gamma ?? 1;
  const canvas = document.createElement("canvas");
  canvas.width = grid.cols;
  canvas.height = grid.rows;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(grid.cols, grid.rows);
  for (let i = 0; i < grid.size; i++) {
    const v = values[i];
    const k = i * 4;
    if ((opts.mask && !opts.mask(i)) || !(v > floor)) {
      img.data[k + 3] = 0;
      continue;
    }
    const t = Math.pow((v - floor) / (1 - floor), gamma);
    const [r, g, b] = rampColor(ramp, t);
    img.data[k] = r;
    img.data[k + 1] = g;
    img.data[k + 2] = b;
    img.data[k + 3] = Math.round(110 + 145 * t);
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/png");
}
