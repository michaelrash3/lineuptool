import { describe, expect, it } from "vitest";
import { backupStatus } from "./backupReminder";

const TODAY = "2026-06-30";
const at = (iso: string, hour = 9) =>
  new Date(`${iso}T${String(hour).padStart(2, "0")}:00:00`).getTime();
const game = (date: string, over: object = {}) => ({ id: date, date, ...over });
const team = (over: object = {}) =>
  ({
    players: [{ id: "p1", name: "Ada" }],
    games: [game("2026-04-01")],
    ...over,
  }) as any;
const due = (over: object) => backupStatus(team(over), TODAY).due;

describe("backupStatus", () => {
  it("asks when there is no backup on record", () => {
    expect(backupStatus(team(), TODAY)).toEqual({
      due: true,
      lastDate: null,
      daysAgo: null,
      gamesSince: 1,
    });
  });

  it("leaves a team with nothing to lose alone", () => {
    expect(due({ players: [] })).toBe(false);
    expect(due({ games: [] })).toBe(false);
    // A guest player for one tournament is not a roster.
    expect(due({ players: [{ id: "s", isSub: true }] })).toBe(false);
    expect(backupStatus(undefined, TODAY).due).toBe(false);
  });

  it("asks two weeks after a backup once something has happened since", () => {
    const games = [game("2026-06-20")];
    expect(due({ games, lastBackupAt: at("2026-06-17") })).toBe(false);
    expect(due({ games, lastBackupAt: at("2026-06-16") })).toBe(true);
    expect(
      backupStatus(team({ games, lastBackupAt: at("2026-06-16") }), TODAY),
    ).toEqual({
      due: true,
      lastDate: "2026-06-16",
      daysAgo: 14,
      gamesSince: 1,
    });
  });

  it("counts a practice or an evaluation as something", () => {
    const lastBackupAt = at("2026-06-10");
    expect(due({ lastBackupAt })).toBe(false);
    expect(
      due({ lastBackupAt, practices: [{ id: "x", date: "2026-06-12" }] }),
    ).toBe(true);
    expect(
      due({
        lastBackupAt,
        evaluationEvents: [{ id: "e", createdAt: at("2026-06-12") }],
      }),
    ).toBe(true);
    expect(
      due({
        lastBackupAt,
        evaluationEvents: [{ id: "e", createdAt: at("2026-06-01") }],
      }),
    ).toBe(false);
  });

  it("does not count games still to come or called off", () => {
    const games = [
      game("2026-07-10"),
      game("2026-06-20", { status: "postponed" }),
    ];
    const s = backupStatus(
      team({ games, lastBackupAt: at("2026-06-10") }),
      TODAY,
    );
    expect(s).toMatchObject({ due: false, gamesSince: 0 });
  });

  it("counts a game played later on the day of the backup", () => {
    expect(
      backupStatus(
        team({ games: [game("2026-06-10")], lastBackupAt: at("2026-06-10") }),
        TODAY,
      ),
    ).toMatchObject({ due: true, gamesSince: 1 });
  });

  it("still asks after two quiet months", () => {
    expect(due({ lastBackupAt: at("2026-05-02") })).toBe(false);
    expect(due({ lastBackupAt: at("2026-05-01") })).toBe(true);
  });

  it("keeps quiet on game day, unless the game is off", () => {
    expect(due({ games: [game(TODAY)] })).toBe(false);
    expect(due({ games: [game(TODAY, { status: "postponed" })] })).toBe(true);
  });

  it("treats a nonsense date as no backup, and a future one as fresh", () => {
    expect(due({ lastBackupAt: "soon" })).toBe(true);
    expect(
      backupStatus(team({ lastBackupAt: at("2026-07-05") }), TODAY),
    ).toMatchObject({ due: false, daysAgo: 0 });
  });
});
