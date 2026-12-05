import {
  assessGamesPlan,
  assessTournamentPlan,
  laterPlannedGamesForPlayer,
  orderedTournamentGames,
  planEntryStatus,
  plannedPitchesOf,
  priorPlannedOutingsForGame,
  unclaimedTournamentSuggestions,
  withPlannedOutings,
} from "./tournamentPitching";
import { maxPitchesForAge, resolvePitchRuleSet } from "../lineupEngine";
import type { Game, Player, Tournament } from "../types";

// Little League defaults: 9U daily max 75; rest tiers 66+→4d, 51+→3d,
// 36+→2d, 21+→1d, else 0d. All tests pin against these published numbers.
const RULES = resolvePitchRuleSet(null);
const AGE = "9U";

const pitcher = (id: string, name: string, over: any = {}): Player =>
  ({
    id,
    name,
    comfortablePositions: ["P"],
    pitching: {},
    ...over,
  }) as Player;

// A Saturday doubleheader + Sunday bracket game.
const G1 = {
  id: "g1",
  date: "2026-06-06",
  startUtc: "2026-06-06T13:00:00Z",
} as Game;
const G2 = {
  id: "g2",
  date: "2026-06-06",
  startUtc: "2026-06-06T18:00:00Z",
} as Game;
const G3 = { id: "g3", date: "2026-06-07" } as Game;
const GAMES = [G3, G1, G2]; // deliberately unordered

const tournament = (pitchPlan: Tournament["pitchPlan"]): Tournament => ({
  id: "t1",
  name: "Memorial Bash",
  gameIds: ["g1", "g2", "g3"],
  pitchPlan,
});

describe("plannedPitchesOf", () => {
  it("uses the explicit budget when set, else the age daily max", () => {
    expect(
      plannedPitchesOf(
        { playerId: "p1", role: "start", plannedPitches: 40 },
        AGE,
        RULES,
      ),
    ).toBe(40);
    expect(
      plannedPitchesOf({ playerId: "p1", role: "start" }, AGE, RULES),
    ).toBe(maxPitchesForAge(AGE, RULES));
  });

  it("respects a custom rule set's daily max as the default budget", () => {
    const custom = resolvePitchRuleSet({
      pitchRuleSet: "custom",
      customPitchLimit: 30,
    });
    expect(
      plannedPitchesOf({ playerId: "p1", role: "start" }, AGE, custom),
    ).toBe(30);
  });
});

describe("withPlannedOutings", () => {
  it("returns the same player when there is nothing to fold", () => {
    const p = pitcher("p1", "Ace");
    expect(withPlannedOutings(p, [])).toBe(p);
  });

  it("appends hypothetical outings without mutating the real player", () => {
    const p = pitcher("p1", "Ace", {
      pitching: { log: [{ date: "2026-06-01", pitches: 30 }] },
    });
    const hyp = withPlannedOutings(p, [{ date: "2026-06-06", pitches: 40 }]);
    expect(hyp.pitching?.log).toHaveLength(2);
    expect(p.pitching?.log).toHaveLength(1);
  });

  it("materializes legacy recentPitches/lastPitchDate so folding can't hide a real outing", () => {
    const legacy = pitcher("p1", "Ace", {
      pitching: { recentPitches: 70, lastPitchDate: "2026-06-05" },
    });
    const hyp = withPlannedOutings(legacy, [
      { date: "2026-06-06", pitches: 10 },
    ]);
    expect(hyp.pitching?.log).toEqual([
      { date: "2026-06-05", pitches: 70 },
      { date: "2026-06-06", pitches: 10 },
    ]);
  });
});

