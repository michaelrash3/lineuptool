import React from "react";

export const StorageUsagePanel = ({ team }: any) => {
  const FIRESTORE_LIMIT = 1048576; // 1 MB in bytes
  let docSize = 0;
  try {
    docSize = new TextEncoder().encode(JSON.stringify(team || {})).length;
  } catch {
    docSize = 0;
  }
  const pct = Math.min(100, (docSize / FIRESTORE_LIMIT) * 100);
  const sizeKb = Math.round(docSize / 1024);
  const limitKb = Math.round(FIRESTORE_LIMIT / 1024);
  const color = pct >= 90 ? "bg-loss" : pct >= 70 ? "bg-warnfg" : "bg-win";
  const label =
    pct >= 90
      ? "Critical — saves may fail soon"
      : pct >= 70
        ? "Watch — getting close to the limit"
        : "Healthy";

  return (
    <div className="pt-6 border-t border-line/50">
      <div className="flex items-center justify-between mb-2">
        <h4 className="font-bold text-ink text-sm">Storage Usage</h4>
        <span className="text-xs font-black tabular-nums text-ink">
          {sizeKb} KB / {limitKb} KB
        </span>
      </div>
      <div className="w-full h-2 bg-line rounded-full overflow-hidden">
        <div
          className={`h-full ${color} transition-all`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="text-xs text-ink-3 mt-1.5 font-medium">
        {label} ({pct.toFixed(0)}%). Saves are limited to 1 MB per team. Data
        resets at season rollover.
      </p>
    </div>
  );
};

// Deleting the active team. Only the OWNER (the coach who created the team)
// can delete it — the rules refuse anyone else, and so does the delete
// command — so nobody else is shown the panel. A team whose owner isn't known
// (not loaded yet, or a legacy doc with none) reads as "not the owner", the
// same way the delete command treats it.
export const TeamManagementPanel = ({
  teams,
  isOwner,
  deleteTeamCmd,
}: {
  teams: ReadonlyArray<unknown>;
  isOwner: boolean;
  deleteTeamCmd: () => void;
}) =>
  isOwner ? (
    <div className="pt-6 border-t border-line/50 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
      <div>
        <h4 className="font-bold text-ink text-sm">Team Management</h4>
        <p className="text-xs text-ink-3 mt-1 font-medium">
          Permanently delete this team.
        </p>
      </div>
      <button
        type="button"
        onClick={deleteTeamCmd}
        disabled={teams.length <= 1}
        className="tap-h px-6 py-3 bg-loss-bg text-loss hover:bg-loss-bg disabled:opacity-50 disabled:cursor-not-allowed text-xs font-black uppercase tracking-widest rounded-xl transition-colors shadow-sm whitespace-nowrap"
      >
        Delete Team
      </button>
    </div>
  ) : null;
