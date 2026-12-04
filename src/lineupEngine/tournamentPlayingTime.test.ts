// lineupEngine/tournamentPlayingTime.test.ts
// Tournament playing-time modes (EngineInput.playingTime): how much the bench
// fields behind a starting lineup that is the same in every mode.
//   balanced  the lean-fair rotation — and what an absent option means
//   min2/min1 every bench player gets 2 / 1 field innings; starters sit only
//             as much as that takes
//   starters  nobody comes off the bench unless the defense needs him
import { describe, it, expect } from "vitest";
import { generateLineup, generateTournamentLineup } from "../lineupEngine";
import { isCatcherEligible, isPositionBlocked } from "./eligibility";
import { describeSubstitutions } from "./tournamentPlan";

const FIELD_10 = ["1B", "2B", "3B", "SS", "LF", "LCF", "RCF", "RF"];
const ALL = ["P", "C", "1B", "2B", "3B", "SS", "LF", "LCF", "CF", "RCF", "RF"];
const MODES = ["balanced", "min2", "min1", "starters"] as const;
const OWED: Record<string, number> = { min2: 2, min1: 1 };

// A clean strength gradient for the rotating positions: p0 is the weakest
// fielder, the highest index the strongest. (Pitcher and catcher have their
// own scores, which these grades leave tied — tests that care who the battery
// is name it with BATTERY below.)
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
const strength = (id: string) => parseInt(id.slice(1), 10);
// The coach's battery, through the same channel the Starting Pitcher picker
// uses: p8 pitches and p10 catches, so on an 11-player roster the bench is the
// two weakest fielders, p0 and p1.
const BATTERY = { firstInningOverridesById: { P: "p8", C: "p10" } };

