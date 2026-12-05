import React, { memo, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { GettingStartedCard } from "./home/GettingStartedCard";
import { attIsPresent, attIsAbsent } from "../utils/attendance";
import type { Player, Game, Practice } from "../types";
import { Icons } from "../icons";
import {
  formatGameDateDisplay,
  formatCurrency,
  evalPromptStatus,
  buildSeasonBenchImbalance,
  buildSeasonSummary,
  teamStatAverages,
  isGameFinalized,
  countsTowardStats,
  isRosterPlayer,
  recordWinningPercentage,
  latestGameLineMovement,
  teamFeesStatus,
  isPlayerHealthOut,
  isPlayerScheduledOut,
} from "../utils/helpers";
import {
  assessTournamentPlan,
  orderedTournamentGames,
  pitchLimitsApply,
  planForGame,
} from "../utils/tournamentPitching";
import { isoInstantToLocalTime } from "../utils/icsParse";
import { leagueRuleSetLabel } from "../constants/ui";
import { featureEnabled } from "../constants/features";
import { useTeam, useUI } from "../contexts";
import { useToday } from "../hooks/useToday";
import { LeaderboardCard, EmptyState, MetaRow } from "../components/shared";
import { WeatherWidget } from "../components/WeatherWidget";
import { ReminderActions } from "../components/ReminderActions";
import {
  buildGameReminderDraft,
  collectParentEmails,
} from "../utils/reminderDraft";
import { StaggerList, StaggerItem, AnimatedNumber } from "../components/motion";
import { pitchBudgetFor, resolvePitchRuleSet } from "../lineupEngine";

/* ============================================================================
   Dashboard overhaul — info-rich, intuitive command center.
   Sections:
     1. UpcomingGameCard — same selection logic, day-state-aware CTAs
     2. Team Header Card — team meta + record + roster/games tiles
     3. Insight Tiles Row — pitcher availability / recent movement / eval
        momentum / team trend (only rendered when data is present)
     4. Leaderboards — compressed 3-up by default, expandable to full set
     5. Empty states — when no players or no games are on the team yet
   ============================================================================ */

const HITTING_STATS = [
  { title: "Batting Avg", statKey: "avg", formatStr: true, asc: false },
  { title: "On Base Pct", statKey: "obp", formatStr: true, asc: false },
  { title: "OPS", statKey: "ops", formatStr: true, asc: false },
  { title: "Hits", statKey: "h", formatStr: false, asc: false },
  { title: "Doubles", statKey: "doubles", formatStr: false, asc: false },
  { title: "Triples", statKey: "triples", formatStr: false, asc: false },
  { title: "Home Runs", statKey: "hr", formatStr: false, asc: false },
  { title: "RBI", statKey: "rbi", formatStr: false, asc: false },
  { title: "Stolen Bases", statKey: "sb", formatStr: false, asc: false },
  { title: "Strikeouts", statKey: "k", formatStr: false, asc: true },
];

const FIELDING_STATS = [
  { title: "Fielding Pct", statKey: "fpct", formatStr: true, asc: false },
  { title: "Total Chances", statKey: "tc", formatStr: false, asc: false },
  { title: "Putouts", statKey: "po", formatStr: false, asc: false },
  { title: "Assists", statKey: "a", formatStr: false, asc: false },
];

const PITCHING_STATS = [
  { title: "ERA", statKey: "era", formatStr: true, asc: true },
  { title: "Innings Pitched", statKey: "ip", formatStr: true, asc: false },
];

/* ===========================================================================
   UpcomingGameCard — kept mostly intact; minor visual fixes:
   - Use --team-* CSS vars so it retints with team theme
   - Bigger date+opponent line, clearer day-state chip
=========================================================================== */
interface UpcomingGameCardProps {
  primaryColor?: string;
  tertiaryColor?: string;
  onPlayerClick?: (id: string) => void;
}
const UpcomingGameCard = memo(
  ({ primaryColor, tertiaryColor }: UpcomingGameCardProps) => {
    const { team, currentRole } = useTeam();
    // Assistants can't author a lineup, so swap the dual-state CTA for a
    // single read-only "Gameplan" view-button that only appears once the
    // head has set the lineup. When no lineup exists yet, hide the CTA
    // entirely — pointing them at a Schedule screen they can't act on
    // would be misleading.
    const isAssistant = currentRole === "assistant";
    const {
      setActiveTab,
      setSelectedGameId,
      setOpponentName,
      setLineup,
      setBattingLineup,
      setCurrentGameAttendance,
      setScoringGameId,
      setInGameId,
      setInGameSelection,
      setIsAddingGame,
    } = useUI();

    const { games, leagueRuleSet, pitchingFormat } = team;

    // Live, not frozen at mount: the app is left open overnight (see useToday).
    const todayStr = useToday();

    // Deep-link to a specific game's editor in the Schedule tab (mirrors the
    // hero card's CTA, reused by the compact "no game this week" state).
    const goToGame = (g: Game) => {
      setSelectedGameId(g.id);
      setOpponentName(g.opponent);
      setLineup(g.lineup || null);
      setBattingLineup(g.battingLineup || null);
      setCurrentGameAttendance(g.attendance || {});
      setActiveTab("schedule");
    };

    // Compact fallback card — keeps the "Next Game" slot anchored (never blank)
    // when there's no game inside the prep window. Same chrome as the hero card.
    interface CompactProps {
      title: string;
      subtitle: string;
      cta: React.ReactNode;
    }
    const renderCompact = ({ title, subtitle, cta }: CompactProps) => (
      <div className="relative pb-7 border-b border-line">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-4 min-w-0">
            <div
              className="p-3 rounded-xl shrink-0"
              style={{ backgroundColor: `${primaryColor}15` }}
            >
              <Icons.Calendar
                className="w-6 h-6"
                style={{ color: primaryColor }}
              />
            </div>
            <div className="min-w-0">
              <div className="text-[9px] font-extrabold uppercase tracking-widest text-ink-3 mb-0.5">
                Next Game
              </div>
              <h3 className="font-extrabold text-lg sm:text-xl text-ink tracking-tight leading-tight">
                {title}
              </h3>
              <p className="text-[11px] font-bold text-ink-3 uppercase tracking-widest mt-1">
                {subtitle}
              </p>
            </div>
          </div>
          {cta}
        </div>
      </div>
    );

    const addGameBtn = !isAssistant ? (
      <button
        onClick={() => {
          setActiveTab("schedule");
          setIsAddingGame(true);
        }}
        className="tap-h flex-1 sm:flex-none text-xs px-6 py-3 font-black uppercase tracking-widest flex items-center justify-center gap-2 transition-transform hover:-translate-y-0.5 rounded-xl shadow-md"
        style={{ backgroundColor: primaryColor, color: tertiaryColor }}
      >
        <Icons.Plus className="w-4 h-4" /> Add Game
      </button>
    ) : null;

    const upcoming = useMemo(() => {
      const eligible = (games || [])
        .filter((g: Game) => (g.status || "scheduled") !== "postponed")
        // Once a score is entered the game is "in the books" — drop it so the
        // card advances to the next game to prep, however far out it is.
        .filter((g: Game) => !isGameFinalized(g))
        .filter((g: Game) => g.date && g.date >= todayStr)
        .sort((a: Game, b: Game) => (a.date ?? "").localeCompare(b.date ?? ""));
      if (eligible.length === 0) return null;
      const next = eligible[0];
      const dayDiff = Math.round(
        (new Date(next.date!).getTime() - new Date(todayStr).getTime()) /
          86400000,
      );
      const sameDayCount = eligible.filter(
        (g: Game) => g.date === next.date,
      ).length;
      return { game: next, dayDiff, sameDayCount };
    }, [games, todayStr]);

    // No upcoming game (every scheduled game has a score, or none are ahead).
    // Keep the Dashboard anchored with a compact prompt instead of vanishing.
    if (!upcoming) {
      return renderCompact({
        title: "No upcoming games",
        subtitle: "Every scheduled game is in the books.",
        cta: addGameBtn,
      });
    }

    const { game, dayDiff, sameDayCount } = upcoming;

    // Outside the one-week prep window the "Next Game" hero would be premature,
    // so show a compact line with the matchup + date instead (never blank).
    if (dayDiff > 7) {
      return renderCompact({
        title: "No game this week",
        subtitle: `Next: vs ${game.opponent} · ${formatGameDateDisplay(
          game.date,
        )} · in ${dayDiff} days`,
        // Mirror the Schedule list's `(canEdit || game.lineup)` guard: an
        // assistant can only open a game once the head has set a lineup.
        // Without this, the View CTA would deep-link them into the game
        // editor's ungated setup controls before any lineup exists.
        cta:
          !isAssistant || game.lineup ? (
            <button
              onClick={() => goToGame(game)}
              className="tap-h flex-1 sm:flex-none text-xs px-6 py-3 font-black uppercase tracking-widest flex items-center justify-center gap-2 transition-transform hover:-translate-y-0.5 rounded-xl shadow-md"
              style={{ backgroundColor: primaryColor, color: tertiaryColor }}
            >
              <Icons.Clipboard className="w-4 h-4" /> View
            </button>
          ) : null,
      });
    }

    const isFinal = isGameFinalized(game);

    // At-a-glance attendance state for the next game, so the coach doesn't build
    // a lineup before confirming who's coming. `attendance` maps playerId→bool;
    // an empty map means nobody's been marked yet (everyone defaults present).
    //
    // Only active-roster players count. Inactive/released kids (present ===
    // false) get auto-marked absent in game.attendance during lineup prep, and
    // stale entries can linger for players who've since left the roster —
    // neither is "out for this game" in the coach's sense. Counting them
    // inflated the badge (e.g. showing "4 Out" when one kid was actually
    // marked absent), so filter the map down to the current active roster.
    const activeIds = new Set(
      (team.players || [])
        .filter((p: Player) => p.present !== false)
        .map((p: Player) => p.id),
    );
    const attMap = game.attendance || {};
    const attEntries = Object.entries(attMap).filter(([id]) =>
      activeIds.has(id),
    );
    const attMarked = attEntries.length;
    const attOut = attEntries.filter(([, v]) => v === false).length;

    let whenLabel;
    if (dayDiff === 0) whenLabel = "Today";
    else if (dayDiff === 1) whenLabel = "Tomorrow";
    else if (dayDiff <= 6) {
      const [y, m, d] = game.date.split("-");
      const dateObj = new Date(Number(y), Number(m) - 1, Number(d));
      whenLabel = dateObj.toLocaleDateString(undefined, { weekday: "long" });
    } else {
      // More than a week out — a weekday name alone is ambiguous, so show the
      // distance. The full date still appears on the line below.
      whenLabel = `In ${dayDiff} days`;
    }
    const fullDate = formatGameDateDisplay(game.date);
    // Parent-facing game reminder the coach sends from their own mail client.
    const parentEmails = isFinal ? [] : collectParentEmails(team);
    const gameReminderDraft = buildGameReminderDraft({
      teamName: team.name,
      opponent: game.opponent,
      dateLabel: fullDate,
      timeLabel: isoInstantToLocalTime(game.startUtc),
      location: game.location,
      isHome: game.isHome,
    });
    // Scoreboard-style date block (MON / DD).
    const [gy, gm, gd] = (game.date || "").split("-");
    const dateBlockObj = gy
      ? new Date(Number(gy), Number(gm) - 1, Number(gd))
      : null;
    const monthAbbr = dateBlockObj
      ? dateBlockObj
          .toLocaleDateString(undefined, { month: "short" })
          .toUpperCase()
      : "";
    const dayNum = gd ? String(Number(gd)) : "";

    const openInSchedule = () => goToGame(game);
    const openScoreEditor = () => {
      setScoringGameId(game.id);
      setActiveTab("schedule");
    };
    // Drop straight into live In-Game mode from the dashboard — the one-tap
    // gameday action once a lineup exists.
    // Re-opening resumes where the coach left off (UIProvider restores the
    // saved inning for a game it hasn't been opened on yet).
    const startGame = () => {
      setInGameSelection(null);
      setInGameId(game.id);
    };
    const resumeInning =
      typeof game.liveInning === "number" && game.liveInning > 0
        ? game.liveInning + 1
        : null;
    // On gameday the dashboard flips into "Start Game" mode: the live in-game
    // launch becomes the headline CTA and lineup/score edits drop to secondary
    // outline chips. Until a lineup exists you can't start, so "Plan Lineup"
    // takes the headline slot instead.
    const isGameDay = dayDiff === 0 && !isFinal;
    const result = isFinal
      ? game.teamScore > game.opponentScore
        ? "win"
        : game.teamScore < game.opponentScore
          ? "loss"
          : "tie"
      : null;

    return (
      <div className="relative pb-7 border-b border-line">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-5">
          <div className="flex items-center gap-4 sm:gap-5 min-w-0">
            {/* Scoreboard-style date block */}
            <div
              className="shrink-0 w-16 text-center rounded-xl border overflow-hidden shadow-sm"
              style={{ borderColor: `${primaryColor}55` }}
            >
              <div
                className="text-[9px] font-black uppercase tracking-widest py-1"
                style={{ backgroundColor: primaryColor, color: tertiaryColor }}
              >
                {monthAbbr}
              </div>
              <div className="text-3xl font-black tabular-nums text-ink py-1.5">
                {dayNum}
              </div>
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 mb-1 flex-wrap">
                <span className="text-[9px] font-extrabold uppercase tracking-widest text-ink-3">
                  Next Game
                </span>
                <span
                  className="text-[10px] font-extrabold uppercase tracking-widest px-2 py-0.5 rounded-md"
                  style={{
                    backgroundColor: primaryColor,
                    color: tertiaryColor,
                  }}
                >
                  {whenLabel}
                </span>
                {isFinal && (
                  <span
                    className={`text-[10px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md border tabular-nums ${
                      result === "win"
                        ? "bg-win-bg text-win border-line"
                        : result === "loss"
                          ? "bg-loss-bg text-loss border-line"
                          : "bg-warn-bg text-warnfg border-line"
                    }`}
                  >
                    {result === "win" ? "W" : result === "loss" ? "L" : "T"}{" "}
                    {game.teamScore}-{game.opponentScore}
                  </span>
                )}
                {!isFinal && game.lineup && (
                  <span className="bg-win-bg text-win text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md border border-line">
                    Lineup Ready
                  </span>
                )}
                {!isFinal && !game.lineup && (
                  <span className="bg-warn-bg text-warnfg text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md border border-line">
                    Lineup Needed
                  </span>
                )}
                {/* Attendance state. Shows who's out at a glance; nudges the
                  coach to set attendance during prep (only when none marked
                  and there's no lineup yet, to avoid nagging coaches who
                  don't track it). */}
                {!isFinal && attOut > 0 && (
                  <span className="bg-warn-bg text-warnfg text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md border border-line tabular-nums">
                    {attOut} Out
                  </span>
                )}
                {!isFinal && attMarked > 0 && attOut === 0 && (
                  <span className="bg-win-bg text-win text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md border border-line">
                    All In
                  </span>
                )}
                {!isFinal && attMarked === 0 && !game.lineup && (
                  <span className="bg-surface-2 text-ink-3 text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md border border-line">
                    Set Attendance
                  </span>
                )}
              </div>
              <h3 className="font-extrabold text-xl sm:text-2xl text-ink tracking-tight leading-tight">
                {game.isHome === false ? "@ " : "VS. "}
                {game.opponent}
              </h3>
              <MetaRow className="text-[11px] font-bold text-ink-3 uppercase tracking-widest mt-1">
                <>
                  <Icons.Clock className="w-3.5 h-3.5 shrink-0" />
                  <span>{fullDate}</span>
                  {isoInstantToLocalTime(game.startUtc) && (
                    <>
                      <span>·</span>
                      <span>{isoInstantToLocalTime(game.startUtc)}</span>
                    </>
                  )}
                </>
                <span>
                  {leagueRuleSetLabel(game.leagueRuleSet || leagueRuleSet)}{" "}
                  {game.pitchingFormat || pitchingFormat}
                </span>
                {game.location && (
                  <span className="normal-case tracking-normal">
                    {String(game.location).split("\n")[0]}
                  </span>
                )}
                {sameDayCount > 1 && (
                  <span className="text-team-primary">
                    +{sameDayCount - 1} more{" "}
                    {whenLabel.toLowerCase() === "today" ? "today" : "this day"}
                  </span>
                )}
              </MetaRow>
              {!isFinal && (
                <WeatherWidget
                  location={game.location}
                  homeLocation={team.homeLocation}
                  date={game.date}
                  className="mt-2"
                />
              )}
              {parentEmails.length > 0 && (
                <div className="mt-2 flex items-center gap-2 flex-wrap">
                  <span className="t-eyebrow text-ink-3">Remind families</span>
                  <ReminderActions
                    draft={gameReminderDraft}
                    recipients={parentEmails}
                    bcc
                  />
                </div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-3 w-full sm:w-auto flex-wrap">
            {isAssistant ? (
              // Assistants can't author or run a game — only peek at the plan.
              game.lineup && (
                <button
                  onClick={openInSchedule}
                  className="tap-h flex-1 sm:flex-none text-xs px-6 py-3 font-black uppercase tracking-widest flex items-center justify-center gap-2 transition-transform hover:-translate-y-0.5 rounded-xl shadow-md"
                  style={{
                    backgroundColor: primaryColor,
                    color: tertiaryColor,
                  }}
                >
                  <Icons.Clipboard className="w-4 h-4" /> Gameplan
                </button>
              )
            ) : isGameDay ? (
              <>
                {game.lineup ? (
                  // Headline gameday CTA — straight into live In-Game mode.
                  <button
                    onClick={startGame}
                    className="flex-1 sm:flex-none text-sm px-7 py-3.5 font-black uppercase tracking-widest flex items-center justify-center gap-2 transition-transform hover:-translate-y-0.5 rounded-xl shadow-lg bg-green-600 text-white hover:bg-green-700"
                  >
                    <Icons.Forward className="w-4 h-4" />{" "}
                    {resumeInning
                      ? `Resume · Inning ${resumeInning}`
                      : "Start Game"}
                  </button>
                ) : (
                  // No lineup yet — you can't start, so making one is the
                  // headline action.
                  <button
                    onClick={openInSchedule}
                    className="flex-1 sm:flex-none text-sm px-7 py-3.5 font-black uppercase tracking-widest flex items-center justify-center gap-2 transition-transform hover:-translate-y-0.5 rounded-xl shadow-lg"
                    style={{
                      backgroundColor: primaryColor,
                      color: tertiaryColor,
                    }}
                  >
                    <Icons.Clipboard className="w-4 h-4" /> Plan Lineup
                  </button>
                )}
                {/* Secondary gameday actions — demoted to outline chips so the
                  headline CTA stays the obvious one-tap. */}
                {game.lineup && (
                  <button
                    onClick={openInSchedule}
                    className="tap-h flex-1 sm:flex-none text-xs px-4 py-2.5 bg-surface text-ink border border-line font-black uppercase tracking-widest flex items-center justify-center gap-2 hover:bg-surface-2 transition-colors rounded-xl shadow-sm"
                  >
                    <Icons.Edit className="w-4 h-4" /> Edit Lineup
                  </button>
                )}
                <button
                  onClick={openScoreEditor}
                  className="tap-h flex-1 sm:flex-none text-xs px-4 py-2.5 bg-surface text-ink border border-line font-black uppercase tracking-widest flex items-center justify-center gap-2 hover:bg-surface-2 transition-colors rounded-xl shadow-sm"
                >
                  <Icons.FileText className="w-4 h-4" /> Final Score
                </button>
              </>
            ) : (
              // Prep mode (game is still days out) — building the lineup is the
              // primary action.
              <button
                onClick={openInSchedule}
                className="tap-h flex-1 sm:flex-none text-xs px-6 py-3 font-black uppercase tracking-widest flex items-center justify-center gap-2 transition-transform hover:-translate-y-0.5 rounded-xl shadow-md"
                style={{ backgroundColor: primaryColor, color: tertiaryColor }}
              >
                {game.lineup ? (
                  <>
                    <Icons.Edit className="w-4 h-4" /> Edit Lineup
                  </>
                ) : (
                  <>
                    <Icons.Clipboard className="w-4 h-4" /> Plan Lineup
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  },
);

/* ===========================================================================
   InsightTile — small, presentational shell shared by every tile in the
   row. Header has an icon halo + title + optional CTA chip; body slot is
   freeform for each tile's content.
=========================================================================== */
interface InsightTileProps {
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  title: string;
  accent?: "primary" | "success" | "warn" | "danger" | "info" | "slate";
  onClick?: () => void;
  ctaLabel?: string;
  children?: React.ReactNode;
}
const InsightTile = memo(
  ({
    icon: Icon,
    title,
    accent = "slate",
    onClick,
    ctaLabel,
    children,
  }: InsightTileProps) => {
    // Semantic-lane tokens flip with [data-theme] so the halos don't glare
    // in dark mode.
    const ACCENT_STYLES = {
      primary: { halo: "var(--team-primary-15)", text: "var(--team-primary)" },
      success: { halo: "var(--win-bg)", text: "var(--win-ink)" },
      warn: { halo: "var(--warn-bg)", text: "var(--warn-ink)" },
      danger: { halo: "var(--loss-bg)", text: "var(--loss-ink)" },
      info: { halo: "var(--info-bg)", text: "var(--info-fg)" },
      slate: { halo: "var(--surface-2)", text: "var(--ink-2)" },
    };
    const styles = ACCENT_STYLES[accent] || ACCENT_STYLES.slate;
    return (
      <div className="flex flex-col h-full">
        <div className="pb-2.5 mb-3 border-b border-line flex items-center gap-3">
          <div
            className="p-2 rounded-md shrink-0"
            style={{ backgroundColor: styles.halo }}
          >
            <Icon className="w-4 h-4" style={{ color: styles.text }} />
          </div>
          <h4 className="t-eyebrow flex-1 truncate">{title}</h4>
          {onClick && ctaLabel && (
            <button
              type="button"
              onClick={onClick}
              className="tap-h t-button text-ink-3 hover:text-ink flex items-center gap-0.5 shrink-0"
            >
              {ctaLabel}
              <Icons.ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <div className="flex-1 min-h-[80px]">{children}</div>
      </div>
    );
  },
);

/* ===========================================================================
   PitcherAvailabilityTile — Kid Pitch only. Counts how many rostered
   pitchers can take the mound today under the engine's day-budget rules.
   A kid who already threw in an earlier game TODAY still counts as eligible
   while the daily max leaves him something — two games in one day share one
   cumulative pitch count. A kid who is out injured or marked away today is
   not counted, however rested: an arm that won't be there isn't available.
=========================================================================== */
interface PitcherAvailabilityTileProps {
  players: Player[];
  teamAge?: string;
  todayStr: string;
  onOpenRoster?: () => void;
}
const PitcherAvailabilityTile = memo(
  ({
    players,
    teamAge,
    todayStr,
    onOpenRoster,
  }: PitcherAvailabilityTileProps) => {
    const stats = useMemo(() => {
      let eligible = 0;
      let resting = 0;
      let maxed = 0;
      const resters = [];
      for (const p of players || []) {
        if (!p) continue;
        // Only kids the coach considers candidates: not explicitly restricted from P.
        const restricted =
          Array.isArray(p.restrictions) && p.restrictions.includes("P");
        if (restricted) continue;
        // The same gates game-day attendance applies. Checked before the
        // pitch budget: rest is moot for a kid who isn't coming.
        if (isPlayerHealthOut(p, todayStr)) {
          resters.push({ name: p.name, recent: 0, label: "injured" });
          continue;
        }
        if (isPlayerScheduledOut(p, todayStr)) {
          resters.push({ name: p.name, recent: 0, label: "away" });
          continue;
        }
        const budget = pitchBudgetFor(p.pitching, todayStr, teamAge ?? "");
        const recent = p.pitching?.recentPitches || 0;
        if (budget.eligible) {
          eligible++;
        } else if (budget.remaining <= 0) {
          // Today's pitches are spent — no arm left for another game today.
          maxed++;
          resters.push({
            name: p.name,
            recent: budget.thrownToday,
            label: "limit",
          });
        } else {
          // Budget is there; an earlier day's workload still owes rest.
          resting++;
          resters.push({ name: p.name, recent, label: "rest" });
        }
      }
      return { eligible, resting, maxed, resters };
    }, [players, teamAge, todayStr]);

    return (
      <InsightTile
        icon={Icons.Pitch}
        title="Pitcher Availability"
        accent="success"
        ctaLabel="See Roster"
        onClick={onOpenRoster}
      >
        <div className="flex items-baseline gap-3 mb-3">
          <div className="t-stat-num text-ink">{stats.eligible}</div>
          <div className="t-eyebrow">eligible today</div>
        </div>
        {stats.resters.length === 0 ? (
          <p className="text-[11px] text-ink-3 font-medium">
            Full bullpen available — nobody resting, at the limit, or out.
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {stats.resters.slice(0, 4).map((r, i) => (
              <span
                key={i}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md t-chip border ${
                  r.label === "limit"
                    ? "bg-loss-bg border-line text-loss"
                    : r.label === "rest"
                      ? "bg-warn-bg border-line text-warnfg"
                      : "bg-surface-2 border-line text-ink-3"
                }`}
                title={
                  r.label === "injured"
                    ? "Out injured"
                    : r.label === "away"
                      ? "Marked away today"
                      : `${r.recent} recent pitches`
                }
              >
                {r.name}
                {(r.label === "injured" || r.label === "away") &&
                  ` · ${r.label}`}
              </span>
            ))}
            {stats.resters.length > 4 && (
              <span className="t-chip px-2 py-1 rounded-md bg-surface-2 border border-line text-ink-2">
                +{stats.resters.length - 4}
              </span>
            )}
          </div>
        )}
      </InsightTile>
    );
  },
);

/* ===========================================================================
   RecentMovementTile — OPS movement since the previous stat update. Two
   sources, per player: the statsHistory snapshot a CSV import writes, or
   (when no snapshot exists — coaches who import stats per game) a
   before/after derivation of their game lines via latestGameLineMovement.
   With per-game imports everyone's season line moves every game, so the
   tile keeps only the headline: the 2 biggest risers and 2 biggest fallers.
=========================================================================== */
const RECENT_MOVEMENT_PER_DIRECTION = 2;

interface RecentMovementTileProps {
  players: Player[];
  games: Game[];
  onPlayerClick?: (id: string) => void;
}
const RecentMovementTile = memo(
  ({ players, games, onPlayerClick }: RecentMovementTileProps) => {
    const movers = useMemo(() => {
      const all: Array<{ player: Player; delta: number }> = [];
      for (const p of players || []) {
        const history = Array.isArray(p?.statsHistory) ? p.statsHistory : [];
        let priorOps: number | null = null;
        let curOps = Number(p.stats?.ops) || 0;
        if (history.length > 0) {
          priorOps = Number(history[history.length - 1]?.stats?.ops) || 0;
        } else {
          const move = latestGameLineMovement(games, p.id);
          if (move) {
            priorOps = Number(move.prior.ops) || 0;
            curOps = Number(move.current.ops) || curOps;
          }
        }
        if (priorOps == null) continue;
        if (priorOps === 0 && curOps === 0) continue;
        const delta = curOps - priorOps;
        if (Math.abs(delta) < 0.005) continue;
        all.push({ player: p, delta });
      }
      // Risers first (biggest jump on top), then fallers (biggest drop last).
      all.sort((a, b) => b.delta - a.delta);
      return all;
    }, [players, games]);

    if (movers.length === 0) {
      return (
        <InsightTile icon={Icons.Refresh} title="Recent Movement" accent="info">
          <p className="text-[11px] text-ink-3 font-medium italic">
            Import stats again after your next game to track movement — it shows
            once a player has two stat updates to compare.
          </p>
        </InsightTile>
      );
    }

    const fmt = (n: number) =>
      (n >= 0 ? "+" : "") + n.toFixed(3).replace(/^([-]?)0\./, "$1.");
    // movers is sorted by delta desc, so the biggest jumps lead and the
    // biggest drops close the list.
    const shown = [
      ...movers
        .filter((m) => m.delta > 0)
        .slice(0, RECENT_MOVEMENT_PER_DIRECTION),
      ...movers
        .filter((m) => m.delta < 0)
        .slice(-RECENT_MOVEMENT_PER_DIRECTION),
    ];

    return (
      <InsightTile icon={Icons.Refresh} title="Recent Movement" accent="info">
        <div className="space-y-1.5">
          {shown.map(({ player, delta }) => (
            <button
              key={player.id}
              type="button"
              onClick={() => onPlayerClick?.(player.id)}
              className={`tap-h w-full text-left flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border border-line/80 transition-colors shadow-sm ${
                delta > 0
                  ? "bg-win-bg/40 hover:bg-win-bg"
                  : "bg-loss-bg/40 hover:bg-loss-bg"
              }`}
            >
              <span className="t-body-bold truncate text-ink">
                {player.name}
              </span>
              <span
                className={`t-stat-num-sm tabular-nums shrink-0 ${
                  delta > 0 ? "text-win" : "text-loss"
                }`}
              >
                {delta > 0 ? "↑" : "↓"} OPS {fmt(delta)}
              </span>
            </button>
          ))}
        </div>
      </InsightTile>
    );
  },
);

/* ===========================================================================
   EvalMomentumTile — auto-flags top standouts/regressions between the two
   most recent evaluation rounds. Mirrors InsightsPanel logic from
   EvaluationTab without rendering the heavy round-comparison UI.
=========================================================================== */
interface EvalMomentumTileProps {
  players: Player[];
  evaluationEvents?: Array<{
    date?: string;
    grades?: Record<string, Record<string, number | string | undefined>>;
  }>;
  onOpenEval?: () => void;
}
const EvalMomentumTile = memo(
  ({ players, evaluationEvents, onOpenEval }: EvalMomentumTileProps) => {
    const flags = useMemo(() => {
      if (!Array.isArray(evaluationEvents) || evaluationEvents.length < 2) {
        return { top: null, bottom: null };
      }
      const sorted = [...evaluationEvents].sort((a, b) =>
        String(b.date).localeCompare(String(a.date)),
      );
      const latest = sorted[0];
      const prev = sorted[1];
      const avgUniversal = (
        g: Record<string, number | string | undefined> | undefined | null,
      ) => {
        if (!g) return null;
        const keys = [
          "contact",
          "power",
          "plateDiscipline",
          "approach",
          "glove",
          "range",
          "armStrength",
          "armAccuracy",
          "speed",
          "baserunning",
          "baseballIQ",
          "coachability",
        ];
        const vals = keys
          .map((k) => Number(g[k]))
          .filter((v) => Number.isFinite(v) && v >= 1 && v <= 10);
        if (vals.length === 0) return null;
        return vals.reduce((a, b) => a + b, 0) / vals.length;
      };
      let top = null;
      let bottom = null;
      for (const p of players || []) {
        const a = avgUniversal(latest.grades?.[p.id]);
        const b = avgUniversal(prev.grades?.[p.id]);
        if (a == null || b == null) continue;
        const delta = a - b;
        if (Math.abs(delta) < 0.4) continue;
        if (delta > 0 && (!top || delta > top.delta))
          top = { player: p, delta };
        if (delta < 0 && (!bottom || delta < bottom.delta))
          bottom = { player: p, delta };
      }
      return { top, bottom };
    }, [players, evaluationEvents]);

    if (!flags.top && !flags.bottom) return null;

    const fmt = (n: number) => (n >= 0 ? "+" : "") + n.toFixed(1);

    return (
      <InsightTile
        icon={Icons.Clipboard}
        title="Eval Momentum"
        accent="warn"
        ctaLabel="See Trends"
        onClick={onOpenEval}
      >
        <div className="space-y-2">
          {flags.top && (
            <div className="flex items-center justify-between gap-2">
              <span className="t-body-bold text-ink truncate">
                {flags.top.player.name}
              </span>
              <span className="t-stat-num-sm text-win tabular-nums shrink-0">
                ↑ {fmt(flags.top.delta)}
              </span>
            </div>
          )}
          {flags.bottom && (
            <div className="flex items-center justify-between gap-2">
              <span className="t-body-bold text-ink truncate">
                {flags.bottom.player.name}
              </span>
              <span className="t-stat-num-sm text-loss tabular-nums shrink-0">
                ↓ {fmt(flags.bottom.delta)}
              </span>
            </div>
          )}
        </div>
      </InsightTile>
    );
  },
);

/* ===========================================================================
   TeamTrendTile — last-5 W/L sparkline + run differential, derived from
   finalized games in `team.games`.
=========================================================================== */
interface TeamTrendTileProps {
  games: Game[];
}
const TeamTrendTile = memo(({ games }: TeamTrendTileProps) => {
  const data = useMemo(() => {
    const finals = (games || [])
      .filter(countsTowardStats)
      .sort((a: Game, b: Game) => String(a.date).localeCompare(String(b.date)));
    const last5 = finals.slice(-5);
    // teamScore / opponentScore live in Game's [key: string]: unknown index
    const score = (g: Game, k: "teamScore" | "opponentScore") =>
      Number(g[k]) || 0;
    const results = last5.map((g: Game) => {
      if (score(g, "teamScore") > score(g, "opponentScore")) return "W";
      if (score(g, "teamScore") < score(g, "opponentScore")) return "L";
      return "T";
    });
    const diff = last5.reduce(
      (acc: number, g: Game) =>
        acc + score(g, "teamScore") - score(g, "opponentScore"),
      0,
    );
    return { results, diff, count: last5.length };
  }, [games]);

  if (data.count === 0) return null;

  return (
    <InsightTile icon={Icons.Bat} title="Last 5 Games" accent="primary">
      <div className="flex items-baseline gap-3 mb-3">
        <span className="t-stat-num text-ink">
          {data.results.filter((r) => r === "W").length}
          <span className="text-ink-3 text-2xl">-</span>
          {data.results.filter((r) => r === "L").length}
          {data.results.filter((r) => r === "T").length > 0 && (
            <>
              <span className="text-ink-3 text-2xl">-</span>
              {data.results.filter((r) => r === "T").length}
            </>
          )}
        </span>
        <span
          className={`t-eyebrow tabular-nums ${
            data.diff > 0
              ? "text-win"
              : data.diff < 0
                ? "text-loss"
                : "text-ink-3"
          }`}
        >
          {data.diff >= 0 ? "+" : ""}
          {data.diff} run diff
        </span>
      </div>
      <div className="flex items-center gap-1.5">
        {data.results.map((r, i) => (
          <span
            key={i}
            // Tinted chip + matching text, like the other result strips.
            // (These were `bg-win-bg0` & co. with white text — class names
            // that don't exist, so the letters sat on no background at all:
            // white on white in light mode.)
            className={`flex-1 h-7 rounded-md grid place-items-center t-button ${
              r === "W"
                ? "bg-win-bg text-win"
                : r === "L"
                  ? "bg-loss-bg text-loss"
                  : "bg-warn-bg text-warnfg"
            }`}
            title={`Game ${i + 1}: ${r}`}
          >
            {r}
          </span>
        ))}
      </div>
    </InsightTile>
  );
});

/* Empty-state CTAs (No Games / No Players) use the shared EmptyState. */

/* ===========================================================================
   BenchEquityTile — season-wide reminder of who's been over- or under-played.
   Uses the same buildSeasonBenchImbalance helper already powering the
   ScheduleTab per-game imbalance card, but rolled up across every finalized
   game. The engine already biases lineups for fairness via priorRatio; this
   tile just makes the running deficit visible at a glance so the coach can
   spot kids who keep falling behind and decide whether to nudge it (e.g.
   move someone to a Big Game position for a game).
=========================================================================== */
interface BenchEquityTileProps {
  players: Player[];
  games: Game[];
  onPlayerClick?: (id: string) => void;
  onOpenPlayingTime?: () => void;
}
const BenchEquityTile = memo(
  ({
    players,
    games,
    onPlayerClick,
    onOpenPlayingTime,
  }: BenchEquityTileProps) => {
    const rows = React.useMemo(() => {
      const imbalance = buildSeasonBenchImbalance(games, "", players);
      return (players || [])
        .map((p: Player) => {
          const data = imbalance.get(p.id) || {
            totalDefense: 0,
            expectedDefense: 0,
            gamesAttended: 0,
          };
          return {
            player: p,
            delta: data.totalDefense - data.expectedDefense,
            gamesAttended: data.gamesAttended,
          };
        })
        .filter((r) => r.gamesAttended > 0);
    }, [players, games]);

    const anyImbalance = rows.some((r) => Math.abs(r.delta) >= 1);
    if (rows.length === 0) {
      return (
        <InsightTile
          icon={Icons.Users}
          title="Bench Equity"
          accent="slate"
          onClick={onOpenPlayingTime}
          ctaLabel={onOpenPlayingTime ? "Playing time" : undefined}
        >
          <p className="t-body text-ink-3 italic text-xs">
            No finalized games yet. Once you finalize a game, each kid's
            season-wide bench vs play balance will surface here.
          </p>
        </InsightTile>
      );
    }
    if (!anyImbalance) {
      return (
        <InsightTile
          icon={Icons.Users}
          title="Bench Equity"
          accent="success"
          onClick={onOpenPlayingTime}
          ctaLabel={onOpenPlayingTime ? "Playing time" : undefined}
        >
          <p className="t-body text-win text-xs font-bold">
            Everyone's within 1 inning of their fair share across the season.
            Keep it up.
          </p>
        </InsightTile>
      );
    }
    // Two ends: the kid who's been benched the LEAST (positive delta = played
    // more than fair share, red), and the kid who's been benched the MOST
    // (negative delta = played less than fair share, green-to-amber). Pull
    // the top-2 on each side so the tile stays compact.
    const sortedByDelta = [...rows].sort((a, b) => b.delta - a.delta);
    const overPlayed = sortedByDelta.filter((r) => r.delta >= 1).slice(0, 2);
    const underPlayed = sortedByDelta
      .filter((r) => r.delta <= -1)
      .slice(-2)
      .reverse();
    const renderRow = ({
      player,
      delta,
    }: {
      player: Player;
      delta: number;
    }) => {
      const rounded = Math.round(delta);
      const isOver = rounded > 0;
      return (
        <button
          key={player.id}
          type="button"
          onClick={() => onPlayerClick?.(player.id)}
          className="w-full flex items-center justify-between gap-2 px-2 py-1 rounded-md hover:bg-surface-2 transition-colors text-left"
        >
          <span className="text-xs font-black uppercase tracking-tight text-ink truncate">
            {player.name}
          </span>
          <span
            className={`shrink-0 text-[10px] font-black tabular-nums px-1.5 py-0.5 rounded-md border ${
              isOver
                ? "bg-loss-bg border-line text-loss"
                : "bg-win-bg border-line text-win"
            }`}
            title={
              isOver
                ? "Played more than fair share this season"
                : "Played less than fair share this season"
            }
          >
            {isOver ? "+" : ""}
            {rounded} inn
          </span>
        </button>
      );
    };
    return (
      <InsightTile
        icon={Icons.Users}
        title="Bench Equity"
        accent="warn"
        onClick={onOpenPlayingTime}
        ctaLabel={onOpenPlayingTime ? "Playing time" : undefined}
      >
        <div className="space-y-2">
          {underPlayed.length > 0 && (
            <div>
              <div className="text-[9px] font-black uppercase tracking-widest text-win mb-0.5">
                Owed innings
              </div>
              <div className="flex flex-col">{underPlayed.map(renderRow)}</div>
            </div>
          )}
          {overPlayed.length > 0 && (
            <div>
              <div className="text-[9px] font-black uppercase tracking-widest text-loss mb-0.5">
                Has played extra
              </div>
              <div className="flex flex-col">{overPlayed.map(renderRow)}</div>
            </div>
          )}
          <p className="text-[10px] font-medium text-ink-3 italic leading-snug pt-0.5">
            Engine biases new lineups to even this out, but lean on Big Game
            bench picks if a gap keeps growing.
          </p>
        </div>
      </InsightTile>
    );
  },
);

// ===== Team season summary tile — team-wide batting (+ kid-pitch pitching) =====
interface MiniStatGridProps {
  cells: [string, string][];
}
const MiniStatGrid = memo(({ cells }: MiniStatGridProps) => (
  <div className="grid grid-cols-3 gap-1.5">
    {cells.map(([label, val]) => (
      <div
        key={label}
        className="bg-surface-2 border border-line rounded-lg px-1.5 py-1.5 text-center"
      >
        <div className="text-[9px] font-black uppercase tracking-widest text-ink-3">
          {label}
        </div>
        <div className="text-sm font-black tabular-nums text-ink mt-0.5">
          {val}
        </div>
      </div>
    ))}
  </div>
));

interface TeamSummaryTileProps {
  players: Player[];
  isKidPitch: boolean;
}
const TeamSummaryTile = memo(
  ({ players, isKidPitch }: TeamSummaryTileProps) => {
    const agg = useMemo(() => teamStatAverages(players), [players]);
    const n = (k: string, ...alts: string[]) => {
      for (const key of [k, ...alts]) {
        const v = (agg as Record<string, unknown>)[key];
        if (typeof v === "number" && Number.isFinite(v)) return v as number;
      }
      return undefined;
    };
    const f3 = (v?: number) =>
      v === undefined
        ? "—"
        : v > 0 && v < 1
          ? v.toFixed(3).replace(/^0/, "")
          : v.toFixed(3);
    const f2 = (v?: number) => (v === undefined ? "—" : v.toFixed(2));
    const fI = (v?: number) =>
      v === undefined ? "—" : Math.round(v).toString();
    const hasAny = Object.keys(agg).length > 0;
    return (
      <InsightTile icon={Icons.Bat} title="Team Summary" accent="primary">
        {!hasAny ? (
          <p className="t-body text-ink-3 italic">No stats imported yet.</p>
        ) : (
          <div className="space-y-2">
            <MiniStatGrid
              cells={[
                ["AVG", f3(n("avg"))],
                ["OBP", f3(n("obp"))],
                ["OPS", f3(n("ops"))],
                ["H", fI(n("h"))],
                ["HR", fI(n("hr"))],
                ["RBI", fI(n("rbi"))],
              ]}
            />
            {isKidPitch && (
              <>
                <div className="t-eyebrow text-ink-3 pt-0.5">Pitching</div>
                <MiniStatGrid
                  cells={[
                    ["ERA", f2(n("pEra", "era"))],
                    ["WHIP", f2(n("pWhip"))],
                    ["IP", f2(n("pIp", "ip"))],
                  ]}
                />
              </>
            )}
          </div>
        )}
      </InsightTile>
    );
  },
);

// ===== Run differential + streak + last-5 form =====
interface RunStreakTileProps {
  games: Game[];
}
const RunStreakTile = memo(({ games }: RunStreakTileProps) => {
  const s = useMemo(() => buildSeasonSummary(games), [games]);
  if (s.gamesPlayed === 0) {
    return (
      <InsightTile icon={Icons.Chart} title="Run Diff & Streak" accent="info">
        <p className="t-body text-ink-3 italic">No finalized games yet.</p>
      </InsightTile>
    );
  }
  const diff = s.runDiff;
  // Oldest → newest, the same direction as the season card's and the Last 5
  // Games tile's strips on this screen — newest-first here read as a
  // different run of results ("W T W L W" beside "W L W T W").
  const last5 = s.results.slice(-5);
  const streak = s.streakType ? `${s.streakType}${s.streakCount}` : "—";
  return (
    <InsightTile
      icon={Icons.Chart}
      title="Run Diff & Streak"
      accent={diff >= 0 ? "success" : "danger"}
    >
      <div className="space-y-2.5">
        <div className="flex items-end gap-4">
          <div>
            <div className="t-eyebrow text-ink-3">Run Diff</div>
            <div
              className={`text-2xl font-black tabular-nums ${
                diff >= 0 ? "text-win" : "text-loss"
              }`}
            >
              {diff >= 0 ? `+${diff}` : diff}
            </div>
          </div>
          <div>
            <div className="t-eyebrow text-ink-3">Streak</div>
            <div className="text-2xl font-black tabular-nums text-ink">
              {streak}
            </div>
          </div>
          <div className="ml-auto text-right">
            <div className="t-eyebrow text-ink-3">RS / RA</div>
            <div className="text-sm font-black tabular-nums text-ink">
              {s.runsFor} / {s.runsAgainst}
            </div>
          </div>
        </div>
        {last5.length > 0 && (
          <div className="flex items-center gap-1">
            <span className="t-eyebrow text-ink-3 mr-1">Last 5</span>
            {last5.map((r, i) => (
              <span
                key={r.id || i}
                className={`w-5 h-5 grid place-items-center rounded text-[10px] font-black ${
                  r.result === "W"
                    ? "bg-win-bg text-win"
                    : r.result === "L"
                      ? "bg-loss-bg text-loss"
                      : "bg-surface-2 text-ink-3"
                }`}
              >
                {r.result}
              </span>
            ))}
          </div>
        )}
      </div>
    </InsightTile>
  );
});

// ===== Attendance overview (games + practices) =====

interface AttendanceTileProps {
  players: Player[];
  games: Game[];
  practices: Practice[];
  onPlayerClick?: (id: string) => void;
}
const AttendanceTile = memo(
  ({ players, games, practices, onPlayerClick }: AttendanceTileProps) => {
    const data = useMemo(() => {
      const events = [
        ...(games || [])
          .filter((g: Game) => g.attendance && Object.keys(g.attendance).length)
          .map((g: Game) => g.attendance as Record<string, unknown>),
        ...(practices || [])
          .filter(
            (p: Practice) => p.attendance && Object.keys(p.attendance).length,
          )
          .map((p: Practice) => p.attendance as Record<string, unknown>),
      ];
      if (events.length === 0) return null;
      let present = 0;
      let marked = 0;
      const absById: Record<string, number> = {};
      for (const att of events) {
        for (const [pid, v] of Object.entries(att)) {
          if (attIsPresent(v)) {
            present++;
            marked++;
          } else if (attIsAbsent(v)) {
            marked++;
            absById[pid] = (absById[pid] || 0) + 1;
          }
        }
      }
      const rate = marked > 0 ? present / marked : null;
      const topAbsent = Object.entries(absById)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([pid, count]) => ({
          player: (players || []).find((p: Player) => p.id === pid),
          count,
        }))
        .filter(
          (x): x is { player: Player; count: number } => x.player != null,
        );
      return { rate, eventCount: events.length, topAbsent };
    }, [players, games, practices]);
    if (!data) {
      return (
        <InsightTile icon={Icons.Users} title="Attendance" accent="slate">
          <p className="t-body text-ink-3 italic">No attendance marked yet.</p>
        </InsightTile>
      );
    }
    return (
      <InsightTile icon={Icons.Users} title="Attendance" accent="info">
        <div className="space-y-2.5">
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-black tabular-nums text-ink">
              {data.rate == null ? "—" : `${Math.round(data.rate * 100)}%`}
            </span>
            <span className="t-meta text-ink-3">
              present · {data.eventCount} event
              {data.eventCount === 1 ? "" : "s"}
            </span>
          </div>
          {data.topAbsent.length > 0 ? (
            <div>
              <div className="t-eyebrow text-ink-3 mb-1">Most absences</div>
              <ul className="space-y-1">
                {data.topAbsent.map(({ player, count }) => (
                  <li
                    key={player.id}
                    className="flex items-center justify-between gap-2"
                  >
                    <button
                      type="button"
                      onClick={() => onPlayerClick?.(player.id)}
                      className="text-xs font-bold text-ink truncate hover:text-team-primary text-left"
                    >
                      {player.name}
                    </button>
                    <span className="text-[10px] font-black tabular-nums text-loss shrink-0">
                      {count} miss{count === 1 ? "" : "es"}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="t-meta text-ink-3">Perfect attendance so far.</p>
          )}
        </div>
      </InsightTile>
    );
  },
);

// ===== "This Week" — upcoming games + practices in the next 7 days =====
interface UpcomingWeekSectionProps {
  games: Game[];
  practices: Practice[];
  todayStr: string;
  onOpenGame?: (gameId: string) => void;
  onOpenPractices?: () => void;
}
const UpcomingWeekSection = memo(
  ({
    games,
    practices,
    todayStr,
    onOpenGame,
    onOpenPractices,
  }: UpcomingWeekSectionProps) => {
    const items = useMemo(() => {
      const horizonDate = new Date(`${todayStr}T00:00:00`);
      horizonDate.setDate(horizonDate.getDate() + 7);
      const horizon = horizonDate.toISOString().slice(0, 10);
      const inWindow = (d: string) => d && d >= todayStr && d <= horizon;
      const g = (games || [])
        .filter((x: Game) => inWindow(x.date ?? "") && !isGameFinalized(x))
        .map((x: Game) => ({
          kind: "game" as const,
          id: x.id,
          date: x.date ?? "",
          // First pitch lives in startUtc; `time` is only on games saved
          // before that field existed.
          time:
            isoInstantToLocalTime(x.startUtc) ||
            (typeof x.time === "string" ? x.time : ""),
          startMs: Date.parse(x.startUtc || "") || 0,
          title: x.opponent ? `vs ${x.opponent}` : "Game",
        }));
      const p = (practices || [])
        .filter((x: Practice) => inWindow(x.date) && x.status !== "cancelled")
        .map((x: Practice) => ({
          kind: "practice" as const,
          id: x.id,
          date: x.date,
          time: x.startUtc ? isoInstantToLocalTime(x.startUtc) : "",
          startMs: Date.parse(x.startUtc || "") || 0,
          title: x.location ? `Practice · ${x.location}` : "Practice",
        }));
      // By day, then by the clock — on the instant, not the "9:00 AM" label,
      // which sorts a 10 o'clock start ahead of a 9 o'clock one.
      return [...g, ...p]
        .sort((a, b) => a.date.localeCompare(b.date) || a.startMs - b.startMs)
        .slice(0, 8);
    }, [games, practices, todayStr]);
    if (items.length === 0) return null;
    return (
      <div className="pb-7 border-b border-line">
        <h2 className="text-sm font-black uppercase tracking-tight text-ink mb-3">
          This Week
        </h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-2">
          {items.map((it) => (
            <button
              key={`${it.kind}-${it.id}`}
              type="button"
              onClick={() =>
                it.kind === "game" ? onOpenGame?.(it.id) : onOpenPractices?.()
              }
              className="tap-h text-left bg-surface border border-line rounded-xl p-3 hover:bg-surface-2 transition-colors"
            >
              <span
                className={`inline-block text-[9px] font-black uppercase tracking-widest px-1.5 py-0.5 rounded mb-1 ${
                  it.kind === "game"
                    ? "bg-warn-bg text-warnfg"
                    : "bg-surface-2 text-ink-3"
                }`}
              >
                {it.kind === "game" ? "Game" : "Practice"}
              </span>
              <div className="text-xs font-black text-ink truncate">
                {it.title}
              </div>
              <div className="text-[11px] font-bold text-ink-3 mt-0.5">
                {formatGameDateDisplay(it.date)}
                {it.time ? ` · ${it.time}` : ""}
              </div>
            </button>
          ))}
        </div>
      </div>
    );
  },
);

/* ===========================================================================
   UpNextPanel — a prioritized "what needs doing" digest pinned to the top of
   the dashboard. It consolidates signals that already live across the app
   (next-game lineup, attendance, evaluation cadence) and adds Team Fees
   (deposit + full-fee due dates), each row deep-linking to where the work
   happens. Rows are sorted by urgency; the panel hides itself when empty.
   Head coaches see the full set; assistants only ever see the eval nudge
   (they can't author lineups or see finances).
=========================================================================== */
const UP_NEXT_ACCENTS: Record<string, { bg: string; fg: string }> = {
  danger: { bg: "var(--loss-bg)", fg: "var(--loss-ink)" },
  warn: { bg: "var(--warn-bg)", fg: "var(--warn-ink)" },
  info: { bg: "var(--info-bg)", fg: "var(--info-fg)" },
  money: { bg: "var(--win-bg)", fg: "var(--win-ink)" },
  primary: { bg: "var(--team-primary-15)", fg: "var(--team-primary)" },
};

interface UpNextPanelProps {
  isHead: boolean;
  promptStatus: {
    active: boolean;
    kind?: string | null;
    nextDueDate?: string | null;
  } | null;
  todayStr: string;
}
export const UpNextPanel = memo(
  ({ isHead, promptStatus, todayStr }: UpNextPanelProps) => {
    const { team } = useTeam();
    const {
      setActiveTab,
      setSelectedGameId,
      setOpponentName,
      setLineup,
      setBattingLineup,
      setCurrentGameAttendance,
      openPlayerProfile,
    } = useUI();
    const { games, players, finances } = team;
    // Session-only per-row snooze (mirrors the old eval banner's dismiss). The
    // row reappears next session if the underlying task still isn't done.
    const [snoozed, setSnoozed] = useState<Set<string>>(new Set());

    const items = useMemo(() => {
      const todayMs = new Date(`${todayStr}T00:00:00`).getTime();
      const daysUntil = (iso: string | null) =>
        iso
          ? Math.round(
              (new Date(`${iso}T00:00:00`).getTime() - todayMs) / 86400000,
            )
          : null;

      // Classify a due date into urgency for sorting + the chip it shows.
      const dueMeta = (iso: string | null) => {
        const d = daysUntil(iso);
        if (d == null) return { bump: 0, accent: "money", tag: "" };
        if (d < 0) return { bump: 40, accent: "danger", tag: "Overdue" };
        if (d === 0) return { bump: 35, accent: "danger", tag: "Due today" };
        if (d <= 7) return { bump: 25, accent: "warn", tag: `Due in ${d}d` };
        return {
          bump: 0,
          accent: "money",
          tag: `Due ${formatGameDateDisplay(iso)}`,
        };
      };

      // Up Next is for *pressing* work. A fee only belongs here once its due
      // date is within reach (or already past) — a balance due months out
      // (e.g. the full season fee) is real but not urgent, so it stays on the
      // Finances tab until it's actually near. Fees with no due date set have
      // no "far away" signal, so they still surface.
      const FEE_LEAD_DAYS = 14;
      const feeIsPressing = (iso: string | null) => {
        const d = daysUntil(iso);
        return d == null || d <= FEE_LEAD_DAYS;
      };

      const goToGame = (g: Game) => {
        setSelectedGameId(g.id);
        setOpponentName(g.opponent);
        setLineup(g.lineup || null);
        setBattingLineup(g.battingLineup || null);
        setCurrentGameAttendance(g.attendance || {});
        setActiveTab("schedule");
      };

      interface UpNextItem {
        id: string;
        priority: number;
        accent: string;
        icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
        title: string;
        sub: string;
        tag: string;
        ctaLabel: string;
        onClick: () => void;
      }
      const out: UpNextItem[] = [];

      // ----- Eval cadence (both roles) -----
      if (promptStatus?.active) {
        out.push({
          id: "eval",
          priority: 60,
          accent: "info",
          icon: Icons.Clipboard,
          title: isHead
            ? "Start this round's evaluations"
            : "Send your evaluations to the head coach",
          sub: `${promptStatus.kind === "preseason" ? "Preseason" : "Monthly"} round${
            promptStatus.nextDueDate
              ? ` · due ${formatGameDateDisplay(promptStatus.nextDueDate)}`
              : ""
          }`,
          tag: "Evals",
          ctaLabel: "Open",
          onClick: () => setActiveTab("evaluation"),
        });
      }

      // The rest are head-coach actions only.
      if (isHead) {
        // ----- Next game: lineup + attendance -----
        const next = (games || [])
          .filter((g: Game) => (g.status || "scheduled") !== "postponed")
          .filter((g: Game) => !isGameFinalized(g))
          .filter((g: Game) => g.date && g.date >= todayStr)
          .sort((a: Game, b: Game) =>
            (a.date ?? "").localeCompare(b.date ?? ""),
          )[0];
        if (next) {
          const dd = daysUntil(next.date) ?? 99;
          const when =
            dd === 0 ? "today" : dd === 1 ? "tomorrow" : `in ${dd} days`;
          if (dd <= 7 && !next.lineup) {
            out.push({
              id: "lineup",
              priority: dd <= 1 ? 100 : 82,
              accent: dd <= 1 ? "danger" : "warn",
              icon: Icons.Clipboard,
              title: `Build the lineup vs ${next.opponent}`,
              sub: `${formatGameDateDisplay(next.date)} · ${when}`,
              tag: "Lineup",
              ctaLabel: "Build",
              onClick: () => goToGame(next),
            });
          }
          const attMarked = Object.keys(next.attendance || {}).length;
          if (dd <= 2 && attMarked === 0) {
            out.push({
              id: "attendance",
              priority: 68,
              accent: "warn",
              icon: Icons.Users,
              title: `Confirm who's coming vs ${next.opponent}`,
              sub: `Attendance not set · game ${when}`,
              tag: "Attendance",
              ctaLabel: "Set",
              onClick: () => goToGame(next),
            });
          }
        }

        // ----- Tournament weekend: pitch plan missing / rule conflicts -----
        // Only where pitch plans exist at all (Kid Pitch 9U+, module on). The
        // soonest not-yet-finished tournament drives one row: no arms planned
        // anywhere → prompt to plan; planned but rule-breaking → surface the
        // conflicts. A set, clean plan earns no row — Up Next is for work.
        if (
          featureEnabled(team, "tournaments") &&
          pitchLimitsApply(team.pitchingFormat, team.teamAge)
        ) {
          const upcomingTournament = (team.tournaments || [])
            .map((t: any) => ({
              t,
              ordered: orderedTournamentGames(t, games || []),
            }))
            .filter(({ ordered }: any) => ordered.length > 0)
            .filter(
              ({ ordered }: any) =>
                (ordered[ordered.length - 1].date ?? "") >= todayStr,
            )
            .sort((a: any, b: any) =>
              (a.ordered[0].date ?? "").localeCompare(b.ordered[0].date ?? ""),
            )[0];
          if (upcomingTournament) {
            const { t, ordered } = upcomingTournament;
            const dd = daysUntil(ordered[0].date ?? null) ?? 99;
            // Resolve through planForGame over the tournament's REAL games, so
            // a pitchPlan entry left behind for a deleted/unlinked game can't
            // count as "planned" and silently suppress the nudge.
            const hasPlan = ordered.some(
              (g: Game) => planForGame(g, team.tournaments || []).length > 0,
            );
            if (!hasPlan && dd <= 7) {
              out.push({
                id: "tournament-plan",
                priority: dd <= 1 ? 85 : 72,
                accent: dd <= 1 ? "danger" : "warn",
                icon: Icons.Pitch,
                title: `Set the pitch plan for ${t.name}`,
                sub: `First game ${formatGameDateDisplay(ordered[0].date)} · ${
                  ordered.length
                } game${ordered.length === 1 ? "" : "s"}`,
                tag: "Tournament",
                ctaLabel: "Plan",
                onClick: () => setActiveTab("schedule"),
              });
            } else if (hasPlan) {
              const violations = assessTournamentPlan({
                tournament: t,
                games: games || [],
                players: players || [],
                teamAge: team.teamAge,
                ruleSet: resolvePitchRuleSet(team),
              }).flatMap((a) => a.violations);
              if (violations.length > 0) {
                out.push({
                  id: "tournament-conflicts",
                  priority: 78,
                  accent: "danger",
                  icon: Icons.Pitch,
                  title: `${violations.length} rest conflict${
                    violations.length === 1 ? "" : "s"
                  } in the ${t.name} pitch plan`,
                  sub: violations[0].message,
                  tag: "Tournament",
                  ctaLabel: "Review",
                  onClick: () => setActiveTab("schedule"),
                });
              }
            }
          }
        }

        // ----- Injured players (Development module) -----
        // One row, however many are out: a lone kid links straight to their
        // profile (clear the status / set a return date); several link to the
        // roster's injured view.
        if (featureEnabled(team, "development")) {
          const outInjured = (players || []).filter(
            (p: Player) => p.health?.status === "out" && isRosterPlayer(p),
          );
          if (outInjured.length === 1) {
            const p = outInjured[0];
            const back = p.health?.expectedReturn;
            out.push({
              id: "injured",
              priority: 45,
              accent: back ? "info" : "warn",
              icon: Icons.Alert,
              title: `${p.name} is out injured`,
              sub: back
                ? `Expected back ${formatGameDateDisplay(back)}`
                : "No return date — clear the status when they're ready",
              tag: "Health",
              ctaLabel: "Open",
              onClick: () => openPlayerProfile(p.id),
            });
          } else if (outInjured.length > 1) {
            out.push({
              id: "injured",
              priority: 45,
              accent: "warn",
              icon: Icons.Alert,
              title: `${outInjured.length} players are out injured`,
              sub: outInjured
                .map(
                  (p: Player) =>
                    `${p.name}${
                      p.health?.expectedReturn
                        ? ` (back ${formatGameDateDisplay(p.health.expectedReturn)})`
                        : ""
                    }`,
                )
                .join(" · "),
              tag: "Health",
              ctaLabel: "Roster",
              onClick: () => setActiveTab("roster"),
            });
          }
        }

        // ----- Team Fees: deposit + full fee -----
        // Suppressed when the Finances feature is switched off in Settings —
        // the card's "Collect" CTA targets a tab that no longer exists, and a
        // coach who turned money-tracking off doesn't want money nags.
        const fees = featureEnabled(team, "finances")
          ? teamFeesStatus(finances, players)
          : teamFeesStatus(undefined, players);
        if (
          fees.depositAmount > 0 &&
          fees.depositOwedCount > 0 &&
          feeIsPressing(fees.depositDueDate)
        ) {
          const m = dueMeta(fees.depositDueDate);
          out.push({
            id: "fees-deposit",
            priority: 50 + m.bump,
            accent: m.accent,
            icon: Icons.Wallet,
            title: `${fees.depositOwedCount} famil${
              fees.depositOwedCount === 1 ? "y" : "ies"
            } owe the team-fee deposit`,
            sub: `${formatCurrency(fees.depositOutstanding)} in deposits outstanding`,
            tag: m.tag || "Deposit",
            ctaLabel: "Collect",
            onClick: () => setActiveTab("finances"),
          });
        }
        if (fees.stillOwed > 0 && feeIsPressing(fees.feeDueDate)) {
          const m = dueMeta(fees.feeDueDate);
          out.push({
            id: "fees-full",
            priority: 40 + m.bump,
            accent: m.accent,
            icon: Icons.Wallet,
            title: `${formatCurrency(fees.stillOwed)} in team fees outstanding`,
            sub: `${fees.fullOwedCount} famil${
              fees.fullOwedCount === 1 ? "y" : "ies"
            } still owe`,
            tag: m.tag || "Team Fees",
            ctaLabel: "Collect",
            onClick: () => setActiveTab("finances"),
          });
        }
      }

      return out.sort((a, b) => b.priority - a.priority);
    }, [
      games,
      players,
      finances,
      isHead,
      promptStatus,
      todayStr,
      team,
      setActiveTab,
      setSelectedGameId,
      setOpponentName,
      setLineup,
      setBattingLineup,
      setCurrentGameAttendance,
      openPlayerProfile,
    ]);

    const visible = items.filter((i) => !snoozed.has(i.id));
    if (visible.length === 0) return null;

    return (
      <div className="relative rounded-2xl border border-line shadow-card overflow-hidden bg-surface">
        <div
          className="absolute inset-y-0 left-0 w-[3px]"
          style={{
            background: "var(--team-primary)",
            boxShadow: "0 0 18px 1px var(--team-primary)",
          }}
          aria-hidden="true"
        />
        <div className="flex items-center gap-2.5 px-4 sm:px-5 py-3.5 border-b border-line">
          <h2 className="text-sm font-black uppercase tracking-tight text-ink">
            Up Next
          </h2>
          <span
            className="text-[10px] font-black tabular-nums rounded-full px-1.5 min-w-[20px] h-5 grid place-items-center"
            style={{
              backgroundColor: "var(--team-primary)",
              color: "var(--team-on-primary)",
            }}
          >
            {visible.length}
          </span>
          <span className="ml-auto t-eyebrow text-ink-3">
            Sorted by urgency
          </span>
        </div>
        {visible.map((item) => {
          const accent =
            UP_NEXT_ACCENTS[item.accent] || UP_NEXT_ACCENTS.primary;
          const Icon = item.icon;
          // Row is a flex of two buttons (action + snooze) rather than a button
          // nesting a button, which is invalid markup.
          return (
            <div
              key={item.id}
              className="flex items-stretch border-t border-line first:border-t-0"
            >
              <button
                type="button"
                onClick={item.onClick}
                className="flex-1 min-w-0 text-left flex items-center gap-3 px-4 sm:px-5 py-3.5 hover:bg-surface-2 transition-colors"
              >
                <span
                  className="shrink-0 w-10 h-10 rounded-xl grid place-items-center"
                  style={{ backgroundColor: accent.bg }}
                >
                  <Icon className="w-5 h-5" style={{ color: accent.fg }} />
                </span>
                <span className="flex-1 min-w-0">
                  <span className="flex items-center gap-2 flex-wrap">
                    <span className="t-body-bold text-ink">{item.title}</span>
                    {item.tag && (
                      <span
                        className="text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md"
                        style={{ backgroundColor: accent.bg, color: accent.fg }}
                      >
                        {item.tag}
                      </span>
                    )}
                  </span>
                  {item.sub && (
                    <span className="block text-xs text-ink-2 font-medium mt-0.5 truncate">
                      {item.sub}
                    </span>
                  )}
                </span>
                <span className="shrink-0 t-button text-ink-3 flex items-center gap-0.5">
                  {item.ctaLabel}
                  <Icons.ChevronRight className="w-3.5 h-3.5" />
                </span>
              </button>
              <button
                type="button"
                onClick={() =>
                  setSnoozed((prev) => {
                    const next = new Set(prev);
                    next.add(item.id);
                    return next;
                  })
                }
                aria-label={`Snooze: ${item.title}`}
                title="Snooze"
                className="tap shrink-0 px-3 text-ink-3 hover:text-ink hover:bg-surface-2 transition-colors"
              >
                <Icons.X className="w-4 h-4" />
              </button>
            </div>
          );
        })}
      </div>
    );
  },
);

export const HomeTab = memo(() => {
  const { team, teams, activeTeamId, record, user, currentRole } = useTeam();
  const {
    openPlayerProfile,
    setActiveTab,
    setSelectedGameId,
    setIsAddingGame,
    openAddPlayer,
  } = useUI();
  const isHead = currentRole !== "assistant";
  const navigate = useNavigate();
  const promptStatus = useMemo(
    () => evalPromptStatus(team, user?.uid, isHead ? "Head" : "Assistant"),
    [team, user, isHead],
  );
  const {
    players,
    coaches,
    games,
    practices,
    evaluationEvents,
    leagueRuleSet,
    teamAge,
    currentSeason,
    pitchingFormat,
    primaryColor,
    tertiaryColor,
  } = team;
  const stripped = team.statDisplay === "stripped";
  // teams/coaches come from TeamContextValue which carries [key:string]:any;
  // cast to typed arrays so callbacks don't need per-element `: any`.
  const typedTeams = teams as Array<{ id: string; name?: string }>;
  const activeTeamName =
    typedTeams.find((t) => t.id === activeTeamId)?.name || "TEAM";
  interface CoachEntry {
    role?: string;
    name?: string;
  }
  const typedCoaches = coaches as CoachEntry[];
  const headCoaches = typedCoaches.filter((c) => c.role === "Head Coach");
  const assistantCoaches = typedCoaches.filter(
    (c) => c.role === "Assistant Coach",
  );

  const todayStr = useToday();

  const isKidPitch =
    typeof pitchingFormat === "string" &&
    pitchingFormat.toLowerCase().includes("kid");

  const hasGames = (games || []).length > 0;
  const hasPlayers = (players || []).length > 0;

  // Scoreboard-hero stats: run totals, last-5 form, and win pct. Uses the
  // shared isGameFinalized() so it agrees with the record badge + trend tile.
  const seasonHero = useMemo(() => {
    const finals = (games || [])
      .filter(countsTowardStats)
      .sort((a: Game, b: Game) => String(a.date).localeCompare(String(b.date)));
    const gs = (g: Game, k: "teamScore" | "opponentScore") => Number(g[k]) || 0;
    let runsFor = 0;
    let runsAgainst = 0;
    for (const g of finals) {
      runsFor += gs(g, "teamScore");
      runsAgainst += gs(g, "opponentScore");
    }
    const form = finals
      .slice(-5)
      .map((g: Game) =>
        gs(g, "teamScore") > gs(g, "opponentScore")
          ? "W"
          : gs(g, "teamScore") < gs(g, "opponentScore")
            ? "L"
            : "T",
      );
    const total = record.wins + record.losses + record.ties;
    const winPctStr =
      total > 0
        ? recordWinningPercentage(record).toFixed(3).replace(/^0/, "")
        : "—";
    return {
      runsFor,
      runsAgainst,
      diff: runsFor - runsAgainst,
      form,
      winPctStr,
      finalsCount: finals.length,
    };
  }, [games, record]);

  return (
    <div className="space-y-8">
      <GettingStartedCard
        // Keyed by team: the dismissed flag is per team, so switching teams
        // must re-read it rather than carry the last team's choice over.
        key={activeTeamId || "no-team"}
        team={team}
        teamId={activeTeamId}
        isHead={isHead}
        onAddPlayers={() => openAddPlayer()}
        onAddGame={() => {
          setActiveTab("schedule");
          setIsAddingGame(true);
        }}
        onOpenSchedule={() => setActiveTab("schedule")}
        onInviteCoaches={() => navigate("/settings/staff")}
      />
      <UpNextPanel
        isHead={isHead}
        promptStatus={promptStatus}
        todayStr={todayStr}
      />

      {/* Desktop control-panel region: the next-game hero (main column) sits
          beside a status rail (season record + coaches). Below lg it collapses
          back to the normal vertical stack, preserving the mobile experience. */}
      <div className="space-y-8 lg:space-y-0 lg:flex lg:items-start lg:gap-6">
        <div className="lg:flex-1 lg:min-w-0">
          {hasGames ? (
            <UpcomingGameCard
              primaryColor={primaryColor}
              tertiaryColor={tertiaryColor}
              onPlayerClick={openPlayerProfile}
            />
          ) : (
            <EmptyState
              glyph="📅"
              title="No Games Yet"
              body="Add your first game to start planning lineups. Once a game exists, the dashboard wakes up — today's game, pitcher availability, and trend insights all flow from here."
              action={
                <>
                  <Icons.Plus className="w-4 h-4" /> Add Your First Game
                </>
              }
              onAction={() => {
                setActiveTab("schedule");
                setIsAddingGame(true);
              }}
            />
          )}
        </div>

        <aside className="space-y-8 lg:space-y-6 lg:w-[22rem] lg:shrink-0">
          {/* ===== Season scoreboard — open/fluid; becomes a rail panel at lg ===== */}
          <div className="relative pb-7 border-b border-line lg:pb-5 lg:border lg:border-line lg:rounded-2xl lg:bg-surface lg:p-5">
            {/* Wraps: the rail is only 22rem at lg, and a three-part record
                beside the Season block is wider than that — the block drops
                under the record instead of spilling out of the panel. */}
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span
                    className="block h-3.5 w-1 rounded-sm"
                    style={{ backgroundColor: "var(--team-primary)" }}
                  />
                  <span className="t-eyebrow text-ink-3">{activeTeamName}</span>
                </div>
                <div className="flex items-baseline flex-wrap gap-x-3 gap-y-1 mt-2.5">
                  <span className="font-black tabular-nums leading-none whitespace-nowrap text-5xl sm:text-6xl lg:text-5xl text-ink">
                    <AnimatedNumber value={record.wins} />
                    <span className="text-ink-3">–</span>
                    <AnimatedNumber value={record.losses} />
                    {record.ties > 0 && (
                      <>
                        <span className="text-ink-3">–</span>
                        <AnimatedNumber value={record.ties} />
                      </>
                    )}
                  </span>
                  {seasonHero.finalsCount > 0 && (
                    <span className="text-[11px] font-black uppercase tracking-widest leading-tight text-team-primary">
                      {seasonHero.winPctStr}
                      <br />
                      win pct
                    </span>
                  )}
                </div>
                {/* Record split by pitching format — shown only when the team has
                played BOTH (otherwise it just repeats the combined record). */}
                {!stripped &&
                  (() => {
                    interface RecordSlice {
                      wins: number;
                      losses: number;
                      ties: number;
                    }
                    const bf = (record as Record<string, unknown>).byFormat as
                      | { kidPitch?: RecordSlice; machine?: RecordSlice }
                      | undefined;
                    const has = (r?: RecordSlice) =>
                      r && r.wins + r.losses + r.ties > 0;
                    const fmt = (r: RecordSlice) =>
                      r.ties > 0
                        ? `${r.wins}–${r.losses}–${r.ties}`
                        : `${r.wins}–${r.losses}`;
                    if (!bf || !has(bf.kidPitch) || !has(bf.machine))
                      return null;
                    return (
                      <div className="flex flex-wrap items-center gap-2 mt-3">
                        <span className="text-[10px] font-black uppercase tracking-widest tabular-nums px-2 py-1 rounded-sm bg-surface-2 border border-line text-ink-2">
                          Kid Pitch {fmt(bf.kidPitch!)}
                        </span>
                        <span className="text-[10px] font-black uppercase tracking-widest tabular-nums px-2 py-1 rounded-sm bg-surface-2 border border-line text-ink-2">
                          Machine/Coach {fmt(bf.machine!)}
                        </span>
                      </div>
                    );
                  })()}
              </div>
              <div className="text-right shrink-0 ml-auto">
                <div className="t-eyebrow text-ink-3">Season</div>
                <div className="text-sm font-black uppercase tracking-wide mt-1 text-ink">
                  {currentSeason}
                </div>
                <div className="text-[10px] font-bold uppercase tracking-widest text-ink-3 mt-1">
                  {teamAge} · {leagueRuleSetLabel(leagueRuleSet)}
                </div>
                {/* Both pages are built on the season's stats, so they go
                    with the Stats feature (their routes bounce when it is
                    off — App.tsx). */}
                {featureEnabled(team, "stats") && (
                  <div className="flex flex-col items-end gap-1.5 mt-2">
                    <button
                      type="button"
                      onClick={() => navigate("/season-report")}
                      className="tap-h inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest px-2.5 py-1.5 rounded-lg border border-line bg-surface hover:bg-surface-2 text-ink transition-colors"
                    >
                      <Icons.FileText className="w-3.5 h-3.5" /> Season Report
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate("/awards")}
                      className="tap-h inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest px-2.5 py-1.5 rounded-lg border border-line bg-surface hover:bg-surface-2 text-ink transition-colors"
                    >
                      <Icons.Sparkles className="w-3.5 h-3.5" /> Awards
                    </button>
                  </div>
                )}
              </div>
            </div>

            {!stripped && seasonHero.form.length > 0 && (
              <div className="flex items-center gap-1.5 mt-5">
                <span className="text-[9px] font-extrabold uppercase tracking-widest text-ink-3 mr-1">
                  Last 5
                </span>
                {seasonHero.form.map((r: string, i: number) => (
                  <span
                    key={i}
                    className={`w-6 h-6 rounded-sm grid place-items-center text-[10px] font-black ${
                      r === "W"
                        ? ""
                        : "bg-surface-2 border border-line text-ink-3"
                    }`}
                    style={
                      r === "W"
                        ? {
                            backgroundColor: "var(--team-primary)",
                            color: "var(--team-on-primary)",
                          }
                        : undefined
                    }
                  >
                    {r}
                  </span>
                ))}
              </div>
            )}

            {stripped ? (
              <div className="mt-4 pt-3 border-t border-line text-[11px] font-black uppercase tracking-widest tabular-nums text-ink-2">
                Run diff {seasonHero.diff >= 0 ? "+" : ""}
                {Math.round(seasonHero.diff)} · Roster {players.length}
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 gap-3 mt-5 pt-4 border-t border-line">
                {[
                  { k: "Runs For", v: seasonHero.runsFor },
                  { k: "Against", v: seasonHero.runsAgainst },
                  {
                    k: "Run Diff",
                    v: seasonHero.diff,
                    format: (n: number) =>
                      `${n >= 0 ? "+" : ""}${Math.round(n)}`,
                  },
                  { k: "Roster", v: players.length },
                ].map((s) => (
                  <div key={s.k}>
                    <div className="text-[9px] font-extrabold uppercase tracking-widest text-ink-3">
                      {s.k}
                    </div>
                    <div className="text-2xl font-black tabular-nums leading-none mt-1.5 text-ink">
                      <AnimatedNumber value={s.v} format={s.format} />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {!stripped && pitchingFormat && (
              <div className="mt-4 inline-flex items-center text-[9px] font-extrabold uppercase tracking-widest bg-surface-2 border border-line text-ink-2 px-2.5 py-1 rounded-sm">
                {pitchingFormat}
              </div>
            )}
          </div>

          {/* Coaches */}
          {(headCoaches.length > 0 || assistantCoaches.length > 0) && (
            <div className="space-y-3 pb-7 border-b border-line lg:pb-5 lg:border lg:border-line lg:rounded-2xl lg:bg-surface lg:p-5">
              {headCoaches.length > 0 && (
                <div className="flex flex-col sm:flex-row sm:items-start gap-1 sm:gap-3">
                  <span className="text-[10px] font-black uppercase tracking-widest text-ink-3 sm:w-32 shrink-0 sm:pt-0.5">
                    Head Coach
                  </span>
                  <span className="text-sm font-bold text-ink">
                    {headCoaches.map((c) => c.name).join(", ")}
                  </span>
                </div>
              )}
              {assistantCoaches.length > 0 && (
                <div className="flex flex-col sm:flex-row sm:items-start gap-1 sm:gap-3">
                  <span className="text-[10px] font-black uppercase tracking-widest text-ink-3 sm:w-32 shrink-0 sm:pt-0.5">
                    Assistant Coaches
                  </span>
                  <span className="text-sm font-bold text-ink">
                    {assistantCoaches.map((c) => c.name).join(", ")}
                  </span>
                </div>
              )}
            </div>
          )}
        </aside>
      </div>

      <UpcomingWeekSection
        games={games}
        // Practices switched off in Settings → the strip shows games only
        // (a practice card would deep-link into a tab that no longer exists).
        practices={featureEnabled(team, "practices") ? practices : []}
        todayStr={todayStr}
        // Straight to the game that was tapped, not the schedule it's in.
        // Selecting a game routes to its editor and loads it (UIProvider).
        onOpenGame={(gameId) => setSelectedGameId(gameId)}
        onOpenPractices={() => setActiveTab("practices")}
      />

      {/* Insight tiles row — only renders when there's a player to show */}
      {hasPlayers && (
        <StaggerList className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5 gap-4">
          {isKidPitch && (
            <StaggerItem>
              <PitcherAvailabilityTile
                players={players}
                teamAge={teamAge}
                todayStr={todayStr}
                onOpenRoster={() => setActiveTab("roster")}
              />
            </StaggerItem>
          )}
          <StaggerItem>
            <RecentMovementTile
              players={players}
              games={games}
              onPlayerClick={openPlayerProfile}
            />
          </StaggerItem>
          <StaggerItem>
            <EvalMomentumTile
              players={players}
              evaluationEvents={evaluationEvents}
              onOpenEval={() => setActiveTab("evaluation")}
            />
          </StaggerItem>
          <StaggerItem>
            <TeamTrendTile games={games} />
          </StaggerItem>
          {/* Playing-time tracking is a module a team can switch off (a
              travel team that doesn't balance innings): the tile and its
              link into /playing-time go together. */}
          {featureEnabled(team, "playingTime") && (
            <StaggerItem>
              <BenchEquityTile
                players={players}
                games={games}
                onPlayerClick={openPlayerProfile}
                onOpenPlayingTime={() => navigate("/playing-time")}
              />
            </StaggerItem>
          )}
          <StaggerItem>
            <TeamSummaryTile players={players} isKidPitch={isKidPitch} />
          </StaggerItem>
          <StaggerItem>
            <RunStreakTile games={games} />
          </StaggerItem>
          <StaggerItem>
            <AttendanceTile
              players={players}
              games={games}
              practices={practices}
              onPlayerClick={openPlayerProfile}
            />
          </StaggerItem>
        </StaggerList>
      )}

      {!hasPlayers ? (
        <EmptyState
          glyph="🧢"
          title="No Players Yet"
          body="Add players to the roster or import last season's stats from a GameChanger CSV. Leaderboards and insights light up once you've got a roster in place."
          action={
            <>
              <Icons.UserPlus className="w-4 h-4" /> Add Your First Player
            </>
          }
          onAction={() => openAddPlayer()}
        />
      ) : (
        <LeaderboardsSection
          players={players}
          isKidPitch={isKidPitch}
          primaryColor={primaryColor}
          tertiaryColor={tertiaryColor}
          onPlayerClick={openPlayerProfile}
          stripped={stripped}
        />
      )}
    </div>
  );
});

// Tabbed leaderboard section. All stats render within each tab (no
// hidden subsets) but the card density is tight so the whole section
// stays compact.
interface LeaderboardsSectionProps {
  players: Player[];
  isKidPitch: boolean;
  primaryColor?: string;
  tertiaryColor?: string;
  onPlayerClick?: (id: string) => void;
  stripped?: boolean;
}
const LeaderboardsSection = memo(
  ({
    players,
    isKidPitch,
    primaryColor,
    tertiaryColor,
    onPlayerClick,
    stripped = false,
  }: LeaderboardsSectionProps) => {
    const tabs = useMemo(() => {
      const out = [
        {
          id: "offense",
          label: "Offensive",
          icon: Icons.Bat,
          stats: HITTING_STATS,
        },
        {
          id: "defense",
          label: "Defensive",
          icon: Icons.Glove,
          stats: FIELDING_STATS,
        },
      ];
      // Only show Pitching tab when at least one player has pitched (any IP).
      const anyPitches = (players || []).some(
        (p: Player) =>
          Number(p.stats?.ip) > 0 || Number(p.stats?.totalPitches) > 0,
      );
      if (isKidPitch && anyPitches) {
        out.push({
          id: "pitching",
          label: "Pitching",
          icon: Icons.Pitch,
          stats: PITCHING_STATS,
        });
      }
      return out;
    }, [players, isKidPitch]);

    const [activeTab, setActiveTab] = useState(tabs[0]?.id || "offense");
    // Reset when tabs reshape (e.g., a pitcher gets innings).
    const visibleTab = tabs.find((t) => t.id === activeTab) || tabs[0];

    return (
      <div className="pt-1">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 mb-3 px-1">
          <h2 className="text-sm font-black uppercase tracking-tight text-ink">
            Leaderboards
          </h2>
          <div className="flex flex-wrap gap-1.5">
            {tabs.map((t) => {
              const isActive = t.id === visibleTab?.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  aria-pressed={isActive}
                  className={`tap-h text-[10px] font-black uppercase tracking-widest px-2.5 py-1 rounded-md transition-colors ${
                    isActive ? "shadow-sm" : "text-ink-3 hover:bg-surface"
                  }`}
                  style={
                    isActive
                      ? {
                          backgroundColor: "var(--team-secondary)",
                          color: "var(--team-on-secondary)",
                          border: "1px solid var(--team-primary)",
                        }
                      : {}
                  }
                >
                  {t.label}
                </button>
              );
            })}
          </div>
        </div>
        {stripped ? (
          <div className="rounded-lg border border-line divide-y divide-line overflow-hidden">
            {visibleTab?.stats.map((stat, i) => (
              <LeaderboardCard
                key={`${visibleTab.id}-${stat.statKey}-${i}`}
                {...stat}
                icon={visibleTab.icon}
                players={players}
                primaryColor={primaryColor}
                tertiaryColor={tertiaryColor}
                onPlayerClick={onPlayerClick}
                stripped
              />
            ))}
          </div>
        ) : (
          <StaggerList
            key={visibleTab?.id}
            className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-2"
          >
            {visibleTab?.stats.map((stat, i) => (
              <StaggerItem key={`${visibleTab.id}-${stat.statKey}-${i}`}>
                <LeaderboardCard
                  {...stat}
                  icon={visibleTab.icon}
                  players={players}
                  primaryColor={primaryColor}
                  tertiaryColor={tertiaryColor}
                  onPlayerClick={onPlayerClick}
                />
              </StaggerItem>
            ))}
          </StaggerList>
        )}
      </div>
    );
  },
);
