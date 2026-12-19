// The hunt area as a polygon: one or more rings filled with the even-odd rule
// (a ring inside another ring is a hole). A drawn box is just a four-point ring.

import type { BBox, LatLon } from "./grid";

export type Rings = LatLon[][];

const M_PER_DEG_LAT = 110_540;
const mPerDegLon = (lat: number) => 111_320 * Math.cos((lat * Math.PI) / 180);

export function boxToRings(b: BBox): Rings {
  return [[[b.north, b.west], [b.north, b.east], [b.south, b.east], [b.south, b.west]]];
}

export function ringsBBox(rings: Rings): BBox {
  let south = Infinity, north = -Infinity, west = Infinity, east = -Infinity;
  for (const ring of rings)
    for (const [lat, lon] of ring) {
      if (lat < south) south = lat;
      if (lat > north) north = lat;
      if (lon < west) west = lon;
      if (lon > east) east = lon;
    }
  return { south, west, north, east };
}

/** Signed-free area of one ring in km² (shoelace in local meters). */
function ringAreaKm2(ring: LatLon[]): number {
  if (ring.length < 3) return 0;
  const lat0 = ring[0][0];
  const kx = mPerDegLon(lat0);
  let s = 0;
  for (let k = 0; k < ring.length; k++) {
    const [la1, lo1] = ring[k];
    const [la2, lo2] = ring[(k + 1) % ring.length];
    s += lo1 * kx * (la2 * M_PER_DEG_LAT) - lo2 * kx * (la1 * M_PER_DEG_LAT);
  }
  return Math.abs(s) / 2 / 1e6;
}

export function pointInRing(lat: number, lon: number, ring: LatLon[]): boolean {
  let inside = false;
  for (let k = 0, j = ring.length - 1; k < ring.length; j = k++) {
    const [yi, xi] = ring[k];
    const [yj, xj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInRings(lat: number, lon: number, rings: Rings): boolean {
  let inside = false;
  for (const r of rings) if (pointInRing(lat, lon, r)) inside = !inside;
  return inside;
}

/** Area in km², treating rings that sit inside an odd number of other rings as holes. */
export function ringsAreaKm2(rings: Rings): number {
  let total = 0;
  rings.forEach((ring, k) => {
    const [lat, lon] = ring[0];
    let depth = 0;
    rings.forEach((other, j) => {
      if (j !== k && pointInRing(lat, lon, other)) depth++;
    });
    total += (depth % 2 ? -1 : 1) * ringAreaKm2(ring);
  });
  return Math.max(0, total);
}

/** Douglas-Peucker simplification to `tolM` meters; keeps rings closed-free (no repeated last point). */
export function simplifyRing(ring: LatLon[], tolM: number): LatLon[] {
  const pts = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring.slice(0, -1) : ring.slice();
  if (pts.length <= 4) return pts;
  const lat0 = pts[0][0];
  const kx = mPerDegLon(lat0);
  const xy = pts.map(([la, lo]) => [lo * kx, la * M_PER_DEG_LAT]);
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  // Split the ring at its farthest point from the start so both halves are open lines.
  let far = 0, farD = -1;
  for (let k = 1; k < xy.length; k++) {
    const d = Math.hypot(xy[k][0] - xy[0][0], xy[k][1] - xy[0][1]);
    if (d > farD) { farD = d; far = k; }
  }
  keep[far] = 1;
  const stack: [number, number][] = [[0, far], [far, xy.length]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const bi = b % xy.length;
    const [ax, ay] = xy[a];
    const [bx, by] = xy[bi];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    let maxD = -1, idx = -1;
    for (let k = a + 1; k < b; k++) {
      const [px, py] = xy[k];
      const d = Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len;
      if (d > maxD) { maxD = d; idx = k; }
    }
    if (idx >= 0 && maxD > tolM) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return pts.filter((_, k) => keep[k]);
}

/** Simplifies every ring, raising the tolerance until the whole area has at most `maxPoints`. */
export function simplifyRings(rings: Rings, maxPoints = 400): Rings {
  let tol = 5;
  let out = rings.map((r) => simplifyRing(r, tol));
  while (out.reduce((s, r) => s + r.length, 0) > maxPoints && tol < 2000) {
    tol *= 1.6;
    out = rings.map((r) => simplifyRing(r, tol));
  }
  return out.filter((r) => r.length >= 3);
}

/** "lat,lon;lat,lon|lat,lon;..." for the page link. */
export function encodeRings(rings: Rings): string {
  return rings.map((r) => r.map(([la, lo]) => `${la.toFixed(5)},${lo.toFixed(5)}`).join(";")).join("|");
}

export function decodeRings(s: string): Rings | null {
  const rings = s.split("|").map((r) =>
    r.split(";").map((p) => p.split(",").map(Number) as LatLon).filter((p) => p.length === 2 && p.every(Number.isFinite)),
  );
  return rings.every((r) => r.length >= 3) && rings.length ? rings : null;
}
