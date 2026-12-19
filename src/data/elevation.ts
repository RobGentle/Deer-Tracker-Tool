// Elevation from the free AWS Terrain Tiles (Terrarium PNG encoding).
// At zoom 14 a pixel is about 7 m in Illinois, sourced from USGS 3DEP in the US.
// https://registry.opendata.aws/terrain-tiles/

import { Grid } from "../model/grid";

export const TERRARIUM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
export const TILE_ZOOM = 14;

export interface Pixels {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

export type TileLoader = (z: number, x: number, y: number) => Promise<Pixels>;

function lonToTileX(lon: number, z: number): number {
  return ((lon + 180) / 360) * 2 ** z;
}

function latToTileY(lat: number, z: number): number {
  const rad = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 2 ** z;
}

export function decodeTerrarium(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

/** Browser loader: fetches a PNG and reads its pixels through a canvas. */
export const browserTileLoader: TileLoader = async (z, x, y) => {
  const url = TERRARIUM_URL.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Elevation tile ${z}/${x}/${y} failed (${res.status})`);
  const bmp = await createImageBitmap(await res.blob());
  const canvas = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available");
  ctx.drawImage(bmp, 0, 0);
  const img = ctx.getImageData(0, 0, bmp.width, bmp.height);
  return { width: img.width, height: img.height, data: img.data };
};

/** Samples elevation (meters) at every cell center of `grid`, bilinear between pixels. */
export async function loadElevation(grid: Grid, loader: TileLoader = browserTileLoader, z = TILE_ZOOM): Promise<Float32Array> {
  const { bbox } = grid;
  const x0 = Math.floor(lonToTileX(bbox.west, z));
  const x1 = Math.floor(lonToTileX(bbox.east, z));
  const y0 = Math.floor(latToTileY(bbox.north, z));
  const y1 = Math.floor(latToTileY(bbox.south, z));
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) throw new Error("Area is too large for elevation download");

  const tiles = new Map<string, Pixels>();
  const jobs: Promise<void>[] = [];
  for (let x = x0; x <= x1; x++)
    for (let y = y0; y <= y1; y++)
      jobs.push(loader(z, x, y).then((p) => void tiles.set(`${x}/${y}`, p)));
  await Promise.all(jobs);

  const pixelAt = (gx: number, gy: number): number => {
    const tx = Math.floor(gx / 256);
    const ty = Math.floor(gy / 256);
    const t = tiles.get(`${Math.min(x1, Math.max(x0, tx))}/${Math.min(y1, Math.max(y0, ty))}`);
    if (!t) return NaN;
    const px = Math.min(t.width - 1, Math.max(0, Math.floor(gx - tx * 256)));
    const py = Math.min(t.height - 1, Math.max(0, Math.floor(gy - ty * 256)));
    const k = (py * t.width + px) * 4;
    return decodeTerrarium(t.data[k], t.data[k + 1], t.data[k + 2]);
  };

  const out = grid.field();
  for (let i = 0; i < grid.size; i++) {
    const [lat, lon] = grid.cellCenter(i);
    const gx = lonToTileX(lon, z) * 256 - 0.5;
    const gy = latToTileY(lat, z) * 256 - 0.5;
    const fx = Math.floor(gx);
    const fy = Math.floor(gy);
    const ax = gx - fx;
    const ay = gy - fy;
    const a = pixelAt(fx, fy);
    const b = pixelAt(fx + 1, fy);
    const c = pixelAt(fx, fy + 1);
    const d = pixelAt(fx + 1, fy + 1);
    out[i] = (a * (1 - ax) + b * ax) * (1 - ay) + (c * (1 - ax) + d * ax) * ay;
  }
  return out;
}
