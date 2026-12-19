import { describe, expect, it } from "vitest";
import { Grid, bufferBBox } from "../src/model/grid";
import { analyzeTerrain } from "../src/model/terrain";
import { score } from "../src/model/score";
import { LC, buildLandCoverUrl, landCoverFromClasses } from "../src/data/landcover";
import type { Feature } from "../src/data/osm";
import { BOX } from "./fixtures";

const grid = Grid.forBBox(bufferBBox(BOX, 600), 20_000);

/** Class image at 3x grid resolution from a function of lat. */
function classImage(classAt: (lat: number, lon: number) => number) {
  const w = grid.cols * 3, h = grid.rows * 3;
  const px = new Uint8Array(w * h);
  const b = grid.bbox;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const lat = b.north - ((y + 0.5) / h) * (b.north - b.south);
      const lon = b.west + ((x + 0.5) / w) * (b.east - b.west);
      px[y * w + x] = classAt(lat, lon);
    }
  return { px, w, h };
}

describe("satellite land cover", () => {
  it("asks for raw classes with square-degree pixels", () => {
    const u = new URL(buildLandCoverUrl(grid, 2025));
    const [w, h] = u.searchParams.get("size")!.split(",").map(Number);
    const b = grid.bbox;
    expect(w).toBe(grid.cols * 3);
    // Square pixels in degrees, or the server stretches the box.
    expect(Math.abs(w / h - (b.east - b.west) / (b.north - b.south))).toBeLessThan(0.01);
    expect(u.searchParams.get("renderingRule")).toContain('"None"');
    expect(u.searchParams.get("bboxSR")).toBe("4326");
  });

  it("turns class pixels into per-cell fractions", () => {
    const { px, w, h } = classImage((lat) => (lat > 40.0 ? LC.trees : LC.crops));
    const lc = landCoverFromClasses(grid, px, w, h, 2025)!;
    expect(lc.trees[grid.indexOf(40.01, -89.2)]).toBe(1);
    expect(lc.crops[grid.indexOf(39.99, -89.2)]).toBe(1);
    expect(lc.trees[grid.indexOf(39.99, -89.2)]).toBe(0);
  });

  it("rejects images that aren't class codes (e.g. a colorized picture)", () => {
    const { px, w, h } = classImage(() => 200);
    expect(landCoverFromClasses(grid, px, w, h, 2025)).toBeNull();
  });

  it("finds spots from land cover alone when OpenStreetMap has no woods (Mackinaw River case)", () => {
    // Timber north with a brushy draw, crops south, only a road from OSM.
    const { px, w, h } = classImage((lat, lon) =>
      lat > 40.0 ? (Math.abs(lon + 89.205) < 0.001 ? LC.rangeland : LC.trees) : LC.crops,
    );
    const lc = landCoverFromClasses(grid, px, w, h, 2025)!;
    const features: Feature[] = [{ kind: "road_minor", geom: "line", rings: [[[39.98, -89.186], [40.02, -89.186]]] }];
    const r = score({ grid, box: BOX, features, terrain: analyzeTerrain(grid, grid.field(200)), windFromDeg: 0, windMph: 8, sit: "evening", month: 12, landCover: lc });
    expect(r.spots).toHaveLength(5);
    expect(Math.abs(r.spots[0].lat - 40.0) * 110_540).toBeLessThan(200);
    expect(r.notes.join(" ")).not.toMatch(/little woods/);
  });

  it("still ranks spots in solid timber with no mapped food", () => {
    const { px, w, h } = classImage((_lat, lon) => (Math.abs(lon + 89.2) < 0.0015 ? LC.rangeland : LC.trees));
    const lc = landCoverFromClasses(grid, px, w, h, 2025)!;
    const r = score({ grid, box: BOX, features: [], terrain: analyzeTerrain(grid, grid.field(200)), windFromDeg: 270, windMph: 6, sit: "morning", month: 11, landCover: lc });
    expect(r.spots.length).toBeGreaterThan(0);
  });
});
