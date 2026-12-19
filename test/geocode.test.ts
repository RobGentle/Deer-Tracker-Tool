import { describe, expect, it } from "vitest";
import { buildSearchUrl, parseCoords, parsePhoton } from "../src/data/geocode";

describe("place search", () => {
  it("recognizes typed coordinates", () => {
    expect(parseCoords("39.8, -89.6")).toEqual([39.8, -89.6]);
    expect(parseCoords(" 40 -89.25 ")).toEqual([40, -89.25]);
    expect(parseCoords("Jim Edgar Panther Creek")).toBeNull();
    expect(parseCoords("120, 10")).toBeNull();
  });

  it("biases the search toward a point", () => {
    const u = new URL(buildSearchUrl("Rice Lake", [40.0, -89.2]));
    expect(u.searchParams.get("q")).toBe("Rice Lake");
    expect(u.searchParams.get("lat")).toBe("40.000");
    expect(u.searchParams.get("lon")).toBe("-89.200");
  });

  it("turns Photon results into places with outlines", () => {
    const places = parsePhoton({
      features: [
        {
          geometry: { coordinates: [-90.0, 40.3] },
          properties: { name: "Rice Lake State Fish and Wildlife Area", osm_value: "nature_reserve", county: "Fulton County", state: "Illinois", extent: [-90.05, 40.33, -89.97, 40.27] },
        },
        { geometry: { coordinates: [-90.0, 40.3] }, properties: { name: "Rice Lake State Fish and Wildlife Area", osm_value: "nature_reserve", county: "Fulton County", state: "Illinois" } },
        { geometry: { coordinates: [-89.6, 39.8] }, properties: { name: "Springfield", osm_value: "city", state: "Illinois" } },
        { geometry: { coordinates: [0, 0] }, properties: {} },
      ],
    });
    expect(places).toHaveLength(2);
    expect(places[0]).toMatchObject({ detail: "Nature reserve · Fulton County, Illinois", lat: 40.3, lon: -90 });
    expect(places[0].bbox).toEqual({ west: -90.05, north: 40.33, east: -89.97, south: 40.27 });
    expect(places[1]).toMatchObject({ name: "Springfield", detail: "City · Illinois", bbox: undefined });
  });
});
