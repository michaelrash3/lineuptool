import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  daysUntil,
  describeWeatherCode,
  extractPlaceQueries,
  getGameWeather,
} from "./weather";

describe("describeWeatherCode", () => {
  it("maps representative WMO codes to label + icon bucket", () => {
    expect(describeWeatherCode(0)).toEqual({ label: "Clear", icon: "sun" });
    expect(describeWeatherCode(3)).toEqual({
      label: "Overcast",
      icon: "cloud",
    });
    expect(describeWeatherCode(48)).toEqual({ label: "Fog", icon: "fog" });
    expect(describeWeatherCode(63).icon).toBe("rain");
    expect(describeWeatherCode(75).icon).toBe("snow");
    expect(describeWeatherCode(82).icon).toBe("rain");
    expect(describeWeatherCode(95).icon).toBe("storm");
  });
});

describe("daysUntil", () => {
  const now = new Date(2026, 5, 26); // 2026-06-26 local
  it("counts whole days to a future date", () => {
    expect(daysUntil("2026-06-26", now)).toBe(0);
    expect(daysUntil("2026-06-29", now)).toBe(3);
  });
  it("is negative for past dates and NaN for junk", () => {
    expect(daysUntil("2026-06-20", now)).toBe(-6);
    expect(Number.isNaN(daysUntil("not-a-date", now))).toBe(true);
  });
});

