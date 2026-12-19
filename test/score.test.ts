import { describe, expect, it } from "vitest";
import { Grid, bufferBBox } from "../src/model/grid";
import { analyzeTerrain } from "../src/model/terrain";
import { angleDiff, compass, score, seasonFor, type Sit } from "../src/model/score";
import { BOX, sceneFeatures } from "./fixtures";

function run(windFromDeg: number, sit: Sit = "evening", month = 12) {
  const grid = Grid.forBBox(bufferBBox(BOX, 600), 20_000);
  const terrain = analyzeTerrain(grid, grid.field(180)); // flat ground
  return { grid, ...score({ grid, box: BOX, features: sceneFeatures(), terrain, windFromDeg, windMph: 8, sit, month }) };
}

const at = (grid: Grid, f: Float32Array, lat: number, lon: number) => f[grid.indexOf(lat, lon)];

describe("helpers", () => {
  it("compass and angles", () => {
    expect(compass(0)).toBe("N");
    expect(compass(350)).toBe("N");
    expect(compass(225)).toBe("SW");
    expect(angleDiff(350, 10)).toBe(20);
    expect(angleDiff(90, 270)).toBe(180);
  });
  it("seasons", () => {
    expect(seasonFor(10)).toBe("early");
    expect(seasonFor(11)).toBe("rut");
    expect(seasonFor(12)).toBe("late");
    expect(seasonFor(1)).toBe("late");
  });
});

describe("habitat layers", () => {
  const r = run(0);
  it("puts bedding in the timber interior, away from the road", () => {
    const interior = at(r.grid, r.layers.bedding, 40.012, -89.205);
    const nearRoad = at(r.grid, r.layers.bedding, 40.012, -89.1865);
    const field = at(r.grid, r.layers.bedding, 39.992, -89.21);
    expect(interior).toBeGreaterThan(0.5);
    expect(interior).toBeGreaterThan(nearRoad);
    expect(field).toBe(0);
  });
  it("puts food in the fields, strongest next to cover", () => {
    const edge = at(r.grid, r.layers.food, 39.9995, -89.21);
    const middle = at(r.grid, r.layers.food, 39.987, -89.21);
    expect(edge).toBeGreaterThan(middle);
    expect(at(r.grid, r.layers.food, 40.012, -89.205)).toBeLessThan(0.2);
  });
  it("rates pressure highest at the road and parking", () => {
    expect(at(r.grid, r.layers.pressure, 40.004, -89.187)).toBeGreaterThan(0.8);
    expect(at(r.grid, r.layers.pressure, 40.008, -89.208)).toBeLessThan(0.5);
  });
});

describe("ground spots", () => {
  it("returns five well-separated spots inside the box", () => {
    const { spots } = run(0);
    expect(spots).toHaveLength(5);
    for (const s of spots) {
      expect(s.lat).toBeLessThanOrEqual(BOX.north);
      expect(s.lat).toBeGreaterThanOrEqual(BOX.south);
      expect(s.lon).toBeGreaterThanOrEqual(BOX.west);
      expect(s.lon).toBeLessThanOrEqual(BOX.east);
      expect(s.reasons.length).toBeGreaterThan(0);
    }
    expect(spots[0].score).toBeGreaterThanOrEqual(spots[4].score);
  });

  it("favors the timber edge and fence row over the middle of the field", () => {
    const { spots } = run(0);
    const best = spots[0];
    // Timber edge is at 40.000; best spot should be within ~150 m of it, or on the fence row.
    const nearEdge = Math.abs(best.lat - 40.0) * 110_540 < 150;
    const onFenceRow = Math.abs(best.lon + 89.1995) * 85_000 < 60;
    expect(nearEdge || onFenceRow).toBe(true);
  });

  it("keeps out of the 300 ft safety zone around the farmhouse", () => {
    const r = run(0);
    const houseCell = r.grid.indexOf(39.99065, -89.2093);
    expect(r.layers.stand[houseCell]).toBe(0);
    for (const s of r.spots) {
      const dy = (s.lat - 39.99065) * 110_540;
      const dx = (s.lon + 89.2093) * 85_300;
      expect(Math.hypot(dx, dy)).toBeGreaterThan(92);
    }
  });

  it("an evening north wind (scent blowing to the field) beats a south wind (scent into the timber)", () => {
    const north = run(0, "evening");
    const south = run(180, "evening");
    const avg = (r: ReturnType<typeof run>) => r.spots.reduce((s, x) => s + x.windSafety, 0) / r.spots.length;
    expect(avg(north)).toBeGreaterThan(avg(south));
    // The timber-edge spots should list north-ish winds as good.
    const edge = north.spots.find((s) => Math.abs(s.lat - 40.0) * 110_540 < 150);
    expect(edge?.goodWinds.some((w) => ["N", "NE", "NW", "E", "W"].includes(w))).toBe(true);
    expect(edge?.goodWinds).not.toContain("S");
  });

  it("explains spots in plain words", () => {
    const { spots } = run(0);
    const all = spots.flatMap((s) => s.reasons).join(" | ");
    expect(all).toMatch(/edge|strip|creek/i);
    expect(all).toMatch(/Food/);
  });
});
