import { describe, it, expect } from "vitest";
import {
  aggregateGameLines,
  buildCsvHeaderIndex,
  deriveSeasonFromGameLines,
  inningsToOuts,
  latestGameLineMovement,
  outsToInnings,
  parseGameChangerStatsCsv,
  rederivePlayerSeasonStats,
  rederiveSeasonStats,
  seasonSeriesFromGameLines,
} from "./stats";

describe("innings pitched are thirds notation, not decimals", () => {
  it("converts to outs and back", () => {
    expect(inningsToOuts(5.2)).toBe(17);
    expect(inningsToOuts(4.1)).toBe(13);
    expect(inningsToOuts(0.2)).toBe(2);
    expect(inningsToOuts(6)).toBe(18);
    expect(outsToInnings(17)).toBeCloseTo(5.2);
    expect(outsToInnings(27)).toBe(9);
  });

  it("reads a fraction that can't be thirds as a true decimal, to the nearest out", () => {
    expect(inningsToOuts(4.33)).toBe(13);
    expect(inningsToOuts(4.67)).toBe(14);
    // A total an older build mis-summed (4.2 + 3.2 + 0.2 → 7.6).
    expect(inningsToOuts(7.6)).toBe(23);
    expect(inningsToOuts(-1)).toBe(0);
    expect(inningsToOuts("x")).toBe(0);
    expect(inningsToOuts(undefined)).toBe(0);
  });

  it("sums 4.2 + 3.2 + 0.2 to 9.0 (not 7.6)", () => {
    const season = aggregateGameLines([
      { ip: 4.2, pIp: 4.2 },
      { ip: 3.2, pIp: 3.2 },
      { ip: 0.2, pIp: 0.2 },
    ]);
    expect(season.ip).toBeCloseTo(9);
    expect(season.pIp).toBeCloseTo(9);
  });

  it("carries a partial inning in thirds", () => {
    expect(aggregateGameLines([{ pIp: 2.1 }, { pIp: 1.1 }]).pIp).toBeCloseTo(
      3.2,
    );
    expect(aggregateGameLines([{ pIp: 2.2 }, { pIp: 1.2 }]).pIp).toBeCloseTo(
      4.1,
    );
  });

  it("weights ERA and WHIP by real innings", () => {
    // 0.2 is ⅔ of an inning, 5.1 is 5⅓: 6 innings in all.
    const season = aggregateGameLines([
      { pIp: 0.2, pEra: 27, pWhip: 3 },
      { pIp: 5.1, pEra: 0, pWhip: 0.75 },
    ]);
    expect(season.pEra).toBeCloseTo((27 * (2 / 3)) / 6);
    expect(season.pWhip).toBeCloseTo((3 * (2 / 3) + 0.75 * (16 / 3)) / 6);
  });
});

describe("season totals only read games that count", () => {
  const line = (ab: number, h: number) => ({ p1: { ab, h } });
  const games = [
    { id: "g1", date: "2026-04-01", status: "final", playerStats: line(4, 1) },
    {
      id: "scrim",
      date: "2026-04-08",
      status: "final",
      isScrimmage: true,
      playerStats: line(4, 4),
    },
    // Score cleared after the import: back to scheduled, line still attached.
    {
      id: "cleared",
      date: "2026-04-15",
      status: "scheduled",
      teamScore: null,
      opponentScore: null,
      playerStats: line(4, 4),
    },
    {
      id: "g2",
      date: "2026-04-22",
      teamScore: 5,
      opponentScore: 2,
      playerStats: line(2, 1),
    },
  ];

  it("leaves scrimmages and un-finalized games out of the derivation", () => {
    const season = deriveSeasonFromGameLines(games, "p1");
    expect(season).toMatchObject({ ab: 6, h: 2 });
  });

  it("returns null when none of the player's lines count", () => {
    expect(deriveSeasonFromGameLines(games.slice(1, 3), "p1")).toBeNull();
  });

  it("the movement and series readers use the same games", () => {
    const series = seasonSeriesFromGameLines(games, "p1");
    expect(series.map((s) => s.ab)).toEqual([4, 6]);
    const move = latestGameLineMovement(games, "p1");
    expect(move!.date).toBe("2026-04-22");
    expect(move!.prior.ab).toBe(4);
    expect(move!.current.ab).toBe(6);
  });
});

