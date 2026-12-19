// Satellite land cover: Esri / Impact Observatory 10 m land cover from Sentinel-2
// (yearly, global, free). Unlike OpenStreetMap it covers every woodlot, brushy
// draw and field in rural Illinois.
// https://ic.imagery1.arcgis.com/arcgis/rest/services/Sentinel2_10m_LandCover/ImageServer

import type { Grid } from "../model/grid";

export const LANDCOVER_URL =
  "https://ic.imagery1.arcgis.com/arcgis/rest/services/Sentinel2_10m_LandCover/ImageServer/exportImage";

/** Class codes in the service. */
export const LC = {
  water: 1,
  trees: 2,
  flooded: 4, // flooded vegetation: marsh, swamp
  crops: 5,
  built: 7,
  bare: 8,
  snow: 9,
  clouds: 10,
  rangeland: 11, // grass, brush, CRP, prairie, pasture
} as const;

/** Fraction (0..1) of each class inside every grid cell. */
export interface LandCover {
  trees: Float32Array;
  flooded: Float32Array;
  crops: Float32Array;
  rangeland: Float32Array;
  water: Float32Array;
  built: Float32Array;
  year: number;
}

/** Samples per grid cell along each axis (about 7-10 m pixels for 20-30 m cells). */
const OVERSAMPLE = 3;

export function buildLandCoverUrl(grid: Grid, year: number): string {
  const b = grid.bbox;
  // The server keeps pixels square in degrees and stretches the box to fit the
  // image size, so the size must match the box's shape in degrees exactly.
  const lonSpan = b.east - b.west;
  const latSpan = b.north - b.south;
  let w = Math.min(4000, grid.cols * OVERSAMPLE);
  let h = Math.round((w * latSpan) / lonSpan);
  if (h > 4000) {
    h = 4000;
    w = Math.round((h * lonSpan) / latSpan);
  }
  const p = new URLSearchParams({
    bbox: [b.west, b.south, b.east, b.north].map((v) => v.toFixed(6)).join(","),
    bboxSR: "4326",
    imageSR: "4326",
    size: `${w},${h}`,
    format: "png",
    pixelType: "U8",
    interpolation: "RSP_NearestNeighbor",
    renderingRule: JSON.stringify({ rasterFunction: "None" }),
    time: `${Date.UTC(year, 0, 1)},${Date.UTC(year, 11, 31, 23, 59, 59)}`,
    f: "image",
  });
  return `${LANDCOVER_URL}?${p}`;
}

/**
 * Turns class pixels (one byte per pixel, row 0 = north) into per-cell class
 * fractions. Returns null if the pixels don't look like land-cover codes.
 */
export function landCoverFromClasses(grid: Grid, classes: Uint8Array, width: number, height: number, year: number): LandCover | null {
  const n = grid.size;
  const out: LandCover = {
    trees: new Float32Array(n),
    flooded: new Float32Array(n),
    crops: new Float32Array(n),
    rangeland: new Float32Array(n),
    water: new Float32Array(n),
    built: new Float32Array(n),
    year,
  };
  const count = new Float32Array(n);
  let valid = 0;
  let bad = 0;
  for (let y = 0; y < height; y++) {
    const r = Math.min(grid.rows - 1, Math.floor((y * grid.rows) / height));
    for (let x = 0; x < width; x++) {
      const v = classes[y * width + x];
      if (v === 0) continue; // no data
      if (v > 11 || v === 3 || v === 6) {
        bad++;
        continue;
      }
      valid++;
      const i = r * grid.cols + Math.min(grid.cols - 1, Math.floor((x * grid.cols) / width));
      count[i]++;
      if (v === LC.trees) out.trees[i]++;
      else if (v === LC.flooded) out.flooded[i]++;
      else if (v === LC.crops) out.crops[i]++;
      else if (v === LC.rangeland) out.rangeland[i]++;
      else if (v === LC.water) out.water[i]++;
      else if (v === LC.built) out.built[i]++;
    }
  }
  // A stretched or colorized image would show values outside the class list.
  if (valid === 0 || bad > valid * 0.05) return null;
  for (let i = 0; i < n; i++) {
    const c = count[i];
    if (!c) continue;
    out.trees[i] /= c;
    out.flooded[i] /= c;
    out.crops[i] /= c;
    out.rangeland[i] /= c;
    out.water[i] /= c;
    out.built[i] /= c;
  }
  return out;
}

async function fetchClasses(url: string, signal?: AbortSignal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`land cover server answered ${res.status}`);
  const blob = await res.blob();
  if (!blob.type.startsWith("image/")) throw new Error("land cover server returned an error");
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  const canvas = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available");
  ctx.drawImage(bmp, 0, 0);
  const img = ctx.getImageData(0, 0, bmp.width, bmp.height);
  const classes = new Uint8Array(bmp.width * bmp.height);
  for (let k = 0; k < classes.length; k++) classes[k] = img.data[k * 4 + 3] === 0 ? 0 : img.data[k * 4];
  return { classes, width: bmp.width, height: bmp.height };
}

/** Downloads land cover for the grid, newest year first. */
export async function loadLandCover(grid: Grid, signal?: AbortSignal, now = new Date()): Promise<LandCover> {
  let lastErr: unknown = new Error("no land cover for this area");
  // Each year's map is published the following spring.
  for (const year of [now.getUTCFullYear() - 1, now.getUTCFullYear() - 2, now.getUTCFullYear() - 3]) {
    try {
      const { classes, width, height } = await fetchClasses(buildLandCoverUrl(grid, year), signal);
      const lc = landCoverFromClasses(grid, classes, width, height, year);
      if (lc) return lc;
      lastErr = new Error("land cover image could not be read");
    } catch (e) {
      if (signal?.aborted) throw e;
      lastErr = e;
    }
  }
  throw lastErr;
}
