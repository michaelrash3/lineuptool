// lineupEngine/tournamentMidGame.test.ts
// Re-planning a Tournament game that is already under way (fromInning +
// currentLineup on generateTournamentLineup): a player left, or the coach
// edited the inning in play. The innings already played stay exactly as they
// are, and the rest of the game keeps the coach's playing-time mode — the
// lineup on the field is the "starting lineup" from there on.
import { describe, it, expect } from "vitest";
import { generateTournamentLineup } from "../lineupEngine";
import { isCatcherEligible, isPositionBlocked } from "./eligibility";

const ALL = ["P", "C", "1B", "2B", "3B", "SS", "LF", "LCF", "CF", "RCF", "RF"];
const FIELD_10 = ["1B", "2B", "3B", "SS", "LF", "LCF", "RCF", "RF"];
const MODES = ["balanced", "min2", "min1", "starters"] as const;
const OWED: Record<string, number> = { min2: 2, min1: 1 };

// p0 is the weakest fielder, the highest index the strongest.
const mkPlayers = (n: number, over: Record<string, string[]> = {}) =>
  Array.from({ length: n }, (_, i) => ({
    id: `p${i}`,
    name: `P${i}`,
    number: String(i),
    restrictions: [],
    comfortablePositions: over[`p${i}`] ?? ALL,
    stats: {},
  }));
const gradient = (n: number) => {
  const grades: Record<string, any> = {};
  for (let i = 0; i < n; i++) {
    const v = 1 + (4 * i) / Math.max(1, n - 1);
    grades[`p${i}`] = {
      fielding: v,
      arm: v,
      baseballIQ: v,
      speedBaserunning: v,
      contact: v,
      power: v,
      approach: v,
      coachability: 3,
    };
  }
  return { id: "e1", coachRole: "Head", date: "2026-05-01", grades };
};
// p8 pitches and p10 catches, so on an 11-player roster the bench is the two
// weakest fielders, p0 and p1.
const BATTERY = { firstInningOverridesById: { P: "p8", C: "p10" } };

// `everyone` is the roster the grades were written for; `active` who is still
// in the game.
const build = (everyone: any[], over: any = {}, active: any[] = everyone) =>
  generateTournamentLineup({
    activePlayers: active,
    allPlayers: everyone,
    games: [],
    evaluationEvents: [gradient(everyone.length)],
    currentGame: { id: "g1", date: "2026-06-01" },
    totalInnings: 6,
    teamAge: "10U",
    defenseSize: "9",
    battingSize: "roster",
    leagueRuleSet: "USSSA",
    pitchingFormat: "Kid Pitch",
    seed: 3,
    ...over,
  } as any) as any;

const fieldOf = (inn: any): Array<[string, string]> =>
  Object.keys(inn)
    .filter((k) => k !== "BENCH")
    .map((k) => [k, inn[k]?.id]);
const benchOf = (inn: any): string[] => (inn.BENCH || []).map((b: any) => b.id);
const onField = (inn: any, id: string) =>
  fieldOf(inn).some(([, x]) => x === id);
const posOf = (inn: any, id: string) =>
  fieldOf(inn).find(([, x]) => x === id)?.[0] ?? null;
const fieldInnings = (lineup: any[], id: string) =>
  lineup.map((inn, i) => (onField(inn, id) ? i + 1 : 0)).filter(Boolean);

