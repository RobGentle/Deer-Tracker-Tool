// Place-name search. Uses Photon (OpenStreetMap data, free, no key), which knows
// parks, state fish and wildlife areas, forests, lakes and towns.
// https://photon.komoot.io

import type { BBox } from "../model/grid";

export const PHOTON_URL = "https://photon.komoot.io/api/";

export interface Place {
  name: string;
  /** Second line, e.g. "Nature reserve · Fulton County, Illinois". */
  detail: string;
  lat: number;
  lon: number;
  /** Outline extent when the place is an area (park, forest, lake, town). */
  bbox?: BBox;
  /** OpenStreetMap object, for fetching the real boundary. */
  osm?: { type: "way" | "relation"; id: number };
}

/** "39.8, -89.6" or "39.8 -89.6" -> [lat, lon], else null. */
export function parseCoords(text: string): [number, number] | null {
  const m = text.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return [lat, lon];
}

export function buildSearchUrl(query: string, near: [number, number]): string {
  const p = new URLSearchParams({
    q: query,
    limit: "6",
    lang: "en",
    lat: near[0].toFixed(3),
    lon: near[1].toFixed(3),
    location_bias_scale: "0.3",
  });
  return `${PHOTON_URL}?${p}`;
}

interface PhotonFeature {
  geometry: { coordinates: [number, number] };
  properties: Record<string, string | number[] | undefined> & { extent?: number[] };
}

const KIND_LABELS: Record<string, string> = {
  nature_reserve: "Nature reserve",
  protected_area: "Protected area",
  park: "Park",
  forest: "Forest",
  wood: "Woods",
  water: "Lake",
  reservoir: "Reservoir",
  wetland: "Wetland",
  city: "City",
  town: "Town",
  village: "Village",
  hamlet: "Hamlet",
  county: "County",
  parking: "Parking",
  hunting_stand: "Hunting stand",
};

export function parsePhoton(json: { features?: PhotonFeature[] }): Place[] {
  const out: Place[] = [];
  const seen = new Set<string>();
  for (const f of json.features ?? []) {
    const p = f.properties;
    const name = String(p.name ?? p.street ?? p.city ?? "").trim();
    if (!name) continue;
    const [lon, lat] = f.geometry.coordinates;
    const kind = KIND_LABELS[String(p.osm_value)] ?? (p.osm_value ? capitalize(String(p.osm_value).replace(/_/g, " ")) : "");
    const where = [p.county, p.state].filter(Boolean).map(String);
    if (p.city && p.city !== name && !where.length) where.unshift(String(p.city));
    const detail = [kind, where.join(", ")].filter(Boolean).join(" · ");
    const key = `${name}|${detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const e = p.extent; // [minLon, maxLat, maxLon, minLat]
    const bbox = Array.isArray(e) && e.length === 4 ? { west: e[0], north: e[1], east: e[2], south: e[3] } : undefined;
    const t = String(p.osm_type);
    const osm = (t === "W" || t === "R") && p.osm_id ? { type: t === "W" ? ("way" as const) : ("relation" as const), id: Number(p.osm_id) } : undefined;
    out.push({ name, detail, lat, lon, bbox, osm });
  }
  return out;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export async function searchPlaces(query: string, near: [number, number], signal?: AbortSignal): Promise<Place[]> {
  const res = await fetch(buildSearchUrl(query, near), { signal });
  if (!res.ok) throw new Error(`Place search answered ${res.status}`);
  return parsePhoton(await res.json());
}
