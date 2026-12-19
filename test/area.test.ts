import { describe, expect, it } from "vitest";
import { boxToRings, decodeRings, encodeRings, pointInRings, ringsAreaKm2, ringsBBox, simplifyRing, simplifyRings } from "../src/model/area";
import { boundaryRings } from "../src/data/osm";
import { areaCheck } from "../src/analyze";
import { Grid, bufferBBox } from "../src/model/grid";
import { analyzeTerrain } from "../src/model/terrain";
import { score } from "../src/model/score";
import { BOX, sceneFeatures } from "./fixtures";
import type { LatLon } from "../src/model/grid";

describe("hunt area shapes", () => {
  it("measures boxes and holes", () => {
    const box = boxToRings({ south: 40, west: -89.01, north: 40.01, east: -89 });
    expect(ringsAreaKm2(box)).toBeCloseTo(1.1054 * 0.8528, 2);
    const hole: LatLon[] = [[40.004, -89.006], [40.004, -89.004], [40.006, -89.004], [40.006, -89.006]];
    expect(ringsAreaKm2([...box, hole])).toBeLessThan(ringsAreaKm2(box));
    expect(pointInRings(40.005, -89.005, [...box, hole])).toBe(false);
    expect(pointInRings(40.002, -89.002, [...box, hole])).toBe(true);
  });

  it("round-trips through the page link", () => {
    const r: LatLon[][] = [[[40.1, -89.1], [40.2, -89.1], [40.15, -89.0]]];
    expect(decodeRings(encodeRings(r))).toEqual(r);
    expect(decodeRings("garbage")).toBeNull();
  });

  it("simplifies a dense boundary but keeps its shape", () => {
    const ring: LatLon[] = [];
    for (let k = 0; k < 2000; k++) {
      const a = (k / 2000) * 2 * Math.PI;
      ring.push([40 + 0.01 * Math.sin(a), -89 + 0.013 * Math.cos(a)]);
    }
    const s = simplifyRings([ring], 200);
    expect(s[0].length).toBeLessThanOrEqual(200);
    expect(ringsAreaKm2(s)).toBeCloseTo(ringsAreaKm2([ring]), 1);
    expect(simplifyRing([[0, 0], [0, 1], [1, 1]], 5)).toHaveLength(3);
  });

  it("rejects areas that are too big or too spread out", () => {
    expect(areaCheck(boxToRings({ south: 40, west: -89.05, north: 40.03, east: -89 }))).toBeNull();
    expect(areaCheck(boxToRings({ south: 40, west: -89.2, north: 40.1, east: -89 }))).toMatch(/acres/);
    // A thin diagonal sliver: small area, huge bounding box.
    expect(areaCheck([[[40, -89.3], [40.001, -89.3], [40.2, -89.0], [40.199, -89.0]]])).toMatch(/spread out/);
  });

  it("reads a park boundary relation from Overpass", () => {
    const rings = boundaryRings({
      elements: [{ type: "relation", id: 1, members: [
        { type: "way", role: "outer", geometry: [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, { lat: 1, lon: 1 }] },
        { type: "way", role: "outer", geometry: [{ lat: 1, lon: 1 }, { lat: 1, lon: 0 }, { lat: 0, lon: 0 }] },
        { type: "node", role: "label" },
      ] }],
    } as never);
    expect(rings).toHaveLength(1);
    expect(ringsBBox(rings)).toEqual({ south: 0, west: 0, north: 1, east: 1 });
  });

  it("only picks spots inside a drawn shape", () => {
    // Triangle covering the west half of the box.
    const tri: LatLon[][] = [[[39.99, -89.21], [40.01, -89.21], [40.0, -89.2]]];
    const grid = Grid.forBBox(bufferBBox(BOX, 600), 20_000);
    const r = score({ grid, box: BOX, area: tri, features: sceneFeatures(), terrain: analyzeTerrain(grid, grid.field(180)), windFromDeg: 0, windMph: 8, sit: "evening", month: 12 });
    expect(r.spots.length).toBeGreaterThan(0);
    for (const s of r.spots) expect(pointInRings(s.lat, s.lon, tri)).toBe(true);
  });
});
