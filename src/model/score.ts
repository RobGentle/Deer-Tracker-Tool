// Turns terrain, map features and the forecast wind into ground-blind spot scores.
//
// The model follows common whitetail habits:
//  - Deer bed in thick cover away from roads and trails, often on the downwind
//    (leeward) side of high ground and, in cold weather, on south-facing slopes.
//  - They feed in ag fields, openings and food plots, mostly at night, entering
//    fields from the nearest cover.
//  - Between the two they travel edges, narrow strips of cover (fence rows,
//    creek corridors, timber points), benches and saddles.
//  - A good ground spot sits on that travel, close enough to cover to hide in,
//    with the wind (and thermals) carrying your scent away from where deer come
//    from and where they're going, and with a walk-in route that doesn't cross them.

import {
  Grid,
  blur,
  burnLine,
  burnPoint,
  burnPolygon,
  clamp01,
  distanceTransform,
  localMax,
  normalize,
  boxMean,
  type BBox,
  type LatLon,
} from "./grid";
import type { Terrain } from "./terrain";
import type { Feature, FeatureKind } from "../data/osm";
import type { LandCover } from "../data/landcover";

export type Sit = "morning" | "evening";
export type Season = "early" | "rut" | "late";

export interface ScoreInput {
  grid: Grid;
  /** Bounding box of the hunt area. */
  box: BBox;
  /** The shape the hunter drew (even-odd rings). Spots are only picked inside it; defaults to `box`. */
  area?: LatLon[][];
  features: Feature[];
  terrain: Terrain;
  windFromDeg: number;
  windMph: number;
  sit: Sit;
  month: number; // 1-12
  tempF?: number;
  /** Satellite land cover; fills in the woods, brush and fields OpenStreetMap is missing. */
  landCover?: LandCover;
}

export interface Layers {
  cover: Float32Array;
  food: Float32Array;
  bedding: Float32Array;
  travel: Float32Array;
  pressure: Float32Array;
  stand: Float32Array;
  inBox: Uint8Array;
  built: Uint8Array;
}

export interface Spot {
  rank: number;
  lat: number;
  lon: number;
  /** 0-100, relative to the best ground in this box. */
  score: number;
  /** Plain-language reasons, best first. */
  reasons: string[];
  /** Where deer should come from (compass word). */
  deerFrom: string | null;
  /** Suggested walk-in side and distance to the nearest road, trail or parking. */
  walkIn: string | null;
  accessM: number;
  /** Compass winds (blowing from) that keep your scent off the deer here. */
  goodWinds: string[];
  windSafety: number;
}

export interface ScoreResult {
  layers: Layers;
  spots: Spot[];
  season: Season;
  notes: string[];
}

export const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
export const compass = (deg: number) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

/** Smallest angle between two bearings, 0..180. */
export const angleDiff = (a: number, b: number) => {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return d > 180 ? 360 - d : d;
};

export function seasonFor(month: number): Season {
  if (month === 11) return "rut";
  if (month === 12 || month <= 2) return "late";
  return "early";
}

// Cover value of each habitat for hiding and bedding.
const COVER: Partial<Record<FeatureKind, number>> = {
  wood: 0.9,
  scrub: 1.0,
  wetland: 0.85,
  grassland: 0.6,
  tree_row: 0.7,
  orchard: 0.3,
};

// Food value by season.
function foodValue(kind: FeatureKind, season: Season): number {
  switch (kind) {
    case "farmland":
      return season === "late" ? 1.0 : season === "early" ? 0.75 : 0.85;
    case "meadow":
      return season === "late" ? 0.5 : 0.7;
    case "orchard":
      return season === "early" ? 0.9 : 0.5;
    case "grassland":
      return 0.35;
    case "grass":
      return 0.25;
    default:
      return 0;
  }
}

/** Score of how safe the scent direction is relative to a danger direction: 0 bad .. 1 safe. */
function angleSafety(scentToDeg: number, dangerDeg: number): number {
  const d = angleDiff(scentToDeg, dangerDeg);
  return clamp01((d - 35) / (110 - 35)) * 0.9 + 0.1;
}

