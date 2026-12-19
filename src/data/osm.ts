// Map features from OpenStreetMap through the Overpass API: woods, fields,
// wetlands, tree lines, creeks, roads, trails, parking and buildings.

import type { BBox, LatLon } from "../model/grid";

export const OVERPASS_URLS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];

export type FeatureKind =
  | "wood" // forest and woodlots
  | "scrub" // brush, thickets
  | "wetland" // marsh, swamp
  | "grassland" // prairie, CRP-type tall grass
  | "farmland" // crop fields
  | "meadow" // hay, pasture, openings
  | "orchard"
  | "grass" // mowed grass
  | "water"
  | "built" // houses, farmyards, towns
  | "parking"
  | "road_major"
  | "road_minor"
  | "road_track" // field roads, service roads
  | "trail"
  | "tree_row" // fence-row timber, hedges
  | "stream";

export interface Feature {
  kind: FeatureKind;
  geom: "polygon" | "line" | "point";
  /** Polygons: list of rings (outer and inner; filled even-odd). Lines: one ring = the line. Points: [[p]]. */
  rings: LatLon[][];
  name?: string;
  wetland?: string;
}

type Tags = Record<string, string>;

interface OsmElement {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  tags?: Tags;
  geometry?: ({ lat: number; lon: number } | null)[];
  members?: { type: string; role: string; geometry?: ({ lat: number; lon: number } | null)[] }[];
}

export function buildQuery(b: BBox): string {
  const bb = `${b.south.toFixed(6)},${b.west.toFixed(6)},${b.north.toFixed(6)},${b.east.toFixed(6)}`;
  const area = "^(farmland|orchard|meadow|grass|forest|vineyard|residential|industrial|commercial|retail|reservoir|farmyard|basin|quarry)$";
  const natural = "^(wood|scrub|heath|wetland|grassland|water|tree_row)$";
  return `[out:json][timeout:90];
(
  way["highway"](${bb});
  way["landuse"~"${area}"](${bb});
  relation["landuse"~"${area}"](${bb});
  way["natural"~"${natural}"](${bb});
  relation["natural"~"${natural}"](${bb});
  way["barrier"="hedge"](${bb});
  way["waterway"~"^(river|stream|creek|ditch|drain|canal)$"](${bb});
  way["water"](${bb});
  nwr["amenity"="parking"](${bb});
  nwr["leisure"="slipway"](${bb});
  way["building"](${bb});
);
out geom;`;
}

export function classify(t: Tags): FeatureKind | null {
  const hw = t.highway;
  if (hw) {
    if (/^(motorway|trunk|primary|secondary|tertiary)(_link)?$/.test(hw)) return "road_major";
    if (/^(unclassified|residential|living_street|road)$/.test(hw)) return "road_minor";
    if (/^(service|track)$/.test(hw)) return "road_track";
    if (/^(path|footway|bridleway|cycleway|steps)$/.test(hw)) return "trail";
    return null;
  }
  if (t.amenity === "parking" || t.leisure === "slipway") return "parking";
  if (t.building) return "built";
  if (t.barrier === "hedge" || t.natural === "tree_row") return "tree_row";
  if (t.waterway) return "stream";
  switch (t.natural) {
    case "wood":
      return "wood";
    case "scrub":
    case "heath":
      return "scrub";
    case "wetland":
      return "wetland";
    case "grassland":
      return "grassland";
    case "water":
      return "water";
  }
  switch (t.landuse) {
    case "forest":
      return "wood";
    case "farmland":
      return "farmland";
    case "meadow":
      return "meadow";
    case "orchard":
    case "vineyard":
      return "orchard";
    case "grass":
      return "grass";
    case "reservoir":
    case "basin":
      return "water";
    case "residential":
    case "industrial":
    case "commercial":
    case "retail":
    case "farmyard":
    case "quarry":
      return "built";
  }
  if (t.water) return "water";
  return null;
}

const LINE_KINDS = new Set<FeatureKind>(["road_major", "road_minor", "road_track", "trail", "stream", "tree_row"]);

type Pt = { lat: number; lon: number } | null;
const toLatLon = (g: Pt[] | undefined): LatLon[] =>
  (g ?? []).filter((p): p is { lat: number; lon: number } => !!p).map((p) => [p.lat, p.lon]);

/** Joins multipolygon member ways that share endpoints into closed rings. */
export function stitchRings(parts: LatLon[][]): LatLon[][] {
  const rings: LatLon[][] = [];
  const open = parts.filter((p) => p.length > 1).map((p) => p.slice());
  const same = (a: LatLon, b: LatLon) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
  while (open.length) {
    let ring = open.shift()!;
    let grew = true;
    while (!same(ring[0], ring[ring.length - 1]) && grew) {
      grew = false;
      for (let k = 0; k < open.length; k++) {
        const p = open[k];
        const end = ring[ring.length - 1];
        if (same(end, p[0])) ring = ring.concat(p.slice(1));
        else if (same(end, p[p.length - 1])) ring = ring.concat(p.slice(0, -1).reverse());
        else continue;
        open.splice(k, 1);
        grew = true;
        break;
      }
    }
    rings.push(ring);
  }
  return rings;
}

