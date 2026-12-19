import { describe, expect, it } from "vitest";
import { buildQuery, classify, parseOverpass, stitchRings } from "../src/data/osm";
import { averageWind, parseForecast, type HourWeather } from "../src/data/weather";
import { rateDay, sitHours, sunTimes } from "../src/model/movement";

describe("OpenStreetMap features", () => {
  it("classifies the habitat and pressure tags that matter", () => {
    expect(classify({ landuse: "forest" })).toBe("wood");
    expect(classify({ natural: "wetland", wetland: "marsh" })).toBe("wetland");
    expect(classify({ landuse: "farmland" })).toBe("farmland");
    expect(classify({ highway: "track" })).toBe("road_track");
    expect(classify({ highway: "path" })).toBe("trail");
    expect(classify({ highway: "secondary" })).toBe("road_major");
    expect(classify({ amenity: "parking" })).toBe("parking");
    expect(classify({ natural: "tree_row" })).toBe("tree_row");
    expect(classify({ shop: "bakery" })).toBeNull();
  });

  it("builds a bounded Overpass query", () => {
    const q = buildQuery({ south: 40, west: -89.2, north: 40.1, east: -89.1 });
    expect(q).toContain("40.000000,-89.200000,40.100000,-89.100000");
    expect(q).toContain("out geom;");
  });

  it("stitches multipolygon member ways into closed rings", () => {
    const rings = stitchRings([
      [[0, 0], [0, 1]],
      [[1, 1], [0, 1]], // reversed
      [[1, 1], [1, 0], [0, 0]],
    ]);
    expect(rings).toHaveLength(1);
    expect(rings[0][0]).toEqual(rings[0][rings[0].length - 1]);
  });

  it("parses ways, relations and nodes", () => {
    const f = parseOverpass({
      elements: [
        { type: "way", id: 1, tags: { landuse: "forest" }, geometry: [
          { lat: 0, lon: 0 }, { lat: 0, lon: 1 }, { lat: 1, lon: 1 }, { lat: 0, lon: 0 },
        ] },
        { type: "way", id: 2, tags: { highway: "track" }, geometry: [{ lat: 0, lon: 0 }, { lat: 1, lon: 1 }] },
        { type: "node", id: 3, lat: 0.5, lon: 0.5, tags: { amenity: "parking" } },
        { type: "relation", id: 4, tags: { natural: "wetland" }, members: [
          { type: "way", role: "outer", geometry: [{ lat: 0, lon: 0 }, { lat: 0, lon: 2 }] },
          { type: "way", role: "outer", geometry: [{ lat: 0, lon: 2 }, { lat: 2, lon: 2 }, { lat: 0, lon: 0 }] },
        ] },
        { type: "way", id: 5, tags: { name: "Nothing" }, geometry: [] },
      ],
    });
    expect(f.map((x) => `${x.kind}:${x.geom}`)).toEqual(["wood:polygon", "road_track:line", "parking:point", "wetland:polygon"]);
  });
});

function hour(time: string, over: Partial<HourWeather> = {}): HourWeather {
  return { time, tempF: 30, windMph: 8, gustMph: 12, windFromDeg: 315, pressureHpa: 1020, precipIn: 0, snowIn: 0, cloudPct: 50, ...over };
}

describe("weather", () => {
  it("averages wind direction as a vector", () => {
    const w = averageWind([hour("x", { windFromDeg: 350 }), hour("y", { windFromDeg: 10 })]);
    expect(Math.min(w.fromDeg, 360 - w.fromDeg)).toBeLessThan(1);
    expect(w.mph).toBe(8);
    expect(w.steadiness).toBeGreaterThan(0.9);
  });

  it("parses Open-Meteo hourly JSON", () => {
    const fc = parseForecast({
      utc_offset_seconds: -21600,
      timezone: "America/Chicago",
      hourly: {
        time: ["2026-12-20T06:00"],
        temperature_2m: [28],
        wind_speed_10m: [9],
        wind_direction_10m: [300],
        wind_gusts_10m: [15],
        pressure_msl: [1024],
        precipitation: [0],
        snowfall: [null],
        cloud_cover: [20],
      },
    } as unknown as Parameters<typeof parseForecast>[0]);
    expect(fc.hours[0]).toMatchObject({ tempF: 28, windMph: 9, windFromDeg: 300, snowIn: 0 });
  });
});

describe("movement", () => {
  const offset = -21600;
  const day = "2026-12-20";
  const hours: HourWeather[] = [];
  for (const d of ["2026-12-19", day]) for (let h = 0; h < 24; h++) hours.push(hour(`${d}T${String(h).padStart(2, "0")}:00`, { tempF: d === day ? 25 : 38 }));
  const fc = { hours, utcOffsetSeconds: offset, timezone: "America/Chicago" };
  const sun = sunTimes(day, 40, -89.2);

  it("gets sunrise right for central Illinois in December", () => {
    const local = new Date(sun.sunrise.getTime() + offset * 1000);
    expect(local.getUTCHours()).toBe(7);
  });

  it("peaks near dawn and dusk and rewards a cold front", () => {
    const r = rateDay(fc, day, sun, "late");
    const at = (h: number) => r.find((x) => x.hour === h)!.rating;
    expect(at(7)).toBeGreaterThan(at(12));
    expect(at(16)).toBeGreaterThan(at(12));
    expect(Math.max(...r.map((x) => x.rating))).toBeGreaterThan(8);
  });

  it("selects the hours of a morning or evening sit", () => {
    const m = sitHours(fc, day, "morning", sun).map((h) => h.time.slice(11, 13));
    const e = sitHours(fc, day, "evening", sun).map((h) => h.time.slice(11, 13));
    expect(m[0]).toBe("06");
    expect(e).toContain("16");
  });
});
