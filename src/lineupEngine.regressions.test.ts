// lineupEngine.regressions.test.ts
// Regression tests for defects found in review of the lineup engine: the
// mid-game removal crash, catcher "no limit", catcher supply under the
// Kid-Pitch pin, the pitch-rest gate outside NKB, oversized rosters, a game's
// own imported outing, and the tournament generator's same-day pitch/catch
// rule + catcher cap. Each describe names the behaviour it protects.
import { describe, it, expect, vi, afterEach } from "vitest";
import { generateLineup, generateTournamentLineup } from "./lineupEngine";
import { resolveGameContext } from "./lineupEngine/engineContext";
import {
  pickBestForPosition,
  AUTO_CATCHER_CAP,
  PREMIUM_POSITIONS_KID_PITCH,
} from "./lineupEngine/benchSchedule";

const FIELD = ["1B", "2B", "3B", "SS", "LF", "LCF", "CF", "RCF", "RF"];
const ALL = ["P", "C", ...FIELD];

const mk = (id: string, opts: any = {}) => ({
  id,
  name: id.toUpperCase(),
  number: "",
  restrictions: [],
  comfortablePositions: opts.comfortablePositions ?? ALL,
  pitching: opts.pitching,
  stats: opts.stats,
});
const roster = (n: number, over: Record<string, any> = {}) =>
  Array.from({ length: n }, (_, i) => mk(`p${i}`, over[`p${i}`] || {}));

const GAME = { id: "g1", date: "2026-05-10" };
const input = (players: any[], over: any = {}): any => ({
  activePlayers: players,
  allPlayers: players,
  games: [],
  evaluationEvents: [],
  currentGame: GAME,
  totalInnings: 6,
  leagueRuleSet: "NKB",
  teamAge: "8U",
  defenseSize: "9",
  positionLock: "0",
  battingSize: "roster",
  pitchingFormat: "Machine Pitch",
  seed: 7,
  ...over,
});

const idAt = (inn: any, pos: string) => inn?.[pos]?.id as string | undefined;
const benchIds = (inn: any) => (inn?.BENCH || []).map((p: any) => p.id);
const fieldIds = (inn: any) =>
  Object.keys(inn)
    .filter((k) => k !== "BENCH")
    .map((k) => inn[k]?.id);
const countAt = (lineup: any[], pos: string) => {
  const n: Record<string, number> = {};
  for (const inn of lineup) {
    const id = idAt(inn, pos);
    if (id) n[id] = (n[id] || 0) + 1;
  }
  return n;
};

// Structural invariants for the innings in [from, lineup.length): every
// present player appears exactly once, every expected position is filled, and
// nobody plays a spot they aren't cleared for.
const violations = (
  lineup: any[],
  players: any[],
  fielders: number,
  from = 0,
) => {
  const out: string[] = [];
  const byId = new Map(players.map((p) => [p.id, p]));
  for (let i = from; i < lineup.length; i++) {
    const inn = lineup[i];
    const seen = [...fieldIds(inn), ...benchIds(inn)];
    if (seen.some((id) => !id)) out.push(`inning ${i + 1}: empty slot`);
    if (new Set(seen).size !== seen.length)
      out.push(`inning ${i + 1}: a player appears twice`);
    for (const id of seen)
      if (id && !byId.has(id)) out.push(`inning ${i + 1}: ${id} not present`);
    if (seen.length !== players.length)
      out.push(`inning ${i + 1}: ${seen.length}/${players.length} players`);
    const want = Math.min(fielders, players.length);
    if (fieldIds(inn).length !== want)
      out.push(`inning ${i + 1}: ${fieldIds(inn).length}/${want} fielders`);
    for (const pos of Object.keys(inn)) {
      if (pos === "BENCH") continue;
      const p = byId.get(inn[pos]?.id);
      if (!p) continue;
      const ok =
        pos === "C"
          ? p.comfortablePositions.includes("C")
          : p.comfortablePositions.some(
              (c: string) =>
                c === pos || (c === "CF" && (pos === "LCF" || pos === "RCF")),
            );
      if (!ok) out.push(`inning ${i + 1}: ${p.id} not cleared for ${pos}`);
    }
  }
  return out;
};