describe("getGameWeather", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 26));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const futureDate = "2026-06-28";

  it("returns null without fetching for missing location/date or past games", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    expect(await getGameWeather("", futureDate)).toBeNull();
    expect(await getGameWeather("Field", "")).toBeNull();
    expect(await getGameWeather("Field", "2026-06-01")).toBeNull(); // past
    expect(await getGameWeather("Field", "2030-01-01")).toBeNull(); // beyond horizon
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("geocodes then fetches the daily forecast and shapes the result", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ results: [{ latitude: 40, longitude: -83 }] }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          daily: {
            weather_code: [61],
            temperature_2m_max: [72.4],
            temperature_2m_min: [55.6],
            precipitation_probability_max: [80],
          },
        }),
      } as Response);

    const w = await getGameWeather("City Park", futureDate);
    expect(w).toEqual({
      code: 61,
      label: "Rain",
      icon: "rain",
      highF: 72,
      lowF: 56,
      precipPct: 80,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("caches the result so a repeat call does not refetch", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ results: [{ latitude: 1, longitude: 2 }] }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          daily: {
            weather_code: [0],
            temperature_2m_max: [70],
            temperature_2m_min: [50],
            precipitation_probability_max: [0],
          },
        }),
      } as Response);

    await getGameWeather("City Park", futureDate);
    const second = await getGameWeather("City Park", futureDate);
    expect(second?.label).toBe("Clear");
    expect(fetchSpy).toHaveBeenCalledTimes(2); // not 4 — second call hit cache
  });

  it("caches a null when the location can't be geocoded", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({ results: [] }),
    } as Response);
    expect(await getGameWeather("Nowhere Field", futureDate)).toBeNull();
    expect(await getGameWeather("Nowhere Field", futureDate)).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1); // negative result cached
  });

  // --- Resolving the place -------------------------------------------------

  const ok = (body: unknown) =>
    ({ ok: true, json: async () => body }) as Response;
  const forecast = ok({
    daily: {
      weather_code: [0],
      temperature_2m_max: [70],
      temperature_2m_min: [50],
      precipitation_probability_max: [0],
    },
  });
  const urlOf = (spy: any, i: number) => String(spy.mock.calls[i][0]);

  it("geocodes the town out of a venue + address, not the raw text", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        ok({
          results: [
            // Ranked by population: the first Florence is not Kentucky's.
            {
              name: "Florence",
              admin1: "Alabama",
              country_code: "US",
              latitude: 34.8,
              longitude: -87.7,
            },
            {
              name: "Florence",
              admin1: "Tuscany",
              country_code: "IT",
              latitude: 43.8,
              longitude: 11.2,
            },
            {
              name: "Florence",
              admin1: "Kentucky",
              country_code: "US",
              latitude: 39.0,
              longitude: -84.6,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(forecast);

    const w = await getGameWeather(
      "St. Henry Athletic Complex\nFlorence, KY, United States",
      futureDate,
    );
    expect(urlOf(fetchSpy, 0)).toContain("name=Florence&");
    expect(urlOf(fetchSpy, 0)).not.toContain("Henry");
    expect(urlOf(fetchSpy, 1)).toContain("latitude=39&longitude=-84.6");
    expect(w?.place).toBe("Florence, Kentucky");
  });

  it("tries the ZIP first and falls back to the town", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(ok({ results: [] })) // ZIP not found
      .mockResolvedValueOnce(
        ok({
          results: [
            {
              name: "Florence",
              admin1: "Kentucky",
              country_code: "US",
              latitude: 39,
              longitude: -84.6,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(forecast);
    const w = await getGameWeather(
      "7500 Oakbrook Dr, Florence, KY 41042",
      futureDate,
    );
    expect(urlOf(fetchSpy, 0)).toContain("name=41042&");
    expect(urlOf(fetchSpy, 1)).toContain("name=Florence&");
    expect(w?.place).toBe("Florence, Kentucky");
  });

  it("uses the team's home location for a bare field name — and never searches the field name", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        ok({
          results: [
            {
              name: "Florence",
              admin1: "Kentucky",
              country_code: "US",
              latitude: 39,
              longitude: -84.6,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(forecast);
    const w = await getGameWeather("Memorial Park", futureDate, "Florence, KY");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(urlOf(fetchSpy, 0)).toContain("name=Florence&");
    expect(urlOf(fetchSpy, 0)).not.toContain("Memorial");
    expect(w?.place).toBe("Florence, Kentucky");
  });

  it("shows a forecast for a game with no location when the team has a home location", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        ok({
          results: [
            {
              name: "Florence",
              country_code: "US",
              admin1: "Kentucky",
              latitude: 39,
              longitude: -84.6,
              postcodes: ["41042"],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(forecast);
    expect((await getGameWeather("", futureDate, "41042"))?.label).toBe(
      "Clear",
    );
  });

  it("does not cache a rate-limited or failed geocode — the next look retries", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: false, status: 429 } as Response)
      .mockResolvedValueOnce(
        ok({
          results: [
            {
              name: "Florence",
              admin1: "Kentucky",
              country_code: "US",
              latitude: 39,
              longitude: -84.6,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(forecast);
    expect(await getGameWeather("Florence, KY", futureDate)).toBeNull();
    expect((await getGameWeather("Florence, KY", futureDate))?.label).toBe(
      "Clear",
    );
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("does not cache a failed forecast request or a thrown one", async () => {
    const geo = () =>
      ok({
        results: [
          {
            name: "Florence",
            admin1: "Kentucky",
            country_code: "US",
            latitude: 39,
            longitude: -84.6,
          },
        ],
      });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(geo())
      .mockResolvedValueOnce({ ok: false, status: 503 } as Response)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(geo())
      .mockResolvedValueOnce(forecast);
    expect(await getGameWeather("Florence, KY", futureDate)).toBeNull(); // 503
    expect(await getGameWeather("Florence, KY", futureDate)).toBeNull(); // threw
    expect((await getGameWeather("Florence, KY", futureDate))?.label).toBe(
      "Clear",
    );
    expect(fetchSpy).toHaveBeenCalledTimes(5);
  });
});

describe("extractPlaceQueries", () => {
  it("finds the town and state in a GameChanger venue", () => {
    expect(
      extractPlaceQueries(
        "St. Henry Athletic Complex\nFlorence, KY, United States",
      ),
    ).toEqual([{ kind: "city", city: "Florence", state: "KY" }]);
  });

  it("puts a ZIP ahead of the town", () => {
    expect(extractPlaceQueries("123 Main St, Florence, KY 41042")).toEqual([
      { kind: "zip", zip: "41042" },
      { kind: "city", city: "Florence", state: "KY" },
    ]);
  });

  it("reads the home-location spellings", () => {
    expect(extractPlaceQueries("41042")).toEqual([
      { kind: "zip", zip: "41042" },
    ]);
    expect(extractPlaceQueries("florence, ky")).toEqual([
      { kind: "city", city: "florence", state: "KY" },
    ]);
    expect(extractPlaceQueries("Fort Thomas KY")).toEqual([
      { kind: "city", city: "Fort Thomas", state: "KY" },
    ]);
    expect(extractPlaceQueries("Florence, Kentucky")).toEqual([
      { kind: "city", city: "Florence", state: "KY" },
    ]);
  });

  it("finds nothing in a field name or a bare street address", () => {
    expect(extractPlaceQueries("Memorial Park")).toEqual([]);
    expect(extractPlaceQueries("Field 3")).toEqual([]);
    // A house number is not a ZIP.
    expect(extractPlaceQueries("12345 Main St")).toEqual([]);
    expect(extractPlaceQueries("")).toEqual([]);
    expect(extractPlaceQueries(null)).toEqual([]);
  });
});
