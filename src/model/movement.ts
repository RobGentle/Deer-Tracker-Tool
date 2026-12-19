// How likely deer are to be on their feet each hour of a day, from light and weather.

import * as SunCalc from "suncalc";
import type { Forecast, HourWeather } from "../data/weather";
import type { Season, Sit } from "./score";

export interface HourRating {
  time: string; // local "YYYY-MM-DDTHH:MM"
  hour: number;
  rating: number; // 0-10
  weather: HourWeather;
}

export interface SunTimes {
  sunrise: Date;
  sunset: Date;
  /** Legal shooting light in Illinois: 30 minutes before sunrise to 30 minutes after sunset. */
  legalStart: Date;
  legalEnd: Date;
}

export function sunTimes(dateYmd: string, lat: number, lon: number): SunTimes {
  // Noon UTC-6 on that date keeps SunCalc on the right local day for the central US.
  const d = new Date(`${dateYmd}T18:00:00Z`);
  const t = SunCalc.getTimes(d, lat, lon);
  // Never null at Illinois latitudes; fall back to 7 AM / 5 PM local just in case.
  const sunrise = t.sunrise ?? new Date(`${dateYmd}T13:00:00Z`);
  const sunset = t.sunset ?? new Date(`${dateYmd}T23:00:00Z`);
  return {
    sunrise,
    sunset,
    legalStart: new Date(sunrise.getTime() - 30 * 60_000),
    legalEnd: new Date(sunset.getTime() + 30 * 60_000),
  };
}

/** Formats a Date as local wall-clock "YYYY-MM-DDTHH:MM" using a fixed UTC offset. */
export function localIso(d: Date, offsetSec: number): string {
  return new Date(d.getTime() + offsetSec * 1000).toISOString().slice(0, 16);
}

export function localHourFloat(d: Date, offsetSec: number): number {
  const s = localIso(d, offsetSec);
  return Number(s.slice(11, 13)) + Number(s.slice(14, 16)) / 60;
}

/** The forecast hours that make up a sit: first 3 hours of light, or the last 3. */
export function sitHours(fc: Forecast, dateYmd: string, sit: Sit, sun: SunTimes): HourWeather[] {
  const rise = localHourFloat(sun.sunrise, fc.utcOffsetSeconds);
  const set = localHourFloat(sun.sunset, fc.utcOffsetSeconds);
  const [h0, h1] = sit === "morning" ? [rise - 0.5, rise + 2.5] : [set - 3, set + 0.5];
  return fc.hours.filter((h) => {
    if (!h.time.startsWith(dateYmd)) return false;
    const hr = Number(h.time.slice(11, 13));
    return hr >= Math.floor(h0) && hr <= Math.ceil(h1);
  });
}

/**
 * Rates each daylight hour 0-10. Deer move most at dawn and dusk, more after a
 * cold front (falling temperature, rising pressure), and less in strong wind,
 * heavy rain or unusual warmth.
 */
export function rateDay(fc: Forecast, dateYmd: string, sun: SunTimes, season: Season): HourRating[] {
  const rise = localHourFloat(sun.sunrise, fc.utcOffsetSeconds);
  const set = localHourFloat(sun.sunset, fc.utcOffsetSeconds);
  const idx = fc.hours.findIndex((h) => h.time.startsWith(dateYmd));
  if (idx < 0) return [];
  const day = fc.hours.slice(idx, idx + 24);
  const prev = fc.hours.slice(Math.max(0, idx - 24), idx);
  const mean = (a: HourWeather[], k: keyof HourWeather) =>
    a.length ? a.reduce((s, h) => s + (h[k] as number), 0) / a.length : NaN;
  const tempDrop = mean(prev, "tempF") - mean(day, "tempF"); // + when colder than yesterday
  const normalHigh = [34, 39, 51, 63, 73, 82, 85, 84, 78, 66, 51, 38][Number(dateYmd.slice(5, 7)) - 1];

  return day
    .map((h, k) => {
      const hour = Number(h.time.slice(11, 13)) + 0.5;
      const dawn = Math.exp(-(((hour - (rise + 0.5)) / 1.3) ** 2));
      const dusk = Math.exp(-(((hour - (set - 0.5)) / 1.3) ** 2));
      const midday = season === "rut" ? 0.45 : 0.25;
      let light = Math.max(dawn, dusk, hour > rise && hour < set ? midday : 0.1);

      let wx = 1;
      if (tempDrop >= 8) wx *= 1.25; // front just went through
      else if (tempDrop >= 4) wx *= 1.1;
      if (h.tempF > normalHigh + 12) wx *= 0.75; // unusually warm
      if (season === "late" && h.tempF < 25) wx *= 1.1; // cold pushes them to feed
      if (h.windMph > 20) wx *= 0.6;
      else if (h.windMph > 14) wx *= 0.85;
      else if (h.windMph < 2) wx *= 0.95;
      if (h.precipIn > 0.15) wx *= 0.7;
      else if (h.precipIn > 0 && h.precipIn <= 0.05) wx *= 1.05;
      const p3 = fc.hours[idx + k - 3]?.pressureHpa;
      if (p3 != null && !Number.isNaN(p3)) {
        const dp = h.pressureHpa - p3;
        if (dp > 1.5) wx *= 1.1; // rising after a low
        if (dp < -2.5) wx *= 1.1; // dropping before a storm: they feed ahead of it
      }
      light = Math.min(1, light);
      return { time: h.time, hour: hour - 0.5, rating: Math.round(Math.min(10, light * wx * 9.5) * 10) / 10, weather: h };
    })
    .filter((r) => r.hour >= 4 && r.hour <= 19);
}