describe("mid-game removal in a rotation-lock inning", () => {
  // The hook's fallback rebuild: the removed kid is out of activePlayers but
  // still stands in the played innings of currentLineup. A lock inning copies
  // last inning's slots forward — it used to copy HIM forward and then crash
  // ("Cannot read properties of undefined (reading 'positions')").
  const rebuild = (n: number, over: any, pos: string, fromInning: number) => {
    const players = roster(n);
    const base = generateLineup(input(players, over));
    expect(base.error).toBeUndefined();
    const removed = idAt(base.lineup![fromInning], pos)!;
    const active = players.filter((p) => p.id !== removed);
    let result: any;
    expect(() => {
      result = generateLineup(
        input(active, {
          ...over,
          allPlayers: players,
          fromInning,
          currentLineup: base.lineup,
          relaxFairness: true,
        }),
      );
    }).not.toThrow();
    return { base, removed, active, result };
  };

  it("9 kids / 9 fielders / lock 2: the shortstop is hurt in inning 2", () => {
    const fielders = 9;
    const { base, removed, active, result } = rebuild(
      9,
      { positionLock: "2" },
      "SS",
      1,
    );
    expect(result.error).toBeUndefined();
    // Played inning is untouched; from the re-solved inning on he is gone.
    expect(result.lineup[0]).toEqual(base.lineup![0]);
    for (let i = 1; i < 6; i++) {
      expect(fieldIds(result.lineup[i])).not.toContain(removed);
      expect(benchIds(result.lineup[i])).not.toContain(removed);
    }
    expect(violations(result.lineup, active, fielders, 1)).toEqual([]);
  });

  it("12 kids / 10 fielders / full lock: the pitcher is hurt in inning 3", () => {
    const { removed, active, result } = rebuild(
      12,
      { positionLock: "full", defenseSize: "10" },
      "P",
      2,
    );
    expect(result.error).toBeUndefined();
    for (let i = 2; i < 6; i++)
      expect([
        ...fieldIds(result.lineup[i]),
        ...benchIds(result.lineup[i]),
      ]).not.toContain(removed);
    expect(violations(result.lineup, active, 10, 2)).toEqual([]);
  });

  it("the carried-over player is checked against the real roster record", () => {
    // p1 was manually stood at SS in the played inning but is outfield-only.
    // The lock must not carry him there on the strength of a slim snapshot
    // (which has no comfortable-positions list at all).
    const players = roster(9, { p1: { comfortablePositions: ["LF", "CF"] } });
    const base = generateLineup(input(players, { positionLock: "full" }));
    expect(base.error).toBeUndefined();
    const inn0 = { ...base.lineup![0] } as any;
    const from = Object.keys(inn0).find((k) => inn0[k]?.id === "p1")!;
    const slim = (p: any) => ({ id: p.id, name: p.name, number: "" });
    const played: any = {};
    for (const k of Object.keys(inn0))
      played[k] = k === "BENCH" ? [] : slim(inn0[k]);
    // Swap p1 into SS, the SS into p1's spot.
    [played.SS, played[from]] = [played[from], played.SS];
    const result = generateLineup(
      input(players, {
        positionLock: "full",
        fromInning: 1,
        currentLineup: [played, ...base.lineup!.slice(1)],
      }),
    );
    expect(result.error).toBeUndefined();
    expect(violations(result.lineup!, players, 9, 1)).toEqual([]);
  });
});

