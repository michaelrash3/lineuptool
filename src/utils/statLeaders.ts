// Who leads the team in a stat — the one rule behind the season awards, the
// season report's Top Performers and the roster's Team Leaders panel.
//
// Every player starts with a line of zeros (blankStats), so "the first
// defined value wins" crowned a brand-new roster's first kid Top Hitter at
// .000 and RBI Leader with none. A leader has to have DONE the thing:
//
//   • a counting stat (HR, RBI, SB) needs a positive total;
//   • a hitting rate (AVG, OPS, QAB%) needs a qualifying number of plate
//     appearances — one per team game played, and never fewer than 5 — so one
//     hit in one trip isn't a 1.000 batting title;
//   • a fielding rate needs at least 5 chances;
//   • a pitching rate needs innings on the mound.
//
// Ties are returned, not broken silently: every player on the best value
// comes back (largest sample first, then by name) so the screen can show
// co-leaders instead of whoever happened to be listed first.
import { countsTowardStats } from "./gameStatus";
import { inningsToOuts, readStat } from "./stats";

export type LeaderQualifier = "count" | "pa" | "chances" | "ip";

export interface LeaderSpec {
  // The stat's value on one player's season line (undefined = not recorded).
  get: (stats: unknown) => number | undefined;
  // Higher is better (AVG, RBI) or lower is (ERA, WHIP).
  hi: boolean;
  qualifier: LeaderQualifier;
}

export const MIN_PLATE_APPEARANCES = 5;
export const MIN_FIELDING_CHANCES = 5;

// Team games that count toward the season (final, not a scrimmage) — the
// yardstick a hitting rate's sample is measured against.
export const teamGamesPlayed = (
  games:
    | ReadonlyArray<Parameters<typeof countsTowardStats>[0]>
    | null
    | undefined,
): number => (games || []).filter((g) => countsTowardStats(g)).length;

// Trips to the plate. GameChanger's "PA" when the line has it; lines imported
// before PA was read only carry at-bats, so walks and hit-by-pitch are added
// back to those.
export const plateAppearancesOf = (stats: unknown): number => {
  const pa = readStat(stats, "pa");
  if (pa !== undefined && pa > 0) return pa;
  return (
    (readStat(stats, "ab") || 0) +
    (readStat(stats, "bb") || 0) +
    (readStat(stats, "hbp") || 0)
  );
};

// Fielding chances: the recorded total, else putouts + assists + errors.
export const fieldingChancesOf = (stats: unknown): number => {
  const tc = readStat(stats, "fTc", "tc");
  if (tc !== undefined && tc > 0) return tc;
  return (
    (readStat(stats, "fPutouts", "po") || 0) +
    (readStat(stats, "fAssists", "a") || 0) +
    (readStat(stats, "fErrors") || 0)
  );
};

const sampleOf = (stats: unknown, qualifier: LeaderQualifier): number => {
  switch (qualifier) {
    case "pa":
      return plateAppearancesOf(stats);
    case "chances":
      return fieldingChancesOf(stats);
    case "ip":
      return inningsToOuts(readStat(stats, "pIp", "ip"));
    case "count":
      return 0;
  }
};

export interface StatLeader<P> {
  // Everyone tied on the best value; players[0] is the tie-break pick.
  players: P[];
  value: number;
}

// Two rates computed from different counts can differ in the last float bit
// and still be the same number to a coach (and to every display format).
const SAME = 1e-9;

export const statLeader = <
  P extends { id: string; name?: string | null; stats?: unknown },
>(
  players: ReadonlyArray<P> | null | undefined,
  spec: LeaderSpec,
  gamesPlayed = 0,
): StatLeader<P> | null => {
  const minPa = Math.max(MIN_PLATE_APPEARANCES, gamesPlayed);
  const qualified: Array<{ p: P; v: number; sample: number }> = [];
  for (const p of players || []) {
    const v = spec.get(p.stats);
    if (v === undefined || !Number.isFinite(v)) continue;
    const sample = sampleOf(p.stats, spec.qualifier);
    const ok =
      spec.qualifier === "count"
        ? v > 0
        : spec.qualifier === "pa"
          ? sample >= minPa
          : spec.qualifier === "chances"
            ? sample >= MIN_FIELDING_CHANCES
            : sample > 0;
    if (ok) qualified.push({ p, v, sample });
  }
  if (qualified.length === 0) return null;
  const best = qualified.reduce(
    (b, q) => (spec.hi ? Math.max(b, q.v) : Math.min(b, q.v)),
    qualified[0].v,
  );
  const tied = qualified
    .filter((q) => Math.abs(q.v - best) < SAME)
    .sort(
      (a, b) =>
        b.sample - a.sample ||
        String(a.p.name || "").localeCompare(String(b.p.name || "")),
    );
  return { players: tied.map((q) => q.p), value: best };
};

// "Ava Rivera", "Ava Rivera & Mia Stone", "Ava Rivera, Mia Stone & Zoe Kim".
export const leaderNames = (
  players: ReadonlyArray<{ name?: string | null }>,
): string => {
  const names = players.map((p) => String(p.name || "—"));
  if (names.length <= 2) return names.join(" & ");
  return `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
};
