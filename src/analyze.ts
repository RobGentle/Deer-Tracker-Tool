// Runs a full analysis for a drawn box: downloads data, scores, rates the day.

import { Grid, bboxAreaKm2, bufferBBox } from "./model/grid";
import { ringsAreaKm2, ringsBBox, type Rings } from "./model/area";
import { analyzeTerrain } from "./model/terrain";
import { score, seasonFor, type ScoreResult, type Sit } from "./model/score";
import { rateDay, sitHours, sunTimes, type HourRating, type SunTimes } from "./model/movement";
import { loadElevation } from "./data/elevation";
import { fetchAreaNames, fetchFeatures } from "./data/osm";
import { loadLandCover, type LandCover } from "./data/landcover";
import { averageWind, fetchForecast, type Forecast } from "./data/weather";

export const MAX_AREA_KM2 = 40; // about 15 square miles
export const CONTEXT_M = 600; // look this far outside the box for roads, cover and food

export interface AnalyzeOptions {
  /** The hunt area: a drawn shape or box, as polygon rings. */
  area: Rings;
  date: string; // YYYY-MM-DD, local
  sit: Sit;
  /** Manual wind (blowing from, degrees) instead of the forecast. */
  windOverride?: { fromDeg: number; mph: number };
  onProgress?: (msg: string) => void;
  signal?: AbortSignal;
}

export interface Analysis {
  grid: Grid;
  result: ScoreResult;
  wind: { fromDeg: number; mph: number; source: "forecast" | "manual" | "assumed"; steadiness?: number };
  tempF?: number;
  sun: SunTimes;
  hours: HourRating[];
  forecast?: Forecast;
  areaNames: string[][];
  featureCount: number;
  landCoverYear?: number;
  warnings: string[];
}

/** Returns why an area can't be analyzed, or null when it's fine. */
export function areaCheck(area: Rings): string | null {
  const km2 = ringsAreaKm2(area);
  const acres = (k: number) => Math.round(k * 247.105).toLocaleString();
  if (km2 > MAX_AREA_KM2) return `That area is ${acres(km2)} acres. Keep it under ${acres(MAX_AREA_KM2)} acres.`;
  // The download and scoring grid covers the shape's bounding box.
  if (bboxAreaKm2(ringsBBox(area)) > MAX_AREA_KM2 * 2.5)
    return "That shape is too spread out to analyze at once. Draw a more compact shape, or split it in two.";
  return null;
}

export async function analyze(opts: AnalyzeOptions): Promise<Analysis> {
  const { area, date, sit } = opts;
  const box = ringsBBox(area);
  const progress = opts.onProgress ?? (() => {});
  const check = areaCheck(area);
  if (check) throw new Error(check);
  const warnings: string[] = [];
  const center: [number, number] = [(box.north + box.south) / 2, (box.east + box.west) / 2];
  const outer = bufferBBox(box, CONTEXT_M);
  const grid = Grid.forBBox(outer);

  progress("Downloading weather, terrain and map features…");
  const weatherP = fetchForecast(center[0], center[1], opts.signal).catch((e) => {
    warnings.push(`Weather forecast unavailable (${e.message}).`);
    return undefined;
  });
  const elevP = loadElevation(grid).catch((e) => {
    warnings.push(`Elevation unavailable (${e.message}); scoring without terrain.`);
    return grid.field();
  });
  const landCoverP: Promise<LandCover | undefined> = loadLandCover(grid, opts.signal).catch((e) => {
    warnings.push(`Satellite land cover unavailable (${e.message}), so woods and fields come only from OpenStreetMap.`);
    return undefined;
  });
  const featuresP = fetchFeatures(grid.bbox, opts.signal).catch((e) => {
    warnings.push(`${e.message}. Roads, trails and parking are missing, so pressure is underestimated.`);
    return [];
  });
  const [forecast, elev, features, landCover] = await Promise.all([weatherP, elevP, featuresP, landCoverP]);

  const sun = sunTimes(date, center[0], center[1]);
  let wind: Analysis["wind"];
  let tempF: number | undefined;
  const sitWx = forecast ? sitHours(forecast, date, sit, sun) : [];
  if (sitWx.length) {
    tempF = sitWx.reduce((s, h) => s + h.tempF, 0) / sitWx.length;
  }
  if (opts.windOverride) {
    wind = { ...opts.windOverride, source: "manual" };
  } else if (sitWx.length) {
    const w = averageWind(sitWx);
    wind = { fromDeg: w.fromDeg, mph: w.mph, source: "forecast", steadiness: w.steadiness };
    if (w.steadiness < 0.6) warnings.push("The forecast wind shifts during this sit. Check the spot's list of good winds.");
  } else {
    wind = { fromDeg: 315, mph: 8, source: "assumed" };
    warnings.push("No forecast for that date, so a NW 8 mph wind was assumed. Set the wind by hand for a better read.");
  }

  progress(`Scoring ${grid.rows * grid.cols} cells…`);
  await new Promise((r) => setTimeout(r, 0));
  const terrain = analyzeTerrain(grid, elev);
  const month = Number(date.slice(5, 7));
  const result = score({ grid, box, area, features, terrain, windFromDeg: wind.fromDeg, windMph: wind.mph, sit, month, tempF, landCover });

  const hours = forecast ? rateDay(forecast, date, sun, seasonFor(month)) : [];

  progress("Looking up public land names…");
  const areaNames = await fetchAreaNames(result.spots.map((s) => [s.lat, s.lon]), opts.signal).catch(() => []);

  return { grid, result, wind, tempF, sun, hours, forecast, areaNames, featureCount: features.length, landCoverYear: landCover?.year, warnings };
}
