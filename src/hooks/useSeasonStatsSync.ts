import { useCallback } from "react";
import { useTeam } from "../contexts";
import { rederiveSeasonStats } from "../utils/stats";
import type { Game, Player } from "../types";
import type { TeamArrayUpdate } from "../utils/teamArrayUpdates";

// Season stats are DERIVED from the per-game stat lines of the games that
// count (final, not a scrimmage). Flipping a game in or out of that set — the
// scrimmage toggle, clearing or entering a score — doesn't touch the lines, so
// the roster's totals have to be re-derived alongside it or the Stats tab
// keeps numbers from a game that no longer counts.
//
// The players map is pure over the schedule as it stands at the call (before
// → after), so it is safe to re-run against the latest roster, and it is
// skipped entirely when no player's totals move (the common case: no box
// score imported on that game).
export const seasonStatsOpForGamePatch = (
  players: Player[] | null | undefined,
  games: Game[] | null | undefined,
  gameId: string,
  patch: Partial<Game>,
): TeamArrayUpdate | null => {
  const before: Game[] = games || [];
  if (!before.find((g) => g.id === gameId)?.playerStats) return null;
  const roster: Player[] = players || [];
  const after = before.map((g) => (g.id === gameId ? { ...g, ...patch } : g));
  if (rederiveSeasonStats(roster, after, before) === roster) return null;
  return {
    op: "mapEntries",
    key: "players",
    map: (items: Player[]) => rederiveSeasonStats(items, after, before),
  };
};

export const useSeasonStatsSync = () => {
  const { team, updateGame, updateTeamArrays } = useTeam();
  const { games, players } = team;

  // After a write that already changed the game (finalizeGame): bring the
  // roster's totals in line with it.
  const resyncSeasonStats = useCallback(
    (gameId: string, patch: Partial<Game>) => {
      const op = seasonStatsOpForGamePatch(players, games, gameId, patch);
      if (op) updateTeamArrays(op);
    },
    [players, games, updateTeamArrays],
  );

  // The game edit and the roster's re-derived totals in ONE write, so a
  // refresh in between can't show a scrimmage still counted in the stats.
  const updateGameAndSeasonStats = useCallback(
    (gameId: string, patch: Partial<Game>) => {
      const statsOp = seasonStatsOpForGamePatch(players, games, gameId, patch);
      if (!statsOp) {
        updateGame(gameId, patch);
        return;
      }
      updateTeamArrays([
        {
          op: "mapEntries",
          key: "games",
          map: (items: Game[]) =>
            items.map((g) => (g.id === gameId ? { ...g, ...patch } : g)),
        },
        statsOp,
      ]);
    },
    [players, games, updateGame, updateTeamArrays],
  );

  return { resyncSeasonStats, updateGameAndSeasonStats };
};