describe('catcher innings "none" means no limit', () => {
  const noC = { comfortablePositions: ALL.filter((p) => p !== "C") };
  const catchers = (n: number, count: number) =>
    roster(
      n,
      Object.fromEntries(
        Array.from({ length: n - count }, (_, i) => [`p${i + count}`, noC]),
      ),
    );

  it("one catcher, 9 fielders: he catches every inning", () => {
    const players = catchers(11, 1);
    const result = generateLineup(
      input(players, { catcherMaxInnings: "none" }),
    );
    // Was: "No eligible player for C in inning 4" — a silent cap of 3.
    expect(result.error).toBeUndefined();
    expect(countAt(result.lineup!, "C")).toEqual({ p0: 6 });
    expect(violations(result.lineup!, players, 9)).toEqual([]);
  });

  it("two catchers, 10 fielders: builds (it used to fail in inning 5)", () => {
    const players = catchers(12, 2);
    for (const seed of [1, 2, 3]) {
      const result = generateLineup(
        input(players, { catcherMaxInnings: "none", defenseSize: "10", seed }),
      );
      expect(result.error).toBeUndefined();
      expect(violations(result.lineup!, players, 10)).toEqual([]);
    }
  });

  it("is never stricter than auto under a position lock", () => {
    const players = catchers(11, 1);
    const result = generateLineup(
      input(players, { catcherMaxInnings: "none", positionLock: "full" }),
    );
    expect(result.error).toBeUndefined();
    expect(countAt(result.lineup!, "C")).toEqual({ p0: 6 });
  });

  it("pickBestForPosition: an infinite cap never benches the catcher; no cap passed keeps the auto default", () => {
    const profiled = roster(2, { p1: noC }).map((p) => ({
      ...p,
      profile: { defensiveScore: 50, overallScore: 50, grades: {} },
    })) as any[];
    const opts = (catcherCap?: number): any => ({
      pos: "C",
      inn: 4,
      profiled,
      used: new Set(),
      benchedSet: new Set(),
      state: new Map([
        [
          "p0",
          { bench: 0, positions: { C: 4 }, history: ["C", "C", "C", "C"] },
        ],
        ["p1", { bench: 0, positions: {}, history: [] }],
      ]),
      positionHistory: new Map(),
      headGrades: {},
      defenseSize: "9",
      rand: () => 0,
      premiumPositions: PREMIUM_POSITIONS_KID_PITCH,
      positionFlexibility: new Map(),
      catcherCap,
    });
    expect(pickBestForPosition(opts(Infinity))?.id).toBe("p0");
    expect(AUTO_CATCHER_CAP.DEFAULT).toBeLessThan(4);
    expect(pickBestForPosition(opts(undefined))).toBeNull();
    expect(pickBestForPosition(opts(4))).toBeNull();
  });
});

describe("Kid-Pitch pin leaves enough catchers for the cap", () => {
  it("exactly two catchers under the auto cap: neither is parked on the mound", () => {
    // 6 innings at 3 apiece needs BOTH catchers behind the plate. Pinning one
    // of them at P all game left the other to catch six and every attempt
    // failed at "No eligible player for C in inning 4".
    const noC = { comfortablePositions: ALL.filter((p) => p !== "C") };
    const players = roster(
      11,
      Object.fromEntries(
        Array.from({ length: 9 }, (_, i) => [`p${i + 2}`, noC]),
      ),
    );
    for (const catcherMaxInnings of ["auto", "3"]) {
      for (const seed of [1, 2, 3, 4]) {
        const result = generateLineup(
          input(players, {
            pitchingFormat: "Kid Pitch",
            catcherMaxInnings,
            seed,
          }),
        );
        expect(result.error).toBeUndefined();
        const pitchers = Object.keys(countAt(result.lineup!, "P"));
        expect(pitchers).toHaveLength(1);
        expect(["p0", "p1"]).not.toContain(pitchers[0]);
        const caught = countAt(result.lineup!, "C");
        expect(Math.max(...Object.values(caught))).toBeLessThanOrEqual(3);
        expect(violations(result.lineup!, players, 9)).toEqual([]);
      }
    }
  });
});

