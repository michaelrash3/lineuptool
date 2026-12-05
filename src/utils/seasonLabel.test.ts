import { describe, it, expect } from "vitest";
import { parseSeasonLabel } from "./seasonLabel";
import { calculateBaseballAge } from "./dates";
import { computeNextSeason } from "../constants/ui";

describe("parseSeasonLabel", () => {
  it("reads the usual label", () => {
    expect(parseSeasonLabel("Spring 2026")).toEqual({
      term: "spring",
      year: 2026,
    });
    expect(parseSeasonLabel("fall 2025")).toEqual({ term: "fall", year: 2025 });
  });

  it("tolerates stray whitespace, apostrophes and two-digit years", () => {
    for (const label of [
      "Spring 2026 ",
      "  Spring  2026",
      "Spring '26",
      "Spring ’26",
      "Spring 26",
      "spring2026",
      "2026 Spring",
      "Spring, 2026",
    ]) {
      expect(parseSeasonLabel(label)).toEqual({ term: "spring", year: 2026 });
    }
  });

  it("reads the other terms, and a bare year", () => {
    expect(parseSeasonLabel("Summer 2026")?.term).toBe("summer");
    expect(parseSeasonLabel("Winter '26")?.term).toBe("winter");
    expect(parseSeasonLabel("Autumn 2026")?.term).toBe("fall");
    expect(parseSeasonLabel("2026")).toEqual({ term: null, year: 2026 });
  });

  it("takes the first year of a split-year label", () => {
    expect(parseSeasonLabel("Fall 2025-26")).toEqual({
      term: "fall",
      year: 2025,
    });
  });

  it("does not mistake an age group for a year", () => {
    expect(parseSeasonLabel("10U Spring 2026")).toEqual({
      term: "spring",
      year: 2026,
    });
    expect(parseSeasonLabel("10U Spring")).toBeNull();
  });

  it("returns null when there is no year to find", () => {
    expect(parseSeasonLabel("")).toBeNull();
    expect(parseSeasonLabel("   ")).toBeNull();
    expect(parseSeasonLabel(null)).toBeNull();
    expect(parseSeasonLabel("Spring")).toBeNull();
    expect(parseSeasonLabel("Travel Ball")).toBeNull();
  });
});

describe("the two readers agree on a messy label", () => {
  // Born June 2016: 9 for a spring-2026 season (May-1 cutoff), 10 for fall.
  const dob = "2016-06-15";

  it("calculateBaseballAge survives a trailing space and an apostrophe year", () => {
    expect(calculateBaseballAge(dob, "Spring 2026")).toBe(9);
    expect(calculateBaseballAge(dob, "Spring 2026 ")).toBe(9);
    expect(calculateBaseballAge(dob, "Spring '26")).toBe(9);
    expect(calculateBaseballAge(dob, "Spring 26")).toBe(9);
    // Fall plays under the NEXT spring's ages.
    expect(calculateBaseballAge(dob, "Fall 2026 ")).toBe(10);
    expect(calculateBaseballAge(dob, "Fall '26")).toBe(10);
    // A bare year is that year.
    expect(calculateBaseballAge(dob, "2026")).toBe(9);
  });

  it("computeNextSeason survives them too", () => {
    expect(computeNextSeason("Spring 2026 ")).toEqual({
      nextSeason: "Fall 2026",
      shouldBump: true,
    });
    expect(computeNextSeason("Spring '26")).toEqual({
      nextSeason: "Fall 2026",
      shouldBump: true,
    });
    expect(computeNextSeason(" fall 26")).toEqual({
      nextSeason: "Spring 2027",
      shouldBump: false,
    });
  });

  it("computeNextSeason still declines what it has no rule for", () => {
    expect(computeNextSeason("Summer 2026")).toBeNull();
    expect(computeNextSeason("2026")).toBeNull();
    expect(computeNextSeason("Travel Ball")).toBeNull();
    expect(computeNextSeason("")).toBeNull();
  });
});