// Every position filled, nobody twice, everyone accounted for, nobody at a
// spot the engine's own eligibility rules block — over the given innings.
// `held` lists seats that are facts on the field or the coach's own pins
// (the battery in play, a held spot), which are honoured as set.
const structure = (
  innings: any[],
  players: any[],
  fielders: number,
  held: Array<[string, string]> = [],
): string[] => {
  const out: string[] = [];
  const byId = new Map(players.map((p) => [p.id, p]));
  const want = Math.min(fielders, players.length);
  const isHeld = (pos: string, id: string) =>
    held.some(([hp, hid]) => hp === pos && hid === id);
  innings.forEach((inn: any, i: number) => {
    const field = fieldOf(inn);
    const everyone = [...field.map(([, id]) => id), ...benchOf(inn)];
    if (field.length !== want)
      out.push(`inning +${i}: ${field.length}/${want} positions filled`);
    if (everyone.some((id) => !id)) out.push(`inning +${i}: empty slot`);
    if (new Set(everyone).size !== everyone.length)
      out.push(`inning +${i}: a player appears twice`);
    if (everyone.length !== players.length)
      out.push(`inning +${i}: ${everyone.length}/${players.length} players`);
    for (const [pos, id] of field) {
      const p = byId.get(id);
      if (!p) out.push(`inning +${i}: ${id} is not in this game`);
      else if (isHeld(pos, id)) continue;
      else if (pos === "C" ? !isCatcherEligible(p) : isPositionBlocked(p, pos))
        out.push(`inning +${i}: ${id} is not cleared for ${pos}`);
    }
  });
  return out;
};

// What the app does to the inning in play when a player leaves and a bench
// kid can take the spot: that kid steps in, nobody else moves.
const stepIn = (inn: any, outId: string, inId: string) => {
  const pos = posOf(inn, outId)!;
  const sub = (inn.BENCH || []).find((b: any) => b.id === inId);
  return {
    ...inn,
    [pos]: sub,
    BENCH: (inn.BENCH || []).filter((b: any) => b.id !== inId),
  };
};
// Two fielders trade places, or a bench kid trades with a fielder.
const trade = (inn: any, a: string, b: string) => {
  const next = { ...inn, BENCH: [...(inn.BENCH || [])] };
  const slim = (id: string) =>
    fieldOf(inn)
      .map(([pos]) => inn[pos])
      .concat(inn.BENCH || [])
      .find((p: any) => p.id === id);
  const put = (where: string | null, who: any, leaving: string) => {
    if (where) next[where] = who;
    else next.BENCH = next.BENCH.map((x: any) => (x.id === leaving ? who : x));
  };
  const pa = posOf(inn, a);
  const pb = posOf(inn, b);
  put(pa, slim(b), a);
  put(pb, slim(a), b);
  return next;
};

describe("a build from scratch is untouched", () => {
  it("fromInning 0, or no lineup to continue, is the ordinary build", () => {
    const players = mkPlayers(11);
    for (const playingTime of MODES) {
      const plain = build(players, { ...BATTERY, playingTime });
      expect(plain.error).toBeUndefined();
      expect(
        build(players, { ...BATTERY, playingTime, fromInning: 0 }),
      ).toEqual(plain);
      expect(
        build(players, {
          ...BATTERY,
          playingTime,
          fromInning: 3,
          currentLineup: null,
        }),
      ).toEqual(plain);
      expect(
        build(players, {
          ...BATTERY,
          playingTime,
          fromInning: 0,
          currentLineup: plain.lineup,
        }),
      ).toEqual(plain);
    }
  });
});

