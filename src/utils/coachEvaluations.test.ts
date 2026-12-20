import { describe, it, expect } from "vitest";
import {
  isAssistantEvalRound,
  withoutAssistantEvalRounds,
  isAssistantTryoutEntry,
  assistantTryoutEntryKeys,
  withoutAssistantTryoutEntries,
  withoutAssistantSessionGrades,
} from "./coachEvaluations";
import {
  combinedTryoutGradeForSignup,
  unifiedTryoutGradeForSignup,
} from "./tryouts";

const COACH = "coach-uid";

describe("isAssistantEvalRound", () => {
  it("is true only for a round marked Assistant", () => {
    expect(isAssistantEvalRound({ coachRole: "Assistant" })).toBe(true);
    expect(isAssistantEvalRound({ coachRole: "Head" })).toBe(false);
    // An unmarked round is not an assistant's.
    expect(isAssistantEvalRound({ evaluatorId: "x" })).toBe(false);
    expect(isAssistantEvalRound({ coachRole: "assistant" })).toBe(false);
    expect(isAssistantEvalRound(null)).toBe(false);
    expect(isAssistantEvalRound("Assistant")).toBe(false);
  });
});

describe("withoutAssistantEvalRounds", () => {
  it("drops assistant rounds and keeps the rest in order", () => {
    const rounds = [
      { id: "a", coachRole: "Head" },
      { id: "b", coachRole: "Assistant" },
      { id: "c" },
      { id: "d", coachRole: "Assistant", evaluatorId: COACH },
    ];
    expect(withoutAssistantEvalRounds(rounds).map((r) => r.id)).toEqual([
      "a",
      "c",
    ]);
  });

  it("returns the same array when there is nothing to drop", () => {
    const rounds = [{ id: "a", coachRole: "Head" }, { id: "c" }];
    expect(withoutAssistantEvalRounds(rounds)).toBe(rounds);
    expect(withoutAssistantEvalRounds(null)).toEqual([]);
  });
});

describe("isAssistantTryoutEntry", () => {
  it("someone else's entry is an assistant's unless it is marked Head", () => {
    expect(
      isAssistantTryoutEntry(
        { evaluatorId: "other", coachRole: "Assistant" },
        COACH,
      ),
    ).toBe(true);
    // No mark at all on someone else's entry: an assistant's.
    expect(isAssistantTryoutEntry({ evaluatorId: "other" }, COACH)).toBe(true);
    expect(
      isAssistantTryoutEntry(
        { evaluatorId: "other", coachRole: "Head" },
        COACH,
      ),
    ).toBe(false);
  });

  it("the coach's own entry is theirs whatever it is marked", () => {
    expect(
      isAssistantTryoutEntry({ evaluatorId: COACH, coachRole: "Head" }, COACH),
    ).toBe(false);
    expect(
      isAssistantTryoutEntry(
        { evaluatorId: COACH, coachRole: "Assistant" },
        COACH,
      ),
    ).toBe(false);
    expect(isAssistantTryoutEntry({ evaluatorId: COACH }, COACH)).toBe(false);
  });

  it("an entry stored under the coach's own key is theirs even if its fields disagree", () => {
    expect(
      isAssistantTryoutEntry(
        { coachRole: "Assistant" },
        COACH,
        `tryout-2026-08-01__${COACH}`,
      ),
    ).toBe(false);
    expect(
      isAssistantTryoutEntry(
        { evaluatorId: "other", coachRole: "Assistant" },
        COACH,
        `tryout-2026-08-01__${COACH}`,
      ),
    ).toBe(false);
    expect(
      isAssistantTryoutEntry({ coachRole: "Assistant" }, COACH, COACH),
    ).toBe(false);
    // Someone else's key gives no such protection.
    expect(
      isAssistantTryoutEntry(
        { coachRole: "Assistant" },
        COACH,
        "tryout-2026-08-01__other",
      ),
    ).toBe(true);
  });

  it("never calls anything an assistant's without knowing who the coach is", () => {
    expect(
      isAssistantTryoutEntry(
        { evaluatorId: "other", coachRole: "Assistant" },
        "",
      ),
    ).toBe(false);
    expect(isAssistantTryoutEntry({ evaluatorId: "other" }, null)).toBe(false);
  });

  it("leaves a malformed entry alone", () => {
    expect(isAssistantTryoutEntry(null, COACH)).toBe(false);
    expect(isAssistantTryoutEntry("Assistant", COACH)).toBe(false);
    expect(isAssistantTryoutEntry([], COACH)).toBe(false);
  });
});

const entries = () => ({
  [`s1__${COACH}`]: {
    sessionId: "s1",
    evaluatorId: COACH,
    coachRole: "Head",
    grades: { kid: { approach: 4 } },
  },
  // The coach's own, saved with an assistant mark.
  [`s2__${COACH}`]: {
    sessionId: "s2",
    evaluatorId: COACH,
    coachRole: "Assistant",
    grades: { kid: { approach: 3 } },
  },
  s1__asst: {
    sessionId: "s1",
    evaluatorId: "asst",
    coachRole: "Assistant",
    grades: { kid: { approach: 1 } },
  },
  s1__unmarked: {
    sessionId: "s1",
    evaluatorId: "unmarked",
    grades: { kid: { approach: 2 } },
  },
  s1__cohead: {
    sessionId: "s1",
    evaluatorId: "cohead",
    coachRole: "Head",
    grades: { kid: { approach: 5 } },
  },
});

