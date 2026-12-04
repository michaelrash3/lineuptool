import { describe, it, expect } from "vitest";
import { blankStats } from "./helpers";
import { readStat } from "./stats";
import {
  fieldingChancesOf,
  leaderNames,
  plateAppearancesOf,
  statLeader,
  teamGamesPlayed,
  type LeaderSpec,
} from "./statLeaders";

const OPS: LeaderSpec = {
  get: (s) => readStat(s, "ops"),
  hi: true,
  qualifier: "pa",
};
const RBI: LeaderSpec = {
  get: (s) => readStat(s, "rbi"),
  hi: true,
  qualifier: "count",
};
const FPCT: LeaderSpec = {
  get: (s) => readStat(s, "fFpct", "fpct"),
  hi: true,
  qualifier: "chances",
};
const ERA: LeaderSpec = {
  get: (s) => readStat(s, "pEra", "era"),
  hi: false,
  qualifier: "ip",
};

const names = (lead: { players: Array<{ name?: string }> } | null) =>
  lead ? lead.players.map((p) => p.name) : null;

describe("statLeader", () => {
  it("a brand-new roster of blank stat lines has no leaders at all", () => {
    const roster = [
      { id: "a", name: "Ava", stats: blankStats() },
      { id: "b", name: "Ben", stats: blankStats() },
    ];
    for (const spec of [OPS, RBI, FPCT, ERA]) {
      expect(statLeader(roster, spec)).toBeNull();
    }
  });

  it("a counting stat needs a positive total", () => {
    const roster = [
      { id: "a", name: "Ava", stats: { rbi: 0 } },
      { id: "b", name: "Ben", stats: { rbi: 4 } },
    ];
    expect(names(statLeader(roster, RBI))).toEqual(["Ben"]);
    expect(statLeader([roster[0]], RBI)).toBeNull();
  });

  it("a hitting rate needs 5 plate appearances, however few games were played", () => {
    const roster = [
      // One hit in one trip: a 2.000 OPS that shouldn't win anything.
      { id: "a", name: "Ava", stats: { ops: 2, pa: 1, ab: 1 } },
      { id: "b", name: "Ben", stats: { ops: 0.8, pa: 5 } },
    ];
    const lead = statLeader(roster, OPS, 2);
    expect(names(lead)).toEqual(["Ben"]);
    expect(lead?.value).toBe(0.8);
  });

  it("...and one per team game once the season is longer than that", () => {
    const roster = [
      { id: "a", name: "Ava", stats: { ops: 1.2, pa: 9 } },
      { id: "b", name: "Ben", stats: { ops: 0.8, pa: 12 } },
    ];
    expect(names(statLeader(roster, OPS, 9))).toEqual(["Ava"]);
    expect(names(statLeader(roster, OPS, 12))).toEqual(["Ben"]);
    expect(statLeader(roster, OPS, 20)).toBeNull();
  });

  it("counts at-bats plus walks when a line was imported without PA", () => {
    expect(plateAppearancesOf({ ab: 4, bb: 1, hbp: 1 })).toBe(6);
    expect(plateAppearancesOf({ pa: 9, ab: 4 })).toBe(9);
    const roster = [
      { id: "a", name: "Ava", stats: { ops: 0.9, ab: 4, bb: 1 } },
    ];
    expect(names(statLeader(roster, OPS))).toEqual(["Ava"]);
  });

  it("a fielding rate needs 5 chances", () => {
    expect(fieldingChancesOf({ fPutouts: 2, fAssists: 1, fErrors: 1 })).toBe(4);
    const roster = [
      { id: "a", name: "Ava", stats: { fpct: 1, tc: 2 } },
      { id: "b", name: "Ben", stats: { fpct: 0.9, tc: 10 } },
    ];
    expect(names(statLeader(roster, FPCT))).toEqual(["Ben"]);
  });

  it("a pitching rate needs innings — and lower is better", () => {
    const roster = [
      { id: "a", name: "Ava", stats: { era: 0, ip: 0 } },
      { id: "b", name: "Ben", stats: { era: 3.5, ip: 6 } },
      { id: "c", name: "Cal", stats: { pEra: 2.1, pIp: 0.1 } },
    ];
    const lead = statLeader(roster, ERA);
    expect(names(lead)).toEqual(["Cal"]);
    expect(lead?.value).toBe(2.1);
  });

  it("returns co-leaders on a tie: bigger sample first, then by name", () => {
    const roster = [
      { id: "z", name: "Zoe", stats: { ops: 0.9, pa: 10 } },
      { id: "a", name: "Ava", stats: { ops: 0.9, pa: 10 } },
      { id: "m", name: "Mia", stats: { ops: 0.9, pa: 22 } },
      { id: "b", name: "Ben", stats: { ops: 0.5, pa: 30 } },
    ];
    expect(names(statLeader(roster, OPS))).toEqual(["Mia", "Ava", "Zoe"]);
    const counting = [
      { id: "z", name: "Zoe", stats: { rbi: 7 } },
      { id: "a", name: "Ava", stats: { rbi: 7 } },
    ];
    expect(names(statLeader(counting, RBI))).toEqual(["Ava", "Zoe"]);
  });

  it("survives an empty roster and players with no stats", () => {
    expect(statLeader([], RBI)).toBeNull();
    expect(statLeader(null, RBI)).toBeNull();
    expect(statLeader([{ id: "a", name: "Ava" }], RBI)).toBeNull();
  });
});

describe("teamGamesPlayed", () => {
  it("counts finals that aren't scrimmages", () => {
    expect(
      teamGamesPlayed([
        { status: "final", teamScore: 3, opponentScore: 1 },
        { status: "final", teamScore: 3, opponentScore: 1, isScrimmage: true },
        { status: "scheduled" },
      ]),
    ).toBe(1);
    expect(teamGamesPlayed(null)).toBe(0);
  });
});

describe("leaderNames", () => {
  it("joins co-leaders the way a sentence would", () => {
    expect(leaderNames([{ name: "Ava" }])).toBe("Ava");
    expect(leaderNames([{ name: "Ava" }, { name: "Ben" }])).toBe("Ava & Ben");
    expect(
      leaderNames([{ name: "Ava" }, { name: "Ben" }, { name: "Cal" }]),
    ).toBe("Ava, Ben & Cal");
  });
});