export function score(input: ScoreInput): ScoreResult {
  const { grid, features, terrain, box, sit } = input;
  const n = grid.size;
  const cm = grid.cellM;
  const season = seasonFor(input.month);
  const notes: string[] = [];

  // ---------- Rasterize features ----------
  const cover = grid.field();
  const food = grid.field();
  const water = grid.field();
  const stream = grid.field();
  const builtF = grid.field();
  const pMajor = grid.field();
  const pMinor = grid.field();
  const pTrack = grid.field();
  const pTrail = grid.field();
  const pPark = grid.field();
  const foodIds = new Int32Array(n).fill(-1);
  const plot = new Uint8Array(n); // cells in a likely food plot / small opening

  for (const f of features) {
    const k = f.kind;
    if (f.geom === "polygon") {
      const cv = COVER[k];
      if (cv) burnPolygon(grid, f.rings, k === "wetland" && f.wetland === "swamp" ? 0.95 : cv, cover);
      const fv = foodValue(k, season);
      if (fv) {
        burnPolygon(grid, f.rings, fv, food);
      }
      if (k === "water") burnPolygon(grid, f.rings, 1, water);
      if (k === "built") burnPolygon(grid, f.rings, 1, builtF);
      if (k === "parking") burnPolygon(grid, f.rings, 1, pPark);
    } else if (f.geom === "line") {
      const line = f.rings[0];
      if (k === "tree_row") burnLine(grid, line, COVER.tree_row!, cover);
      else if (k === "stream") burnLine(grid, line, 1, stream);
      else if (k === "road_major") burnLine(grid, line, 1, pMajor);
      else if (k === "road_minor") burnLine(grid, line, 1, pMinor);
      else if (k === "road_track") burnLine(grid, line, 1, pTrack);
      else if (k === "trail") burnLine(grid, line, 1, pTrail);
      else if (k === "parking") burnLine(grid, line, 1, pPark);
    } else {
      const p = f.rings[0][0];
      if (k === "parking") burnPoint(grid, p, 1, pPark);
      if (k === "built") burnPoint(grid, p, 1, builtF);
    }
  }
  // Satellite land cover: rural Illinois woods and brush are mostly missing from OpenStreetMap.
  const lc = input.landCover;
  const rangeland = grid.field();
  if (lc) {
    for (let i = 0; i < n; i++) {
      const lcCover = clamp01(1.15 * (0.95 * lc.trees[i] + 0.85 * lc.flooded[i] + 0.55 * lc.rangeland[i]));
      if (lcCover > cover[i]) cover[i] = lcCover;
      const lcFood = lc.crops[i] * foodValue("farmland", season) + 0.5 * lc.rangeland[i] * foodValue("meadow", season);
      if (lcFood > food[i]) food[i] = lcFood;
      rangeland[i] = lc.rangeland[i];
      if (lc.water[i] > 0.5) water[i] = 1;
      // Mostly-built cells are houses, farmsteads and towns (a road is too narrow to fill half a cell).
      if (lc.built[i] > 0.5) builtF[i] = 1;
    }
  }
  // Mapped woods take precedence over a field polygon that overlaps it.
  for (let i = 0; i < n; i++) {
    if (water[i]) {
      cover[i] = 0;
      food[i] = 0;
    }
    if (cover[i] >= 0.8) food[i] *= 0.3;
  }

  // Food plots: small openings (< ~6 acres) mostly surrounded by cover are deer magnets.
  const coverFrac = boxMean(grid, cover, Math.max(1, Math.round(80 / cm)));
  const plotLimitCells = Math.max(2, Math.round(25_000 / (cm * cm)));
  const isOpening = (i: number) => (food[i] > 0 || rangeland[i] > 0.3) && cover[i] < 0.5 && !water[i] && !builtF[i];
  labelPatches(grid, isOpening, foodIds, (sizeCells, cells) => {
    if (sizeCells > plotLimitCells) return;
    let around = 0;
    for (const i of cells) around += coverFrac[i];
    if (around / cells.length > 0.35)
      for (const i of cells) {
        food[i] = Math.min(1, Math.max(food[i], 0.4) * 1.6 + 0.3);
        plot[i] = 1;
      }
  });

  // ---------- Distances ----------
  const isCover = (i: number) => cover[i] >= 0.5;
  const dCover = distanceTransform(grid, isCover).dist;
  const dOpen = distanceTransform(grid, (i) => !isCover(i) && !water[i]).dist;
  const dFood = distanceTransform(grid, (i) => food[i] >= 0.3).dist;
  const dWater = distanceTransform(grid, (i) => water[i] > 0 || stream[i] > 0).dist;
  const dStream = distanceTransform(grid, (i) => stream[i] > 0).dist;
  const dBuilt = distanceTransform(grid, (i) => builtF[i] > 0).dist;
  const dMajor = distanceTransform(grid, (i) => pMajor[i] > 0).dist;
  const dMinor = distanceTransform(grid, (i) => pMinor[i] > 0).dist;
  const dTrack = distanceTransform(grid, (i) => pTrack[i] > 0).dist;
  const dTrail = distanceTransform(grid, (i) => pTrail[i] > 0).dist;
  const dPark = distanceTransform(grid, (i) => pPark[i] > 0).dist;
  // Where a hunter would start walking: parking, public roads and field lanes.
  const access = distanceTransform(grid, (i) => pPark[i] > 0 || pMinor[i] > 0 || pTrack[i] > 0 || pMajor[i] > 0);

  // ---------- Hunting pressure ----------
  // Most public-land hunters stay within a few hundred meters of a lot or road.
  const pressure = grid.field();
  for (let i = 0; i < n; i++) {
    const keep =
      (1 - 0.9 * Math.exp(-dMajor[i] / 300)) *
      (1 - 0.7 * Math.exp(-dMinor[i] / 220)) *
      (1 - 0.5 * Math.exp(-dTrack[i] / 160)) *
      (1 - 0.55 * Math.exp(-dTrail[i] / 150)) *
      (1 - 0.9 * Math.exp(-dPark[i] / 400)) *
      (1 - 0.9 * Math.exp(-dBuilt[i] / 200));
    pressure[i] = 1 - keep;
  }
  const quiet = (i: number) => 1 - pressure[i];

  // ---------- Bedding ----------
  const tw = terrain.relief; // terrain matters less on flat ground
  const windTo = (input.windFromDeg + 180) % 360;
  const cold = (input.tempF ?? 40) < 40 || season === "late";
  const bedding = grid.field();
  for (let i = 0; i < n; i++) {
    if (cover[i] < 0.4) continue;
    const interior = clamp01(dOpen[i] / 60); // thick, away from the edge
    const asp = terrain.aspect[i];
    const upper = clamp01((terrain.tpiSmall[i] - 0.1) / 1.2) * clamp01(1.6 - terrain.tpiSmall[i]); // below the crest
    const south = Number.isNaN(asp) ? 0 : clamp01(1 - angleDiff(asp, 170) / 70);
    const leeward = Number.isNaN(asp) ? 0 : clamp01(1 - angleDiff(asp, windTo) / 80);
    const terrainBed = 1 + tw * (0.45 * upper + (cold ? 0.35 : 0.1) * south + 0.3 * leeward);
    const q = quiet(i);
    bedding[i] = cover[i] * (0.45 + 0.55 * interior) * terrainBed * q * q;
  }
  normalize(bedding, 0.98);

  // ---------- Food attraction ----------
  // Deer use the part of a field nearest cover, especially in daylight.
  const foodAttr = grid.field();
  for (let i = 0; i < n; i++) {
    if (food[i] <= 0) continue;
    foodAttr[i] = food[i] * (0.35 + 0.65 * Math.exp(-dCover[i] / 120)) * (0.6 + 0.4 * quiet(i));
  }
  normalize(foodAttr, 0.98);

  // ---------- Travel ----------
  const nearBed = normalize(blur(grid, bedding, 220), 0.98);
  const nearFood = normalize(blur(grid, foodAttr, 220), 0.98);
  const coverWide = boxMean(grid, cover, Math.max(1, Math.round(120 / cm)));
  const travel = grid.field();
  const funnelTags = new Uint8Array(n); // bit flags for reasons
  for (let i = 0; i < n; i++) {
    if (water[i] || builtF[i]) continue;
    // Mapped food can be missing (big timber, or fields the map doesn't know), so never zero it out.
    const corridor = Math.sqrt(nearBed[i] * Math.max(nearFood[i], 0.15));
    const edge = dCover[i] <= 45 && dOpen[i] <= 45 ? 1 : 0;
    // A strip of cover with mostly open ground around it: fence rows, timber necks, creek strips.
    const pinch = cover[i] >= 0.5 && dOpen[i] <= 40 && coverWide[i] > 0.04 && coverWide[i] < 0.35 ? 1 : 0;
    const creek = dStream[i] < 60 && cover[i] >= 0.4 ? 1 : 0;
    const bench = terrain.slope[i] < 7 && terrain.slopeAround[i] > 12 ? 1 : 0;
    const saddle = terrain.tpiSmall[i] < -0.3 && terrain.tpiLarge[i] > 0.5 ? 1 : 0;
    let t = corridor * (0.45 + 0.25 * edge + 0.3 * pinch + 0.15 * creek + tw * (0.3 * bench + 0.35 * saddle));
    if (season === "rut") t = t * 0.8 + 0.35 * nearBed[i] * (0.5 + 0.5 * pinch);
    if (season === "late") t = t * (0.7 + 0.3 * nearFood[i]);
    travel[i] = t;
    funnelTags[i] = edge | (pinch << 1) | (creek << 2) | (bench << 3) | (saddle << 4);
  }
  normalize(travel, 0.98);
  const travelNear = localMax(grid, blur(grid, travel, 25), 30); // within bow/shotgun range of the blind

  // ---------- Direction to deer (bedding and food) from each cell ----------
  const radiusCells = Math.max(3, Math.round(450 / cm));
  const stride = Math.max(1, Math.round(radiusCells / 14));
  const dirTo = (src: Float32Array) => {
    const ang = new Float32Array(n).fill(NaN);
    const strength = new Float32Array(n);
    const { rows, cols } = grid;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        let x = 0, y = 0, w = 0;
        for (let dr = -radiusCells; dr <= radiusCells; dr += stride) {
          const rr = r + dr;
          if (rr < 0 || rr >= rows) continue;
          for (let dc = -radiusCells; dc <= radiusCells; dc += stride) {
            const cc = c + dc;
            if (cc < 0 || cc >= cols || (dr === 0 && dc === 0)) continue;
            const v = src[rr * cols + cc];
            if (v < 0.15) continue;
            const d = Math.hypot(dr, dc);
            if (d > radiusCells) continue;
            const wt = v / (d + 2);
            x += (dc / d) * wt;
            y += (-dr / d) * wt;
            w += wt;
          }
        }
        const i = r * cols + c;
        if (w > 0) {
          ang[i] = ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360;
          strength[i] = Math.hypot(x, y) / w; // 1 = all on one side, 0 = all around
        }
      }
    return { ang, strength };
  };
  const toBed = dirTo(bedding);
  const toFood = dirTo(foodAttr);

  // ---------- Scent direction including thermals ----------
  // Light wind lets thermals rule: scent sinks downhill at dawn, rises in the evening.
  const scentDir = (i: number) => {
    let x = Math.sin((windTo * Math.PI) / 180) * input.windMph;
    let y = Math.cos((windTo * Math.PI) / 180) * input.windMph;
    const asp = terrain.aspect[i];
    if (!Number.isNaN(asp) && terrain.slope[i] > 3) {
      const th = sit === "morning" ? asp : (asp + 180) % 360;
      const s = 2.5 * clamp01(terrain.slope[i] / 12);
      x += Math.sin((th * Math.PI) / 180) * s;
      y += Math.cos((th * Math.PI) / 180) * s;
    }
    return ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360;
  };

  const windSafetyAt = (i: number, scentTo: number) => {
    // Evening: deer come from bedding toward food. Morning: they come off food toward bedding,
    // and you must not blow scent into the bedding they're headed to.
    const wBed = sit === "evening" ? 1 : 0.8;
    const wFood = sit === "evening" ? 0.5 : 0.8;
    let s = 1;
    if (!Number.isNaN(toBed.ang[i])) s = Math.min(s, 1 - wBed * toBed.strength[i] * (1 - angleSafety(scentTo, toBed.ang[i])));
    if (!Number.isNaN(toFood.ang[i])) s = Math.min(s, 1 - wFood * toFood.strength[i] * (1 - angleSafety(scentTo, toFood.ang[i])));
    return clamp01(s);
  };

  // ---------- Ground blind score ----------
  const inBox = new Uint8Array(n);
  const areaMask = grid.field();
  if (input.area) burnPolygon(grid, input.area, 1, areaMask);
  const built = new Uint8Array(n);
  const stand = grid.field();
  const safety = grid.field();
  const coverNear = boxMean(grid, cover, Math.max(1, Math.round(20 / cm)));
  const calm = input.windMph < 3;
  for (let i = 0; i < n; i++) {
    const [lat, lon] = grid.cellCenter(i);
    inBox[i] = input.area
      ? areaMask[i] > 0 ? 1 : 0
      : lat <= box.north && lat >= box.south && lon >= box.west && lon <= box.east ? 1 : 0;
    // Illinois: no hunting within 300 ft (~92 m) of an occupied building without permission.
    built[i] = dBuilt[i] < 92 ? 1 : 0;
    if (!inBox[i] || built[i] || water[i]) continue;
    const ws = windSafetyAt(i, scentDir(i)) * (calm ? 0.85 : 1);
    safety[i] = ws;
    const conceal = 0.45 + 0.55 * clamp01(coverNear[i] * 1.8);
    // Don't sit in the bedroom: you'll bump deer walking in and sitting there.
    const bedCore = clamp01((bedding[i] - 0.55) / 0.45);
    const bedPenalty = 1 - 0.75 * bedCore * (sit === "morning" ? 1 : 0.7);
    // Walking in: an entry that comes from the same side as the bedding pushes deer out.
    let accessF = 1;
    const ai = access.nearest[i];
    if (ai >= 0) {
      const ad = access.dist[i];
      const accessDeg = bearing(grid, i, ai);
      if (!Number.isNaN(toBed.ang[i])) accessF *= 0.6 + 0.4 * angleSafety(accessDeg, toBed.ang[i]) ** (1 - toBed.strength[i] * 0.5);
      if (ad > 2000) accessF *= 0.85;
    }
    stand[i] = travelNear[i] * conceal * bedPenalty * ws * accessF * (0.25 + 0.75 * quiet(i));
  }
  normalize(stand, 1, (i) => inBox[i] === 1);

  // ---------- Pick the top spots ----------
  const minSepM = 160;
  const order = Array.from({ length: n }, (_, i) => i)
    .filter((i) => inBox[i] && stand[i] > 0.02)
    .sort((a, b) => stand[b] - stand[a]);
  const picked: number[] = [];
  for (const i of order) {
    if (picked.length >= 5) break;
    const [la, lo] = grid.cellCenter(i);
    if (picked.every((j) => distM(la, lo, ...grid.cellCenter(j)) >= minSepM)) picked.push(i);
  }

  const spots: Spot[] = picked.map((i, k) => {
    const [lat, lon] = grid.cellCenter(i);
    const reasons: string[] = [];
    const tags = funnelTagsNear(grid, funnelTags, i, 30);
    if (tags & 2) reasons.push("Narrow strip of cover that funnels deer (fence row, timber point or creek strip)");
    if (tags & 1) reasons.push("Edge where woods or brush meet open ground");
    if (tags & 4) reasons.push("Along a creek corridor deer follow for cover");
    if (tw > 0.2 && tags & 16) reasons.push("Low saddle in the high ground, a natural crossing");
    if (tw > 0.2 && tags & 8) reasons.push("Flat bench on a hillside, an easy travel lane");
    if (dFood[i] < 250) {
      const kind = plot[nearestFoodCell(grid, food, i, 250)] ? "food plot or small opening" : "field or opening";
      reasons.push(`Food (${kind}) ${dFood[i] < 30 ? "right next to it" : `about ${yards(dFood[i])} away`}`);
    }
    if (!Number.isNaN(toBed.ang[i]) && toBed.strength[i] > 0.2)
      reasons.push(`Thick bedding cover to the ${compass(toBed.ang[i])}`);
    const nearestPressure = Math.min(dMinor[i], dMajor[i], dPark[i], dTrail[i]);
    if (Number.isFinite(nearestPressure) && nearestPressure > 300) reasons.push(`${yards(nearestPressure)} from the nearest road, trail or parking, so less pressure`);
    if (dWater[i] < 150) reasons.push("Water close by");

    const scentTo = scentDir(i);
    const ws = safety[i];
    if (ws >= 0.7) reasons.unshift(`Today's ${compass(input.windFromDeg)} wind carries your scent ${compass(scentTo)}, away from where deer should be`);
    else if (ws < 0.5) reasons.push(`Watch it: today's wind pushes scent ${compass(scentTo)}, toward some deer areas`);

    const goodWinds = COMPASS.filter((_, d) => windSafetyAt(i, (d * 45 + 180) % 360) >= 0.75);
    const deerDir = sit === "evening" ? toBed.ang[i] : toFood.ang[i];
    const ai = access.nearest[i];
    const accessM = ai >= 0 ? access.dist[i] : NaN;
    const walkIn = ai >= 0 ? `Nearest road or parking is ${yards(accessM)} to the ${compass(bearing(grid, i, ai))}` : null;
    return {
      rank: k + 1,
      lat,
      lon,
      score: Math.round(stand[i] * 100),
      reasons,
      deerFrom: Number.isNaN(deerDir) ? null : compass(deerDir),
      walkIn,
      accessM,
      goodWinds,
      windSafety: ws,
    };
  });

  if (tw < 0.15) notes.push("This area is nearly flat, so cover, fields and roads drive the scores more than terrain.");
  let coverCells = 0, boxCells = 0;
  for (let i = 0; i < n; i++) if (inBox[i]) {
    boxCells++;
    if (cover[i] >= 0.5) coverCells++;
  }
  if (coverCells < boxCells * 0.02)
    notes.push(lc
      ? "There's very little woods or brush in this box, so deer likely bed outside it. Try a box that includes nearby timber."
      : "Satellite land cover didn't load and no woods are mapped here, so bedding cover is probably missing. Try again in a minute.");
  if (calm) notes.push("Wind under 3 mph swirls. Thermals will carry your scent: downhill in the morning, uphill in the evening.");
  if (input.windMph > 20) notes.push("Strong wind (20+ mph) usually keeps deer bedded in sheltered spots.");

  return {
    layers: { cover, food: foodAttr, bedding, travel, pressure, stand, inBox, built },
    spots,
    season,
    notes,
  };
}

