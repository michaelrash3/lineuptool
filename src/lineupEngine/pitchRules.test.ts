// lineupEngine/pitchRules.test.ts
// Regression tests for the pitch-count rules: rest owed to EVERY earlier
// outing, the age → daily-max table, and the robustness holes (undated games,
// stale arm-care alerts, a game's own imported outing).
import { describe, it, expect } from "vitest";
import {
  PITCH_LIMITS,
  maxPitchesForAge,
  resolvePitchRuleSet,
  pitchBudgetFor,
  checkPitchEligibility,
  buildPitchingPlan,
  analyzePitchingWorkload,
  armFreshnessFor,
  compareArmFreshness,
} from "./pitchRules";

const log = (...outings: Array<[string, number, string?]>) => ({
  log: outings.map(([date, pitches, gameId]) => ({ date, pitches, gameId })),
});
const arm = (id: string, pitching: any) =>
  ({ id, name: id, comfortablePositions: ["P"], pitching }) as any;

describe("rest is owed to every earlier outing, not just the latest", () => {
  // 70 pitches needs 4 days of rest: 05-08 keeps the arm out through 05-12.
  const start = log(["2026-05-08", 70]);
  const laundered = log(["2026-05-08", 70], ["2026-05-09", 5]);

  it("a light outing the next day does not cancel a heavy start's rest", () => {
    expect(pitchBudgetFor(start, "2026-05-10", "10U").eligible).toBe(false);
    // The 5 pitches on the 9th need no rest of their own — and used to be the
    // ONLY day measured, clearing the arm two days after a 70-pitch start.
    const b = pitchBudgetFor(laundered, "2026-05-10", "10U");
    expect(b.restSatisfied).toBe(false);
    expect(b.eligible).toBe(false);
    for (const d of ["2026-05-10", "2026-05-11", "2026-05-12"])
      expect(
        checkPitchEligibility({ pitching: laundered } as any, d, "10U"),
      ).toBe(false);
    expect(
      checkPitchEligibility(
        { pitching: laundered } as any,
        "2026-05-13",
        "10U",
      ),
    ).toBe(true);
  });

  it("reports the BINDING outing — the one that keeps the arm out longest", () => {
    expect(pitchBudgetFor(laundered, "2026-05-10", "10U")).toMatchObject({
      priorDate: "2026-05-08",
      priorPitches: 70,
      restRequired: 4,
      restSatisfied: false,
    });
    // Two unserved debts: 40 on the 9th clears after the 11th, 70 on the 8th
    // after the 12th — the 8th is still the binding one.
    const two = log(["2026-05-08", 70], ["2026-05-09", 40]);
    expect(pitchBudgetFor(two, "2026-05-10", "10U")).toMatchObject({
      priorDate: "2026-05-08",
      priorPitches: 70,
    });
    // …unless the later outing reaches further: 30 on the 12th (1 day) is the
    // only debt left on the 13th.
    const later = log(["2026-05-08", 70], ["2026-05-12", 30]);
    expect(pitchBudgetFor(later, "2026-05-13", "10U")).toMatchObject({
      priorDate: "2026-05-12",
      priorPitches: 30,
      restRequired: 1,
      restSatisfied: false,
    });
  });

  it("once every debt is served it describes the most recent throwing day", () => {
    expect(pitchBudgetFor(laundered, "2026-05-13", "10U")).toMatchObject({
      priorDate: "2026-05-09",
      priorPitches: 5,
      restRequired: 0,
      restSatisfied: true,
      eligible: true,
    });
  });

  it("buildPitchingPlan counts the days until the heavy start is served", () => {
    const plan = buildPitchingPlan([arm("a", laundered)], "2026-05-10", "10U");
    expect(plan[0]).toMatchObject({ status: "resting", daysUntilReady: 3 });
  });

  it("an undated target keeps every resting outing as an unpaid debt", () => {
    expect(pitchBudgetFor(laundered, "", "10U")).toMatchObject({
      restSatisfied: false,
      priorDate: "2026-05-08",
    });
  });
});

describe("daily max by age", () => {
  it("15U to 18U takes the 15-16 limit (95), not the 17-18 one", () => {
    expect(PITCH_LIMITS["15U to 18U"]).toBe(95);
    expect(maxPitchesForAge("15U to 18U")).toBe(95);
  });

  it("resolves a bare age that is not one of the keyed option strings", () => {
    // These used to fall straight through to the 105 fallback.
    expect(maxPitchesForAge("12U")).toBe(85);
    expect(maxPitchesForAge("11U")).toBe(85);
    expect(maxPitchesForAge("14U")).toBe(95);
    expect(maxPitchesForAge("13u")).toBe(95);
    expect(maxPitchesForAge("16U")).toBe(95);
    // A range label resolves on its youngest age — the stricter limit.
    expect(maxPitchesForAge("12U to 13U")).toBe(85);
    // Younger than the table: the youngest tier, never the oldest.
    expect(maxPitchesForAge("5U")).toBe(50);
  });

  it("keeps the fallback for no number at all, and for a custom rule set", () => {
    expect(maxPitchesForAge("unknown")).toBe(105);
    expect(maxPitchesForAge("")).toBe(105);
    const custom = resolvePitchRuleSet({
      pitchRuleSet: "custom",
      customPitchLimit: 60,
    });
    // Custom is ONE team-wide limit — never looked up by age.
    expect(maxPitchesForAge("12U", custom)).toBe(60);
    expect(maxPitchesForAge("9U", custom)).toBe(60);
  });
});