describe("a player leaves mid-game", () => {
  const players = mkPlayers(11);

  it("starters: the kid who steps in plays the rest of the game, and nobody else comes off the bench", () => {
    const start = build(players, { ...BATTERY, playingTime: "starters" });
    // p5 leaves in the third inning; p1 steps in for him.
    const gonePos = posOf(start.lineup[2], "p5")!;
    const edited = start.lineup.map((inn: any, i: number) =>
      i === 2 ? stepIn(inn, "p5", "p1") : inn,
    );
    const active = players.filter((p) => p.id !== "p5");
    const res = build(
      players,
      {
        ...BATTERY,
        playingTime: "starters",
        fromInning: 3,
        currentLineup: edited,
        currentGame: {
          id: "g1",
          date: "2026-06-01",
          midGameRemovals: { p5: { fromInning: 2, reason: "injury" } },
        },
      },
      active,
    );
    expect(res.error).toBeUndefined();
    expect(res.lineup).toHaveLength(6);
    expect(res.lineup.slice(0, 3)).toEqual(edited.slice(0, 3));
    const rest = res.lineup.slice(3);
    expect(structure(rest, active, 9)).toEqual([]);
    for (const inn of rest) {
      expect(inn[gonePos].id).toBe("p1");
      expect(onField(inn, "p0")).toBe(false);
      expect(onField(inn, "p5")).toBe(false);
      expect(benchOf(inn)).toEqual(["p0"]);
      // Everyone else is exactly where the first inning had them.
      for (const [pos, id] of fieldOf(start.lineup[0]))
        if (id !== "p5") expect(inn[pos].id).toBe(id);
    }
    expect(res.tournament.starters[gonePos].id).toBe("p1");
    // The plan reads its swaps off the grid, so the one it lists is the
    // step-in itself — nothing after it.
    expect(res.tournament.substitutions).toEqual([
      {
        inning: 3,
        returnInning: null,
        position: gonePos,
        in: { id: "p1", name: "P1", number: "1" },
        out: { id: "p5", name: "P5", number: "5" },
      },
    ]);
  });

  it("min1: the kid who steps in becomes a starter; the other bench player still gets his inning", () => {
    const start = build(players, { ...BATTERY, playingTime: "min1" });
    // p5 leaves in the very first inning; p1 steps in.
    const edited = start.lineup.map((inn: any, i: number) =>
      i === 0 ? stepIn(inn, "p5", "p1") : inn,
    );
    const active = players.filter((p) => p.id !== "p5");
    const res = build(
      players,
      {
        ...BATTERY,
        playingTime: "min1",
        fromInning: 1,
        currentLineup: edited,
        currentGame: {
          id: "g1",
          date: "2026-06-01",
          midGameRemovals: { p5: { fromInning: 0 } },
        },
      },
      active,
    );
    expect(res.error).toBeUndefined();
    expect(res.warnings).toBeUndefined();
    expect(res.lineup[0]).toEqual(edited[0]);
    expect(structure(res.lineup.slice(1), active, 9)).toEqual([]);
    // p0 is the only bench player left: one inning, in the middle.
    const p0 = fieldInnings(res.lineup, "p0");
    expect(p0).toHaveLength(1);
    expect(p0[0]).toBeGreaterThan(1);
    expect(p0[0]).toBeLessThan(6);
    // p1 holds the spot he took over except for that one inning at most, and
    // no starter sits more than once.
    for (const p of active)
      if (p.id !== "p0")
        expect(fieldInnings(res.lineup, p.id).length).toBeGreaterThanOrEqual(5);
  });

  it("the pitcher leaves with nobody stepping in: the innings played stay, one new arm takes the rest", () => {
    const start = build(players, { ...BATTERY, playingTime: "starters" });
    const active = players.filter((p) => p.id !== "p8");
    // Full re-solve from the third inning: the grid still shows p8 from
    // there on, and innings 1-2 are the record of what happened.
    const res = build(
      players,
      {
        playingTime: "starters",
        fromInning: 2,
        currentLineup: start.lineup,
        currentGame: {
          id: "g1",
          date: "2026-06-01",
          midGameRemovals: { p8: { fromInning: 2 } },
        },
      },
      active,
    );
    expect(res.error).toBeUndefined();
    expect(res.lineup.slice(0, 2)).toEqual(start.lineup.slice(0, 2));
    const rest = res.lineup.slice(2);
    expect(structure(rest, active, 9)).toEqual([]);
    const arms = new Set(rest.map((inn: any) => inn.P.id));
    expect(arms.size).toBe(1);
    expect(arms.has("p8")).toBe(false);
    // The catcher in place keeps the mask, and is not the new arm.
    expect(new Set(rest.map((inn: any) => inn.C.id))).toEqual(new Set(["p10"]));
    // "Starters": the same nine every inning that is left.
    const nine = fieldOf(rest[0])
      .map(([, id]) => id)
      .sort();
    for (const inn of rest)
      expect(
        fieldOf(inn)
          .map(([, id]) => id)
          .sort(),
      ).toEqual(nine);
  });
});