/** Distance for US hunters: yards up to ~1000, then miles. */
export function yards(m: number): string {
  const yd = m * 1.0936;
  if (yd < 1000) return `${Math.round(yd / 10) * 10} yd`;
  return `${(m / 1609.34).toFixed(1)} mi`;
}

function bearing(grid: Grid, from: number, to: number): number {
  const fr = Math.floor(from / grid.cols), fc = from - fr * grid.cols;
  const tr = Math.floor(to / grid.cols), tc = to - tr * grid.cols;
  return ((Math.atan2(tc - fc, fr - tr) * 180) / Math.PI + 360) % 360;
}

function distM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dy = (lat2 - lat1) * 110_540;
  const dx = (lon2 - lon1) * 111_320 * Math.cos((((lat1 + lat2) / 2) * Math.PI) / 180);
  return Math.hypot(dx, dy);
}

function funnelTagsNear(grid: Grid, tags: Uint8Array, i: number, rM: number): number {
  const r = Math.max(0, Math.round(rM / grid.cellM));
  const row = Math.floor(i / grid.cols), col = i - row * grid.cols;
  let t = 0;
  for (let y = Math.max(0, row - r); y <= Math.min(grid.rows - 1, row + r); y++)
    for (let x = Math.max(0, col - r); x <= Math.min(grid.cols - 1, col + r); x++) t |= tags[y * grid.cols + x];
  return t;
}