describe("planEntryStatus", () => {
  const entry = { playerId: "p1", role: "start" as const };

  it("is planned for an upcoming game with no logged outing", () => {
    expect(planEntryStatus(entry, G1, pitcher("p1", "Ace"))).toBe("planned");
  });

  it("is consumed once the game is finalized", () => {
    const final = { ...G1, status: "final" } as Game;
    expect(planEntryStatus(entry, final, pitcher("p1", "Ace"))).toBe(
      "consumed",
    );
  });

  it("is consumed once the real log carries an outing for that game", () => {
    const p = pitcher("p1", "Ace", {
      pitching: { log: [{ date: "2026-06-06", pitches: 20, gameId: "g1" }] },
    });
    expect(planEntryStatus(entry, G1, p)).toBe("consumed");
  });
});

describe("orderedTournamentGames", () => {
  it("sorts by date then start time and drops dangling ids", () => {
    const t = {
      ...tournament({}),
      gameIds: ["g3", "gone", "g2", "g1"],
    };
    expect(orderedTournamentGames(t, GAMES).map((g) => g.id)).toEqual([
      "g1",
      "g2",
      "g3",
    ]);
  });
});

describe("assessTournamentPlan", () => {
  it("a planned Saturday outing spends the day's budget and rests the arm Sunday", () => {
    const players = [pitcher("p1", "Ace"), pitcher("p2", "Lefty")];
    const t = tournament({
      g1: [{ playerId: "p1", role: "start", plannedPitches: 60 }],
      g3: [{ playerId: "p1", role: "start", plannedPitches: 20 }],
    });
    const [a1, a2, a3] = assessTournamentPlan({
      tournament: t,
      games: GAMES,
      players,
      teamAge: AGE,
      ruleSet: RULES,
    });

    // Game 1: empty log, no violations; both arms ready.
    expect(a1.violations).toEqual([]);
    expect(a1.arms.map((a) => a.status)).toEqual(["ready", "ready"]);

    // Game 2 (same day, Ace not planned): a doubleheader shares ONE budget, so
    // Ace can still take the nightcap — with the folded 60 already deducted.
    const aceG2 = a2.arms.find((a) => a.id === "p1");
    expect(aceG2?.status).toBe("ready");
    expect(aceG2?.pitchedToday).toBe(60);
    expect(aceG2?.remainingToday).toBe(15); // 75 daily max − 60 planned
    // Lefty, untouched, still has the whole day.
    expect(a2.arms.find((a) => a.id === "p2")?.remainingToday).toBe(75);
    // A spent arm sorts below a full one even though both are ready.
    expect(a2.arms.map((a) => a.id)).toEqual(["p2", "p1"]);
    expect(a2.violations).toEqual([]);

    // Game 3 (next day): 60 pitches → 3 rest days → not rested by Sunday.
    const aceG3 = a3.arms.find((a) => a.id === "p1");
    expect(aceG3?.status).toBe("resting");
    expect(a3.violations).toHaveLength(1);
    expect(a3.violations[0]).toMatchObject({
      playerId: "p1",
      kind: "insufficientRest",
    });
    expect(a3.violations[0].message).toContain("2026-06-10"); // 60p → 4th day after
    // Lefty is untouched by Ace's plan.
    expect(a3.arms.find((a) => a.id === "p2")?.status).toBe("ready");
  });

  it("flags a same-day double assignment that would blow the daily max", () => {
    const players = [pitcher("p1", "Ace")];
    const t = tournament({
      g1: [{ playerId: "p1", role: "start", plannedPitches: 60 }],
      g2: [{ playerId: "p1", role: "start" }], // default budget 75 → 60+75 > 75
    });
    const [a1, a2] = assessTournamentPlan({
      tournament: t,
      games: GAMES,
      players,
      teamAge: AGE,
      ruleSet: RULES,
    });
    expect(a1.violations).toEqual([]);
    expect(a2.violations).toHaveLength(1);
    expect(a2.violations[0]).toMatchObject({
      playerId: "p1",
      kind: "dailyMax",
    });
  });

  it("allows the same arm in both games of a doubleheader while the day's budget holds", () => {
    const players = [pitcher("p1", "Ace")];
    const t = tournament({
      g1: [{ playerId: "p1", role: "start", plannedPitches: 20 }],
      g2: [{ playerId: "p1", role: "relief", plannedPitches: 20 }],
      // 20 + 20 = 40 on Saturday → 2 rest days → Sunday is still too soon.
      g3: [{ playerId: "p1", role: "start", plannedPitches: 20 }],
    });
    const [, a2, a3] = assessTournamentPlan({
      tournament: t,
      games: GAMES,
      players,
      teamAge: AGE,
      ruleSet: RULES,
    });
    // Game 2 the same day: legal, with game 1's 20 already deducted.
    expect(a2.violations).toEqual([]);
    expect(a2.arms.find((a) => a.id === "p1")).toMatchObject({
      status: "ready",
      pitchedToday: 20,
      remainingToday: 55,
    });
    // Sunday: rest is owed on the DAY's cumulative 40, not on either outing.
    expect(a3.violations).toHaveLength(1);
    expect(a3.violations[0].kind).toBe("insufficientRest");
    expect(a3.violations[0].message).toContain("40");
  });

  it("flags the doubleheader entry that would push the day past the daily max", () => {
    const players = [pitcher("p1", "Ace")];
    const t = tournament({
      g1: [{ playerId: "p1", role: "start", plannedPitches: 50 }],
      g2: [{ playerId: "p1", role: "relief", plannedPitches: 30 }],
    });
    const [, a2] = assessTournamentPlan({
      tournament: t,
      games: GAMES,
      players,
      teamAge: AGE,
      ruleSet: RULES,
    });
    expect(a2.violations).toHaveLength(1);
    expect(a2.violations[0].kind).toBe("dailyMax");
    // The copy names what's actually left, so the fix is to trim the budget.
    expect(a2.violations[0].message).toContain("25 left today");
  });

  it("a logged first game of a doubleheader leaves the real remainder for game 2", () => {
    // The box-score import wrote game 1's real 45 pitches; game 2 must offer
    // the arm with 30 left, not lock him out for the day.
    const players = [
      pitcher("p1", "Ace", {
        pitching: { log: [{ date: "2026-06-06", pitches: 45, gameId: "g1" }] },
      }),
    ];
    const [, a2] = assessTournamentPlan({
      tournament: tournament({}),
      games: GAMES,
      players,
      teamAge: AGE,
      ruleSet: RULES,
    });
    expect(a2.arms.find((a) => a.id === "p1")).toMatchObject({
      status: "ready",
      pitchedToday: 45,
      remainingToday: 30,
    });
  });

  it("marks an arm maxed once the day's pitches are gone", () => {
    const players = [pitcher("p1", "Ace")];
    const t = tournament({
      g1: [{ playerId: "p1", role: "start" }], // default budget = the 75 max
    });
    const [, a2] = assessTournamentPlan({
      tournament: t,
      games: GAMES,
      players,
      teamAge: AGE,
      ruleSet: RULES,
    });
    expect(a2.arms.find((a) => a.id === "p1")).toMatchObject({
      status: "maxed",
      remainingToday: 0,
    });
  });

  it("names the day the rest is owed to, not something thrown the same day", () => {
    // Friday's real 60 owes 3 days. Saturday's nightcap already carries the
    // opener's planned 20 — the violation still has to point at Friday.
    const players = [
      pitcher("p1", "Ace", {
        pitching: { log: [{ date: "2026-06-05", pitches: 60 }] },
      }),
    ];
    const t = tournament({
      g1: [{ playerId: "p1", role: "start", plannedPitches: 20 }],
      g2: [{ playerId: "p1", role: "relief", plannedPitches: 20 }],
    });
    const [, a2] = assessTournamentPlan({
      tournament: t,
      games: GAMES,
      players,
      teamAge: AGE,
      ruleSet: RULES,
    });
    expect(a2.violations).toHaveLength(1);
    expect(a2.violations[0].kind).toBe("insufficientRest");
    expect(a2.violations[0].message).toContain("threw 60 on 2026-06-05");
  });

  it("a light Saturday outing does not launder Friday's heavy start", () => {
    // Fri 70 (real) owes 4 days — through Tuesday. Sat 15 owes nothing. Only
    // the LATEST throwing day used to be measured, so Sunday's 50 looked
    // legal: the 15-pitch day had wiped out the 70-pitch one.
    const players = [
      pitcher("p1", "Ace", {
        pitching: { log: [{ date: "2026-06-05", pitches: 70 }] },
      }),
    ];
    const t = tournament({
      g1: [{ playerId: "p1", role: "relief", plannedPitches: 15 }],
      g3: [{ playerId: "p1", role: "start", plannedPitches: 50 }],
    });
    const [, , a3] = assessTournamentPlan({
      tournament: t,
      games: GAMES,
      players,
      teamAge: AGE,
      ruleSet: RULES,
    });
    expect(a3.arms.find((a) => a.id === "p1")?.status).toBe("resting");
    expect(a3.violations).toHaveLength(1);
    expect(a3.violations[0].kind).toBe("insufficientRest");
    // …and it names the outing that binds, with the real ready date.
    expect(a3.violations[0].message).toContain("threw 70 on 2026-06-05");
    expect(a3.violations[0].message).toContain("ready 2026-06-10");
  });

  it("a game whose date isn't a date doesn't take the planner down", () => {
    // "TBD" reached new Date(...).toISOString() → RangeError: Invalid time
    // value, from both the arm table and the violation's "ready" probe.
    const players = [
      pitcher("p1", "Ace", {
        pitching: { log: [{ date: "2026-06-05", pitches: 70 }] },
      }),
      pitcher("p2", "Lefty"),
    ];
    const tbd = { id: "gx", date: "TBD" } as Game;
    let out: ReturnType<typeof assessGamesPlan> = [];
    expect(() => {
      out = assessGamesPlan({
        orderedGames: [tbd],
        planFor: () => [{ playerId: "p1", role: "start", plannedPitches: 30 }],
        players,
        teamAge: AGE,
        ruleSet: RULES,
      });
    }).not.toThrow();
    expect(out).toHaveLength(1);
    expect(out[0].arms.find((a) => a.id === "p2")?.status).toBe("ready");
    // The debt can't be measured against an unknown day, so it stands — with
    // no made-up ready date.
    expect(out[0].violations[0]).toMatchObject({ kind: "insufficientRest" });
    expect(out[0].violations[0].message).not.toContain("ready");
  });

  it("consumed entries are not double-counted against the real log", () => {
    // Plan said 75 (default) but the real outing was only 20 pitches — the
    // import wrote the log entry with the gameId. Sunday must reflect the
    // real 20 (0 rest days → ready), not 20 real + 75 planned.
    const players = [
      pitcher("p1", "Ace", {
        pitching: { log: [{ date: "2026-06-06", pitches: 20, gameId: "g1" }] },
      }),
    ];
    const t = tournament({
      g1: [{ playerId: "p1", role: "start" }],
      g3: [{ playerId: "p1", role: "start", plannedPitches: 30 }],
    });
    const [a1, , a3] = assessTournamentPlan({
      tournament: t,
      games: GAMES,
      players,
      teamAge: AGE,
      ruleSet: RULES,
    });
    expect(a1.violations).toEqual([]); // consumed → no violation math
    expect(a3.arms.find((a) => a.id === "p1")?.status).toBe("ready");
    expect(a3.violations).toEqual([]);
  });

  it("respects a custom rule set's tighter daily max", () => {
    const custom = resolvePitchRuleSet({
      pitchRuleSet: "custom",
      customPitchLimit: 30,
      customRestTiers: [{ min: 20, days: 2 }],
    });
    const players = [pitcher("p1", "Ace")];
    const t = tournament({
      g1: [{ playerId: "p1", role: "start", plannedPitches: 25 }],
      g3: [{ playerId: "p1", role: "start", plannedPitches: 10 }],
    });
    const [, , a3] = assessTournamentPlan({
      tournament: t,
      games: GAMES,
      players,
      teamAge: AGE,
      ruleSet: custom,
    });
    // 25 planned Saturday ≥ tier min 20 → 2 rest days → Sunday violates.
    expect(a3.violations).toHaveLength(1);
    expect(a3.violations[0].kind).toBe("insufficientRest");
  });

  it("ignores plan entries for players no longer on the roster", () => {
    const t = tournament({
      g1: [{ playerId: "ghost", role: "start" }],
    });
    const [a1] = assessTournamentPlan({
      tournament: t,
      games: GAMES,
      players: [pitcher("p1", "Ace")],
      teamAge: AGE,
      ruleSet: RULES,
    });
    expect(a1.violations).toEqual([]);
  });
});