const build = (players: any[], over: any = {}) =>
  generateTournamentLineup({
    activePlayers: players,
    allPlayers: players,
    games: [],
    evaluationEvents: [gradient(players.length)],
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
// The innings (1-based) a player is in the field.
const fieldInnings = (lineup: any[], id: string) =>
  lineup.map((inn, i) => (onField(inn, id) ? i + 1 : 0)).filter(Boolean);
const starterIdsOf = (res: any) => fieldOf(res.lineup[0]).map(([, id]) => id);
const benchPlayersOf = (res: any): string[] => benchOf(res.lineup[0]);

// Every position filled, nobody twice, everyone accounted for, and nobody at
// a spot the engine's own eligibility rules block.
const structure = (res: any, players: any[], fielders: number): string[] => {
  const out: string[] = [];
  const byId = new Map(players.map((p) => [p.id, p]));
  const want = Math.min(fielders, players.length);
  res.lineup.forEach((inn: any, i: number) => {
    const field = fieldOf(inn);
    const everyone = [...field.map(([, id]) => id), ...benchOf(inn)];
    if (field.length !== want)
      out.push(`inning ${i + 1}: ${field.length}/${want} positions filled`);
    if (everyone.some((id) => !id)) out.push(`inning ${i + 1}: empty slot`);
    if (new Set(everyone).size !== everyone.length)
      out.push(`inning ${i + 1}: a player appears twice`);
    if (everyone.length !== players.length)
      out.push(`inning ${i + 1}: ${everyone.length}/${players.length} players`);
    for (const [pos, id] of field) {
      const p = byId.get(id);
      if (!p) out.push(`inning ${i + 1}: ${id} is not in this game`);
      else if (pos === "C" ? !isCatcherEligible(p) : isPositionBlocked(p, pos))
        out.push(`inning ${i + 1}: ${id} is not cleared for ${pos}`);
    }
  });
  return out;
};

// The plan's substitutions against the grid, worked out here independently:
// inning by inning, exactly the players who came off the bench (each listed
// at the spot he took) and exactly the players who went to it, with the
// inning each outgoing player is next on the field.
const substitutionErrors = (res: any): string[] => {
  const out: string[] = [];
  const subs = res.tournament.substitutions as any[];
  for (let i = 1; i < res.lineup.length; i++) {
    const prev = res.lineup[i - 1];
    const cur = res.lineup[i];
    const entered = fieldOf(cur)
      .filter(([, id]) => !onField(prev, id))
      .map(([pos, id]) => `${id}@${pos}`)
      .sort();
    const left = fieldOf(prev)
      .map(([, id]) => id)
      .filter((id) => !onField(cur, id))
      .sort();
    const here = subs.filter((s) => s.inning === i + 1);
    const listedIn = here.map((s) => `${s.in.id}@${s.position}`).sort();
    const listedOut = here.map((s) => s.out.id).sort();
    if (String(listedIn) !== String(entered))
      out.push(`inning ${i + 1}: entered ${entered} but plan says ${listedIn}`);
    if (String(listedOut) !== String(left))
      out.push(`inning ${i + 1}: left ${left} but plan says ${listedOut}`);
    for (const s of here) {
      const later = fieldInnings(res.lineup, s.out.id).find((n) => n > i + 1);
      if ((later ?? null) !== s.returnInning)
        out.push(
          `inning ${i + 1}: ${s.out.id} is back in ${later ?? "never"}, plan says ${s.returnInning}`,
        );
    }
  }
  if (subs.some((s) => s.inning < 2 || s.inning > res.lineup.length))
    out.push("a substitution is listed for an inning that isn't in the game");
  return out;
};

const contiguous = (innings: number[]) =>
  innings.every((n, k) => k === 0 || n === innings[k - 1] + 1);
const sitsBackToBack = (lineup: any[], id: string) =>
  lineup.some(
    (inn, i) => i > 0 && !onField(inn, id) && !onField(lineup[i - 1], id),
  );

const CASES: Array<[number, string, number]> = [];
for (const n of [11, 12, 13, 15])
  for (const def of ["9", "10"])
    for (const innings of [5, 6, 7]) CASES.push([n, def, innings]);

describe.each(CASES)(
  "%i players, %s fielders, %i innings",
  (n, defenseSize, totalInnings) => {
    const players = mkPlayers(n);
    const fielders = parseInt(defenseSize, 10);
    const run = (playingTime?: string) =>
      build(players, { defenseSize, totalInnings, playingTime });
    const results = Object.fromEntries(MODES.map((m) => [m, run(m)]));
    const bench = n - fielders;
    const spots = fielders - 2; // the rotating positions: not P, not C

    it("builds a structurally sound lineup in every mode", () => {
      for (const mode of MODES) {
        const res = results[mode];
        expect(res.error).toBeUndefined();
        expect(res.lineup).toHaveLength(totalInnings);
        expect(structure(res, players, fielders)).toEqual([]);
      }
    });

    it("the starting lineup and the batting order are the same in every mode", () => {
      for (const mode of MODES) {
        const res = results[mode];
        const first = { ...res.lineup[0], BENCH: undefined };
        expect(first).toEqual({
          ...results.balanced.lineup[0],
          BENCH: undefined,
        });
        expect(res.tournament.starters).toEqual(
          results.balanced.tournament.starters,
        );
        expect(res.battingLineup).toEqual(results.balanced.battingLineup);
        // Bat-the-roster: the bench bats whatever it fields.
        expect(res.battingLineup).toHaveLength(n);
        expect(benchPlayersOf(res)).toHaveLength(bench);
      }
    });

    it('leaving the option out is "balanced" — today\'s rotation, unchanged', () => {
      const plain = run(undefined);
      expect(plain).toEqual(results.balanced);
      expect(run("")).toEqual(plain);
      expect(run("something-else")).toEqual(plain);
      expect(plain.warnings).toBeUndefined();
    });

    it.each(["min2", "min1"])(
      "%s: every bench player gets his innings and starters sit no more than that takes",
      (mode) => {
        const res = results[mode];
        const owed = OWED[mode];
        const starters = starterIdsOf(res);
        const benchIds = benchPlayersOf(res);
        expect(res.warnings).toBeUndefined();

        for (const id of benchIds) {
          const played = fieldInnings(res.lineup, id);
          // Exactly the guarantee — not a rotation by another name.
          expect(played).toHaveLength(owed);
          // One stint: enter once, play them in a row.
          expect(contiguous(played)).toBe(true);
          // Never the first inning (that is the starting lineup's).
          expect(played).not.toContain(1);
        }

        // Starters give up exactly the innings the bench was owed.
        const sat = (id: string) =>
          totalInnings - fieldInnings(res.lineup, id).length;
        const totalSat = starters.reduce((sum, id) => sum + sat(id), 0);
        expect(totalSat).toBe(bench * owed);

        // The pitcher never comes out, and neither does the catcher.
        expect(new Set(res.lineup.map((inn: any) => inn.P.id)).size).toBe(1);
        expect(new Set(res.lineup.map((inn: any) => inn.C.id)).size).toBe(1);

        // The weakest starters are the ones who make room: nobody sits while
        // a weaker rotating starter plays the whole game.
        const battery = new Set([res.lineup[0].P.id, res.lineup[0].C.id]);
        const rotating = starters
          .filter((id) => !battery.has(id))
          .sort((a, b) => strength(a) - strength(b));
        const sitters = rotating.filter((id) => sat(id) > 0);
        expect(sitters).toEqual(rotating.slice(0, sitters.length));

        // A sub goes in for a starter and that starter's spot is where he
        // plays: nobody else is moved off his starting position.
        for (const inn of res.lineup)
          for (const [pos, id] of fieldOf(inn))
            if (starters.includes(id))
              expect(res.tournament.starters[pos].id).toBe(id);

        // Room in the middle of the game (adjacent innings never need more
        // than `spots` starters off between them): nobody sits twice running,
        // and the last inning is left to the starting lineup too.
        const subsIn = res.lineup.map(
          (inn: any) => benchIds.filter((id) => onField(inn, id)).length,
        );
        const crowded = subsIn.some(
          (k: number, i: number) => i > 0 && k + subsIn[i - 1] > spots,
        );
        if (!crowded) {
          for (const id of rotating)
            expect(sitsBackToBack(res.lineup, id)).toBe(false);
        }
        if (bench * owed <= (totalInnings - 2) * Math.floor(spots / 2)) {
          expect(crowded).toBe(false);
          expect(subsIn[totalInnings - 1]).toBe(0);
        }
      },
    );

    it("starters: the starting lineup plays every inning", () => {
      const res = results.starters;
      for (const id of benchPlayersOf(res))
        expect(fieldInnings(res.lineup, id)).toEqual([]);
      for (const inn of res.lineup)
        expect({ ...inn, BENCH: undefined }).toEqual({
          ...res.lineup[0],
          BENCH: undefined,
        });
      expect(res.tournament.substitutions).toEqual([]);
      expect(res.warnings).toBeUndefined();
    });

    it.each(["min2", "min1", "starters"])(
      "%s: the plan's substitutions are exactly the swaps in the grid",
      (mode) => {
        const res = results[mode];
        expect(substitutionErrors(res)).toEqual([]);
        expect(res.tournament.substitutions).toEqual(
          describeSubstitutions(res.lineup),
        );
      },
    );
  },
);

describe("who makes room, and when", () => {
  it("11 players, 6 innings, min1: one sub at a time through the middle, for the two weakest starters", () => {
    const res = build(mkPlayers(11), { playingTime: "min1" });
    const [a, b] = benchPlayersOf(res);
    expect(
      [...fieldInnings(res.lineup, a), ...fieldInnings(res.lineup, b)].sort(),
    ).toEqual([3, 4]);
    const battery = [res.lineup[0].P.id, res.lineup[0].C.id];
    const rotating = starterIdsOf(res)
      .filter((id) => !battery.includes(id))
      .sort((x, y) => strength(x) - strength(y));
    const sat = res.lineup.flatMap((inn: any) =>
      benchOf(inn).filter((id) => rotating.includes(id)),
    );
    expect(sat.sort()).toEqual(rotating.slice(0, 2).sort());
  });

  it("11 players, 6 innings, min2: the stints sit side by side (innings 2-3 and 4-5), never two subs at once", () => {
    const res = build(mkPlayers(11), { playingTime: "min2" });
    const stints = benchPlayersOf(res)
      .map((id) => fieldInnings(res.lineup, id))
      .sort((x, y) => x[0] - y[0]);
    expect(stints).toEqual([
      [2, 3],
      [4, 5],
    ]);
  });

  it("a starter never sits more than the balanced cap while another can take the turn", () => {
    // 12 players over 7 innings, min2: six innings to give up. Weakest-first
    // alone would sit the weakest starter three times (more than the two he
    // sits under "balanced"); the cap moves that third turn up the order.
    const res = build(mkPlayers(12), { playingTime: "min2", totalInnings: 7 });
    for (const id of starterIdsOf(res))
      expect(7 - fieldInnings(res.lineup, id).length).toBeLessThanOrEqual(2);
  });

  it("the first inning always belongs to the starting lineup, however short the game", () => {
    // Two innings: "2 innings each" would mean the bench plays the whole game
    // and two starters never get in. The guarantee stops at the innings after
    // the first, so min2 gives one here — and a one-inning game gives none.
    const players = mkPlayers(11);
    const balanced = build(players, { totalInnings: 2 });
    const two = build(players, { playingTime: "min2", totalInnings: 2 });
    expect(two.error).toBeUndefined();
    expect(structure(two, players, 9)).toEqual([]);
    expect(two.lineup[0]).toEqual(balanced.lineup[0]);
    for (const id of benchPlayersOf(two))
      expect(fieldInnings(two.lineup, id)).toEqual([2]);
    expect(two.warnings).toBeUndefined();

    const one = build(players, { playingTime: "min2", totalInnings: 1 });
    expect(one.error).toBeUndefined();
    expect(one.lineup).toEqual(build(players, { totalInnings: 1 }).lineup);
    expect(one.warnings).toBeUndefined();
  });
});

describe("a bench player only enters where he is cleared to play", () => {
  const OUTFIELD = ["LF", "CF", "RF"];

  it("an outfield-only sub goes in for an outfielder, not the weakest starter", () => {
    // Bench = p0, p1. p0 can only play the outfield.
    const players = mkPlayers(11, { p0: OUTFIELD });
    for (const mode of ["min2", "min1"]) {
      const res = build(players, { ...BATTERY, playingTime: mode });
      expect(res.error).toBeUndefined();
      expect(benchPlayersOf(res).sort()).toEqual(["p0", "p1"]);
      expect(structure(res, players, 9)).toEqual([]);
      expect(fieldInnings(res.lineup, "p0")).toHaveLength(OWED[mode]);
      for (const inn of res.lineup)
        for (const [pos, id] of fieldOf(inn))
          if (id === "p0") expect(OUTFIELD).toContain(pos);
      expect(substitutionErrors(res)).toEqual([]);
    }
  });

  it("two subs who share their one position take turns at it", () => {
    const players = mkPlayers(11, { p0: ["1B"], p1: ["1B"] });
    const res = build(players, { ...BATTERY, playingTime: "min2" });
    expect(res.error).toBeUndefined();
    expect(benchPlayersOf(res).sort()).toEqual(["p0", "p1"]);
    expect(structure(res, players, 9)).toEqual([]);
    const a = fieldInnings(res.lineup, "p0");
    const b = fieldInnings(res.lineup, "p1");
    expect(a).toHaveLength(2);
    expect(b).toHaveLength(2);
    expect(a.filter((n) => b.includes(n))).toEqual([]);
    for (const n of [...a, ...b])
      expect(["p0", "p1"]).toContain(res.lineup[n - 1]["1B"].id);
    expect(res.warnings).toBeUndefined();
  });

  it("a sub with nowhere to play gets what is possible, and the coach is told", () => {
    // p0 is cleared for pitcher only and is not the starting pitcher: there
    // is no rotating spot for him at all.
    const players = mkPlayers(11, { p0: ["P"] });
    const res = build(players, { ...BATTERY, playingTime: "min2" });
    expect(res.error).toBeUndefined();
    expect(structure(res, players, 9)).toEqual([]);
    expect(benchPlayersOf(res).sort()).toEqual(["p0", "p1"]);
    expect(fieldInnings(res.lineup, "p0")).toEqual([]);
    expect(fieldInnings(res.lineup, "p1")).toHaveLength(2);
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0]).toMatch(/P0 is in the field for 0 of 2 innings/);
    // Starters only gave up what could actually be used.
    const sat = starterIdsOf(res).reduce(
      (sum: number, id: string) =>
        sum + 6 - fieldInnings(res.lineup, id).length,
      0,
    );
    expect(sat).toBe(2);
  });
});