describe("pitch-rest gate follows Kid Pitch, not the league", () => {
  const fielder = { comfortablePositions: ALL.filter((p) => p !== "P") };
  const staff = (p0: any, p1: any) =>
    roster(11, {
      ...Object.fromEntries(
        Array.from({ length: 9 }, (_, i) => [`p${i + 2}`, fielder]),
      ),
      p0: { pitching: p0 },
      p1: { pitching: p1 },
    });
  const pitcherOf = (players: any[], leagueRuleSet: string, over: any = {}) => {
    const result = generateLineup(
      input(players, {
        leagueRuleSet,
        teamAge: "10U",
        pitchingFormat: "Kid Pitch",
        ...over,
      }),
    );
    return result.error
      ? result.error
      : Object.keys(countAt(result.lineup!, "P")).join(",");
  };

  it.each(["NKB", "USSSA"])(
    "%s: an arm that must rest today is not handed the ball",
    (league) => {
      // p0 threw 30 yesterday (1 day owed); p1 threw 40 nine days ago.
      const players = staff(
        { log: [{ date: "2026-05-09", pitches: 30 }] },
        { log: [{ date: "2026-05-01", pitches: 40 }] },
      );
      expect(pitcherOf(players, league)).toBe("p1");
    },
  );

  it.each(["NKB", "USSSA"])(
    "%s: 'freshest arm' is judged by date, not the size of the last outing",
    (league) => {
      // Both are cleared: p0 threw 15 yesterday, p1 threw 40 nine days ago.
      // Raw recentPitches (15 < 40) used to start the arm with no day off.
      const players = staff(
        { log: [{ date: "2026-05-09", pitches: 15 }] },
        { log: [{ date: "2026-05-01", pitches: 40 }] },
      );
      expect(pitcherOf(players, league)).toBe("p1");
    },
  );

  it("USSSA: when every cleared arm is resting the error says so", () => {
    const players = staff(
      { log: [{ date: "2026-05-09", pitches: 30 }] },
      { log: [{ date: "2026-05-09", pitches: 40 }] },
    );
    expect(pitcherOf(players, "USSSA")).toMatch(
      /every player cleared for P is on required rest/,
    );
  });

  it("Machine Pitch is untouched: a ceremonial P has no pitch count", () => {
    const players = staff(
      { log: [{ date: "2026-05-09", pitches: 30 }] },
      { log: [{ date: "2026-05-09", pitches: 40 }] },
    );
    const result = generateLineup(
      input(players, { leagueRuleSet: "USSSA", teamAge: "8U" }),
    );
    expect(result.error).toBeUndefined();
  });

  it("the game's own imported outing does not rule out its own pitcher", () => {
    // p0 threw 75 IN THIS GAME (box score already imported); p1 must rest.
    // Rebuilding the lineup for the same game has to see p0 as he came in.
    const players = staff(
      { log: [{ date: GAME.date, pitches: 75, gameId: GAME.id }] },
      { log: [{ date: "2026-05-09", pitches: 30 }] },
    );
    expect(pitcherOf(players, "NKB")).toBe("p0");
    expect(pitcherOf(players, "USSSA")).toBe("p0");
  });
});