describe("the coach edits the inning in play", () => {
  const players = mkPlayers(11);

  it("min2: a sub in the middle of his stint finishes it, and held spots stay held", () => {
    const start = build(players, { ...BATTERY, playingTime: "min2" });
    // The first sub comes in for innings 2-3.
    const sub = benchOf(start.lineup[0]).find((id) =>
      onField(start.lineup[1], id),
    )!;
    expect(fieldInnings(start.lineup, sub)).toEqual([2, 3]);
    // In the second inning the coach has two starters trade places.
    const [a, b] = fieldOf(start.lineup[1])
      .filter(([pos, id]) => pos !== "P" && pos !== "C" && id !== sub)
      .map(([, id]) => id);
    const edited = start.lineup.map((inn: any, i: number) =>
      i === 1 ? trade(inn, a, b) : inn,
    );
    const locks = {
      [posOf(edited[1], a)!]: a,
      [posOf(edited[1], b)!]: b,
    };
    const res = build(players, {
      ...BATTERY,
      playingTime: "min2",
      stickyOverridesById: locks,
      fromInning: 2,
      currentLineup: edited,
    });
    expect(res.error).toBeUndefined();
    expect(res.warnings).toBeUndefined();
    expect(res.lineup.slice(0, 2)).toEqual(edited.slice(0, 2));
    expect(structure(res.lineup.slice(2), players, 9)).toEqual([]);
    // Both bench players still end up with two innings in a row.
    expect(fieldInnings(res.lineup, sub)).toEqual([2, 3]);
    const other = benchOf(start.lineup[0]).find((id) => id !== sub)!;
    const stint = fieldInnings(res.lineup, other);
    expect(stint).toHaveLength(2);
    expect(stint[1]).toBe(stint[0] + 1);
    // The traded starters hold their new spots whenever they are out there.
    for (const inn of res.lineup.slice(2))
      for (const [pos, id] of Object.entries(locks))
        if (onField(inn, id)) expect(inn[pos].id).toBe(id);
  });

  it("starters: a reliever from the bench keeps the ball, and the arm he relieved sits the rest out", () => {
    const start = build(players, { ...BATTERY, playingTime: "starters" });
    // Third inning: p1 comes off the bench to pitch, p8 goes to it.
    const edited = start.lineup.map((inn: any, i: number) =>
      i === 2 ? trade(inn, "p8", "p1") : inn,
    );
    expect(edited[2].P.id).toBe("p1");
    const res = build(players, {
      ...BATTERY,
      playingTime: "starters",
      fromInning: 3,
      currentLineup: edited,
    });
    expect(res.error).toBeUndefined();
    expect(res.lineup.slice(0, 3)).toEqual(edited.slice(0, 3));
    const rest = res.lineup.slice(3);
    expect(structure(rest, players, 9)).toEqual([]);
    for (const inn of rest) {
      expect(inn.P.id).toBe("p1");
      expect(inn.C.id).toBe("p10");
      // p8 pitched this game: he is a bench player now, and never the catcher.
      expect(onField(inn, "p8")).toBe(false);
      expect(onField(inn, "p0")).toBe(false);
    }
  });

  it("a bench kid the coach sends in for one inning does not take the starter's job", () => {
    const start = build(players, { ...BATTERY, playingTime: "starters" });
    // Third inning: p0 in for p5, by hand (a substitution holds no spot).
    const edited = start.lineup.map((inn: any, i: number) =>
      i === 2 ? trade(inn, "p5", "p0") : inn,
    );
    const res = build(players, {
      ...BATTERY,
      playingTime: "starters",
      fromInning: 3,
      currentLineup: edited,
    });
    expect(res.error).toBeUndefined();
    for (const inn of res.lineup.slice(3)) expect(inn).toEqual(start.lineup[0]);
  });
});