describe("the catcher policy still applies", () => {
  // Everyone can play everywhere except catch; the named ids can also catch
  // (and don't pitch, so the starting pitcher never uses a catcher up). With
  // BATTERY, p10 starts behind the plate and the bench is p0 and p1.
  const withCatchers = (n: number, ids: string[]) =>
    mkPlayers(
      n,
      Object.fromEntries(
        Array.from({ length: n }, (_, i) => `p${i}`).map((id) => [
          id,
          ALL.filter((p) => p !== (ids.includes(id) ? "P" : "C")),
        ]),
      ),
    );
  const caughtBy = (res: any) =>
    res.lineup.map((inn: any) => inn.C.id) as string[];

  it("starters + an explicit cap: the mask goes to another starter, not to the bench", () => {
    // Catchers: p0 (bench), p6 and p10 (starters).
    const players = withCatchers(11, ["p0", "p6", "p10"]);
    const res = build(players, {
      ...BATTERY,
      playingTime: "starters",
      catcherMaxInnings: "3",
    });
    expect(res.error).toBeUndefined();
    expect(structure(res, players, 9)).toEqual([]);
    expect(benchPlayersOf(res).sort()).toEqual(["p0", "p1"]);
    const caught = caughtBy(res);
    expect(new Set(caught)).toEqual(new Set(["p6", "p10"]));
    expect(
      Math.max(
        ...["p6", "p10"].map((id) => caught.filter((c) => c === id).length),
      ),
    ).toBe(3);
    for (const id of benchPlayersOf(res))
      expect(fieldInnings(res.lineup, id)).toEqual([]);
    expect(substitutionErrors(res)).toEqual([]);
    // Balanced still brings the bench catcher in first, as it always has.
    const balanced = build(players, { ...BATTERY, catcherMaxInnings: "3" });
    expect(caughtBy(balanced)).toContain("p0");
  });

  it("starters + an explicit cap with only a bench catcher left: he catches, and nobody else comes off the bench", () => {
    // Catchers: p0 (bench) and p10 (the starting catcher).
    const players = withCatchers(11, ["p0", "p10"]);
    const res = build(players, {
      ...BATTERY,
      playingTime: "starters",
      catcherMaxInnings: "3",
    });
    expect(res.error).toBeUndefined();
    expect(structure(res, players, 9)).toEqual([]);
    expect(caughtBy(res)).toEqual(["p10", "p10", "p10", "p0", "p0", "p0"]);
    expect(res.warnings).toBeUndefined();
    const other = benchPlayersOf(res).find((id) => id !== "p0")!;
    expect(fieldInnings(res.lineup, other)).toEqual([]);
    for (const inn of res.lineup.slice(3))
      for (const [pos, id] of fieldOf(inn))
        if (id === "p0") expect(pos).toBe("C");
    expect(substitutionErrors(res)).toEqual([]);
  });

  it("min modes: innings a bench player catches count toward his guarantee", () => {
    const players = withCatchers(11, ["p0", "p10"]);
    const res = build(players, {
      ...BATTERY,
      playingTime: "min2",
      catcherMaxInnings: "3",
    });
    expect(res.error).toBeUndefined();
    expect(structure(res, players, 9)).toEqual([]);
    // p0 catches the back half — that is his playing time, all of it at C.
    expect(fieldInnings(res.lineup, "p0")).toEqual([4, 5, 6]);
    const other = benchPlayersOf(res).find((id) => id !== "p0")!;
    expect(fieldInnings(res.lineup, other)).toHaveLength(2);
    expect(substitutionErrors(res)).toEqual([]);
  });

  it("starters: a bench player is used when the defense can't be fielded without him", () => {
    // The cap hands the mask from p10 to p9, who starts at a spot only he and
    // the bench player p0 are cleared for — so when p9 goes behind the plate
    // somebody has to come off the bench to stand there.
    const scarce = "SS";
    const players = mkPlayers(
      11,
      Object.fromEntries(
        Array.from({ length: 11 }, (_, i) => {
          const id = `p${i}`;
          const catches = id === "p9" || id === "p10";
          const playsScarce = id === "p9" || id === "p0";
          return [
            id,
            ALL.filter(
              (p) =>
                p !== (catches ? "P" : "C") && (playsScarce || p !== scarce),
            ),
          ];
        }),
      ),
    );
    const res = build(players, {
      ...BATTERY,
      playingTime: "starters",
      catcherMaxInnings: "3",
    });
    expect(res.error).toBeUndefined();
    expect(structure(res, players, 9)).toEqual([]);
    expect(benchPlayersOf(res).sort()).toEqual(["p0", "p1"]);
    const caught = caughtBy(res);
    expect(new Set(caught)).toEqual(new Set(["p9", "p10"]));
    const p9Catches = caught
      .map((c, i) => (c === "p9" ? i + 1 : 0))
      .filter(Boolean);
    // p0 fields exactly the innings p9 is catching, at p9's spot — no more.
    expect(fieldInnings(res.lineup, "p0")).toEqual(p9Catches);
    for (const n of p9Catches) expect(res.lineup[n - 1][scarce].id).toBe("p0");
    expect(fieldInnings(res.lineup, "p1")).toEqual([]);
    expect(substitutionErrors(res)).toEqual([]);
  });
});

