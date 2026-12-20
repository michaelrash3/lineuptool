import { describe, it, expect } from "vitest";
import {
  getCombinedGrades,
  applyStatGrades,
  countGamesCaught,
  numOrNull,
  DEFAULT_GRADES,
  DATA_DRIVEN_GRADE_KEYS,
  EVAL_CATEGORIES,
  type GradesInput,
} from "./lineupEngine/grades";
import { evalRoundRecency } from "./utils/helpers";
import type { EvaluationEvent, GradeMap, Player } from "./types";

// getCombinedGrades reads the coach's own rounds and nothing else. It used to
// also fold in rounds filed by assistant coaches. This file pins that for a
// team which never had any, nothing moved: every grade map is exactly what
// the two-sided merge produced.
//
// `mergeBeforeSingleCoach` is that earlier merge, kept verbatim as the
// reference. Do not "tidy" it — its only job is to be the old arithmetic.
type MergeOpts = Parameters<typeof getCombinedGrades>[2];

function mergeBeforeSingleCoach(
  evaluationEvents: EvaluationEvent[],
  playersList: Player[],
  opts?: MergeOpts,
): Record<string, GradeMap> {
  const mergeCategories =
    opts?.extraCategories && opts.extraCategories.length > 0
      ? [...EVAL_CATEGORIES, ...opts.extraCategories]
      : EVAL_CATEGORIES;
  let latestHead: EvaluationEvent | null = null;
  for (const e of evaluationEvents) {
    if (e.tryoutSignupId || e.tryoutSessionId || e.coachRole !== "Head")
      continue;
    if (!latestHead || evalRoundRecency(e, latestHead) < 0) latestHead = e;
  }

  const latestAssistantByEvaluator = new Map<string, EvaluationEvent>();
  for (const e of evaluationEvents) {
    if (
      e.tryoutSignupId ||
      e.tryoutSessionId ||
      // (The round type no longer admits "Assistant"; the cast is the only
      // change from the original.)
      (e.coachRole as string | undefined) !== "Assistant" ||
      !e.evaluatorId
    )
      continue;
    const cur = latestAssistantByEvaluator.get(e.evaluatorId);
    if (!cur || evalRoundRecency(e, cur) < 0) {
      latestAssistantByEvaluator.set(e.evaluatorId, e);
    }
  }
  const assistantEvals = [...latestAssistantByEvaluator.values()];
  const astCount = assistantEvals.length;

  const out: Record<string, GradeMap> = {};
  for (const p of playersList) {
    const headG = latestHead?.grades?.[p.id];
    const grades: GradeMap = { ...DEFAULT_GRADES };

    const readCat = (g: GradesInput, catId: string): number | null => {
      if (!g) return null;
      if (g[catId] != null) return g[catId] ?? null;
      if (catId === "speed" || catId === "baserunning")
        return g.speedBaserunning ?? g.speedAgility ?? null;
      return null;
    };

    let combinedFromAssistants = false;
    if (astCount > 0) {
      const astSum: Record<string, number> = {};
      for (const cat of mergeCategories) astSum[cat.id] = 0;
      let participating = 0;
      for (const ev of assistantEvals) {
        const g = ev.grades?.[p.id];
        if (!g) continue;
        for (const cat of mergeCategories)
          astSum[cat.id] += readCat(g, cat.id) ?? 3;
        participating++;
      }
      if (participating > 0) {
        for (const cat of mergeCategories) {
          const astAvg = astSum[cat.id] / participating;
          const headVal = readCat(headG, cat.id);
          if (headVal != null)
            grades[cat.id] = Math.round((headVal + astAvg) / 2);
          else grades[cat.id] = Math.round(astAvg);
        }
        combinedFromAssistants = true;
      }
    }

    if (!combinedFromAssistants && headG) {
      for (const cat of mergeCategories) {
        const v = readCat(headG, cat.id);
        if (v != null) grades[cat.id] = v;
      }
    }
    const headVelo = numOrNull(headG?.pitchVelo);
    if (headVelo != null) {
      grades.pitchVelo = headVelo;
    } else {
      for (const ev of assistantEvals) {
        const v = numOrNull(ev.grades?.[p.id]?.pitchVelo);
        if (v != null) {
          grades.pitchVelo = v;
          break;
        }
      }
    }
    for (const key of DATA_DRIVEN_GRADE_KEYS) {
      const hv = numOrNull(headG?.[key]);
      if (hv != null) {
        grades[key] = hv;
        continue;
      }
      for (const ev of assistantEvals) {
        const v = numOrNull(ev.grades?.[p.id]?.[key]);
        if (v != null) {
          grades[key] = v;
          break;
        }
      }
    }
    out[p.id] = applyStatGrades(grades, p, {
      teamAge: opts?.teamAge,
      pitchingFormat: opts?.pitchingFormat,
      gamesCaught: opts?.games ? countGamesCaught(opts.games, p.id) : undefined,
    });
  }
  return out;
}