function nearestFoodCell(grid: Grid, food: Float32Array, i: number, rM: number): number {
  const r = Math.max(1, Math.round(rM / grid.cellM));
  const row = Math.floor(i / grid.cols), col = i - row * grid.cols;
  let best = i, bestV = -1;
  for (let y = Math.max(0, row - r); y <= Math.min(grid.rows - 1, row + r); y++)
    for (let x = Math.max(0, col - r); x <= Math.min(grid.cols - 1, col + r); x++) {
      const v = food[y * grid.cols + x];
      if (v > bestV) {
        bestV = v;
        best = y * grid.cols + x;
      }
    }
  return best;
}

/** Finds connected patches of food cells (4-neighbour) and reports each one. */
function labelPatches(
  grid: Grid,
  isMember: (i: number) => boolean,
  ids: Int32Array,
  onPatch: (sizeCells: number, cells: number[]) => void,
): void {
  const { rows, cols } = grid;
  let next = 0;
  const stack: number[] = [];
  for (let s = 0; s < rows * cols; s++) {
    if (!isMember(s) || ids[s] >= 0) continue;
    const cells: number[] = [];
    ids[s] = next;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop()!;
      cells.push(i);
      const r = Math.floor(i / cols), c = i - r * cols;
      const nb = [r > 0 ? i - cols : -1, r < rows - 1 ? i + cols : -1, c > 0 ? i - 1 : -1, c < cols - 1 ? i + 1 : -1];
      for (const j of nb) if (j >= 0 && isMember(j) && ids[j] < 0) {
        ids[j] = next;
        stack.push(j);
      }
    }
    next++;
    onPatch(cells.length, cells);
  }
}