describe("buildPitchingPlan with an undated / unparseable game date", () => {
  const players = [
    arm("resting", log(["2026-05-09", 70])),
    arm("fresh", { recentPitches: 0, lastPitchDate: null }),
  ];
  it.each(["", "TBD", undefined as unknown as string])(
    "returns a plan instead of throwing for %j",
    (date) => {
      let plan: ReturnType<typeof buildPitchingPlan> = [];
      expect(() => {
        plan = buildPitchingPlan(players, date, "10U");
      }).not.toThrow();
      const byId = Object.fromEntries(plan.map((r) => [r.id, r]));
      expect(byId.fresh.status).toBe("ready");
      // Can't be measured against, so the debt stays — with no ready date.
      expect(byId.resting.status).toBe("resting");
      expect(byId.resting.daysUntilReady).toBeNull();
    },
  );
});

describe("excludeGameId — a game's own logged outing", () => {
  // The box score for g1 (60 pitches) is already imported when the lineup for
  // g1 is rebuilt: that outing is not load the arm carried INTO the game.
  const pitching = log(["2026-05-10", 60, "g1"], ["2026-05-01", 20, "g0"]);
  it("checkPitchEligibility and buildPitchingPlan can leave it out", () => {
    const p = arm("a", pitching);
    const custom = resolvePitchRuleSet({
      pitchRuleSet: "custom",
      customPitchLimit: 50,
    });
    expect(checkPitchEligibility(p, "2026-05-10", "10U", custom)).toBe(false);
    expect(
      checkPitchEligibility(p, "2026-05-10", "10U", custom, {
        excludeGameId: "g1",
      }),
    ).toBe(true);
    expect(buildPitchingPlan([p], "2026-05-10", "10U", custom)[0].status).toBe(
      "maxed",
    );
    expect(
      buildPitchingPlan([p], "2026-05-10", "10U", custom, {
        excludeGameId: "g1",
      })[0],
    ).toMatchObject({ status: "ready", pitchedToday: 0, remainingToday: 50 });
  });
});

describe("analyzePitchingWorkload — alerts are about right now", () => {
  const run = log(["2026-03-01", 20], ["2026-03-02", 20], ["2026-03-03", 20]);

  it("flags a 3-day run that just ended", () => {
    const w = analyzePitchingWorkload(run, undefined, "2026-03-04");
    expect(w.consecutiveDays).toBe(3);
    expect(w.alerts.map((a) => a.kind)).toContain("consecutive");
  });

  it("does not report a run that ended months ago", () => {
    const w = analyzePitchingWorkload(run, undefined, "2026-06-15");
    expect(w.consecutiveDays).toBe(0);
    expect(w.alerts).toEqual([]);
    // The season totals are untouched — only the "current" readings reset.
    expect(w).toMatchObject({ totalPitches: 60, outings: 3, last7: 0 });
  });

  it("drops the short-rest flag on the same clock", () => {
    const short = log(["2026-03-01", 55], ["2026-03-03", 20]);
    expect(
      analyzePitchingWorkload(short, undefined, "2026-03-04").alerts.map(
        (a) => a.kind,
      ),
    ).toContain("shortRest");
    expect(
      analyzePitchingWorkload(short, undefined, "2026-06-15").alerts,
    ).toEqual([]);
  });
});

describe("arm freshness is date-aware", () => {
  const fresh = (pitching: any) =>
    armFreshnessFor(pitching, "2026-05-10", "10U");
  it("an arm that threw yesterday is not fresher than one idle for nine days", () => {
    const yesterday = fresh(log(["2026-05-09", 15])); // no rest owed
    const nineDaysAgo = fresh(log(["2026-05-01", 40]));
    // Raw "recent pitches" said 15 < 40, so yesterday's arm went first.
    expect(compareArmFreshness(nineDaysAgo, yesterday)).toBeLessThan(0);
  });
  it("a cleared arm always sorts ahead of one still owing rest", () => {
    const resting = fresh(log(["2026-05-09", 30])); // 1 day owed
    const worked = fresh(log(["2026-05-04", 60])); // served
    expect(resting.eligible).toBe(false);
    expect(compareArmFreshness(worked, resting)).toBeLessThan(0);
  });
  it("a part-spent doubleheader budget sorts below a full one", () => {
    const game1 = fresh(log(["2026-05-10", 30, "g1"]));
    const untouched = fresh({});
    expect(game1.remaining).toBe(45);
    expect(compareArmFreshness(untouched, game1)).toBeLessThan(0);
  });
});