describe("a bench too deep for the guarantee", () => {
  it("falls back to the balanced rotation, with a note, instead of failing", () => {
    // 24 players for 9 spots over 4 innings: 15 bench players x 2 innings is
    // more than the 21 rotating field innings after the first.
    const players = mkPlayers(24);
    const balanced = build(players, { totalInnings: 4 });
    const res = build(players, { totalInnings: 4, playingTime: "min2" });
    expect(res.error).toBeUndefined();
    expect(res.lineup).toEqual(balanced.lineup);
    expect(res.tournament).toEqual(balanced.tournament);
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0]).toMatch(/uses the balanced rotation/);
    // One inning each still fits, so min1 is honoured for the same roster.
    const one = build(players, { totalInnings: 4, playingTime: "min1" });
    expect(structure(one, players, 9)).toEqual([]);
    for (const id of benchPlayersOf(one))
      expect(fieldInnings(one.lineup, id).length).toBeGreaterThanOrEqual(1);
  });

  it("a roster with no bench is the same lineup in every mode", () => {
    const players = mkPlayers(9);
    const balanced = build(players);
    for (const mode of MODES)
      expect(build(players, { playingTime: mode })).toEqual(balanced);
  });
});

describe("Rec games ignore the option", () => {
  it("generateLineup builds the same lineup whatever playingTime says", () => {
    const players = mkPlayers(12);
    const rec = (playingTime?: string) =>
      generateLineup({
        activePlayers: players,
        allPlayers: players,
        games: [],
        evaluationEvents: [gradient(12)],
        currentGame: { id: "g1", date: "2026-06-01" },
        totalInnings: 6,
        teamAge: "8U",
        defenseSize: "10",
        battingSize: "roster",
        leagueRuleSet: "NKB",
        pitchingFormat: "Machine Pitch",
        seed: 11,
        playingTime,
      } as any);
    const plain = rec(undefined);
    expect(plain.error).toBeUndefined();
    for (const mode of MODES) expect(rec(mode)).toEqual(plain);
  });
});

