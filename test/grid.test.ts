import { describe, expect, it } from "vitest";
import { Grid, bboxAreaKm2, blur, burnLine, burnPolygon, distanceTransform, bufferBBox } from "../src/model/grid";
import { decodeTerrarium, loadElevation } from "../src/data/elevation";
import { analyzeTerrain } from "../src/model/terrain";

const BOX = { south: 40, west: -89.01, north: 40.01, east: -89 };

describe("Grid", () => {
  it("sizes cells to the box and round-trips cell centers", () => {
    const g = new Grid(BOX, 25);
    expect(g.rows).toBe(Math.ceil(1105.4 / 25));
    const i = 7 * g.cols + 11;
    const [lat, lon] = g.cellCenter(i);
    expect(g.indexOf(lat, lon)).toBe(i);
  });

  it("caps the cell count for big boxes", () => {
    const big = { south: 40, west: -89.1, north: 40.05, east: -89 };
    const g = Grid.forBBox(big, 10_000);
    expect(g.size).toBeLessThan(11_000);
    expect(bboxAreaKm2(big)).toBeCloseTo(47.3, 0);
  });

  it("buffers a box by meters", () => {
    const b = bufferBBox(BOX, 1000);
    expect((b.north - BOX.north) * 110_540).toBeCloseTo(1000, 0);
  });
});

describe("burning features", () => {
  it("fills a polygon with a hole using even-odd", () => {
    const g = new Grid(BOX, 10);
    const f = g.field();
    const outer: [number, number][] = [[40.002, -89.008], [40.002, -89.002], [40.008, -89.002], [40.008, -89.008]];
    const inner: [number, number][] = [[40.004, -89.006], [40.004, -89.004], [40.006, -89.004], [40.006, -89.006]];
    burnPolygon(g, [outer, inner], 1, f);
    expect(f[g.indexOf(40.003, -89.003)]).toBe(1);
    expect(f[g.indexOf(40.005, -89.005)]).toBe(0);
    expect(f[g.indexOf(40.009, -89.009)]).toBe(0);
  });

  it("draws a line without gaps", () => {
    const g = new Grid(BOX, 10);
    const f = g.field();
    burnLine(g, [[40.0005, -89.0095], [40.0095, -89.0005]], 1, f);
    const d = distanceTransform(g, (i) => f[i] > 0);
    // Every cell on the diagonal should be within one cell of the line.
    for (let k = 0; k < 9; k++) {
      const lat = 40.001 + k * 0.001;
      const lon = -89.009 + k * 0.001;
      expect(d.dist[g.indexOf(lat, lon)]).toBeLessThanOrEqual(15);
    }
  });
});

describe("distanceTransform", () => {
  it("matches true Euclidean distance and reports the nearest source", () => {
    const g = new Grid(BOX, 10);
    const src = 20 * g.cols + 30;
    const d = distanceTransform(g, (i) => i === src);
    const far = 60 * g.cols + 70;
    expect(d.dist[far]).toBeCloseTo(Math.hypot(40, 40) * 10, 3);
    expect(d.nearest[far]).toBe(src);
  });
});

describe("blur", () => {
  it("keeps the total roughly constant away from the edges", () => {
    const g = new Grid(BOX, 10);
    const f = g.field();
    f[50 * g.cols + 50] = 1;
    const b = blur(g, f, 40);
    let sum = 0;
    for (const v of b) sum += v;
    expect(sum).toBeCloseTo(1, 2);
    expect(b[50 * g.cols + 50]).toBeGreaterThan(b[50 * g.cols + 56]);
  });
});

describe("elevation and terrain", () => {
  it("decodes Terrarium pixels", () => {
    expect(decodeTerrarium(128, 0, 0)).toBe(0);
    expect(decodeTerrarium(128, 200, 128)).toBe(200.5);
  });

  it("samples tiles and finds a south-facing slope", async () => {
    // Fake tiles: elevation rises going north.
    const loader = async (_z: number, _x: number, y: number) => {
      const data = new Uint8Array(256 * 256 * 4);
      for (let py = 0; py < 256; py++)
        for (let px = 0; px < 256; px++) {
          const e = 5000 - ((y - 380) * 256 + py) * 5; // 5 m drop per pixel going south
          const v = e + 32768;
          const k = (py * 256 + px) * 4;
          data[k] = Math.floor(v / 256);
          data[k + 1] = Math.floor(v % 256);
          data[k + 2] = Math.round((v % 1) * 256);
          data[k + 3] = 255;
        }
      return { width: 256, height: 256, data };
    };
    const g = new Grid(BOX, 30);
    const elev = await loadElevation(g, loader, 10);
    expect(elev[0]).toBeGreaterThan(elev[g.size - 1]);
    const t = analyzeTerrain(g, elev);
    const mid = Math.floor(g.rows / 2) * g.cols + Math.floor(g.cols / 2);
    expect(t.slope[mid]).toBeGreaterThan(0);
    expect(Math.abs(t.aspect[mid] - 180)).toBeLessThan(5);
  });
});
