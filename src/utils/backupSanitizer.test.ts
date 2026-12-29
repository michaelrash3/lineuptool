import { describe, it, expect } from "vitest";
import { sanitizeBackup } from "./backupSanitizer";

const TODAY = "2026-07-03";
const COACH = "coach-uid";

describe("sanitizeBackup", () => {
  it("strips the ownership keys — a restore replaces content, not who the team belongs to", () => {
    const { data } = sanitizeBackup(
      {
        name: "Hawks",
        players: [],
        ownerId: "stale-owner",
        members: ["a", "b"],
        coachRoles: { a: "head" },
        joinCode: "OLD123",
        lastJoin: { uid: "b", code: "OLD123" },
      },
      TODAY,
      COACH,
    );
    expect(data.name).toBe("Hawks");
    expect(data.players).toEqual([]);
    expect("ownerId" in data).toBe(false);
    expect("members" in data).toBe(false);
    expect("coachRoles" in data).toBe(false);
    expect("joinCode" in data).toBe(false);
    expect("lastJoin" in data).toBe(false);
  });

  it("strips the retired legacy arrays — a restore must never write a ratcheted key", () => {
    // Backups carry these keys whether they predate the subcollection
    // migration or were exported after it (the export serializes teamData,
    // which composes the subcollection docs INTO these keys). Restoring them
    // would merge-write a key the rules ratchet forbids re-creating, failing
    // the whole restore with permission-denied on any dropped team — the
    // disaster-recovery path dead exactly when it is needed. The emulator
    // suite proves the write shape WITH the keys is denied post-drop and the
    // stripped shape is allowed; this pins the stripping itself.
    const { data } = sanitizeBackup(
      {
        name: "Hawks",
        players: [{ id: "p1" }],
        tryoutSignups: [{ id: "s1", firstName: "Kid" }],
        interestSignups: [{ id: "l1" }],
        evaluationEvents: [{ id: "r1" }],
      },
      TODAY,
      COACH,
    );
    expect(data.name).toBe("Hawks");
    expect(data.players).toEqual([{ id: "p1" }]);
    expect("tryoutSignups" in data).toBe(false);
    expect("interestSignups" in data).toBe(false);
    expect("evaluationEvents" in data).toBe(false);
  });

  it("never restores a public link or the registration switch — the team keeps what it has today", () => {
    // A backup file outlives the links it was exported with: restoring these
    // re-opened a calendar feed the coach had turned off, pointed the parent
    // forms back at a share id that was rotated away, and re-opened tryout
    // registration.
    const { data } = sanitizeBackup(
      {
        name: "Hawks",
        calendarFeedToken: "old-feed-token",
        tryoutShareId: "old-share",
        tryoutDateSlug: "old-date-slug",
        tryoutDateLinks: [{ slug: "old-date-slug", date: "2025-08-01" }],
        tryoutDateBySlug: { "old-date-slug": "2025-08-01" },
        tryoutDateSlugs: ["old-date-slug"],
        tryoutsOpen: true,
        tryoutsPhase: "open",
        // The tryout SCHEDULE is content, not a link — it still restores.
        tryoutDates: ["2025-08-01"],
      },
      TODAY,
      COACH,
    );
    for (const k of [
      "calendarFeedToken",
      "tryoutShareId",
      "tryoutDateSlug",
      "tryoutDateLinks",
      "tryoutDateBySlug",
      "tryoutDateSlugs",
      "tryoutsOpen",
      "tryoutsPhase",
    ]) {
      expect(k in data).toBe(false);
    }
    expect(data.name).toBe("Hawks");
    expect(data.tryoutDates).toEqual(["2025-08-01"]);
  });

  it("trims datetime strings to their date without counting a repair", () => {
    const { data, repairedFinanceDates } = sanitizeBackup(
      {
        players: [],
        finances: {
          payments: [
            {
              id: "p1",
              playerId: "k1",
              date: "2026-03-01T14:30:00.000Z",
              amount: 100,
            },
          ],
        },
      },
      TODAY,
      COACH,
    );
    const payments = (data.finances as any).payments;
    expect(payments[0].date).toBe("2026-03-01");
    expect(repairedFinanceDates).toBe(0);
  });

  it("repairs blank/malformed dates to today and counts them", () => {
    const { data, repairedFinanceDates } = sanitizeBackup(
      {
        players: [],
        finances: {
          incomes: [
            { id: "i1", date: "", label: "Car wash", amount: 50 },
            { id: "i2", date: "not-a-date", label: "Raffle", amount: 25 },
            { id: "i3", date: "2026-04-01", label: "Fine", amount: 10 },
          ],
          expenses: [{ id: "e1", label: "Balls", amount: 40 }], // date missing
        },
      },
      TODAY,
      COACH,
    );
    const fin = data.finances as any;
    expect(fin.incomes[0].date).toBe(TODAY);
    expect(fin.incomes[1].date).toBe(TODAY);
    expect(fin.incomes[2].date).toBe("2026-04-01");
    expect(fin.expenses[0].date).toBe(TODAY);
    expect(repairedFinanceDates).toBe(3);
  });

  it("leaves a sponsorship without a date alone (the field is optional)", () => {
    const { data, repairedFinanceDates } = sanitizeBackup(
      {
        players: [],
        finances: {
          sponsorships: [
            { id: "s1", sponsor: "Pizza Co", amount: 200 },
            { id: "s2", sponsor: "Hardware", amount: 100, date: "bogus" },
          ],
        },
      },
      TODAY,
      COACH,
    );
    const sponsorships = (data.finances as any).sponsorships;
    expect("date" in sponsorships[0]).toBe(false);
    expect(sponsorships[1].date).toBe(TODAY);
    expect(repairedFinanceDates).toBe(1);
  });

  it("backfills missing ids and coerces non-numeric amounts to 0", () => {
    const { data } = sanitizeBackup(
      {
        players: [],
        finances: {
          payments: [
            { playerId: "k1", date: "2026-03-01", amount: "not-money" },
          ],
        },
      },
      TODAY,
      COACH,
    );
    const payment = (data.finances as any).payments[0];
    expect(typeof payment.id).toBe("string");
    expect(payment.id.length).toBeGreaterThan(0);
    expect(payment.amount).toBe(0);
  });

  it("keeps the pass-through fee-relief fields on restore (earmark + payout links)", () => {
    const { data } = sanitizeBackup(
      {
        players: [],
        finances: {
          incomes: [
            {
              id: "pt1",
              date: "2026-09-20",
              label: "Spirit night",
              amount: 300,
              earmark: "familyPayout",
            },
          ],
          // reimbursements aren't date-repaired; the whole array must survive
          // the spread-copy with the feeRelief linkage fields intact.
          reimbursements: [
            {
              id: "fr1",
              to: "Ava",
              amount: 90,
              status: "unpaid",
              kind: "feeRelief",
              playerId: "p1",
              sourceIncomeId: "pt1",
            },
          ],
        },
      },
      TODAY,
      COACH,
    );
    const fin = data.finances as any;
    expect(fin.incomes[0].earmark).toBe("familyPayout");
    expect(fin.reimbursements[0]).toMatchObject({
      kind: "feeRelief",
      playerId: "p1",
      sourceIncomeId: "pt1",
    });
  });

  it("passes through a backup without finances untouched", () => {
    const { data, repairedFinanceDates } = sanitizeBackup(
      { players: [{ id: "p1", name: "Ava" }] },
      TODAY,
      COACH,
    );
    expect(data.players).toEqual([{ id: "p1", name: "Ava" }]);
    expect(repairedFinanceDates).toBe(0);
  });

  it("leaves out tryout grades that are not the coach's", () => {
    const { data } = sanitizeBackup(
      {
        name: "Hawks",
        players: [],
        tryoutGradeEntries: {
          [`s1__${COACH}`]: {
            sessionId: "s1",
            evaluatorId: COACH,
            coachRole: "Head",
            grades: { kid: { approach: 4 } },
          },
          s1__asst: {
            sessionId: "s1",
            evaluatorId: "asst",
            coachRole: "Assistant",
            grades: { kid: { approach: 1 } },
          },
          // Someone else's entry with no mark is an assistant's too.
          s1__unmarked: {
            sessionId: "s1",
            evaluatorId: "unmarked",
            grades: { kid: { approach: 2 } },
          },
        },
        tryoutSessions: [
          {
            id: "s0",
            date: "2026-06-01",
            gradesByEvaluator: {
              [COACH]: {
                coachRole: "Head",
                evaluatorId: COACH,
                grades: { kid: { approach: 5 } },
              },
              asst: {
                coachRole: "Assistant",
                evaluatorId: "asst",
                grades: { kid: { approach: 1 } },
              },
            },
          },
        ],
      },
      TODAY,
      COACH,
    );
    expect(Object.keys(data.tryoutGradeEntries as object)).toEqual([
      `s1__${COACH}`,
    ]);
    const sessions = data.tryoutSessions as Array<{
      id: string;
      gradesByEvaluator: Record<string, unknown>;
    }>;
    expect(sessions).toHaveLength(1);
    expect(Object.keys(sessions[0].gradesByEvaluator)).toEqual([COACH]);
  });

  it("keeps every tryout grade of the coach's, whatever it is marked", () => {
    const tryoutGradeEntries = {
      [`s1__${COACH}`]: {
        sessionId: "s1",
        evaluatorId: COACH,
        coachRole: "Assistant",
        grades: { kid: { approach: 4 } },
      },
      s1__second: {
        sessionId: "s1",
        evaluatorId: "second-head",
        coachRole: "Head",
        grades: { kid: { approach: 3 } },
      },
    };
    const { data } = sanitizeBackup(
      { name: "Hawks", players: [], tryoutGradeEntries },
      TODAY,
      COACH,
    );
    expect(data.tryoutGradeEntries).toEqual(tryoutGradeEntries);
  });

  it("does not add tryout keys a backup never had", () => {
    const { data } = sanitizeBackup(
      { name: "Hawks", players: [] },
      TODAY,
      COACH,
    );
    expect("tryoutGradeEntries" in data).toBe(false);
    expect("tryoutSessions" in data).toBe(false);
  });
});

it("keeps the team's own last-backup time, not the file's", () => {
  const { data } = sanitizeBackup(
    { players: [], lastBackupAt: 1 },
    "2026-06-30",
    "u1",
  );
  expect(data).not.toHaveProperty("lastBackupAt");
});
