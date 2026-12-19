// Hourly forecast from Open-Meteo (free, no key): wind, temperature, pressure, precipitation.
// https://open-meteo.com/en/docs

export interface HourWeather {
  /** Local wall-clock time at the hunt area, "YYYY-MM-DDTHH:MM". */
  time: string;
  tempF: number;
  windMph: number;
  gustMph: number;
  /** Direction the wind blows FROM, degrees clockwise from north. */
  windFromDeg: number;
  pressureHpa: number;
  precipIn: number;
  snowIn: number;
  cloudPct: number;
}

export interface Forecast {
  hours: HourWeather[];
  utcOffsetSeconds: number;
  timezone: string;
}

export function buildWeatherUrl(lat: number, lon: number): string {
  const p = new URLSearchParams({
    latitude: lat.toFixed(4),
    longitude: lon.toFixed(4),
    hourly: "temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,pressure_msl,precipitation,snowfall,cloud_cover",
    temperature_unit: "fahrenheit",
    wind_speed_unit: "mph",
    precipitation_unit: "inch",
    timezone: "auto",
    past_days: "2",
    forecast_days: "8",
  });
  return `https://api.open-meteo.com/v1/forecast?${p}`;
}

interface OpenMeteoJson {
  utc_offset_seconds: number;
  timezone: string;
  hourly: Record<string, (number | null)[]> & { time: string[] };
}

export function parseForecast(j: OpenMeteoJson): Forecast {
  const h = j.hourly;
  const num = (k: string, i: number) => Number(h[k]?.[i] ?? NaN);
  const hours: HourWeather[] = h.time.map((time, i) => ({
    time,
    tempF: num("temperature_2m", i),
    windMph: num("wind_speed_10m", i),
    gustMph: num("wind_gusts_10m", i),
    windFromDeg: num("wind_direction_10m", i),
    pressureHpa: num("pressure_msl", i),
    precipIn: num("precipitation", i) || 0,
    snowIn: num("snowfall", i) || 0,
    cloudPct: num("cloud_cover", i),
  }));
  return { hours, utcOffsetSeconds: j.utc_offset_seconds, timezone: j.timezone };
}

export async function fetchForecast(lat: number, lon: number, signal?: AbortSignal): Promise<Forecast> {
  const res = await fetch(buildWeatherUrl(lat, lon), { signal });
  if (!res.ok) throw new Error(`Weather service answered ${res.status}`);
  return parseForecast(await res.json());
}

/** Averages wind as a vector so 350° and 10° average to 0°, not 180°. */
export function averageWind(hours: HourWeather[]): { fromDeg: number; mph: number; steadiness: number } {
  let x = 0;
  let y = 0;
  let speed = 0;
  for (const h of hours) {
    const a = (h.windFromDeg * Math.PI) / 180;
    x += Math.sin(a) * h.windMph;
    y += Math.cos(a) * h.windMph;
    speed += h.windMph;
  }
  const n = Math.max(1, hours.length);
  const mag = Math.hypot(x, y) / n;
  const fromDeg = ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360;
  return { fromDeg, mph: speed / n, steadiness: speed > 0 ? mag / (speed / n) : 1 };
}
