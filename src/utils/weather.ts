// Game-day weather for the next-game card. Uses Open-Meteo — free, keyless, no
// committed secret (fits the Spark-plan constraint), with a sibling geocoding
// API to turn a place into coordinates. Results are cached in localStorage per
// location+date so opening Home repeatedly doesn't re-hit the API. Everything
// degrades to null silently: weather is a nicety, never a blocker.
//
// The geocoder is a PLACE-NAME search (towns and postal codes), not an address
// search, so a game's free-text location is never sent to it whole: a street
// address or a field name finds nothing, and a common park name finds the
// wrong one ("Memorial Park" is in Alabama). resolvePlace() below pulls the
// town or ZIP out of the text instead, and falls back to the team's home
// location.

export type WeatherIconKey =
  | "sun"
  | "cloud"
  | "rain"
  | "snow"
  | "fog"
  | "storm";

export interface GameWeather {
  code: number;
  label: string;
  icon: WeatherIconKey;
  highF: number | null;
  lowF: number | null;
  precipPct: number | null;
  // Where the forecast is for ("Florence, Kentucky"), so the coach can see
  // when it isn't where the game is. Absent on entries cached before this
  // was recorded.
  place?: string;
}

// WMO weather-interpretation codes (Open-Meteo `weather_code`) → a short label
// and the icon bucket we render. Pure + exported so the mapping is unit-tested
// without any network.
export const describeWeatherCode = (
  code: number,
): { label: string; icon: WeatherIconKey } => {
  if (code === 0) return { label: "Clear", icon: "sun" };
  if (code === 1) return { label: "Mostly clear", icon: "sun" };
  if (code === 2) return { label: "Partly cloudy", icon: "cloud" };
  if (code === 3) return { label: "Overcast", icon: "cloud" };
  if (code === 45 || code === 48) return { label: "Fog", icon: "fog" };
  if (code >= 51 && code <= 57) return { label: "Drizzle", icon: "rain" };
  if (code >= 61 && code <= 67) return { label: "Rain", icon: "rain" };
  if (code >= 71 && code <= 77) return { label: "Snow", icon: "snow" };
  if (code >= 80 && code <= 82) return { label: "Showers", icon: "rain" };
  if (code === 85 || code === 86)
    return { label: "Snow showers", icon: "snow" };
  if (code >= 95) return { label: "Thunderstorm", icon: "storm" };
  return { label: "—", icon: "cloud" };
};

// Whole-day difference from today (local) to an ISO yyyy-mm-dd date. Negative =
// past. Used to keep requests inside Open-Meteo's ~16-day forecast horizon.
export const daysUntil = (isoDate: string, now: Date = new Date()): number => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate || "");
  if (!m) return NaN;
  const target = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
  ).getTime();
  const today = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  return Math.round((target - today) / 86_400_000);
};

// v2: entries now carry the resolved place, and v1 could hold a "no weather"
// written after a rate-limited request.
const CACHE_PREFIX = "cc.weather:v2:";
const CACHE_TTL_MS = 3 * 60 * 60 * 1000; // 3h — forecasts don't move that fast

interface CacheEntry {
  at: number;
  data: GameWeather | null;
}

const readCache = (key: string): CacheEntry | null => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEntry;
    if (Date.now() - parsed.at > CACHE_TTL_MS) return null;
    return parsed;
  } catch {
    return null;
  }
};

const writeCache = (key: string, data: GameWeather | null): void => {
  try {
    localStorage.setItem(key, JSON.stringify({ at: Date.now(), data }));
  } catch {
    // Storage full / disabled — fine, we just refetch next time.
  }
};

// --- Turning location text into something the geocoder can find -------------