describe("seeded fuzz over eligibility mixes", () => {
  // Small deterministic PRNG so a failure is reproducible from its seed.
  const prng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it("every mode keeps the structural invariants and a truthful plan", () => {
    let built = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const rand = prng(seed);
      const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
      const n = pick([10, 11, 12, 13, 15]);
      const defenseSize = pick(["9", "10"]);
      const totalInnings = pick([4, 5, 6, 7]);
      const catcherMaxInnings = pick(["auto", "auto", "none", "2", "3"]);
      const field = defenseSize === "10" ? FIELD_10 : ALL.slice(2);
      // A mix of anywhere-players, specialists, and kids with a handful of
      // spots; a few arms and a few catchers.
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
      const fielders = parseInt(defenseSize, 10);
      const results = MODES.map((mode) =>
        build(players, {
          defenseSize,
          totalInnings,
          catcherMaxInnings,
          playingTime: mode,
          seed,
        }),
      );
      // Whether a starting lineup exists has nothing to do with the mode.
      expect(new Set(results.map((r) => r.error)).size).toBe(1);
      if (results[0].error) continue;
      built++;
      results.forEach((res, k) => {
        const mode = MODES[k];
        const label = `seed ${seed} ${mode}`;
        expect(structure(res, players, fielders), label).toEqual([]);
        expect(res.lineup[0], label).toEqual(results[0].lineup[0]);
        expect(res.battingLineup, label).toEqual(results[0].battingLineup);
        // One pitcher, wire to wire.
        expect(
          new Set(res.lineup.map((inn: any) => inn.P.id)).size,
          label,
        ).toBe(1);
        // With nobody on the bench there is no mode to speak of.
        if (mode === "balanced" || n <= fielders) return;
        expect(substitutionErrors(res), label).toEqual([]);
        const warnings: string[] = res.warnings || [];
        if (warnings.some((w) => /uses the balanced rotation/.test(w))) return;
        const owed = Math.min(OWED[mode] ?? 0, totalInnings);
        for (const id of benchPlayersOf(res)) {
          const played = fieldInnings(res.lineup, id).length;
          // Short of the guarantee only with a note that names the player.
          const told = warnings.some((w) =>
            w.startsWith(
              `Playing time: P${id.slice(1)} is in the field for ${played} of`,
            ),
          );
          if (played < owed) expect(told, `${label} ${id}`).toBe(true);
        }
      });
    }
    // The generator's own roster checks reject some mixes; most must build.
    expect(built).toBeGreaterThan(60);
  });
});