describe("assessTournamentPlan — pitchers who can't be there", () => {
  // Pitch counts say who is rested. They know nothing about who is hurt or
  // out of town, and the planner used to offer both as ready arms.
  const assess = (players: Player[], pitchPlan: Tournament["pitchPlan"] = {}) =>
    assessTournamentPlan({
      tournament: tournament(pitchPlan),
      games: GAMES,
      players,
      teamAge: AGE,
      ruleSet: RULES,
    });
  const byGame = (players: Player[], pitchPlan?: Tournament["pitchPlan"]) =>
    Object.fromEntries(assess(players, pitchPlan).map((a) => [a.gameId, a]));

  it("leaves an injured pitcher out of the arms for every game he misses", () => {
    const hurt = pitcher("p1", "Ace", {
      health: { status: "out", expectedReturn: "2026-06-07" },
    });
    const games = byGame([hurt, pitcher("p2", "Bo")]);
    // Out through Saturday (both games), back on the return day itself.
    for (const id of ["g1", "g2"]) {
      expect(games[id].arms.map((a) => a.id)).toEqual(["p2"]);
      expect(games[id].unavailable).toEqual([
        expect.objectContaining({ id: "p1", name: "Ace", reason: "injured" }),
      ]);
    }
    expect(games.g1.unavailable[0].detail).toMatch(/^back /);
    expect(games.g3.arms.map((a) => a.id).sort()).toEqual(["p1", "p2"]);
    expect(games.g3.unavailable).toEqual([]);
  });

  it("treats an open-ended injury as out until cleared", () => {
    const hurt = pitcher("p1", "Ace", { health: { status: "out" } });
    const games = byGame([hurt]);
    for (const id of ["g1", "g2", "g3"]) {
      expect(games[id].arms).toEqual([]);
      expect(games[id].unavailable[0]).toMatchObject({
        reason: "injured",
        detail: "until cleared",
      });
    }
  });

  it("leaves a pitcher out only on the day he is marked away", () => {
    const away = pitcher("p1", "Ace", { absences: ["2026-06-07"] });
    const games = byGame([away]);
    expect(games.g1.arms.map((a) => a.id)).toEqual(["p1"]);
    expect(games.g1.unavailable).toEqual([]);
    expect(games.g3.arms).toEqual([]);
    expect(games.g3.unavailable).toEqual([
      expect.objectContaining({ id: "p1", reason: "away", detail: "" }),
    ]);
  });

  it("keeps a 'limited' pitcher available — limited never rules a kid out", () => {
    const sore = pitcher("p1", "Ace", {
      health: { status: "limited", note: "No pitching" },
    });
    const games = byGame([sore]);
    expect(games.g1.arms.map((a) => a.id)).toEqual(["p1"]);
    expect(games.g1.unavailable).toEqual([]);
  });

  it("flags a planned outing for a pitcher who is out, and says why", () => {
    const hurt = pitcher("p1", "Ace", { health: { status: "out" } });
    const away = pitcher("p2", "Bo", { absences: ["2026-06-07"] });
    const games = byGame([hurt, away], {
      g1: [{ playerId: "p1", role: "start", plannedPitches: 30 }],
      g3: [{ playerId: "p2", role: "start", plannedPitches: 30 }],
    });
    expect(games.g1.violations).toEqual([
      expect.objectContaining({ playerId: "p1", kind: "unavailable" }),
    ]);
    expect(games.g1.violations[0].message).toMatch(/Ace is out injured/);
    expect(games.g3.violations).toEqual([
      expect.objectContaining({ playerId: "p2", kind: "unavailable" }),
    ]);
    expect(games.g3.violations[0].message).toMatch(/Bo is marked away/);
  });

  it("reports 'unavailable' rather than a pitch-count problem for the same entry", () => {
    // 200 pitches would also blow the daily max, but a pitch count is moot
    // for an arm that won't be there: one clear warning, not two.
    const hurt = pitcher("p1", "Ace", { health: { status: "out" } });
    const games = byGame([hurt], {
      g1: [{ playerId: "p1", role: "start", plannedPitches: 200 }],
    });
    expect(games.g1.violations.map((v) => v.kind)).toEqual(["unavailable"]);
  });

  it("doesn't flag an outing that was already logged before the injury", () => {
    const hurt = pitcher("p1", "Ace", {
      health: { status: "out" },
      pitching: { log: [{ date: "2026-06-06", pitches: 30, gameId: "g1" }] },
    });
    const games = byGame([hurt], {
      g1: [{ playerId: "p1", role: "start", plannedPitches: 30 }],
    });
    expect(games.g1.violations).toEqual([]);
  });

  it("changes nothing for a roster with no health or absence data", () => {
    const games = byGame([pitcher("p1", "Ace"), pitcher("p2", "Bo")]);
    for (const id of ["g1", "g2", "g3"]) {
      expect(games[id].unavailable).toEqual([]);
      expect(games[id].arms).toHaveLength(2);
    }
  });
});