const US_STATES: Record<string, string> = {
  AL: "Alabama",
  AK: "Alaska",
  AZ: "Arizona",
  AR: "Arkansas",
  CA: "California",
  CO: "Colorado",
  CT: "Connecticut",
  DE: "Delaware",
  DC: "District of Columbia",
  FL: "Florida",
  GA: "Georgia",
  HI: "Hawaii",
  ID: "Idaho",
  IL: "Illinois",
  IN: "Indiana",
  IA: "Iowa",
  KS: "Kansas",
  KY: "Kentucky",
  LA: "Louisiana",
  ME: "Maine",
  MD: "Maryland",
  MA: "Massachusetts",
  MI: "Michigan",
  MN: "Minnesota",
  MS: "Mississippi",
  MO: "Missouri",
  MT: "Montana",
  NE: "Nebraska",
  NV: "Nevada",
  NH: "New Hampshire",
  NJ: "New Jersey",
  NM: "New Mexico",
  NY: "New York",
  NC: "North Carolina",
  ND: "North Dakota",
  OH: "Ohio",
  OK: "Oklahoma",
  OR: "Oregon",
  PA: "Pennsylvania",
  RI: "Rhode Island",
  SC: "South Carolina",
  SD: "South Dakota",
  TN: "Tennessee",
  TX: "Texas",
  UT: "Utah",
  VT: "Vermont",
  VA: "Virginia",
  WA: "Washington",
  WV: "West Virginia",
  WI: "Wisconsin",
  WY: "Wyoming",
};
const STATE_BY_NAME = new Map(
  Object.entries(US_STATES).map(([abbr, name]) => [name.toLowerCase(), abbr]),
);

// A place the geocoder can look up: a ZIP, or a town with its state.
export type PlaceQuery =
  | { kind: "zip"; zip: string }
  | { kind: "city"; city: string; state: string };

// Pull "City, ST" and/or a ZIP out of free location text — a GameChanger
// venue ("St. Henry Athletic Complex\nFlorence, KY, United States"), a typed
// address ("123 Main St, Florence, KY 41042"), or the team's home-location
// setting ("Florence, KY" / "41042"). Most specific first: a ZIP pins the
// spot, the town is the fallback if that ZIP isn't found. Empty when the text
// names neither (a bare field name), which is the point — the caller then
// uses the team's home location rather than guessing.
export const extractPlaceQueries = (
  text: string | null | undefined,
): PlaceQuery[] => {
  const src = String(text ?? "")
    .replace(/\s*[\r\n]+\s*/g, ", ")
    .trim();
  if (!src) return [];
  const out: PlaceQuery[] = [];

  // A ZIP is five digits that come right after a state, or stand alone as the
  // whole text / the last comma-separated part. A leading house number
  // ("12345 Main St") is neither.
  const zip =
    /\b[A-Za-z]{2}\.?,?\s+(\d{5})(?:-\d{4})?\b/.exec(src)?.[1] ??
    /(?:^|,\s*)(\d{5})(?:-\d{4})?\s*(?:,\s*(?:USA?|United States)\s*)?$/i.exec(
      src,
    )?.[1];
  if (zip) out.push({ kind: "zip", zip });

  // "City, ST" or "City, Statename": the comma-separated part just before a
  // state. Walk the parts so "Suite 4, Florence, KY 41042, United States"
  // finds Florence.
  const parts = src
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  for (let i = parts.length - 1; i >= 1; i--) {
    const stateToken = parts[i].replace(/\s+\d{5}(?:-\d{4})?$/, "").trim();
    const state =
      (/^[A-Za-z]{2}$/.test(stateToken) &&
        US_STATES[stateToken.toUpperCase()] &&
        stateToken.toUpperCase()) ||
      STATE_BY_NAME.get(stateToken.toLowerCase());
    if (!state) continue;
    const city = parts[i - 1];
    // A street line isn't a town ("123 Main St, KY" has none to offer).
    if (city && /[A-Za-z]/.test(city) && !/^\d/.test(city)) {
      out.push({ kind: "city", city, state });
    }
    break;
  }
  // "Florence KY" with no comma — common in a typed home location. The state
  // must be in capitals here: without the comma there is nothing else to tell
  // it from a venue that merely ends in a two-letter word ("... come on in").
  if (!out.some((q) => q.kind === "city")) {
    const m =
      /^([A-Za-z][A-Za-z .'-]*?)\s+([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?$/.exec(
        src,
      );
    if (m && US_STATES[m[2]]) {
      out.push({ kind: "city", city: m[1].trim(), state: m[2] });
    }
  }
  return out;
};

interface GeoHit {
  lat: number;
  lon: number;
  place: string;
}

interface GeoResult {
  name?: string;
  latitude?: number;
  longitude?: number;
  admin1?: string;
  country_code?: string;
  postcodes?: string[];
}

// One geocoder request. THROWS on a non-OK response (429 rate limit, a 5xx)
// so the caller can tell "the service didn't answer" — try again next time —
// from "it answered and there is no such place" (an empty list).
const searchPlaces = async (
  name: string,
  count: number,
): Promise<GeoResult[]> => {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
    name,
  )}&count=${count}&language=en&format=json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`geocoding ${res.status}`);
  const body = (await res.json()) as { results?: GeoResult[] };
  return Array.isArray(body.results) ? body.results : [];
};