describe("the catcher limit carries across the innings played", () => {
  const players = mkPlayers(11);

  it("the catcher in place finishes his block, then the mask moves on", () => {
    const opts = {
      ...BATTERY,
      playingTime: "starters",
      catcherMaxInnings: "2",
    };
    const start = build(players, opts);
    const firstC = start.lineup[0].C.id;
    const secondC = start.lineup[2].C.id;
    expect(secondC).not.toBe(firstC);
    // Re-plan after the third inning: the second catcher has caught one.
    const res = build(players, {
      ...opts,
      fromInning: 3,
      currentLineup: start.lineup,
    });
    expect(res.error).toBeUndefined();
    expect(res.warnings).toBeUndefined();
    expect(res.lineup.slice(0, 3)).toEqual(start.lineup.slice(0, 3));
    expect(structure(res.lineup.slice(3), players, 9)).toEqual([]);
    expect(res.lineup[3].C.id).toBe(secondC);
    const caught: Record<string, number> = {};
    for (const inn of res.lineup)
      caught[inn.C.id] = (caught[inn.C.id] || 0) + 1;
    expect(Math.max(...Object.values(caught))).toBe(2);
    expect(res.lineup[4].C.id).not.toBe(secondC);
  });
});

describe("when the innings left can't carry the guarantee", () => {
  it("the rest of the game is the balanced rotation, with a note", () => {
    const players = mkPlayers(15);
    // Five innings of "starters" — the six bench players haven't played —
    // then the coach's mode asks for two innings each with one inning left.
    const start = build(players, { playingTime: "starters" });
    const res = build(players, {
      playingTime: "min2",
      fromInning: 5,
      currentLineup: start.lineup,
    });
    expect(res.error).toBeUndefined();
    expect(res.lineup.slice(0, 5)).toEqual(start.lineup.slice(0, 5));
    expect(structure(res.lineup.slice(5), players, 9)).toEqual([]);
    expect((res.warnings || []).join(" ")).toMatch(
      /in the innings left, so the rest of this game uses the balanced rotation/,
    );
  });

  it("balanced picks up where the game is: nobody who just sat sits again", () => {
    const players = mkPlayers(11);
    const start = build(players, { ...BATTERY, playingTime: "balanced" });
    const res = build(players, {
      ...BATTERY,
      playingTime: "balanced",
      fromInning: 3,
      currentLineup: start.lineup,
    });
    expect(res.error).toBeUndefined();
    expect(res.lineup.slice(0, 3)).toEqual(start.lineup.slice(0, 3));
    expect(structure(res.lineup.slice(3), players, 9)).toEqual([]);
    for (const id of benchOf(res.lineup[2]))
      expect(benchOf(res.lineup[3])).not.toContain(id);
    // Nobody sits more than the balanced cap over the whole game.
    for (const p of players)
      expect(
        res.lineup.filter((inn: any) => benchOf(inn).includes(p.id)).length,
      ).toBeLessThanOrEqual(2);
  });
});