describe("rederiveSeasonStats", () => {
  const g = (id: string, stats: any, extra: any = {}) => ({
    id,
    status: "final",
    playerStats: stats,
    ...extra,
  });
  const p1 = {
    id: "p1",
    name: "Ava",
    stats: { ab: 7, h: 4, avg: 4 / 7, pIp: 2, pEra: 3, velocity: 48 },
  };
  const before = [
    g("g1", { p1: { ab: 4, h: 1 } }),
    g("g2", { p1: { ab: 3, h: 3, pIp: 2, pEra: 3 } }),
  ];

  it("drops a deleted game's contribution, including keys only it produced", () => {
    const after = before.slice(0, 1);
    const [next] = rederiveSeasonStats([p1], after, before);
    expect(next.stats).toMatchObject({ ab: 4, h: 1 });
    expect(next.stats.avg).toBeCloseTo(0.25);
    expect(next.stats).not.toHaveProperty("pIp");
    expect(next.stats).not.toHaveProperty("pEra");
    // Never came from a game line, so it is not ours to clear.
    expect(next.stats.velocity).toBe(48);
  });

  it("drops a game flipped to a scrimmage and restores it when flipped back", () => {
    const scrim = [before[0], { ...before[1], isScrimmage: true }];
    const [off] = rederiveSeasonStats([p1], scrim, before);
    expect(off.stats).toMatchObject({ ab: 4, h: 1 });
    const [on] = rederiveSeasonStats([off], before, scrim);
    expect(on.stats).toMatchObject({ ab: 7, h: 4, pIp: 2 });
  });

  it("clears the derived keys when the last counted game goes away", () => {
    const [next] = rederiveSeasonStats([p1], [], before);
    expect(next.stats).toEqual({ velocity: 48 });
  });

  it("never touches a player with no per-game lines (season-CSV stats stay)", () => {
    const csvOnly = { id: "p2", stats: { ab: 40, h: 12, avg: 0.3 } };
    expect(rederivePlayerSeasonStats(csvOnly, before, before)).toBe(csvOnly);
    // A line that has never counted (a scrimmage import) changes nothing either.
    const scrimOnly = [g("s", { p2: { ab: 3, h: 3 } }, { isScrimmage: true })];
    expect(rederivePlayerSeasonStats(csvOnly, scrimOnly, scrimOnly)).toBe(
      csvOnly,
    );
  });

  it("returns the same array when nothing moved, so the caller can skip the write", () => {
    const settled = rederiveSeasonStats([p1], before, before);
    expect(rederiveSeasonStats(settled, before, before)).toBe(settled);
  });
});

describe("buildCsvHeaderIndex — batted-ball rates", () => {
  it('reads "FB%" / "LD%" / "GB%" even when a bare key sits earlier in the row', () => {
    const headers = [
      "first",
      "last",
      "ab",
      "fb",
      "ld",
      "gb",
      "ld%",
      "fb%",
      "gb%",
    ];
    const idx = buildCsvHeaderIndex(headers);
    expect(idx.ld).toBe(6);
    expect(idx.fb).toBe(7);
    expect(idx.gb).toBe(8);
  });

  it("still finds the bare spelling when there is no % column", () => {
    const idx = buildCsvHeaderIndex(["first", "last", "fb", "gb", "ld"]);
    expect([idx.fb, idx.gb, idx.ld]).toEqual([2, 3, 4]);
  });

  it("does not read a fastball count as the fly-ball rate", () => {
    const csv = [
      "First,Last,AB,H,AVG,FB,FB%",
      "Ava,Stone,10,3,.300,42,35.5",
    ].join("\n");
    const out = parseGameChangerStatsCsv(csv);
    if ("error" in out) throw new Error(out.error);
    expect(out.rows[0].patch.fb).toBeCloseTo(0.355);
  });
});