export function parseOverpass(json: { elements: OsmElement[] }): Feature[] {
  const out: Feature[] = [];
  for (const el of json.elements ?? []) {
    const tags = el.tags ?? {};
    const kind = classify(tags);
    if (!kind) continue;
    const base = { kind, name: tags.name, wetland: tags.wetland };
    if (el.type === "node") {
      if (el.lat != null && el.lon != null) out.push({ ...base, geom: "point", rings: [[[el.lat, el.lon]]] });
    } else if (el.type === "way") {
      const pts = toLatLon(el.geometry);
      if (pts.length < 2) continue;
      const closed = pts.length > 3 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1];
      const isLine = LINE_KINDS.has(kind) || !closed;
      // A closed parking lot or building outline is still an area.
      out.push({ ...base, geom: isLine ? "line" : "polygon", rings: [pts] });
    } else if (el.type === "relation" && el.members) {
      const parts = el.members.filter((m) => m.type === "way").map((m) => toLatLon(m.geometry));
      const rings = stitchRings(parts).filter((r) => r.length > 3);
      if (rings.length) out.push({ ...base, geom: "polygon", rings });
    }
  }
  return out;
}

/** Outline rings of one OpenStreetMap way or relation (e.g. a state park boundary). */
export async function fetchBoundary(type: "way" | "relation", id: number, signal?: AbortSignal): Promise<LatLon[][]> {
  const q = `[out:json][timeout:30];${type}(${Math.trunc(id)});out geom;`;
  let lastErr: unknown;
  for (const url of OVERPASS_URLS) {
    try {
      const res = await fetch(url, { method: "POST", body: "data=" + encodeURIComponent(q), signal,
        headers: { "Content-Type": "application/x-www-form-urlencoded" } });
      if (!res.ok) throw new Error(`Map data server answered ${res.status}`);
      const rings = boundaryRings((await res.json()) as { elements: OsmElement[] });
      if (!rings.length) throw new Error("No outline found for that place");
      return rings;
    } catch (e) {
      if (signal?.aborted) throw e;
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export function boundaryRings(json: { elements: OsmElement[] }): LatLon[][] {
  const el = json.elements?.[0];
  if (!el) return [];
  if (el.type === "way") {
    const pts = toLatLon(el.geometry);
    return pts.length > 3 ? [pts] : [];
  }
  const parts = (el.members ?? [])
    .filter((m) => m.type === "way" && (m.role === "outer" || m.role === "inner" || m.role === ""))
    .map((m) => toLatLon(m.geometry));
  return stitchRings(parts).filter((r) => r.length > 3);
}

export async function fetchFeatures(b: BBox, signal?: AbortSignal): Promise<Feature[]> {
  const body = "data=" + encodeURIComponent(buildQuery(b));
  let lastErr: unknown;
  for (const url of OVERPASS_URLS) {
    try {
      const res = await fetch(url, {
        method: "POST",
        body,
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        signal,
      });
      if (!res.ok) throw new Error(`Map data server answered ${res.status}`);
      return parseOverpass(await res.json());
    } catch (e) {
      if (signal?.aborted) throw e;
      lastErr = e;
    }
  }
  throw new Error(`Could not load map features: ${lastErr instanceof Error ? lastErr.message : lastErr}`);
}

/** Names of protected or public areas (state parks, fish and wildlife areas, forests) containing each point. */
export async function fetchAreaNames(points: LatLon[], signal?: AbortSignal): Promise<string[][]> {
  if (!points.length) return [];
  const parts = points
    .map(
      ([lat, lon], k) =>
        `is_in(${lat.toFixed(6)},${lon.toFixed(6)})->.a${k};area.a${k}[name][~"^(boundary|leisure|protect_class|landuse|ownership)$"~"."]->.b${k};.b${k} out tags;make sep idx=${k};out;`,
    )
    .join("\n");
  const q = `[out:json][timeout:30];\n${parts}`;
  for (const url of OVERPASS_URLS) {
    try {
      const res = await fetch(url, { method: "POST", body: "data=" + encodeURIComponent(q), signal,
        headers: { "Content-Type": "application/x-www-form-urlencoded" } });
      if (!res.ok) continue;
      const json = (await res.json()) as { elements: { type: string; tags?: Tags }[] };
      const names: string[][] = points.map(() => []);
      let cur: string[] = [];
      for (const el of json.elements) {
        if (el.type === "sep") {
          names[Number(el.tags?.idx ?? 0)] = cur;
          cur = [];
        } else if (el.tags?.name && isPublicish(el.tags)) cur.push(el.tags.name);
      }
      return names;
    } catch {
      if (signal?.aborted) return points.map(() => []);
    }
  }
  return points.map(() => []);
}

function isPublicish(t: Tags): boolean {
  if (t.boundary === "administrative" || t.boundary === "census" || t.boundary === "postal_code") return false;
  return (
    t.boundary === "protected_area" ||
    t.boundary === "national_park" ||
    t.leisure === "nature_reserve" ||
    t.leisure === "park" ||
    t.landuse === "forest" ||
    t.ownership === "public" ||
    t.ownership === "state" ||
    t.ownership === "national" ||
    !!t.protect_class
  );
}