// "In for the rest of the game": the coach sends a bench player in at a spot
// and he is not to come out again (staysInIds, with his spot in
// stickyOverridesById).
describe("a sub sent in for the rest of the game", () => {
  const players = mkPlayers(12);
  // p1, one of the weakest on the team, replaces the shortstop in inning 3.
  const sendIn = (playingTime: string, over: any = {}) => {
    const start = build(players, { ...BATTERY, playingTime, ...over });
    expect(start.error).toBeUndefined();
    const out = start.lineup[2].SS.id;
    const inn = start.lineup[2];
    // On the bench this inning, or the first bench player if p1 is fielding.
    const sub = benchOf(inn).includes("p1") ? "p1" : benchOf(inn)[0];
    const edited = start.lineup.map((x: any, i: number) =>
      i === 2 ? trade(x, out, sub) : x,
    );
    const replan = (extra: any = {}) =>
      build(players, {
        ...BATTERY,
        playingTime,
        ...over,
        stickyOverridesById: { SS: sub },
        fromInning: 3,
        currentLineup: edited,
        ...extra,
      });
    return { out, sub, edited, replan };
  };

  it.each([...MODES])("%s: he plays that spot every inning left", (mode) => {
    const { sub, edited, replan } = sendIn(mode);
    const res = replan({ staysInIds: [sub] });
    expect(res.error).toBeUndefined();
    expect(res.lineup.slice(0, 3)).toEqual(edited.slice(0, 3));
    expect(structure(res.lineup.slice(3), players, 9)).toEqual([]);
    expect(res.lineup.slice(3).map((inn: any) => inn.SS.id)).toEqual([
      sub,
      sub,
      sub,
    ]);
  });

  it("min2: without the hold he is the one who sits; with it the bench is still paid from the others", () => {
    // In the first inning, so the whole bench is still owed its two innings
    // and starters have to sit for it — the weakest first, which is p1.
    const start = build(players, { ...BATTERY, playingTime: "min2" });
    expect(benchOf(start.lineup[0])).toContain("p1");
    const edited = start.lineup.map((inn: any, i: number) =>
      i === 0 ? trade(inn, inn.SS.id, "p1") : inn,
    );
    const replan = (staysInIds: string[]) =>
      build(players, {
        ...BATTERY,
        playingTime: "min2",
        stickyOverridesById: { SS: "p1" },
        staysInIds,
        fromInning: 1,
        currentLineup: edited,
      });
    expect(fieldInnings(replan([]).lineup, "p1").length).toBeLessThan(6);
    const res = replan(["p1"]);
    expect(res.warnings).toBeUndefined();
    expect(res.lineup.map((inn: any) => inn.SS.id)).toEqual(
      Array(6).fill("p1"),
    );
    const starters = new Set(
      Object.values(res.tournament.starters).map((p: any) => p.id),
    );
    for (const p of players)
      if (!starters.has(p.id))
        expect(
          fieldInnings(res.lineup, p.id).length,
          p.id,
        ).toBeGreaterThanOrEqual(2);
  });

  it("keeps him at a spot he isn't cleared for: the coach put him there", () => {
    const picky = mkPlayers(11, { p1: ["LF", "RF"] });
    const start = build(picky, { ...BATTERY, playingTime: "balanced" });
    const at = start.lineup.findIndex((inn: any) =>
      benchOf(inn).includes("p1"),
    );
    expect(at).toBeGreaterThanOrEqual(0);
    const edited = start.lineup.map((inn: any, i: number) =>
      i === at ? trade(inn, inn.SS.id, "p1") : inn,
    );
    const res = build(picky, {
      ...BATTERY,
      playingTime: "balanced",
      stickyOverridesById: { SS: "p1" },
      staysInIds: ["p1"],
      fromInning: at + 1,
      currentLineup: edited,
    });
    expect(res.error).toBeUndefined();
    const rest = res.lineup.slice(at + 1);
    expect(structure(rest, picky, 9, [["SS", "p1"]])).toEqual([]);
    for (const inn of rest) expect(inn.SS.id).toBe("p1");
  });

  it("is not handed the mask while someone else can catch", () => {
    const { sub, replan } = sendIn("starters", { catcherMaxInnings: "2" });
    const res = replan({ staysInIds: [sub] });
    expect(res.error).toBeUndefined();
    for (const inn of res.lineup.slice(3)) expect(inn.SS.id).toBe(sub);
    expect(
      new Set(res.lineup.map((inn: any) => inn.C.id)).size,
    ).toBeGreaterThan(1);
  });

  it("means nothing when building from scratch", () => {
    const plain = build(players, { ...BATTERY, playingTime: "min1" });
    expect(
      build(players, {
        ...BATTERY,
        playingTime: "min1",
        staysInIds: ["p0", "p1"],
      }),
    ).toEqual(plain);
  });

  it("holds across random rosters, modes and innings, one or two subs at a time", () => {
    let held = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const n = 10 + (seed % 6);
      const mode = MODES[seed % 4];
      const catcherMaxInnings = ["auto", "none", "2", "3"][(seed >> 2) % 4];
      const field = ALL.filter((p) => !["P", "C", "LCF", "RCF"].includes(p));
      const over: Record<string, string[]> = {};
      for (let i = 0; i < n; i++) {
        // Every third kid is a specialist with three spots.
        const spots =
          (i + seed) % 3 === 0
            ? [0, 2, 5].map((k) => field[(i + seed + k) % field.length])
            : [...field];
        if ((i + seed) % 4 < 2) spots.push("P");
        if ((i + seed) % 5 < 2) spots.push("C");
        over[`p${i}`] = spots;
      }
      const roster = mkPlayers(n, over);
      const opts = { playingTime: mode, catcherMaxInnings, seed };
      const start = build(roster, opts);
      if (start.error) continue;
      const at = seed % 5;
      let inn = start.lineup[at];
      const want = Math.min(1 + (seed % 2), benchOf(inn).length);
      const locks: Record<string, string> = {};
      const targets = field.filter((pos) => inn[pos]);
      const subs = benchOf(inn).slice(0, want);
      subs.forEach((id, k) => {
        const pos = targets[(seed + k * 3) % targets.length];
        inn = trade(inn, inn[pos].id, id);
        locks[pos] = id;
      });
      const edited = start.lineup.map((x: any, i: number) =>
        i === at ? inn : x,
      );
      const res = build(roster, {
        ...opts,
        stickyOverridesById: locks,
        staysInIds: subs,
        fromInning: at + 1,
        currentLineup: edited,
      });
      const label = `seed ${seed} ${mode} inning ${at + 1}`;
      // Players the coach put at spots they aren't cleared for can leave the
      // rest unable to cover the field; that is refused, never broken.
      if (res.error) continue;
      held++;
      const rest = res.lineup.slice(at + 1);
      expect(
        structure(rest, roster, 9, [
          ["P", inn.P.id],
          ["C", inn.C.id],
          ...(Object.entries(locks) as Array<[string, string]>),
        ]),
        label,
      ).toEqual([]);
      for (const x of rest)
        for (const [pos, id] of Object.entries(locks))
          // The one thing that moves him: he is the only catcher left.
          if (x.C.id !== id) expect(x[pos].id, label).toBe(id);
    }
    expect(held).toBeGreaterThan(150);
  });
});

