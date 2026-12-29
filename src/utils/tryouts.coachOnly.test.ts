import { describe, it, expect } from "vitest";
import {
  combinedTryoutGradeForSignup,
  unifiedTryoutGradeForSignup,
} from "./tryouts";

// A signup's tryout grade is the coach's grades. It used to be a 50/50 blend
// of the head coach's grades and the assistant coaches' average. This file
// pins that for sessions which only ever held Head grades, nothing moved.
//
// The three functions below are the earlier blend, kept verbatim as the
// reference. Do not "tidy" them — their only job is to be the old arithmetic.
const roundGrade = (grade: Record<string, any> | null) => {
  if (!grade) return grade;
  const out: Record<string, any> = {};
  for (const [key, val] of Object.entries(grade))
    out[key] = typeof val === "number" ? Math.round(val) : val;
  return out;
};

const rawSessionBlend = (session: any, signupId: string): any | null => {
  const headGrades: any[] = [];
  const assistantGrades: any[] = [];
  for (const eg of Object.values(session?.gradesByEvaluator || {}) as any[]) {
    const g = eg?.grades?.[signupId];
    if (!g) continue;
    if (eg.coachRole === "Head") headGrades.push(g);
    else assistantGrades.push(g);
  }
  const rawAvg = (grades: any[]) => {
    if (!grades.length) return null;
    const out: Record<string, any> = {};
    const keys = new Set<string>();
    grades.forEach((g) => Object.keys(g || {}).forEach((k) => keys.add(k)));
    for (const key of keys) {
      if (key === "notes" || key === "suggestedPositions") {
        const latest = [...grades].reverse().find((g) => g?.[key]);
        if (latest) out[key] = latest[key];
        continue;
      }
      const vals = grades
        .map((g) => g?.[key])
        .filter((v) => typeof v === "number");
      if (vals.length) out[key] = vals.reduce((a, b) => a + b, 0) / vals.length;
    }
    return out;
  };
  const head = rawAvg(headGrades);
  const assistants = rawAvg(assistantGrades);
  if (head && assistants) {
    const out: Record<string, any> = {};
    const keys = new Set([...Object.keys(head), ...Object.keys(assistants)]);
    for (const key of keys) {
      if (key === "notes" || key === "suggestedPositions")
        out[key] = head[key] ?? assistants[key];
      else {
        const hv = head[key];
        const av = assistants[key];
        if (typeof hv === "number" && typeof av === "number")
          out[key] = (hv + av) / 2;
        else out[key] = hv ?? av;
      }
    }
    return out;
  }
  return head || assistants;
};

const gradedSessionsFor = (sessions: any[], signupId: string, date?: string) =>
  (sessions || [])
    .filter(
      (s: any) =>
        (!date || s.date === date) &&
        Object.values(s.gradesByEvaluator || {}).some(
          (eg: any) => eg?.grades?.[signupId],
        ),
    )
    .sort((a: any, b: any) => (b.updatedAt || 0) - (a.updatedAt || 0));

const combinedBefore = (sessions: any[], signupId: string, date?: string) => {
  const session = gradedSessionsFor(sessions, signupId, date)[0];
  if (!session) return null;
  return roundGrade(rawSessionBlend(session, signupId));
};

const unifiedBefore = (sessions: any[], signupId: string) => {
  const graded = gradedSessionsFor(sessions, signupId);
  if (graded.length === 0) return null;
  const blends = graded
    .map((s) => rawSessionBlend(s, signupId))
    .filter(Boolean) as Record<string, any>[];
  if (blends.length === 0) return null;
  const out: Record<string, any> = {};
  const keys = new Set<string>();
  blends.forEach((b) => Object.keys(b).forEach((k) => keys.add(k)));
  for (const key of keys) {
    if (key === "notes" || key === "suggestedPositions") {
      const newest = blends.find((b) => b[key]);
      if (newest) out[key] = newest[key];
      continue;
    }
    const vals = blends.map((b) => b[key]).filter((v) => typeof v === "number");
    if (vals.length) out[key] = vals.reduce((a, b) => a + b, 0) / vals.length;
  }
  return roundGrade(out);
};

// Small deterministic generator (mulberry32).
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

const KEYS = ["approach", "speed", "baserunning", "baseballIQ", "contact"];
const SIGNUPS = ["s1", "s2", "s3", "s4"];
const DATES = ["2026-08-01", "2026-08-08", "2026-08-15"];

// Sessions that only ever held Head grades: usually one grader, sometimes two
// (a team that once had a second head coach).
const buildSessions = (seed: number) => {
  const r = rng(seed);
  const grade = () => {
    const g: Record<string, unknown> = {};
    for (const key of KEYS) if (r() < 0.7) g[key] = 1 + Math.floor(r() * 5);
    if (r() < 0.3) g.notes = `note ${Math.floor(r() * 100)}`;
    if (r() < 0.2) g.suggestedPositions = r() < 0.5 ? ["SS"] : ["C", "1B"];
    return g;
  };
  return DATES.filter(() => r() < 0.8).map((date) => {
    const gradesByEvaluator: Record<string, unknown> = {};
    for (const uid of r() < 0.25 ? ["coach", "second-head"] : ["coach"]) {
      const grades: Record<string, unknown> = {};
      for (const sid of SIGNUPS) if (r() < 0.7) grades[sid] = grade();
      gradesByEvaluator[uid] = { coachRole: "Head", evaluatorId: uid, grades };
    }
    return {
      id: `tryout-${date}`,
      date,
      updatedAt: Math.floor(r() * 1000),
      gradesByEvaluator,
    };
  });
};

describe("tryout grades — sessions with only Head grades are unchanged", () => {
  it("matches the earlier blend exactly across 300 generated tryouts", () => {
    let graded = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const sessions = buildSessions(seed);
      for (const sid of [...SIGNUPS, "nobody"]) {
        const unified = unifiedTryoutGradeForSignup(sessions, sid);
        expect(unified, `seed ${seed} ${sid}`).toStrictEqual(
          unifiedBefore(sessions, sid),
        );
        expect(JSON.stringify(unified)).toBe(
          JSON.stringify(unifiedBefore(sessions, sid)),
        );
        expect(
          combinedTryoutGradeForSignup(sessions, sid),
          `seed ${seed} ${sid}`,
        ).toStrictEqual(combinedBefore(sessions, sid));
        for (const date of DATES)
          expect(
            combinedTryoutGradeForSignup(sessions, sid, date),
            `seed ${seed} ${sid} ${date}`,
          ).toStrictEqual(combinedBefore(sessions, sid, date));
        if (unified) graded += 1;
      }
    }
    // The generator really produced graded kids to compare.
    expect(graded).toBeGreaterThan(800);
  });
});