describe("assistantTryoutEntryKeys / withoutAssistantTryoutEntries", () => {
  it("names exactly the assistant entries", () => {
    expect(assistantTryoutEntryKeys(entries(), COACH).sort()).toEqual([
      "s1__asst",
      "s1__unmarked",
    ]);
  });

  it("drops them and keeps every entry that is the coach's", () => {
    const all = entries();
    const kept = withoutAssistantTryoutEntries(all, COACH);
    expect(Object.keys(kept).sort()).toEqual(
      [`s1__${COACH}`, `s2__${COACH}`, "s1__cohead"].sort(),
    );
    // The kept entries are untouched, and the input was not mutated.
    expect(kept[`s1__${COACH}`]).toBe(all[`s1__${COACH}`]);
    expect(Object.keys(all)).toHaveLength(5);
  });

  it("returns the same object when there is nothing to drop", () => {
    const { s1__asst: _a, s1__unmarked: _u, ...mine } = entries();
    expect(withoutAssistantTryoutEntries(mine, COACH)).toBe(mine);
    expect(assistantTryoutEntryKeys(mine, COACH)).toEqual([]);
  });

  it("tolerates a missing or malformed map", () => {
    expect(assistantTryoutEntryKeys(undefined, COACH)).toEqual([]);
    expect(assistantTryoutEntryKeys([], COACH)).toEqual([]);
    expect(withoutAssistantTryoutEntries(undefined, COACH)).toBeUndefined();
    expect(withoutAssistantTryoutEntries(null, COACH)).toBeNull();
  });

  it("drops nothing when the coach is unknown", () => {
    const all = entries();
    expect(withoutAssistantTryoutEntries(all, "")).toBe(all);
  });
});

describe("withoutAssistantSessionGrades", () => {
  const sessions = () => [
    {
      id: "s1",
      date: "2026-08-01",
      signupIds: ["kid"],
      gradesByEvaluator: {
        [COACH]: {
          coachRole: "Head",
          evaluatorId: COACH,
          grades: { kid: { approach: 4 } },
        },
        asst: {
          coachRole: "Assistant",
          evaluatorId: "asst",
          grades: { kid: { approach: 1 } },
        },
        unmarked: { evaluatorId: "unmarked", grades: { kid: { approach: 2 } } },
        cohead: {
          coachRole: "Head",
          evaluatorId: "cohead",
          grades: { kid: { approach: 5 } },
        },
      },
    },
    {
      id: "s2",
      date: "2026-08-08",
      gradesByEvaluator: {
        [COACH]: {
          coachRole: "Assistant",
          evaluatorId: COACH,
          grades: { kid: { approach: 3 } },
        },
      },
    },
    { id: "s3", date: "2026-08-15" },
  ];

  it("drops the assistant grades inside a session and keeps the session", () => {
    const all = sessions();
    const out = withoutAssistantSessionGrades(all, COACH);
    expect(out).toHaveLength(3);
    expect(Object.keys(out[0].gradesByEvaluator!).sort()).toEqual(
      [COACH, "cohead"].sort(),
    );
    expect(out[0].signupIds).toEqual(["kid"]);
    // Sessions with nothing to drop are the very same objects.
    expect(out[1]).toBe(all[1]);
    expect(out[2]).toBe(all[2]);
    // The input was not mutated.
    expect(Object.keys(all[0].gradesByEvaluator!)).toHaveLength(4);
  });

  it("returns the same array when there is nothing to drop", () => {
    const mine = sessions().slice(1);
    expect(withoutAssistantSessionGrades(mine, COACH)).toBe(mine);
    expect(withoutAssistantSessionGrades(undefined, COACH)).toBeUndefined();
  });

  it("a signup's tryout grade is then the coach's grades alone", () => {
    const out = withoutAssistantSessionGrades(
      [
        {
          id: "s1",
          date: "2026-08-01",
          updatedAt: 1,
          gradesByEvaluator: {
            [COACH]: {
              coachRole: "Head",
              evaluatorId: COACH,
              grades: { kid: { approach: 4, notes: "mine" } },
            },
            asst: {
              coachRole: "Assistant",
              evaluatorId: "asst",
              grades: {
                kid: { approach: 1, notes: "theirs" },
                other: { approach: 5 },
              },
            },
          },
        },
      ],
      COACH,
    );
    expect(combinedTryoutGradeForSignup(out, "kid")).toEqual({
      approach: 4,
      notes: "mine",
    });
    // A kid only an assistant graded has no tryout grade.
    expect(unifiedTryoutGradeForSignup(out, "other")).toBeNull();
  });
});