describe("priorPlannedOutingsForGame", () => {
  const players = [pitcher("p1", "Ace")];

  it("collects only outings from games strictly before the target", () => {
    const t = tournament({
      g1: [{ playerId: "p1", role: "start", plannedPitches: 40 }],
      g2: [{ playerId: "p1", role: "relief", plannedPitches: 15 }],
      g3: [{ playerId: "p1", role: "start", plannedPitches: 50 }],
    });
    const acc = priorPlannedOutingsForGame(
      [t],
      GAMES,
      players,
      "g3",
      AGE,
      RULES,
    );
    expect(acc.get("p1")).toEqual([
      { date: "2026-06-06", pitches: 40 },
      { date: "2026-06-06", pitches: 15 },
    ]);
    // The first game has nothing before it.
    expect(
      priorPlannedOutingsForGame([t], GAMES, players, "g1", AGE, RULES).size,
    ).toBe(0);
  });

  it("folds earlier plans into a STANDALONE game — tournament-stored and game-stored alike", () => {
    // The week planner writes standalone plans to game.pitchPlan; a game
    // outside any tournament must still see every earlier plan, or the
    // Starting Pitcher picker over-promises the arm (the pre-fix blind spot).
    const t = tournament({
      g1: [{ playerId: "p1", role: "start", plannedPitches: 40 }],
    });
    const solo = {
      id: "solo",
      date: "2026-06-08",
      pitchPlan: [{ playerId: "p1", role: "relief", plannedPitches: 15 }],
    } as Game;
    const target = { id: "target", date: "2026-06-20" } as Game;
    const acc = priorPlannedOutingsForGame(
      [t],
      [...GAMES, solo, target],
      players,
      "target",
      AGE,
      RULES,
    );
    expect(acc.get("p1")).toEqual([
      { date: "2026-06-06", pitches: 40 },
      { date: "2026-06-08", pitches: 15 },
    ]);
  });

  it("folds an earlier standalone game's plan into a TOURNAMENT game", () => {
    // Wednesday rec plan (game.pitchPlan) before the weekend: Saturday's
    // tournament game must count it.
    const wed = {
      id: "wed",
      date: "2026-06-03",
      pitchPlan: [{ playerId: "p1", role: "start", plannedPitches: 55 }],
    } as Game;
    const t = tournament({});
    const acc = priorPlannedOutingsForGame(
      [t],
      [...GAMES, wed],
      players,
      "g1",
      AGE,
      RULES,
    );
    expect(acc.get("p1")).toEqual([{ date: "2026-06-03", pitches: 55 }]);
  });

  it("returns an empty map for an unknown or undated game", () => {
    const t = tournament({ g1: [{ playerId: "p1", role: "start" }] });
    expect(
      priorPlannedOutingsForGame([t], GAMES, players, "ghost", AGE, RULES).size,
    ).toBe(0);
  });

  it("skips consumed entries — the real log already carries them", () => {
    const logged = [
      pitcher("p1", "Ace", {
        pitching: { log: [{ date: "2026-06-06", pitches: 20, gameId: "g1" }] },
      }),
    ];
    const t = tournament({ g1: [{ playerId: "p1", role: "start" }] });
    expect(
      priorPlannedOutingsForGame([t], GAMES, logged, "g3", AGE, RULES).size,
    ).toBe(0);
  });
});