// Small deterministic generator so the comparison covers hundreds of teams
// without a fixture file (mulberry32).
const rng = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const GRADE_KEYS = [
  ...EVAL_CATEGORIES.map((c) => c.id),
  // Legacy merged fields older rounds carry.
  "speedBaserunning",
  "speedAgility",
  "fielding",
  "arm",
  ...DATA_DRIVEN_GRADE_KEYS,
  "hustle",
];

const buildTeam = (seed: number) => {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
  const players: Player[] = Array.from(
    { length: 3 + Math.floor(r() * 10) },
    (_, i) => {
      const p: Record<string, unknown> = { id: `p${i}`, name: `Kid ${i}` };
      if (r() < 0.6) {
        const ab = Math.floor(r() * 60);
        const h = Math.floor(r() * (ab + 1) * 0.5);
        p.stats = {
          ab,
          h,
          bb: Math.floor(r() * 12),
          so: Math.floor(r() * 20),
          hr: Math.floor(r() * 3),
          doubles: Math.floor(r() * 5),
          avg: ab ? h / ab : 0,
          obp: r() * 0.6,
          slg: r() * 0.8,
          qabPct: r() < 0.5 ? r() : undefined,
          fFpct: r() < 0.5 ? 0.7 + r() * 0.3 : undefined,
          fTc: Math.floor(r() * 30),
          ip: r() < 0.4 ? Math.floor(r() * 20) : undefined,
          strikePct: r() < 0.4 ? r() : undefined,
          fPb: r() < 0.3 ? Math.floor(r() * 6) : undefined,
          fCsPct: r() < 0.3 ? r() : undefined,
        };
      }
      if (r() < 0.3) {
        p.pastSeasons = [
          { season: "Fall 2025", stats: { ab: 40, h: 12, bb: 5, so: 9 } },
        ];
      }
      return p as unknown as Player;
    },
  );

  const gradeMap = (): GradeMap => {
    const g: Record<string, unknown> = {};
    for (const key of GRADE_KEYS)
      if (r() < 0.55) g[key] = 1 + Math.floor(r() * 5);
    if (r() < 0.3) g.pitchVelo = pick([38, 44.5, 52, "47", "", null]);
    if (r() < 0.2) g.notes = "works hard";
    return g as GradeMap;
  };

  const dates = ["2026-02-01", "2026-03-01", "2026-03-01", "2026-04-01"];
  const events: EvaluationEvent[] = Array.from(
    { length: Math.floor(r() * 5) },
    (_, i) => {
      const grades: Record<string, GradeMap> = {};
      // Some players are left out of a round, and a round can grade a kid who
      // has since left the roster.
      for (const p of players) if (r() < 0.8) grades[p.id] = gradeMap();
      if (r() < 0.3) grades["gone-kid"] = gradeMap();
      const round: EvaluationEvent = {
        id: `ev${i}`,
        date: pick(dates),
        coachRole: "Head",
        evaluatorId: "coach",
        grades,
      };
      // Same-date rounds are ordered by createdAt, when they have one.
      if (r() < 0.7) round.createdAt = 1000 + Math.floor(r() * 5000);
      // Tryout rounds never feed the roster merge.
      if (r() < 0.15) round.tryoutSignupId = "s1";
      if (r() < 0.1) round.tryoutSessionId = "tryout-2026-01-10";
      return round;
    },
  );

  const opts: MergeOpts = {};
  if (r() < 0.7) opts.teamAge = pick(["8U", "10U", "12U", "14U"]);
  if (r() < 0.7)
    opts.pitchingFormat = pick(["Kid Pitch", "Machine Pitch", "Coach Pitch"]);
  if (r() < 0.4)
    opts.extraCategories = [
      { id: "hustle", weight: 1 },
      { id: "leadership", weight: 0.5 },
    ];
  if (r() < 0.4)
    opts.games = Array.from({ length: 4 }, () => ({
      playerStats: Object.fromEntries(
        players
          .filter(() => r() < 0.3)
          .map((p) => [p.id, { fPb: Math.floor(r() * 3), fSbAtt: 2 }]),
      ),
    }));
  return { players, events, opts: r() < 0.15 ? undefined : opts };
};