describe("seeded fuzz: re-planning from any inning", () => {
  const prng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it("keeps the innings played, fields a full legal defense, and honours the guarantee or says why not", () => {
    let replanned = 0;
    let refused = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const rand = prng(seed);
      const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
      const n = pick([10, 11, 12, 13, 15]);
      const defenseSize = pick(["9", "10"]);
      const fielders = parseInt(defenseSize, 10);
      const totalInnings = pick([4, 5, 6, 7]);
      const catcherMaxInnings = pick(["auto", "auto", "none", "2", "3"]);
      const mode = pick([...MODES]);
      const field = defenseSize === "10" ? FIELD_10 : ALL.slice(2);
      const over: Record<string, string[]> = {};
      for (let i = 0; i < n; i++) {
        const roll = rand();
        const spots =
          roll < 0.35
            ? [...field]
            : field.filter(() => rand() < (roll < 0.7 ? 0.5 : 0.25));
        if (spots.length === 0) spots.push(pick(field));
        if (rand() < 0.35) spots.push("P");
        if (rand() < 0.3) spots.push("C");
        over[`p${i}`] = spots;
      }
      const players = mkPlayers(n, over);
      const opts = {
        defenseSize,
        totalInnings,
        catcherMaxInnings,
        playingTime: mode,
        seed,
      };
      const start = build(players, opts);
      if (start.error) continue;

      // The inning in play (0-based), and what happens in it: nothing (a
      // plain re-plan), a player leaves and a bench kid steps in, or a player
      // leaves and the inning has to be re-solved.
      const at = Math.floor(rand() * (totalInnings - 1));
      const what = pick(["replan", "stepIn", "stepIn", "resolve"]);
      let current = start.lineup as any[];
      let active = players;
      let fromInning = at + 1;
      let removals: Record<string, { fromInning: number }> = {};
      let gone: string | null = null;
      if (what !== "replan") {
        const inn = current[at];
        gone = pick(fieldOf(inn).map(([, id]) => id));
        const pos = posOf(inn, gone)!;
        const byId = new Map(players.map((p) => [p.id, p]));
        const cover =
          pos === "P"
            ? undefined
            : benchOf(inn).find((id) =>
                pos === "C"
                  ? isCatcherEligible(byId.get(id) as any)
                  : !isPositionBlocked(byId.get(id) as any, pos),
              );
        active = players.filter((p) => p.id !== gone);
        removals = { [gone]: { fromInning: at } };
        if (what === "stepIn" && cover) {
          current = current.map((x, i) =>
            i === at ? stepIn(x, gone!, cover) : x,
          );
        } else {
          fromInning = at;
        }
      }
      const label = `seed ${seed} ${mode} ${what}@${at + 1} gone=${gone}`;
      const res = build(
        players,
        {
          ...opts,
          fromInning,
          currentLineup: current,
          currentGame: {
            id: "g1",
            date: "2026-06-01",
            midGameRemovals: removals,
          },
        },
        active,
      );
      // A roster that can no longer field a legal defense is refused with a
      // message (the app then falls back); it must never throw.
      if (res.error) {
        expect(typeof res.error, label).toBe("string");
        refused++;
        continue;
      }
      replanned++;
      const F = Math.min(fromInning, totalInnings);
      expect(res.lineup, label).toHaveLength(totalInnings);
      expect(res.lineup.slice(0, F), label).toEqual(current.slice(0, F));
      const rest = res.lineup.slice(F);
      // The battery in play is a fact on the field, kept as it stands.
      const held: Array<[string, string]> =
        F > 0
          ? [
              ["P", current[F - 1].P?.id],
              ["C", current[F - 1].C?.id],
            ]
          : [];
      expect(structure(rest, active, fielders, held), label).toEqual([]);
      if (gone)
        for (const inn of rest)
          expect(onField(inn, gone) || benchOf(inn).includes(gone), label).toBe(
            false,
          );
      // One arm for the innings left — the one on the mound if he is still in.
      const arms = new Set(rest.map((inn: any) => inn.P.id));
      expect(arms.size, label).toBe(1);
      const onMound = F > 0 ? current[F - 1].P?.id : null;
      if (onMound && onMound !== gone)
        expect(arms.has(onMound), label).toBe(true);

      if (mode === "balanced" || active.length <= fielders) continue;
      const warnings: string[] = res.warnings || [];
      if (warnings.some((w) => /uses the balanced rotation/.test(w))) continue;
      const starters = new Set(
        Object.values(res.tournament.starters).map((p: any) => p.id),
      );
      const owed = Math.min(OWED[mode] ?? 0, totalInnings - 1);
      for (const p of active) {
        if (starters.has(p.id)) continue;
        const played = fieldInnings(res.lineup, p.id).length;
        const told = warnings.some((w) =>
          w.startsWith(
            `Playing time: ${p.name} is in the field for ${played} of`,
          ),
        );
        if (played < owed) expect(told, `${label} ${p.id}`).toBe(true);
      }
    }
    expect(replanned).toBeGreaterThan(200);
    // Refusals are the exception.
    expect(refused).toBeLessThan(replanned / 4);
  });
});
