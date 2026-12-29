// When to remind the coach to download a backup.
//
// There is no server-side backup: the file the coach downloads is the only
// copy of the team outside the database, and one coach is the only person who
// can make it. team.lastBackupAt records the last download (on the team, not
// the device, so a backup made on the laptop quiets the phone too).
import type { EvaluationEvent, Game, Practice, Team } from "../types";
import { dateToIsoLocal, isoToLocalDate, MS_PER_DAY } from "./dates";
import { rosterOnly } from "./subPlayers";

// With something new to lose — a game or practice held, or an evaluation
// saved, since the last backup.
export const BACKUP_DUE_DAYS = 14;
// With nothing like that (the off-season): roster, fee and letter edits still
// add up, but slowly enough that a fortnightly nudge would be noise.
export const BACKUP_DUE_DAYS_QUIET = 60;

export interface BackupStatus {
  due: boolean;
  // Local date of the last backup, null when there is none on record.
  lastDate: string | null;
  // Whole days since then; null with no backup.
  daysAgo: number | null;
  // Games held since then (all of them, with no backup).
  gamesSince: number;
}

const isCalledOff = (status: unknown) =>
  status === "postponed" || status === "cancelled" || status === "canceled";

export const backupStatus = (
  team: Partial<Team> | null | undefined,
  todayIso: string,
): BackupStatus => {
  const games: Game[] = team?.games || [];
  const practices: Practice[] = team?.practices || [];
  const evals: EvaluationEvent[] = team?.evaluationEvents || [];
  const at = Number(team?.lastBackupAt);
  const hasBackup = Number.isFinite(at) && at > 0;
  const lastDate = hasBackup ? dateToIsoLocal(new Date(at)) : null;
  // The day of the backup counts as after it: a morning backup doesn't hold
  // that evening's game.
  const since = (date: unknown) => {
    const d = String(date || "").slice(0, 10);
    return d !== "" && d <= todayIso && (!lastDate || d >= lastDate);
  };
  const held = (e: { date?: string; status?: unknown }) =>
    !isCalledOff(e.status) && since(e.date);

  const gamesSince = games.filter(held).length;
  const daysAgo = lastDate
    ? Math.max(
        0,
        Math.round(
          (isoToLocalDate(todayIso).getTime() -
            isoToLocalDate(lastDate).getTime()) /
            MS_PER_DAY,
        ),
      )
    : null;

  // A new team has nothing to lose yet (and has the setup card to work on).
  const worthKeeping =
    rosterOnly(team?.players || []).length > 0 && games.length > 0;
  // Not on game day: Home is for getting to the lineup.
  const gameToday = games.some(
    (g) => g.date === todayIso && !isCalledOff(g.status),
  );
  const active =
    gamesSince > 0 ||
    practices.some(held) ||
    evals.some((e) => Number(e.createdAt) > at);
  const limit = active ? BACKUP_DUE_DAYS : BACKUP_DUE_DAYS_QUIET;

  return {
    due: worthKeeping && !gameToday && (daysAgo === null || daysAgo >= limit),
    lastDate,
    daysAgo,
    gamesSince,
  };
};