describe("rosters larger than twice the defense", () => {
  // 9 spots, 19+ kids: more than half the roster sits every inning, so "no
  // kid sits two innings in a row" cannot hold. It used to make every attempt
  // infeasible and report a misleading attendance error.
  it.each([19, 20, 21, 22])("%i kids, 9 fielders builds", (n) => {
    const players = roster(n);
    const result = generateLineup(input(players));
    expect(result.error).toBeUndefined();
    expect(violations(result.lineup!, players, 9)).toEqual([]);
    // The sitting is still shared: nobody rides the bench all game (the first
    // cut of the relief parked the same ten kids for six innings), and a
    // forced repeat is two innings in a row, never three.
    for (const p of players) {
      const row = result
        .lineup!.map((inn) => (benchIds(inn).includes(p.id) ? "B" : "x"))
        .join("");
      expect(row.split("B").length - 1).toBeLessThanOrEqual(4);
      expect(row).not.toContain("BBB");
    }
  });

  it("the relief is only for rosters that need it — 13 kids never sit twice running", () => {
    const players = roster(13);
    for (const seed of [1, 2, 3, 4, 5]) {
      const result = generateLineup(input(players, { seed }));
      expect(result.error).toBeUndefined();
      for (let i = 1; i < 6; i++) {
        const prev = new Set(benchIds(result.lineup![i - 1]));
        expect(
          benchIds(result.lineup![i]).filter((id: string) => prev.has(id)),
        ).toEqual([]);
      }
    }
  });

  it("an unbuildable bench names the real blocker", () => {
    // p0 is the only kid cleared for SS and 1B; whoever sits, one of the two
    // has nobody — nothing to do with attendance.
    const narrow = {
      comfortablePositions: ALL.filter((p) => p !== "SS" && p !== "1B"),
    };
    const players = roster(
      11,
      Object.fromEntries(
        Array.from({ length: 10 }, (_, i) => [`p${i + 1}`, narrow]),
      ),
    );
    const result = generateLineup(input(players));
    expect(result.error).toBeTruthy();
    expect(result.error).not.toMatch(/attendance \+ catcher continuity/);
  });
});

describe("an undated game is planned for the local calendar day", () => {
  const prevTz = process.env.TZ;
  afterEach(() => {
    process.env.TZ = prevTz;
    vi.useRealTimers();
  });
  it("uses the coach's date, not the UTC one, on a US evening", () => {
    process.env.TZ = "America/Chicago";
    vi.useFakeTimers();
    // 8:30pm Central on May 10 is already May 11 in UTC.
    vi.setSystemTime(new Date("2026-05-11T01:30:00Z"));
    expect(resolveGameContext({ currentGame: {} }).gameDate).toBe("2026-05-10");
    expect(
      resolveGameContext({ currentGame: { date: "2026-06-01" } }).gameDate,
    ).toBe("2026-06-01");
  });
});

// ---------------------------------------------------------------------------
// Tournament generator
// ---------------------------------------------------------------------------