const toHit = (r: GeoResult | undefined): GeoHit | null =>
  r?.latitude == null || r?.longitude == null
    ? null
    : {
        lat: r.latitude,
        lon: r.longitude,
        place: [r.name, r.admin1].filter(Boolean).join(", "),
      };

const geocodeQuery = async (q: PlaceQuery): Promise<GeoHit | null> => {
  if (q.kind === "zip") {
    const results = await searchPlaces(q.zip, 10);
    return toHit(
      results.find((r) => r.country_code === "US" || !r.country_code),
    );
  }
  // Ask for several and keep the one in the right state: the search ranks by
  // population, so the first "Florence" is not the Kentucky one.
  const results = await searchPlaces(q.city, 20);
  const stateName = US_STATES[q.state].toLowerCase();
  return toHit(
    results.find(
      (r) =>
        (r.country_code === "US" || !r.country_code) &&
        String(r.admin1 || "").toLowerCase() === stateName,
    ),
  );
};

// Where to fetch the forecast for. The game's own town/ZIP when its location
// names one; otherwise the team's home location (a field name alone can't be
// placed, but home games are at home and away games are rarely far enough to
// change the forecast much). Only a team with NO home location set falls back
// to searching the raw text — the old behaviour, kept so those teams don't
// lose the forecast they had, with the resolved place now shown so a wrong
// guess is visible. Returns null when nothing resolves; throws when the
// service failed.
const resolvePlace = async (
  location: string,
  homeLocation: string,
): Promise<GeoHit | null> => {
  const queries = [
    ...extractPlaceQueries(location),
    ...extractPlaceQueries(homeLocation),
  ];
  for (const q of queries) {
    const hit = await geocodeQuery(q);
    if (hit) return hit;
  }
  if (homeLocation.trim()) return null;
  return toHit((await searchPlaces(location, 1))[0]);
};

// Fetch the daily forecast for one game (its location + date), or null when
// the place can't be resolved, the date is outside the forecast window, or a
// request fails. Cached per location+home+date — but only a real answer is
// cached: a failed or rate-limited request is retried on the next look
// instead of hiding the forecast for three hours.
export const getGameWeather = async (
  location: string | null | undefined,
  isoDate: string | null | undefined,
  homeLocation?: string | null,
): Promise<GameWeather | null> => {
  const loc = (location || "").trim();
  const home = (homeLocation || "").trim();
  const date = (isoDate || "").slice(0, 10);
  if ((!loc && !home) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  if (typeof fetch !== "function") return null;

  // Open-Meteo's free forecast spans roughly today..+16 days. Skip past games
  // and anything beyond the horizon — there's nothing to show.
  const delta = daysUntil(date);
  if (Number.isNaN(delta) || delta < 0 || delta > 16) return null;

  const cacheKey = `${CACHE_PREFIX}${loc.toLowerCase()}|${home.toLowerCase()}:${date}`;
  const cached = readCache(cacheKey);
  if (cached) return cached.data;

  try {
    const geo = await resolvePlace(loc, home);
    if (!geo) {
      // The geocoder answered: there is no such place. That won't change in
      // three hours, so remember it.
      writeCache(cacheKey, null);
      return null;
    }
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${geo.lat}&longitude=${geo.lon}` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
      `&temperature_unit=fahrenheit&timezone=auto&start_date=${date}&end_date=${date}`;
    const res = await fetch(url);
    // Not cached: a 429 or 5xx says nothing about the weather.
    if (!res.ok) return null;
    const body = (await res.json()) as {
      daily?: {
        weather_code?: number[];
        temperature_2m_max?: number[];
        temperature_2m_min?: number[];
        precipitation_probability_max?: number[];
      };
    };
    const d = body.daily;
    const code = d?.weather_code?.[0];
    if (d == null || code == null) {
      writeCache(cacheKey, null);
      return null;
    }
    const round = (n: number | undefined): number | null =>
      typeof n === "number" && !Number.isNaN(n) ? Math.round(n) : null;
    const { label, icon } = describeWeatherCode(code);
    const weather: GameWeather = {
      code,
      label,
      icon,
      highF: round(d.temperature_2m_max?.[0]),
      lowF: round(d.temperature_2m_min?.[0]),
      precipPct: round(d.precipitation_probability_max?.[0]),
      ...(geo.place ? { place: geo.place } : {}),
    };
    writeCache(cacheKey, weather);
    return weather;
  } catch {
    return null;
  }
};
