import React, { useState } from "react";
import { Icons } from "../../icons";
import { useTeam } from "../../contexts";
import { backupStatus } from "../../utils/backupReminder";
import { dateToIsoLocal, isoToLocalDate } from "../../utils/dates";

// "Not now" quiets the reminder for a week on this device.
const SNOOZE_DAYS = 7;
const snoozeKey = (teamId: string) => `bench.backupReminder.until.${teamId}`;
const readSnoozedUntil = (teamId: string): string => {
  try {
    return window.localStorage.getItem(snoozeKey(teamId)) || "";
  } catch {
    return "";
  }
};

export const BackupReminderCard = ({ todayStr }: { todayStr: string }) => {
  const {
    team,
    activeTeamId,
    exportBackup,
    gamesReady,
    playersReady,
    signupsReady,
  } = useTeam();
  const [snoozedUntil, setSnoozedUntil] = useState(() =>
    activeTeamId ? readSnoozedUntil(activeTeamId) : "",
  );
  // Until every list has arrived the file would be missing part of the team.
  if (!activeTeamId || !gamesReady || !playersReady || !signupsReady)
    return null;
  if (snoozedUntil > todayStr) return null;
  const { due, daysAgo, gamesSince } = backupStatus(team, todayStr);
  if (!due) return null;

  const snooze = () => {
    const d = isoToLocalDate(todayStr);
    d.setDate(d.getDate() + SNOOZE_DAYS);
    const until = dateToIsoLocal(d);
    try {
      window.localStorage.setItem(snoozeKey(activeTeamId), until);
    } catch {
      /* private window: quiet until the page reloads */
    }
    setSnoozedUntil(until);
  };

  return (
    <section
      aria-label="Backup reminder"
      className="cc-card p-5 flex flex-col sm:flex-row sm:items-center gap-4"
    >
      <div className="flex-1 min-w-0">
        <h2 className="t-card-title">Back up your team</h2>
        <p className="t-body text-xs text-ink-3 mt-0.5">
          {daysAgo === null
            ? "There's no backup of this team on record, so the app holds the only copy."
            : `Your last backup was ${daysAgo} days ago${
                gamesSince > 0
                  ? `, ${gamesSince} game${gamesSince === 1 ? "" : "s"} back`
                  : ""
              }.`}
        </p>
      </div>
      <div className="flex gap-2 shrink-0">
        <button
          type="button"
          onClick={exportBackup}
          className="tap-h flex-1 sm:flex-none px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2"
          style={{
            backgroundColor: "var(--team-primary)",
            color: "var(--team-on-primary)",
          }}
        >
          <Icons.Download className="w-4 h-4" /> Download backup
        </button>
        <button
          type="button"
          onClick={snooze}
          className="tap-h px-4 py-2.5 rounded-xl border border-line-strong text-xs font-black uppercase tracking-wider text-ink hover:bg-surface-2"
        >
          Not now
        </button>
      </div>
    </section>
  );
};