describe("generateTournamentLineup — same-day pitch/catch rule", () => {
  const tInput = (players: any[], over: any = {}) =>
    input(players, {
      leagueRuleSet: "USSSA",
      teamAge: "10U",
      pitchingFormat: "Kid Pitch",
      ...over,
    });

  it("game 2 of a doubleheader: this morning's catcher can't pitch, its pitcher can't catch", () => {
    const players = roster(11);
    const g1 = generateTournamentLineup(tInput(players));
    expect(g1.error).toBeUndefined();
    const p1 = idAt(g1.lineup![0], "P")!;
    const c1 = idAt(g1.lineup![0], "C")!;
    // Worst case for the rule: the two swapped roles are exactly the kids the
    // generator would pick again.
    const sameDayRoles = { caught: new Set([p1]), pitched: new Set([c1]) };
    const g2 = generateTournamentLineup(
      tInput(players, {
        currentGame: { id: "g2", date: GAME.date },
        sameDayRoles,
      }),
    );
    expect(g2.error).toBeUndefined();
    for (const inn of g2.lineup!) {
      expect(idAt(inn, "P")).not.toBe(p1);
      expect(idAt(inn, "C")).not.toBe(c1);
    }
    expect(g2.tournament!.starters.P?.id).not.toBe(p1);
    expect(violations(g2.lineup!, players, 9)).toEqual([]);
  });

  it("the coach's pin is refused too when it breaks the rule", () => {
    const players = roster(11);
    const g = generateTournamentLineup(
      tInput(players, {
        firstInningOverridesById: { P: "p4" },
        sameDayRoles: { caught: new Set(["p4"]), pitched: new Set() },
      }),
    );
    expect(g.error).toBeUndefined();
    expect(idAt(g.lineup![0], "P")).not.toBe("p4");
  });

  it("machine pitch is exempt, as in the Rec engine", () => {
    const players = roster(11);
    const base = generateTournamentLineup(
      tInput(players, { pitchingFormat: "Machine Pitch", teamAge: "8U" }),
    );
    const p1 = idAt(base.lineup![0], "P")!;
    const again = generateTournamentLineup(
      tInput(players, {
        pitchingFormat: "Machine Pitch",
        teamAge: "8U",
        sameDayRoles: { caught: new Set([p1]), pitched: new Set() },
      }),
    );
    expect(idAt(again.lineup![0], "P")).toBe(p1);
  });

  it("when the rule empties a slot the error says why", () => {
    const fielder = { comfortablePositions: FIELD };
    const players = roster(
      10,
      Object.fromEntries(
        Array.from({ length: 9 }, (_, i) => [`p${i + 1}`, fielder]),
      ),
    );
    // p0 is the only arm AND caught this morning.
    const g = generateTournamentLineup(
      tInput(players, {
        sameDayRoles: { caught: new Set(["p0"]), pitched: new Set() },
      }),
    );
    expect(g.error).toMatch(/caught earlier today/);
  });

  it("regenerating after the box score is imported keeps the coach's pitcher", () => {
    const players = roster(11, {
      p3: {
        pitching: { log: [{ date: GAME.date, pitches: 75, gameId: GAME.id }] },
      },
    });
    const g = generateTournamentLineup(
      tInput(players, { firstInningOverridesById: { P: "p3" } }),
    );
    expect(g.error).toBeUndefined();
    // Was dropped as "maxed" by his own outing in this very game.
    expect(countAt(g.lineup!, "P")).toEqual({ p3: 6 });
  });
});