describe("laterPlannedGamesForPlayer", () => {
  it("returns only the games after the current one where the player is planned", () => {
    const t = tournament({
      g1: [{ playerId: "p1", role: "start" }],
      g3: [{ playerId: "p1", role: "start", plannedPitches: 40 }],
    });
    // From game 1: g3 is later and has p1 planned (g2 doesn't).
    expect(
      laterPlannedGamesForPlayer([t], GAMES, "p1", "g1").map((g) => g.id),
    ).toEqual(["g3"]);
    // From the last game there is nothing later.
    expect(laterPlannedGamesForPlayer([t], GAMES, "p1", "g3")).toEqual([]);
    // A player with no later plan gets nothing.
    expect(laterPlannedGamesForPlayer([t], GAMES, "p2", "g1")).toEqual([]);
  });

  it("sees later plans across tournament boundaries and standalone games", () => {
    // From a standalone Wednesday game, both the weekend tournament plan and
    // a later standalone game's own plan flag the arm.
    const wed = { id: "wed", date: "2026-06-03" } as Game;
    const solo = {
      id: "solo",
      date: "2026-06-10",
      pitchPlan: [{ playerId: "p1", role: "start" }],
    } as Game;
    const t = tournament({ g3: [{ playerId: "p1", role: "start" }] });
    expect(
      laterPlannedGamesForPlayer([t], [...GAMES, wed, solo], "p1", "wed").map(
        (g) => g.id,
      ),
    ).toEqual(["g3", "solo"]);
    // Nothing later carries the player → empty.
    expect(
      laterPlannedGamesForPlayer([t], [...GAMES, solo], "p1", "solo"),
    ).toEqual([]);
    // Unknown game id → empty.
    expect(laterPlannedGamesForPlayer([t], GAMES, "p1", "ghost")).toEqual([]);
  });
});

describe("unclaimedTournamentSuggestions", () => {
  // deriveTournaments clusters USSSA games ≤2 days apart, needs 2+ games.
  const games = [
    { id: "g1", date: "2026-06-06" },
    { id: "g2", date: "2026-06-07" },
    { id: "g4", date: "2026-07-11" },
    { id: "g5", date: "2026-07-12" },
  ] as Game[];

  it("returns derived clusters when nothing is stored", () => {
    const s = unclaimedTournamentSuggestions(games, "USSSA", []);
    expect(s.map((c) => c.id)).toEqual(["tour-2026-06-06", "tour-2026-07-11"]);
  });

  it("excludes clusters claimed by gameId overlap or seedKey", () => {
    const byOverlap: Tournament = {
      id: "t1",
      name: "June Bash",
      gameIds: ["g2"],
    };
    const bySeed: Tournament = {
      id: "t2",
      name: "July Classic",
      gameIds: [],
      seedKey: "tour-2026-07-11",
    };
    expect(
      unclaimedTournamentSuggestions(games, "USSSA", [byOverlap, bySeed]),
    ).toEqual([]);
  });
});