describe("getCombinedGrades — a team with only the coach's rounds is unchanged", () => {
  it("matches the earlier two-sided merge exactly across 400 generated teams", () => {
    let gradedPlayers = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const { players, events, opts } = buildTeam(seed);
      const now = getCombinedGrades(events, players, opts);
      const before = mergeBeforeSingleCoach(events, players, opts);
      // toStrictEqual: same keys, same values, undefined-vs-missing included.
      expect(now, `seed ${seed}`).toStrictEqual(before);
      // Byte-identical once serialised, key order and all.
      expect(JSON.stringify(now), `seed ${seed}`).toBe(JSON.stringify(before));
      gradedPlayers += Object.keys(now).length;
    }
    // The generator really produced rosters to compare.
    expect(gradedPlayers).toBeGreaterThan(2000);
  });

  it("matches for the empty cases too", () => {
    const players = [{ id: "p1", name: "Kid" }] as unknown as Player[];
    expect(getCombinedGrades([], players)).toStrictEqual(
      mergeBeforeSingleCoach([], players),
    );
    expect(getCombinedGrades([], [])).toStrictEqual({});
    // Only tryout rounds on file: nobody has a roster round yet.
    const tryoutOnly = [
      {
        id: "t1",
        date: "2026-01-10",
        coachRole: "Head",
        tryoutSignupId: "s1",
        grades: { p1: { approach: 5 } },
      },
    ] as unknown as EvaluationEvent[];
    expect(getCombinedGrades(tryoutOnly, players)).toStrictEqual(
      mergeBeforeSingleCoach(tryoutOnly, players),
    );
  });
});

describe("getCombinedGrades — rounds that are not the coach's are ignored", () => {
  const players = [{ id: "p1", name: "Kid" }] as unknown as Player[];
  const coachRound = {
    id: "h1",
    date: "2026-02-01",
    coachRole: "Head",
    evaluatorId: "coach",
    grades: { p1: { approach: 4, coachability: 5, pitchVelo: 41 } },
  };
  const otherRound = {
    id: "a1",
    date: "2026-03-01",
    coachRole: "Assistant",
    evaluatorId: "someone-else",
    grades: {
      p1: { approach: 1, coachability: 1, pitchVelo: 60, power: 5, glove: 5 },
    },
  };

  it("a round filed by anyone else changes nothing", () => {
    const alone = getCombinedGrades(
      [coachRound] as unknown as EvaluationEvent[],
      players,
    );
    const withOther = getCombinedGrades(
      [coachRound, otherRound] as unknown as EvaluationEvent[],
      players,
    );
    expect(withOther).toStrictEqual(alone);
    expect(withOther.p1.approach).toBe(4);
    expect(withOther.p1.coachability).toBe(5);
    expect(withOther.p1.pitchVelo).toBe(41);
  });

  it("with no round of the coach's, a player has the neutral defaults — never someone else's numbers", () => {
    const none = getCombinedGrades([], players);
    const onlyOther = getCombinedGrades(
      [otherRound] as unknown as EvaluationEvent[],
      players,
    );
    expect(onlyOther).toStrictEqual(none);
    expect(onlyOther.p1.approach).toBe(3);
    expect(onlyOther.p1.pitchVelo).toBeUndefined();
    expect(onlyOther.p1.power).toBeUndefined();
  });
});