describe("generateTournamentLineup — explicit catcher cap", () => {
  // Catchers here don't pitch, so the game's pitcher never uses one up (in
  // Kid Pitch the pitcher can't also catch the same game).
  const noC = { comfortablePositions: ALL.filter((p) => p !== "C") };
  const noP = { comfortablePositions: ALL.filter((p) => p !== "P") };
  const withCatchers = (n: number, ids: string[]) =>
    roster(
      n,
      Object.fromEntries(
        Array.from({ length: n }, (_, i) => `p${i}`).map((id) => [
          id,
          ids.includes(id) ? noP : noC,
        ]),
      ),
    );
  const tInput = (players: any[], over: any = {}) =>
    input(players, {
      leagueRuleSet: "USSSA",
      teamAge: "10U",
      pitchingFormat: "Kid Pitch",
      ...over,
    });

  it("cap 2 over 7 innings with four catchers: nobody catches a third", () => {
    const players = withCatchers(12, ["p0", "p1", "p2", "p3"]);
    const g = generateTournamentLineup(
      tInput(players, { catcherMaxInnings: "2", totalInnings: 7 }),
    );
    expect(g.error).toBeUndefined();
    const caught = countAt(g.lineup!, "C");
    // Was: one handoff, the relief catching the last five.
    expect(Math.max(...Object.values(caught))).toBeLessThanOrEqual(2);
    expect(Object.values(caught).reduce((a, b) => a + b, 0)).toBe(7);
    expect(g.warnings).toBeUndefined();
    expect(violations(g.lineup!, players, 9)).toEqual([]);
    // Each stint is contiguous, and every handoff is on the plan.
    const order = g.lineup!.map((inn) => idAt(inn, "C"));
    const handoffs = g
      .tournament!.substitutions.filter((s) => s.position === "C")
      .map((s) => s.inning);
    expect(handoffs).toEqual([3, 5, 7]);
    for (const inning of handoffs)
      expect(order[inning - 1]).not.toBe(order[inning - 2]);
  });

  it("a starter who also catches takes the mask when no bench kid can", () => {
    // Nine players, no bench at all: the second catcher is in the starting
    // field. Only bench kids used to be considered, so the starting catcher
    // caught all six under a cap of 3.
    const players = withCatchers(9, ["p0", "p1"]);
    const g = generateTournamentLineup(
      tInput(players, { catcherMaxInnings: "3" }),
    );
    expect(g.error).toBeUndefined();
    const caught = countAt(g.lineup!, "C");
    expect(Object.values(caught).sort()).toEqual([3, 3]);
    expect(g.warnings).toBeUndefined();
    expect(violations(g.lineup!, players, 9)).toEqual([]);
  });

  it("one catcher still gets a lineup, with a warning instead of an error", () => {
    const players = withCatchers(11, ["p0"]);
    const g = generateTournamentLineup(
      tInput(players, { catcherMaxInnings: "2" }),
    );
    expect(g.error).toBeUndefined();
    expect(countAt(g.lineup!, "C")).toEqual({ p0: 6 });
    expect((g.warnings as string[])[0]).toMatch(/Catcher limit of 2 innings/);
    expect(violations(g.lineup!, players, 9)).toEqual([]);
  });

  it("two catchers who can't meet the cap alternate rather than one catching the rest", () => {
    const players = withCatchers(11, ["p0", "p1"]);
    const g = generateTournamentLineup(
      tInput(players, { catcherMaxInnings: "2" }),
    );
    expect(g.error).toBeUndefined();
    const caught = countAt(g.lineup!, "C");
    // 6 innings, cap 2, two gloves: 4 + 2 with a rest between stints — not
    // 2 + 4 straight.
    const order = g.lineup!.map((inn) => idAt(inn, "C"));
    expect(order[0]).toBe(order[1]);
    expect(order[2]).toBe(order[3]);
    expect(order[4]).toBe(order[0]);
    expect(Object.values(caught).sort()).toEqual([2, 4]);
    expect(g.warnings).toHaveLength(1);
  });

  it("auto and none keep one catcher all game", () => {
    const players = withCatchers(12, ["p0", "p1", "p2"]);
    for (const catcherMaxInnings of ["auto", "none"]) {
      const g = generateTournamentLineup(
        tInput(players, { catcherMaxInnings }),
      );
      expect(Object.values(countAt(g.lineup!, "C"))).toEqual([6]);
    }
  });
});

describe("generateTournamentLineup — the rotation never leaves a hole", () => {
  // Three kids who can only play center (p8, p9, p10): two of them have to
  // sit every inning. The bench repair only ever traded ONE player at a time,
  // so in the innings the rotation wanted two of them on the field it gave
  // up — LF and RF went out empty and two players were on neither the field
  // nor the bench.
  const players = [
    ["1B", "2B", "3B", "SS", "RF", "P", "C"],
    ["1B", "2B", "SS", "CF", "P"],
    ["LF"],
    ["3B"],
    ["1B", "2B", "3B", "SS", "LF", "CF", "RF", "P"],
    ["3B", "CF", "P"],
    ["1B", "2B", "SS", "CF", "RF"],
    ["1B", "CF", "RF"],
    ["CF"],
    ["CF", "C"],
    ["CF", "P"],
  ].map((comfortablePositions, i) => mk(`p${i}`, { comfortablePositions }));

  it("a roster of specialists gets nine fielders and a full bench every inning", () => {
    const g = generateTournamentLineup(
      input(players, {
        leagueRuleSet: "USSSA",
        teamAge: "10U",
        pitchingFormat: "Kid Pitch",
        totalInnings: 7,
        seed: 446,
      }),
    );
    expect(g.error).toBeUndefined();
    expect(violations(g.lineup!, players, 9)).toEqual([]);
  });
});
