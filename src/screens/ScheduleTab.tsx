import React, {
  memo,
  useState,
  useMemo,
  useEffect,
  useRef,
  useId,
} from "react";
import { Icons } from "../icons";
import { HelpTip } from "../components/help/HelpTip";
import {
  formatStat,
  normalizeDateToIso,
  formatGameDateDisplay,
  buildSeasonBenchImbalance,
  isGameFinalized,
  deriveTournaments,
  effectiveGameType,
  isPlayerScheduledOut,
  isPlayerHealthOut,
  isSubPlayer,
  playersForGame,
} from "../utils/helpers";
import { shareLineupCard, downloadLineupPdf } from "../lineup/lineupCard";
import { getPositionsForInning } from "../lineupEngine";
import { Link, useNavigate } from "react-router-dom";
import { useTeam, useUI, useToast } from "../contexts";
import { ScheduleCalendarCard } from "./schedule/ScheduleCalendarCard";
import { RecordBadge, EmptyState, MetaRow } from "../components/shared";
import { StartingPitcherPicker } from "../components/StartingPitcherPicker";
import { TournamentsSection } from "../components/tournament/TournamentsSection";
import { GameStakesPanel } from "../components/tournament/GameStakesPanel";
import { featureEnabled } from "../constants/features";
import {
  fetchGcEvents,
  mergeGcEventsIntoGames,
  mergeGcEventsIntoPractices,
} from "../utils/gcSync";
import type { Game, Player, Practice } from "../types";
import type { TeamArrayUpdate } from "../utils/teamArrayUpdates";
import {
  isoInstantToLocalTime,
  isoInstantToLocalTimeInput,
  localDateTimeToIso,
} from "../utils/icsParse";
import {
  allowedPitchingFormats,
  effectivePlayingTimeMode,
  leagueRuleSetLabel,
  PLAYING_TIME_MODES,
  playingTimeModeInfo,
} from "../constants/ui";
import { LineupGrid } from "./LineupGrid";
import {
  describeBlock,
  isTimedBlock,
  playerBlocksOnDate,
} from "../utils/availability";
import { DraftInput } from "../components/DraftInput";
import { useToday } from "../hooks/useToday";
import { useSeasonStatsSync } from "../hooks/useSeasonStatsSync";
import { GameActionBar } from "./schedule/GameActionBar";
import {
  GameDetailsDisclosure,
  gameDetailsSummary,
} from "./schedule/GameDetailsDisclosure";

export const ScoreEditor = memo(
  ({ game, primaryColor, tertiaryColor, onSave, onClear, onCancel }: any) => {
    const [ts, setTs] = useState(game.teamScore ?? "");
    const [os, setOs] = useState(game.opponentScore ?? "");
    // Innings played defaults to the current lineup length (or 6 if there's no
    // lineup yet). User can dial this down if the game ended early.
    const lineupMaxInnings =
      game.originalLineup?.length || game.lineup?.length || 6;
    const initialInningsPlayed = game.lineup?.length || lineupMaxInnings;
    const [inningsPlayed, setInningsPlayed] = useState(initialInningsPlayed);

    const tsNum = ts === "" ? NaN : parseInt(ts, 10);
    const osNum = os === "" ? NaN : parseInt(os, 10);
    const valid =
      Number.isFinite(tsNum) &&
      tsNum >= 0 &&
      Number.isFinite(osNum) &&
      osNum >= 0;
    const hadScore =
      Number.isFinite(game.teamScore) && Number.isFinite(game.opponentScore);
    const result = valid
      ? tsNum > osNum
        ? "win"
        : tsNum < osNum
          ? "loss"
          : "tie"
      : null;

    return (
      <div className="px-5 pb-5 pt-1 border-t border-line">
        <div className="cc-card p-4">
          <div className="flex flex-col sm:flex-row sm:items-end gap-3 flex-wrap">
            <div className="w-full sm:w-28">
              <label
                htmlFor={`score-ours-${game.id}`}
                className="block text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-1.5"
              >
                Our Score
              </label>
              <input
                id={`score-ours-${game.id}`}
                type="number"
                min="0"
                inputMode="numeric"
                autoFocus
                value={ts}
                onChange={(e) => setTs(e.target.value)}
                className="w-full p-2.5 bg-surface border border-line text-base font-black rounded-lg outline-none focus:ring-2 focus:ring-[var(--team-primary)] shadow-inner tabular-nums text-center"
              />
            </div>
            <div className="w-full sm:w-28">
              <label
                htmlFor={`score-opp-${game.id}`}
                className="block text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-1.5"
              >
                Opp. Score
              </label>
              <input
                id={`score-opp-${game.id}`}
                type="number"
                min="0"
                inputMode="numeric"
                value={os}
                onChange={(e) => setOs(e.target.value)}
                className="w-full p-2.5 bg-surface border border-line text-base font-black rounded-lg outline-none focus:ring-2 focus:ring-[var(--team-primary)] shadow-inner tabular-nums text-center"
              />
            </div>
            {game.lineup?.length > 0 && (
              <div className="w-full sm:w-32">
                <label
                  htmlFor={`score-innings-${game.id}`}
                  className="block text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-1.5"
                >
                  Innings Played
                </label>
                <select
                  id={`score-innings-${game.id}`}
                  value={inningsPlayed}
                  onChange={(e) =>
                    setInningsPlayed(parseInt(e.target.value, 10))
                  }
                  className="w-full p-2.5 bg-surface border border-line text-base font-black rounded-lg outline-none focus:ring-2 focus:ring-[var(--team-primary)] shadow-sm tabular-nums text-center cursor-pointer"
                >
                  {Array.from(
                    { length: lineupMaxInnings },
                    (_, i) => i + 1,
                  ).map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {valid && (
              <div
                role="status"
                aria-live="polite"
                aria-label={`Result: ${
                  result === "win" ? "Win" : result === "loss" ? "Loss" : "Tie"
                }`}
                className={`px-3 py-2 rounded-lg text-xs font-black uppercase tracking-widest shadow-sm self-end mb-0.5 ${
                  result === "win"
                    ? "bg-win-bg text-win border border-line"
                    : result === "loss"
                      ? "bg-loss-bg text-loss border border-line"
                      : "bg-warn-bg text-warnfg border border-line"
                }`}
              >
                {result === "win" ? "Win" : result === "loss" ? "Loss" : "Tie"}
              </div>
            )}
            <div className="flex gap-2 ml-auto">
              <button
                type="button"
                onClick={onCancel}
                className="tap-h text-[10px] font-black uppercase tracking-widest px-4 py-2.5 bg-surface border border-line text-ink rounded-lg hover:bg-surface-2 transition-colors shadow-sm"
              >
                Cancel
              </button>
              {hadScore && (
                <button
                  type="button"
                  onClick={onClear}
                  className="tap-h text-[10px] font-black uppercase tracking-widest px-4 py-2.5 bg-surface border border-line text-loss rounded-lg hover:bg-loss-bg transition-colors shadow-sm"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                disabled={!valid}
                onClick={() => valid && onSave(tsNum, osNum, inningsPlayed)}
                className="tap-h text-[10px] font-black uppercase tracking-widest px-4 py-2.5 rounded-lg shadow-md transition-transform hover:-translate-y-0.5 disabled:opacity-50 disabled:transform-none"
                style={{ backgroundColor: primaryColor, color: tertiaryColor }}
              >
                Save Final
              </button>
            </div>
          </div>
          <p className="text-[10px] text-ink-3 mt-3 font-medium">
            Saving marks this game Final — its innings will count toward future
            lineup fairness. Trimmed innings are saved separately and can be
            restored from the game editor.
          </p>
        </div>
      </div>
    );
  },
);

// Per-session, per-team throttle for the auto-sync-on-open: opening the
// Schedule tab repeatedly within this window won't refetch the feed. Module
// scope so it survives the tab's mount/unmount (routes mount fresh each visit).
const gcAutoSyncedAt = new Map<string, number>();
const GC_AUTOSYNC_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

export const ScheduleTab = memo(() => {
  const fieldId = useId();
  const {
    team,
    activeTeamId,
    addGame,
    updateGame,
    updateTeamArrays,
    finalizeGame,
    postponeGame,
    deleteSavedGame,
    saveCurrentGame,
    saveAttendance,
    uploadGameStatsCsv,
    record,
    currentRole,
    uploadScheduleCsv,
    gamesServerConfirmed,
    teamDocServerConfirmed,
  } = useTeam();
  const canEdit = currentRole !== "assistant";
  const {
    selectedGameId,
    setSelectedGameId,
    isAddingGame,
    setIsAddingGame,
    newGameForm,
    setNewGameForm,
    scoringGameId,
    setScoringGameId,
    currentGameAttendance,
    setCurrentGameAttendance,
    firstInningLineup,
    setFirstInningLineup,
    lineup,
    setLineup,
    battingLineup,
    setBattingLineup,
    tournamentPlan,
    swapSelection,
    gameSaved,
    updateCurrentGameAttendance,
    handleCellClick,
    moveBatter,
    reorderBatter,
    setOpponentName,
    openPlayerProfile,
    setInGameId,
    setInGameSelection,
  } = useUI();

  const {
    games,
    players,
    leagueRuleSet,
    pitchingFormat,
    defenseSize,
    positionLock,
    battingSize,
    teamAge,
    primaryColor,
    tertiaryColor,
    logoUrl,
  } = team;

  const toast = useToast();
  // Today's local date, kept current while the tab stays open (the "today"
  // accent and the Start Game button follow it past midnight).
  const todayStr = useToday();

  // Scrimmage toggle / score clear / score entry move a game in or out of
  // the season's counted games; the roster's derived totals follow.
  const { resyncSeasonStats, updateGameAndSeasonStats } = useSeasonStatsSync();

  // Schedule import lives at /schedule/import; template save/delete moved to
  // the game screen's action bar (schedule/GameActionBar).
  const navigate = useNavigate();
  // Desktop master-detail: tracks which game is previewed in the right rail.
  // Separate from selectedGameId (which opens the full-screen editor).
  const [desktopPreviewId, setDesktopPreviewId] = useState<string | null>(null);
  // Batting-order drag, desktop only: HTML5 drag events are mouse-driven and
  // never fire from a touch, so phones and tablets keep the up/down arrows as
  // the only way to move a batter — which is also the keyboard path here.
  // `from` is the slot being dragged, `over` the slot it would land in.
  const [batterDrag, setBatterDrag] = useState<{
    from: number;
    over: number;
  } | null>(null);
  // Tournament games should still expose the generated lineup grid before
  // in-game mode so coaches can review and make manual swaps.

  // Build and Re-roll sit in the bar pinned to the bottom of the screen, so on
  // a phone the new lineup can be a long way below what the coach is looking
  // at (attendance). After one of those taps, bring the lineup card up into
  // view, but only when none of it is showing; a coach already reading the
  // lineup stays put. The 3-second window keeps a failed build from making
  // some later, unrelated lineup change jump the page.
  const lineupCardRef = useRef<HTMLDivElement | null>(null);
  const lineupActionAt = useRef(0);
  const markLineupAction = () => {
    lineupActionAt.current = Date.now();
  };
  useEffect(() => {
    if (!lineup || Date.now() - lineupActionAt.current > 3000) return;
    lineupActionAt.current = 0;
    const el = lineupCardRef.current;
    if (!el || el.getBoundingClientRect().top < window.innerHeight * 0.75)
      return;
    const reduce = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    el.scrollIntoView?.({
      behavior: reduce ? "auto" : "smooth",
      block: "start",
    });
  }, [lineup, battingLineup]);

  // Auto-sync the GameChanger schedule when the Schedule tab opens. Runs only
  // when a feed URL is saved and the user can edit, throttled per team so
  // re-opening the tab doesn't refetch constantly. Covers BOTH halves of the
  // feed — games and practices — off one fetch, so a practice the coach
  // deleted in GameChanger disappears here without waiting for someone to
  // re-run the manual import. Writes ONLY when something actually changed (the
  // merges return the same array otherwise), toasts only on a real change, and
  // stays silent on errors so it never nags — the manual "Import from
  // GameChanger" button still surfaces problems.
  const gcFeedUrl = team?.gcCalendarUrl;
  useEffect(() => {
    // Server confirmation for BOTH homes, not merely "the lane landed": this
    // sync creates games from what it does NOT find in the union, and the
    // first games snapshot is cache-served — EMPTY on a device that never
    // cached the collection. On a migrated team that empty view would make
    // every feed event look new and duplicate the whole schedule. The
    // practices array lives on the TEAM DOC instead, and the same reasoning
    // now cuts harder there: the practice merge deletes as well as adds, and a
    // cache-only view of the doc is the wrong picture to delete from.
    // Requiring both can only ever refuse a sync, never allow a wrong one, and
    // both confirm off the same connection this fetch needs anyway. Checked
    // BEFORE the throttle stamp below, so a pre-confirmation pass doesn't burn
    // the 5-minute window; the effect re-runs and syncs for real once
    // confirmation lands (both are in the deps).
    if (
      !canEdit ||
      !gcFeedUrl ||
      !activeTeamId ||
      !gamesServerConfirmed ||
      !teamDocServerConfirmed
    )
      return;
    const now = Date.now();
    if (now - (gcAutoSyncedAt.get(activeTeamId) || 0) < GC_AUTOSYNC_INTERVAL_MS)
      return;
    gcAutoSyncedAt.set(activeTeamId, now);
    let cancelled = false;
    (async () => {
      try {
        const events = await fetchGcEvents(gcFeedUrl);
        if (cancelled || events.length === 0) return;
        const current = team?.games || [];
        const defaults = {
          leagueRuleSet: team.leagueRuleSet,
          pitchingFormat: team.pitchingFormat,
          defenseSize: team.defenseSize,
          battingSize: team.battingSize,
          positionLock: team.positionLock,
        };
        // Dry-run both merges against the rendered snapshot to decide whether
        // anything changed (and for the toast counts); the actual writes
        // re-merge against the LATEST arrays via mapEntries so a concurrent
        // edit isn't clobbered by these whole-array rewrites.
        const { added, updated, removed } = mergeGcEventsIntoGames(
          current,
          events,
          defaults,
        );
        const practices = mergeGcEventsIntoPractices(
          team?.practices || [],
          events,
        );
        // One op per key, and only for the arrays that actually changed — an
        // unchanged array must not be rewritten just because the other moved.
        const ops: TeamArrayUpdate[] = [];
        if (added > 0 || updated > 0 || removed > 0) {
          ops.push({
            op: "mapEntries",
            key: "games",
            map: (items: Game[]) =>
              mergeGcEventsIntoGames(items, events, defaults).games,
          });
        }
        if (
          practices.added > 0 ||
          practices.updated > 0 ||
          practices.removed > 0
        ) {
          ops.push({
            op: "mapEntries",
            key: "practices",
            map: (items: Practice[]) =>
              mergeGcEventsIntoPractices(items, events).practices,
          });
        }
        if (cancelled || ops.length === 0) return;
        updateTeamArrays(ops);
        // Removals are deletions the coach never pressed a button for, so the
        // toast names them rather than folding them into an "updated" count.
        const practiceBits = [
          practices.added > 0 ? `${practices.added} new` : "",
          practices.updated > 0 ? `${practices.updated} updated` : "",
          practices.removed > 0 ? `${practices.removed} removed` : "",
        ].filter(Boolean);
        toast.push({
          kind: "success",
          title: "Schedule synced",
          message:
            `GameChanger: ${added} new, ${updated} updated.` +
            (removed > 0
              ? ` ${removed} event${removed === 1 ? "" : "s"} that ${removed === 1 ? "isn't a game was" : "aren't games were"} taken off the schedule.`
              : "") +
            (practiceBits.length > 0
              ? ` Practices: ${practiceBits.join(", ")}.`
              : ""),
        });
      } catch {
        // Silent — don't nag on every open; manual import surfaces errors. On a
        // failure, clear the throttle so the next open retries.
        gcAutoSyncedAt.delete(activeTeamId);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Intentionally keyed on team/feed identity, not the whole team object, so
    // the post-sync games write doesn't re-trigger this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeTeamId,
    canEdit,
    gcFeedUrl,
    gamesServerConfirmed,
    teamDocServerConfirmed,
  ]);

  // Sort games by ISO date string once per games-array change instead of on
  // every keystroke into newGameForm (which triggers a ScheduleTab re-render).
  // ISO YYYY-MM-DD is lexicographically equivalent to chronological, so
  // string compare beats new Date(...) - new Date(...) on cost.
  // Finalized games sink to the bottom — the coach's working set is the
  // upcoming/unplayed games, so keep those up top and park completed ones
  // below them (still date-sorted within each group).
  const sortedGames = useMemo(
    () =>
      [...games].sort((a, b) => {
        const aFinal = isGameFinalized(a) ? 1 : 0;
        const bFinal = isGameFinalized(b) ? 1 : 0;
        if (aFinal !== bFinal) return aFinal - bFinal;
        return (a.date || "").localeCompare(b.date || "");
      }),
    [games],
  );

  // Lineups store SlimPlayer entries ({id, name, number} — no stats), so the
  // batting-order rows join back to the roster player for their stat line.
  const rosterById = useMemo(
    () =>
      new Map<string, Player>((players || []).map((pl: Player) => [pl.id, pl])),
    [players],
  );

  // Tournament label per game id for the row chip. Auto-detected weekend
  // clusters (pool + bracket games on the same weekend) provide the fallback
  // label; a stored tournament's NAME wins for its games. When the tournaments
  // module is toggled off only the derived labels render — same as before the
  // module existed.
  const storedTournaments = team.tournaments;
  const tournamentByGameId = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of deriveTournaments(games, leagueRuleSet)) {
      for (const id of t.gameIds) map.set(id, t.label);
    }
    if (featureEnabled(team, "tournaments")) {
      for (const t of storedTournaments || []) {
        for (const id of t.gameIds || []) map.set(id, t.name);
      }
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [games, leagueRuleSet, storedTournaments]);

  const currentGame = games.find((g: any) => g.id === selectedGameId);

  // Game editor view
  if (selectedGameId && currentGame) {
    const gameDefenseSize = currentGame.defenseSize || defenseSize;
    const gameBattingSize = currentGame.battingSize || battingSize;
    const gamePositionLock = currentGame.positionLock || positionLock;
    const gameLeague = currentGame.leagueRuleSet || leagueRuleSet;
    const gamePitching = currentGame.pitchingFormat || pitchingFormat;
    // Default ON: apply season-cumulative bench fairness when generating.
    // Coach can flip this OFF for a specific game (e.g. tough opponent / playoff)
    // to ignore accumulated debt and just balance THIS game cleanly.
    const applySeasonalFairness = currentGame.applySeasonalFairness !== false;
    // Big Game flag: when true, also weights strong players to premium
    // defensive positions (P/SS/3B/C/1B for kid-pitch ages, C/1B/SS for 8U).
    // Implies seasonal fairness is off.
    const isBigGame = currentGame.isBigGame === true;
    // Game classification — a real per-game control (see the Game Type
    // selector below). Drives engine pitcher pool size for 9U+ Kid Pitch —
    // Pool spreads across the staff (top 5); Bracket narrows to your aces
    // (top 3); Rec/League is the regular-season default. Unstamped games
    // default from the rule set they play under (Tournament → pool).
    const gameType = effectiveGameType(currentGame, leagueRuleSet);
    const isScrimmage = currentGame.isScrimmage === true;
    // Tournament games run competitive (best-XI + minimum-play floor), so the
    // Rec-only knobs (Big Game, even-out-playing-time) don't apply and are hidden.
    const isTournamentGame =
      (currentGame.leagueRuleSet || leagueRuleSet) === "USSSA";
    // This game's own playing-time choice ("" = follow the team's setting).
    const gamePlayingTimeOverride = PLAYING_TIME_MODES.some(
      (m) => m.value === currentGame.playingTime,
    )
      ? (currentGame.playingTime as string)
      : "";
    const gamePlayingTime = effectivePlayingTimeMode(currentGame, team);

    // Tournament subs only enter the picture for their own tournament's
    // games; everyone else is filtered by attendance alone.
    const gamePlayers = playersForGame(
      players,
      currentGame.id,
      storedTournaments,
    );
    const presentPlayers = gamePlayers.filter(
      (p: any) => currentGameAttendance[p.id] !== false,
    );
    // Pregame shows the STARTING lineup only — for every game type. Under
    // kid pitch the pitcher holds until relieved, so planning later innings
    // pregame is fiction; the engine still emits the full-game rotation plan
    // internally (season fairness and in-game inning navigation read it), but
    // the innings materialize one at a time in the in-game view, where a
    // pitching change re-flows the rest. Rec and tournament look identical
    // here by design (the grid used to show rec every inning).
    const editableLineup = lineup?.length ? lineup.slice(0, 1) : lineup;
    const presentCount = presentPlayers.length;
    const detailsSummary = gameDetailsSummary({
      date: currentGame.date,
      startUtc: currentGame.startUtc,
      isHome: currentGame.isHome,
      location: currentGame.location,
      leagueRuleSet: gameLeague,
      gameType,
      pitchingFormat: allowedPitchingFormats(gameLeague, teamAge).includes(
        gamePitching,
      )
        ? gamePitching
        : allowedPitchingFormats(gameLeague, teamAge)[0],
      defenseSize: gameDefenseSize,
      positionLock: gamePositionLock,
      battingSize: gameBattingSize,
      isScrimmage,
      isBigGame,
      applySeasonalFairness,
      isTournamentGame,
      playingTime: gamePlayingTime,
    });

    return (
      <div className="space-y-6">
        <div className="border-b border-line pb-6 print:hidden">
          <div className="p-5 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-5 border-b border-line">
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => setSelectedGameId(null)}
                aria-label="Back to schedule"
                className="tap p-2 hover:bg-surface text-ink-3 hover:text-ink rounded-full transition-colors"
              >
                <Icons.ChevronUp className="w-6 h-6 -rotate-90" />
              </button>
              <div
                className="p-2.5 rounded-full"
                style={{ backgroundColor: `${primaryColor}15` }}
              >
                <Icons.Settings
                  className="w-5 h-5"
                  style={{ color: primaryColor }}
                />
              </div>
              <div className="min-w-0">
                <h2 className="t-h2">Game Command Center</h2>
                {/* On a phone the opponent rides under the title instead of
                    taking a row of its own above attendance. */}
                <div className="sm:hidden text-xs font-black uppercase tracking-widest text-ink-2 mt-1 truncate">
                  vs {currentGame.opponent}
                </div>
              </div>
            </div>
            <div className="hidden sm:block bg-surface border border-line px-4 py-2.5 rounded-xl shrink-0 shadow-sm">
              <span className="block text-[9px] text-ink-3 font-extrabold uppercase tracking-widest leading-none mb-1.5">
                Opponent
              </span>
              <span className="block text-sm text-ink font-black uppercase leading-none">
                {currentGame.opponent}
              </span>
            </div>
          </div>

          <div
            className={`grid grid-cols-1 ${canEdit && !isTournamentGame ? "lg:grid-cols-2" : ""} divide-y lg:divide-y-0 lg:divide-x divide-line bg-transparent`}
          >
            <div className="p-6">
              <div className="flex items-center gap-3 mb-5">
                <div className="p-1.5 rounded bg-surface border border-line shadow-sm">
                  <Icons.Users className="w-4 h-4 text-team-primary" />
                </div>
                <h3 className="font-black text-ink uppercase tracking-widest text-sm">
                  Game Day Attendance
                </h3>
                <span className="ml-auto text-[11px] font-black text-ink-2 tabular-nums">
                  {presentCount} here
                </span>
              </div>
              {/* On a phone the list runs at full length with the page; a
                  box that scrolls inside a scrolling page is easy to get
                  stuck in with a thumb. */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:max-h-[300px] sm:overflow-y-auto sm:pr-2 custom-scrollbar">
                {/* Inactive roster players don't take attendance — reactivate
                      them from the Roster tab to list them again. Subs are
                      listed only for the games of the tournament they were
                      brought in for. */}
                {gamePlayers
                  .filter((p: any) => p.present !== false)
                  .map((p: any) => {
                    // The game, not just its date: a block a parent gave a
                    // time window for only counts when it overlaps first
                    // pitch.
                    const scheduledOut = isPlayerScheduledOut(p, currentGame);
                    const injuredOut = isPlayerHealthOut(p, currentGame.date);
                    // What the family said about that day — the window and
                    // the reason — so "out 8–10 am, dentist" reads as
                    // exactly that, whether or not it reaches game time.
                    const blockNote = playerBlocksOnDate(p, currentGame.date)
                      .filter((b) => isTimedBlock(b) || b.reason)
                      .map(describeBlock)
                      .join("; ");
                    return (
                      <button
                        key={p.id}
                        onClick={() => {
                          const next = {
                            ...currentGameAttendance,
                            [p.id]:
                              currentGameAttendance[p.id] === false
                                ? true
                                : false,
                          };
                          // A coach's tap saves itself; an assistant's
                          // stays a local what-if (they can't save).
                          if (canEdit) updateCurrentGameAttendance(next);
                          else setCurrentGameAttendance(next);
                        }}
                        className={`tap-h text-left p-3 text-xs font-extrabold uppercase tracking-wider border rounded-xl transition-all flex justify-between items-center ${
                          currentGameAttendance[p.id] !== false
                            ? "bg-surface border-line text-ink shadow-sm hover:bg-surface-2"
                            : "bg-surface border-line/50 text-ink-3 grayscale opacity-60"
                        }`}
                      >
                        <span className="truncate mr-2">
                          {p.number ? `#${p.number} ` : ""}
                          {p.name}
                          {isSubPlayer(p) && (
                            <span className="ml-1.5 t-chip px-1.5 py-0.5 rounded border border-line text-ink-3 align-middle">
                              Sub
                            </span>
                          )}
                          {injuredOut ? (
                            <span className="block text-[9px] font-bold text-loss normal-case tracking-normal">
                              Injured — marked Out
                            </span>
                          ) : scheduledOut ? (
                            <span className="block text-[9px] font-bold text-warnfg normal-case tracking-normal">
                              Scheduled out this date
                              {blockNote ? ` — ${blockNote}` : ""}
                            </span>
                          ) : (
                            blockNote && (
                              <span className="block text-[9px] font-bold text-ink-3 normal-case tracking-normal">
                                Away {blockNote} — clear of game time
                              </span>
                            )
                          )}
                        </span>
                        {currentGameAttendance[p.id] !== false ? (
                          <Icons.Check className="w-4 h-4 text-win shrink-0" />
                        ) : (
                          <Icons.X className="w-4 h-4 shrink-0 opacity-50" />
                        )}
                      </button>
                    );
                  })}
              </div>
              {players.some((p: any) => p.present === false) && (
                <p className="mt-2 text-[10px] font-bold text-ink-3">
                  {players.filter((p: any) => p.present === false).length}{" "}
                  inactive player
                  {players.filter((p: any) => p.present === false).length === 1
                    ? ""
                    : "s"}{" "}
                  not listed — reactivate from the Roster tab.
                </p>
              )}
              {canEdit && (
                <button
                  onClick={saveAttendance}
                  className="tap-h mt-4 w-full text-xs px-4 py-3 bg-surface text-ink border border-line font-black uppercase tracking-wider flex items-center justify-center gap-2 hover:bg-surface-2 transition-colors rounded-xl shadow-sm"
                  title="Save who's present now — plan the lineup later"
                >
                  <Icons.Check className="w-4 h-4" /> Save Attendance
                </button>
              )}
            </div>
            {canEdit && !isTournamentGame && (
              <div className="p-6">
                <div className="flex items-center justify-between mb-5">
                  <div className="flex items-center gap-3">
                    <div className="p-1.5 rounded bg-surface border border-line shadow-sm">
                      <Icons.MapPin className="w-4 h-4 text-team-primary" />
                    </div>
                    <h3 className="font-black text-ink uppercase tracking-widest text-sm">
                      First Inning Setup
                    </h3>
                  </div>
                  <button
                    onClick={() => setFirstInningLineup({})}
                    className="tap-h text-[10px] font-black uppercase tracking-widest text-ink-2 hover:text-ink transition-colors bg-surface px-3 py-1.5 rounded-lg border border-line shadow-sm"
                  >
                    Clear All
                  </button>
                </div>
                {presentCount < 7 ? (
                  <div className="p-5 bg-loss-bg text-loss text-xs font-bold uppercase tracking-wide border border-line rounded-xl flex items-center gap-3 shadow-sm">
                    <Icons.Alert className="w-6 h-6 shrink-0" /> Set at least 7
                    players to 'Present' to configure positions.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 max-w-sm gap-3 max-h-[300px] overflow-y-auto pr-2 custom-scrollbar">
                    {getPositionsForInning(presentCount, gameDefenseSize).map(
                      (pos) => (
                        <div
                          key={pos}
                          className="cc-card flex items-center gap-3 p-2"
                        >
                          <span className="font-black text-[11px] w-8 text-center text-ink shrink-0 uppercase tracking-widest">
                            {pos}
                          </span>
                          <div className="h-6 w-px bg-line shrink-0" />
                          <select
                            aria-label={`${pos} in the first inning`}
                            value={firstInningLineup[pos] || ""}
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val)
                                setFirstInningLineup({
                                  ...firstInningLineup,
                                  [pos]: val,
                                });
                              else {
                                const next = { ...firstInningLineup };
                                delete next[pos];
                                setFirstInningLineup(next);
                              }
                            }}
                            className={`flex-1 p-1.5 outline-none rounded-lg text-xs font-extrabold transition-colors cursor-pointer w-full truncate ${
                              firstInningLineup[pos]
                                ? "bg-warn-bg text-warnfg"
                                : "bg-transparent text-ink-2 hover:bg-surface-2"
                            }`}
                          >
                            <option value="">Auto Assign</option>
                            {presentPlayers.map((p: any) => {
                              const isAssignedElsewhere = Object.entries(
                                firstInningLineup,
                              ).some(([pP, pI]) => pI === p.id && pP !== pos);
                              const isRestricted =
                                p.restrictions && p.restrictions.includes(pos);
                              return (
                                <option
                                  key={p.id}
                                  value={p.id}
                                  disabled={isAssignedElsewhere || isRestricted}
                                >
                                  {p.name}{" "}
                                  {isRestricted
                                    ? "(RES)"
                                    : isAssignedElsewhere
                                      ? "(ASG)"
                                      : ""}
                                </option>
                              );
                            })}
                          </select>
                        </div>
                      ),
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {canEdit && (
            <div className="px-6 pb-2">
              <StartingPitcherPicker game={currentGame} />
            </div>
          )}

          <GameDetailsDisclosure summary={detailsSummary}>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-4 p-6 bg-transparent">
              <div className="w-full col-span-2 md:col-span-1">
                <label
                  htmlFor={`${fieldId}-date`}
                  className="block text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-1.5"
                >
                  Date
                </label>
                <input
                  id={`${fieldId}-date`}
                  type="date"
                  value={normalizeDateToIso(currentGame.date) || ""}
                  onChange={(e) => {
                    const newDate = e.target.value;
                    const patch: Record<string, unknown> = { date: newDate };
                    // Keep the game's clock time when only the date changes by
                    // recomputing startUtc for the new day.
                    if (currentGame.startUtc) {
                      patch.startUtc = localDateTimeToIso(
                        newDate,
                        isoInstantToLocalTimeInput(currentGame.startUtc),
                      );
                    }
                    updateGame(selectedGameId, patch);
                  }}
                  className="w-full p-2.5 bg-surface border border-line text-xs font-bold rounded-lg outline-none focus:ring-2 focus:ring-[var(--team-primary)] shadow-sm"
                />
              </div>
              <div className="w-full">
                <label
                  htmlFor={`${fieldId}-time`}
                  className="block text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-1.5"
                >
                  Time
                </label>
                <input
                  id={`${fieldId}-time`}
                  type="time"
                  value={isoInstantToLocalTimeInput(currentGame.startUtc)}
                  onChange={(e) =>
                    updateGame(selectedGameId, {
                      startUtc: localDateTimeToIso(
                        normalizeDateToIso(currentGame.date) ||
                          currentGame.date,
                        e.target.value,
                      ),
                    })
                  }
                  className="w-full p-2.5 bg-surface border border-line text-xs font-bold rounded-lg outline-none focus:ring-2 focus:ring-[var(--team-primary)] shadow-sm"
                />
              </div>
              <div className="w-full">
                <label
                  htmlFor={`${fieldId}-home-away`}
                  className="block text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-1.5"
                >
                  Home / Away
                </label>
                <select
                  id={`${fieldId}-home-away`}
                  value={currentGame.isHome === false ? "away" : "home"}
                  onChange={(e) =>
                    updateGame(selectedGameId, {
                      isHome: e.target.value === "home",
                    })
                  }
                  className="w-full p-2.5 bg-surface border border-line text-xs font-bold rounded-lg outline-none focus:ring-2 focus:ring-[var(--team-primary)] cursor-pointer shadow-sm"
                >
                  <option value="home">Home</option>
                  <option value="away">Away</option>
                </select>
              </div>
              <div className="w-full col-span-2">
                <label
                  htmlFor={`${fieldId}-location`}
                  className="block text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-1.5"
                >
                  Location
                </label>
                <DraftInput
                  // Keyed by game so a draft never carries over to the next
                  // game opened in this editor.
                  key={selectedGameId}
                  id={`${fieldId}-location`}
                  type="text"
                  value={currentGame.location || ""}
                  onCommit={(location) =>
                    updateGame(selectedGameId, { location })
                  }
                  placeholder="Field / Location"
                  className="w-full p-2.5 bg-surface border border-line text-xs font-bold rounded-lg outline-none focus:ring-2 focus:ring-[var(--team-primary)] shadow-sm"
                />
              </div>
              <div className="w-full">
                <label
                  htmlFor={`${fieldId}-game-rules`}
                  className="block text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-1.5"
                >
                  Game Rules
                </label>
                <select
                  id={`${fieldId}-game-rules`}
                  value={gameLeague}
                  onChange={(e) => {
                    const newLeague = e.target.value;
                    const allowed = allowedPitchingFormats(newLeague, teamAge);
                    const newFormat = allowed.includes(gamePitching)
                      ? gamePitching
                      : allowed[0];
                    // Classification (gameType) is its own control now — the
                    // Game Type selector below — so switching rule sets no
                    // longer rewrites it behind the coach's back. Unstamped
                    // games still default from the rule set (effectiveGameType).
                    updateGame(selectedGameId, {
                      leagueRuleSet: newLeague,
                      pitchingFormat: newFormat,
                    });
                  }}
                  className="w-full p-2.5 bg-surface border border-line text-xs font-bold rounded-lg outline-none focus:ring-2 focus:ring-[var(--team-primary)] cursor-pointer shadow-sm"
                >
                  <option value="USSSA">Tournament</option>
                  <option value="NKB">Rec</option>
                </select>
              </div>
              {/* Game classification — a real per-game control for EVERY game
                    (it used to be a side-effect of the Game Rules select).
                    Drives the engine's pitcher pool for 9U+ Kid Pitch: Pool
                    spreads across the staff (top 5) so aces rest for bracket;
                    Bracket narrows to your aces (top 3); Rec/League is the
                    regular-season default. Also the classification chip in the
                    week planner. */}
              <div className="w-full">
                <label
                  htmlFor={`${fieldId}-game-type`}
                  className="block text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-1.5"
                >
                  Game Type
                </label>
                <select
                  id={`${fieldId}-game-type`}
                  value={gameType}
                  aria-label="Game type"
                  onChange={(e) =>
                    updateGame(selectedGameId, { gameType: e.target.value })
                  }
                  className="w-full p-2.5 bg-surface border border-line text-xs font-bold rounded-lg outline-none focus:ring-2 focus:ring-[var(--team-primary)] cursor-pointer shadow-sm"
                >
                  <option value="league">Rec / League</option>
                  <option value="pool">Pool Play</option>
                  <option value="bracket">Bracket</option>
                </select>
              </div>
              <div className="w-full">
                <label
                  // Only a label while there is a dropdown to label: with one
                  // legal format the value below is plain text.
                  htmlFor={
                    allowedPitchingFormats(gameLeague, teamAge).length > 1
                      ? `${fieldId}-pitching`
                      : undefined
                  }
                  className="block text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-1.5"
                >
                  Pitching
                </label>
                {(() => {
                  const allowedFormats = allowedPitchingFormats(
                    gameLeague,
                    teamAge,
                  );
                  // One legal format for this league + age (9U+ is always kid
                  // pitch) — no dropdown, just the fact.
                  if (allowedFormats.length === 1) {
                    return (
                      <div className="w-full p-2.5 bg-surface border border-line text-xs font-bold text-ink-2 rounded-lg shadow-sm">
                        {allowedFormats[0]}
                      </div>
                    );
                  }
                  return (
                    <select
                      id={`${fieldId}-pitching`}
                      value={gamePitching}
                      onChange={(e) =>
                        updateGame(selectedGameId, {
                          pitchingFormat: e.target.value,
                        })
                      }
                      className="w-full p-2.5 bg-surface border border-line text-xs font-bold rounded-lg outline-none focus:ring-2 focus:ring-[var(--team-primary)] cursor-pointer shadow-sm"
                    >
                      {allowedFormats.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </select>
                  );
                })()}
              </div>
              <div className="w-full">
                <label
                  htmlFor={`${fieldId}-fielders`}
                  className="block text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-1.5"
                >
                  Fielders
                </label>
                <select
                  id={`${fieldId}-fielders`}
                  value={gameDefenseSize}
                  onChange={(e) =>
                    updateGame(selectedGameId, { defenseSize: e.target.value })
                  }
                  className="w-full p-2.5 bg-surface border border-line text-xs font-bold rounded-lg outline-none focus:ring-2 focus:ring-[var(--team-primary)] cursor-pointer shadow-sm"
                >
                  <option value="9">9 Fielders</option>
                  <option value="10">10 Fielders</option>
                </select>
              </div>
              <div className="w-full">
                <label
                  htmlFor={`${fieldId}-position-rotation`}
                  className="block text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-1.5"
                >
                  Position Rotation
                </label>
                <select
                  id={`${fieldId}-position-rotation`}
                  value={gamePositionLock}
                  onChange={(e) =>
                    updateGame(selectedGameId, { positionLock: e.target.value })
                  }
                  className="w-full p-2.5 bg-surface border border-line text-xs font-bold rounded-lg outline-none focus:ring-2 focus:ring-[var(--team-primary)] cursor-pointer shadow-sm"
                >
                  <option value="1">1 Inn</option>
                  <option value="2">2 Inn</option>
                  <option value="3">3 Inn</option>
                  <option value="full">Full Game</option>
                </select>
              </div>
              <div className="w-full col-span-2 md:col-span-1">
                <label
                  htmlFor={`${fieldId}-batters`}
                  className="block text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-1.5"
                >
                  Batters
                </label>
                <select
                  id={`${fieldId}-batters`}
                  value={gameBattingSize}
                  onChange={(e) =>
                    updateGame(selectedGameId, { battingSize: e.target.value })
                  }
                  className="w-full p-2.5 bg-surface border border-line text-xs font-bold rounded-lg outline-none focus:ring-2 focus:ring-[var(--team-primary)] cursor-pointer shadow-sm"
                >
                  <option value="roster">Roster</option>
                  <option value="9">9</option>
                  <option value="10">10</option>
                  <option value="11">11</option>
                </select>
              </div>
              {/* How much the bench fields in THIS game — pool play and a
                  bracket game are coached differently, so a game can depart
                  from the team's setting. Tournament-style games only: a Rec
                  game always rotates fairly and the engine never reads this
                  there. "Team default" stores nothing, so the game keeps
                  following Settings. */}
              {isTournamentGame && (
                <div className="w-full col-span-2 sm:col-span-3 md:col-span-2">
                  <label
                    htmlFor={`${fieldId}-playing-time`}
                    className="block text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-1.5"
                  >
                    Playing time
                  </label>
                  <select
                    id={`${fieldId}-playing-time`}
                    value={gamePlayingTimeOverride}
                    aria-describedby={`${fieldId}-playing-time-help`}
                    onChange={(e) =>
                      updateGame(selectedGameId, {
                        // undefined, not "": the field is removed from the
                        // game, so it follows the team setting again.
                        playingTime: e.target.value || undefined,
                      })
                    }
                    className="w-full p-2.5 bg-surface border border-line text-xs font-bold rounded-lg outline-none focus:ring-2 focus:ring-[var(--team-primary)] cursor-pointer shadow-sm"
                  >
                    <option value="">
                      Team default (
                      {playingTimeModeInfo(team.tournamentPlayingTime).label})
                    </option>
                    {PLAYING_TIME_MODES.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                  <p
                    id={`${fieldId}-playing-time-help`}
                    className="text-[10px] text-ink-3 font-medium mt-1.5 leading-snug"
                  >
                    {
                      playingTimeModeInfo(
                        effectivePlayingTimeMode(currentGame, team),
                      ).description
                    }
                    .
                  </p>
                </div>
              )}
            </div>
            {canEdit && (
              <div className="px-6 pb-6">
                <>
                  {/* Scrimmage toggle — when ON, the game stays on the schedule and is
                    fully playable, but counts toward NOTHING: record, stats,
                    defensive innings, bench equity, and engine seasonal fairness all
                    ignore it. */}
                  <div className="cc-card p-3 mt-3 flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() =>
                        updateGameAndSeasonStats(selectedGameId, {
                          isScrimmage: !isScrimmage,
                        })
                      }
                      className={`shrink-0 w-11 h-6 rounded-full transition-colors relative ${
                        isScrimmage ? "bg-[var(--team-primary)]" : "bg-line"
                      }`}
                      aria-label="Toggle scrimmage"
                    >
                      <span
                        className={`absolute top-0.5 w-5 h-5 bg-surface rounded-full shadow-sm transition-all ${
                          isScrimmage ? "left-5" : "left-0.5"
                        }`}
                      />
                    </button>
                    <div className="flex-1 min-w-0">
                      <div className="text-[11px] font-black uppercase tracking-widest text-ink">
                        Scrimmage {isScrimmage ? "ON" : "OFF"}
                      </div>
                      <div className="text-[10px] text-ink-2 font-medium leading-tight mt-0.5">
                        {isScrimmage
                          ? "Doesn't count toward record, stats, innings, or bench equity."
                          : "Off — this is a regular game that counts."}
                      </div>
                    </div>
                  </div>

                  {!isTournamentGame && (
                    <>
                      {/* Big Game toggle — when ON, the engine builds the strongest
                    possible defense (premium positions get strong players) and
                    automatically ignores seasonal fairness. */}
                      <div className="bg-warn-bg border border-line rounded-xl p-3 mt-3 flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() =>
                            updateGame(selectedGameId, {
                              isBigGame: !isBigGame,
                            })
                          }
                          className={`shrink-0 w-11 h-6 rounded-full transition-colors relative ${
                            isBigGame ? "bg-warnfg" : "bg-line"
                          }`}
                          aria-label="Toggle big game"
                        >
                          <span
                            className={`absolute top-0.5 w-5 h-5 bg-surface rounded-full shadow-sm transition-all ${
                              isBigGame ? "left-5" : "left-0.5"
                            }`}
                          />
                        </button>
                        <div className="flex-1 min-w-0">
                          <div className="text-[11px] font-black uppercase tracking-widest text-ink flex items-center gap-1.5">
                            <span aria-hidden>⭐</span>
                            Big Game {isBigGame ? "ON" : "OFF"}
                          </div>
                          <div className="text-[10px] text-ink-2 font-medium leading-tight mt-0.5">
                            {isBigGame
                              ? "Play your strongest for this game. Fairness is paused now, but the bench time still counts and gets made up in later Rec games."
                              : "Off — engine builds a normal lineup."}
                          </div>
                        </div>
                      </div>

                      {/* Seasonal fairness toggle — controls whether the engine applies
                    cumulative bench debt when generating this game's lineup. Default ON. */}
                      <div className="bg-warn-bg border border-line rounded-xl p-3 mt-3 flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() =>
                            updateGame(selectedGameId, {
                              applySeasonalFairness: !applySeasonalFairness,
                            })
                          }
                          disabled={isBigGame}
                          className={`shrink-0 w-11 h-6 rounded-full transition-colors relative ${
                            isBigGame
                              ? "bg-line cursor-not-allowed"
                              : applySeasonalFairness
                                ? "bg-win"
                                : "bg-line"
                          }`}
                          aria-label="Toggle even out playing time"
                        >
                          <span
                            className={`absolute top-0.5 w-5 h-5 bg-surface rounded-full shadow-sm transition-all ${
                              isBigGame || !applySeasonalFairness
                                ? "left-0.5"
                                : "left-5"
                            }`}
                          />
                        </button>
                        <div className="flex-1 min-w-0">
                          <div
                            className={`text-[11px] font-black uppercase tracking-widest ${
                              isBigGame ? "text-ink-3" : "text-ink"
                            }`}
                          >
                            Even Out Playing Time{" "}
                            {isBigGame
                              ? "(off — Big Game)"
                              : applySeasonalFairness
                                ? "ON"
                                : "OFF"}
                          </div>
                          <div
                            className={`text-[10px] font-medium leading-tight mt-0.5 ${
                              isBigGame ? "text-ink-3" : "text-ink-3"
                            }`}
                          >
                            {isBigGame
                              ? "Big Game mode is on — fairness is off automatically."
                              : applySeasonalFairness
                                ? "Kids with more bench time in past games will play more today."
                                : "Treat this game on its own — past games don't carry over."}
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </>
              </div>
            )}
          </GameDetailsDisclosure>

          {/* Scouting & stakes — tournament games only: opponent-strength
              read, head-to-head record, and the stakes framing when a stored
              tournament claims this game. Assistants see it read-only. */}
          <GameStakesPanel game={currentGame} />

          {/* Season Defense Balance — attendance-aware. For each present
                player, compares their actual defensive innings to the fair-
                share expected across the games they actually attended.
                Positive (red) = played more than fair, Negative (green) =
                played less. Absences are correctly excluded. */}
          {(() => {
            const imbalance = buildSeasonBenchImbalance(
              games,
              currentGame.id,
              players,
            );
            const rows = presentPlayers
              .map((p: any) => {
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
              .sort((a: any, b: any) => b.delta - a.delta);
            // Hide if everyone is within 1 inning of their fair share
            const anyImbalance = rows.some((r: any) => Math.abs(r.delta) >= 1);
            if (!anyImbalance) return null;
            return (
              <div className="cc-card p-3 mt-3">
                <div className="text-[10px] font-black uppercase tracking-widest text-ink-2 mb-2 flex items-center gap-2">
                  <Icons.Users className="w-3.5 h-3.5" />
                  Innings Played This Season
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-1.5">
                  {rows.map((r: any) => {
                    const rounded = Math.round(r.delta);
                    const isOver = rounded > 0;
                    const isUnder = rounded < 0;
                    return (
                      <div
                        key={r.player.id}
                        className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-[11px] border ${
                          isOver
                            ? "bg-loss-bg border-line"
                            : isUnder
                              ? "bg-win-bg border-line"
                              : "bg-surface border-line"
                        }`}
                      >
                        <span className="font-bold text-ink truncate">
                          {r.player.name.split(" ")[0]}
                        </span>
                        <span
                          className={`font-black tabular-nums shrink-0 ${
                            isOver
                              ? "text-loss"
                              : isUnder
                                ? "text-win"
                                : "text-ink-3"
                          }`}
                        >
                          {isOver
                            ? `+${rounded}`
                            : rounded === 0
                              ? "0"
                              : rounded}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="text-[10px] text-ink-3 italic font-medium mt-2">
                  Red = played more than the team average. Green = played less.
                  With the toggle on, green kids get more time today. Missed
                  games don&apos;t count against anyone.
                </div>
              </div>
            );
          })()}

          {/* Innings Played editor — only shown for Final games. Lets the
              coach trim down (e.g., game ended in 4 innings) or restore (if
              they trimmed too aggressively). Restore is only possible up to
              the longest version of the lineup the engine has produced. */}
          {canEdit &&
            currentGame.status === "final" &&
            currentGame.lineup?.length > 0 &&
            (() => {
              const longest =
                currentGame.originalLineup?.length > currentGame.lineup.length
                  ? currentGame.originalLineup
                  : currentGame.lineup;
              const maxInnings = longest.length;
              const currentInningsPlayed = currentGame.lineup.length;
              return (
                <div className="px-6 py-4 bg-warn-bg border-b border-warn-bg flex flex-col sm:flex-row sm:items-center gap-3">
                  <div className="flex items-center gap-2">
                    <Icons.Clock className="w-4 h-4 text-warnfg" />
                    <span className="text-[10px] font-extrabold uppercase tracking-widest text-warnfg">
                      Final Game Adjustments
                    </span>
                  </div>
                  <label className="inline-flex items-center gap-2 select-none">
                    <span className="text-[10px] font-black uppercase tracking-widest text-ink">
                      Innings Played:
                    </span>
                    <select
                      value={currentInningsPlayed}
                      onChange={(e) => {
                        const target = parseInt(e.target.value, 10);
                        if (!Number.isFinite(target) || target < 1) return;
                        if (target === currentInningsPlayed) return;
                        const updates: Record<string, any> = {};
                        if (target < currentInningsPlayed) {
                          if (!currentGame.originalLineup) {
                            updates.originalLineup = currentGame.lineup;
                          }
                          updates.lineup = currentGame.lineup.slice(0, target);
                        } else if (
                          currentGame.originalLineup &&
                          currentGame.originalLineup.length >= target
                        ) {
                          updates.lineup = currentGame.originalLineup.slice(
                            0,
                            target,
                          );
                        } else {
                          return; // can't restore beyond what we have
                        }
                        updateGame(selectedGameId, updates);
                      }}
                      className="text-[11px] font-bold p-1.5 bg-surface border border-amber-300 rounded-md outline-none focus:ring-2 focus:ring-amber-500 shadow-sm cursor-pointer tabular-nums"
                    >
                      {Array.from({ length: maxInnings }, (_, i) => i + 1).map(
                        (n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ),
                      )}
                    </select>
                  </label>
                  {currentGame.originalLineup &&
                    currentGame.originalLineup.length >
                      currentGame.lineup.length && (
                      <span className="text-[10px] font-bold text-warnfg uppercase tracking-widest">
                        (
                        {currentGame.originalLineup.length -
                          currentGame.lineup.length}{" "}
                        inning
                        {currentGame.originalLineup.length -
                          currentGame.lineup.length ===
                        1
                          ? ""
                          : "s"}{" "}
                        trimmed — restorable)
                      </span>
                    )}
                </div>
              );
            })()}
        </div>

        {editableLineup && (
          <div
            className="bg-surface shadow-sm border border-line print:border-none print:shadow-none rounded-2xl overflow-hidden"
            ref={lineupCardRef}
          >
            <div className="p-5 flex flex-col lg:flex-row justify-between items-center gap-4 print:hidden bg-surface border-b border-line">
              <div className="flex items-center gap-4">
                <div
                  className="p-2.5 rounded-full"
                  style={{ backgroundColor: `${primaryColor}15` }}
                >
                  <Icons.Clipboard
                    className="w-6 h-6"
                    style={{ color: primaryColor }}
                  />
                </div>
                <h2 className="t-h2">Starting Lineup</h2>
              </div>
              <div className="flex flex-wrap justify-center gap-3 items-center w-full lg:w-auto">
                <button
                  onClick={() =>
                    downloadLineupPdf({
                      game: { ...currentGame, lineup, battingLineup },
                      team,
                      formatDate: formatGameDateDisplay,
                      toast,
                    })
                  }
                  title="Download lineup as a PDF for emailing or texting"
                  className="tap-h text-xs bg-surface border border-line text-ink py-2.5 px-5 flex items-center gap-2 font-extrabold uppercase tracking-wider hover:bg-surface-2 transition-colors rounded-xl shadow-sm"
                >
                  <Icons.FileText className="w-4 h-4" /> PDF
                </button>
                <button
                  onClick={() =>
                    shareLineupCard({
                      game: { ...currentGame, lineup, battingLineup },
                      team,
                      formatDate: formatGameDateDisplay,
                      toast,
                    })
                  }
                  title="Share this lineup as a PNG image"
                  className="tap-h text-xs bg-surface border border-line text-ink py-2.5 px-5 flex items-center gap-2 font-extrabold uppercase tracking-wider hover:bg-surface-2 transition-colors rounded-xl shadow-sm"
                >
                  <Icons.Link className="w-4 h-4" /> Share
                </button>
                <button
                  onClick={() => window.print()}
                  className="tap-h text-xs bg-surface border border-line text-ink py-2.5 px-5 flex items-center gap-2 font-extrabold uppercase tracking-wider hover:bg-surface-2 transition-colors rounded-xl shadow-sm"
                >
                  <Icons.Printer className="w-4 h-4" /> Print
                </button>
                {canEdit && (
                  <button
                    onClick={saveCurrentGame}
                    className="tap-h text-xs py-2.5 px-6 font-black uppercase tracking-wider flex items-center gap-2 transition-transform hover:-translate-y-0.5 rounded-xl shadow-md text-white"
                    style={{ backgroundColor: primaryColor }}
                  >
                    {gameSaved ? (
                      <>
                        <Icons.Check className="w-4 h-4" /> Saved
                      </>
                    ) : (
                      <>
                        <Icons.Save className="w-4 h-4" /> Save Game Data
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>

            <div className="hidden print:flex p-6 border-b border-line items-center justify-center gap-4 bg-surface">
              {logoUrl && (
                <img
                  src={logoUrl}
                  alt="Team Logo"
                  className="w-24 h-24 object-contain drop-shadow-md"
                />
              )}
              <h2 className="text-3xl font-extrabold tracking-tighter text-ink">
                GAME VS {currentGame.opponent || "OPPONENT"}
              </h2>
            </div>

            <LineupGrid
              lineup={editableLineup}
              positions={getPositionsForInning(presentCount, gameDefenseSize)}
              swapSelection={canEdit ? swapSelection : null}
              onCellClick={canEdit ? handleCellClick : undefined}
            />

            {/* Relief options the tournament generator surfaced (pitch-count
                checked). The scripted starters/subs plan was removed — the
                editable lineup grid above is the source of truth. */}
            {tournamentPlan &&
              (tournamentPlan.reliefOptions || []).length > 0 && (
                <div className="p-6 border-t border-line/80 bg-transparent space-y-4">
                  {(tournamentPlan.reliefOptions || []).length > 0 && (
                    <div className="max-w-2xl">
                      <div className="t-eyebrow text-ink-3 mb-1.5">
                        Relief options (pitch-count checked)
                      </div>
                      <ul className="flex flex-wrap gap-2">
                        {tournamentPlan.reliefOptions.map((r: any) => (
                          <li
                            key={r.id}
                            className="bg-surface border border-line rounded-full px-3 py-1.5 text-xs font-bold text-ink flex items-center gap-2"
                          >
                            {r.name}
                            <span
                              className={`font-black uppercase tracking-widest text-[10px] ${
                                r.status === "ready"
                                  ? "text-win"
                                  : r.status === "maxed"
                                    ? "text-loss"
                                    : "text-ink-3"
                              }`}
                            >
                              {r.status === "resting" &&
                              r.daysUntilReady != null
                                ? `rests ${r.daysUntilReady}d`
                                : r.status}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

            {battingLineup && (
              <div className="p-6 border-t border-line/80 print:hidden bg-transparent">
                <div className="flex items-center gap-3 mb-6 pb-4 border-b border-line/50">
                  <div className="p-2 rounded-full bg-surface border border-line shadow-sm">
                    <Icons.Bat className="w-5 h-5 text-ink-2" />
                  </div>
                  <h3 className="t-h3">Batting Order</h3>
                </div>
                {/* The drag affordance is desktop-only: a touch never fires
                    HTML5 drag events, so a phone would be promised something
                    that can't happen. The arrows work everywhere. */}
                <p className="hidden sm:block -mt-3 mb-4 text-[11px] font-bold text-ink-3">
                  Drag a batter to move them in the order, or use the arrows.
                </p>
                <div className="flex flex-col gap-3 max-w-2xl">
                  {battingLineup.map((p: any, idx: any) => {
                    // Slim lineup entry → roster player for the stat line
                    // (departed players simply have no stats to show).
                    const stats = p ? rosterById.get(p.id)?.stats : undefined;
                    const hasBattingStats =
                      !!stats &&
                      ((stats.pa ?? 0) > 0 ||
                        (stats.ab ?? 0) > 0 ||
                        (stats.ops ?? 0) > 0 ||
                        (stats.avg ?? 0) > 0 ||
                        (stats.contact ?? 0) > 0);
                    // PA only shows once a stat line actually carries it —
                    // lines imported before PA was read have none, and a
                    // guessed plate-appearance count would be worse than a
                    // missing one.
                    const pa =
                      typeof stats?.pa === "number" && Number.isFinite(stats.pa)
                        ? stats.pa
                        : undefined;
                    const dragging = batterDrag?.from === idx;
                    const dropTarget =
                      !!batterDrag &&
                      batterDrag.over === idx &&
                      batterDrag.from !== idx;
                    return (
                      <div
                        key={p?.id ?? `batter_${idx}`}
                        draggable
                        onDragStart={(e) => {
                          // Firefox refuses to start a drag with no payload,
                          // and the slot rides along so a drop still knows
                          // where the batter came from.
                          e.dataTransfer?.setData("text/plain", String(idx));
                          if (e.dataTransfer)
                            e.dataTransfer.effectAllowed = "move";
                          setBatterDrag({ from: idx, over: idx });
                        }}
                        onDragOver={(e) => {
                          if (!batterDrag) return;
                          // Without preventDefault the browser refuses the
                          // drop outright.
                          e.preventDefault();
                          if (e.dataTransfer)
                            e.dataTransfer.dropEffect = "move";
                          if (batterDrag.over !== idx)
                            setBatterDrag({ from: batterDrag.from, over: idx });
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          const from = batterDrag
                            ? batterDrag.from
                            : Number(e.dataTransfer?.getData("text/plain"));
                          setBatterDrag(null);
                          if (Number.isInteger(from)) reorderBatter(from, idx);
                        }}
                        onDragEnd={() => setBatterDrag(null)}
                        className={`bg-surface border p-2.5 shadow-sm rounded-xl transition-all hover:shadow-md hover:bg-surface-2 sm:cursor-grab sm:active:cursor-grabbing ${
                          dragging
                            ? "border-line opacity-40"
                            : dropTarget
                              ? "border-team-primary ring-2 ring-team-primary/40"
                              : "border-line"
                        }`}
                      >
                        <div className="flex items-center gap-4">
                          <span
                            className="hidden sm:flex shrink-0 -mr-2 text-ink-3"
                            title="Drag to reorder"
                            aria-hidden="true"
                          >
                            <Icons.Grip className="w-4 h-4" />
                          </span>
                          <div className="flex flex-col items-center gap-1 text-ink-3 border-r border-line/50 pr-3 mr-1">
                            <button
                              onClick={() => moveBatter(idx, -1)}
                              disabled={idx === 0}
                              aria-label={`Move ${p?.name ?? "batter"} up in the order`}
                              title="Move up"
                              className="tap p-1 hover:bg-surface-2 hover:text-team-primary rounded disabled:opacity-30 transition-colors"
                            >
                              <Icons.ChevronUp className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => moveBatter(idx, 1)}
                              disabled={idx === battingLineup.length - 1}
                              aria-label={`Move ${p?.name ?? "batter"} down in the order`}
                              title="Move down"
                              className="tap p-1 hover:bg-surface-2 hover:text-team-primary rounded disabled:opacity-30 transition-colors"
                            >
                              <Icons.ChevronDown className="w-4 h-4" />
                            </button>
                          </div>

                          <div
                            className="w-10 h-10 shrink-0 flex items-center justify-center font-black text-sm rounded-lg shadow-inner"
                            style={{
                              backgroundColor: `${primaryColor}15`,
                              // Contrast-adjusted team ink — the raw team hex
                              // vanishes on the dark surface when the team
                              // color is dark.
                              color: "var(--team-ink)",
                            }}
                          >
                            {idx + 1}
                          </div>
                          <div className="flex-1 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 pl-1 pr-3">
                            <button
                              type="button"
                              onClick={() =>
                                openPlayerProfile && openPlayerProfile(p.id)
                              }
                              className="flex-1 text-sm font-black text-ink text-left hover:text-team-primary transition-colors cursor-pointer truncate"
                            >
                              {p.name}
                            </button>
                            {hasBattingStats && (
                              <div className="text-[10px] font-extrabold text-ink-3 uppercase tracking-widest flex flex-wrap items-center gap-x-3 gap-y-1 bg-surface px-3 py-1.5 border border-line rounded-lg">
                                {pa !== undefined && (
                                  <>
                                    <span>
                                      PA:{" "}
                                      <span className="text-ink">
                                        {Math.round(pa)}
                                      </span>
                                    </span>
                                    <span className="text-ink-3">|</span>
                                  </>
                                )}
                                <span>
                                  {stats?.h || 0}/{stats?.ab || 0}
                                </span>
                                <span className="text-ink-3">|</span>
                                <span>
                                  AVG:{" "}
                                  <span className="text-ink">
                                    {formatStat(stats?.avg)}
                                  </span>
                                </span>
                                <span className="text-ink-3">|</span>
                                <span>
                                  OPS:{" "}
                                  <span className="text-ink">
                                    {formatStat(stats?.ops)}
                                  </span>
                                </span>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {canEdit && (
          <GameActionBar
            game={currentGame}
            presentCount={presentCount}
            onLineupAction={markLineupAction}
          />
        )}
      </div>
    );
  }

  // Schedule list view
  return (
    <div>
      <div className="pb-4 mb-1 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 border-b border-line">
        <div className="flex items-center gap-4 shrink-0">
          <div
            className="p-2.5 rounded-full"
            style={{ backgroundColor: `${primaryColor}15` }}
          >
            <Icons.Calendar
              className="w-6 h-6"
              style={{ color: primaryColor }}
            />
          </div>
          <h2 className="t-h2 flex items-center gap-3">
            Schedule <HelpTip topicId="add-games" label="About the schedule" />
          </h2>
        </div>
        {/* Wraps from sm up: the record and four actions on one unbreakable
            row ran ~280px past the edge of a portrait tablet. */}
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-end gap-3 w-full sm:w-auto sm:flex-1 sm:min-w-0">
          {(record.wins > 0 || record.losses > 0 || record.ties > 0) && (
            <RecordBadge record={record} variant="full" />
          )}
          {canEdit && (
            <button
              onClick={() => navigate("/schedule/import")}
              className="tap-h w-full sm:w-auto py-2.5 px-5 flex items-center justify-center gap-2 text-xs font-black uppercase tracking-wider transition-transform hover:-translate-y-0.5 rounded-xl shadow-sm whitespace-nowrap bg-surface border border-line-strong text-ink hover:bg-surface-2"
            >
              <Icons.Upload className="w-4 h-4" /> Import Schedule
            </button>
          )}
          <button
            onClick={() => navigate("/schedule/week")}
            className="tap-h w-full sm:w-auto py-2.5 px-5 flex items-center justify-center gap-2 text-xs font-black uppercase tracking-wider transition-transform hover:-translate-y-0.5 rounded-xl shadow-sm whitespace-nowrap bg-surface border border-line-strong text-ink hover:bg-surface-2"
            title="Weekly rotation planner — every game grouped by week, with cross-game pitch planning"
          >
            <Icons.Calendar className="w-4 h-4" /> Week Planner
          </button>
          {canEdit && (
            <button
              onClick={() => navigate("/lineup/what-if")}
              className="tap-h w-full sm:w-auto py-2.5 px-5 flex items-center justify-center gap-2 text-xs font-black uppercase tracking-wider transition-transform hover:-translate-y-0.5 rounded-xl shadow-sm whitespace-nowrap bg-surface border border-line-strong text-ink hover:bg-surface-2"
            >
              <Icons.Bat className="w-4 h-4" /> What-If
            </button>
          )}
          {canEdit && (
            <button
              onClick={() => setIsAddingGame(true)}
              className="tap-h w-full sm:w-auto py-2.5 px-5 flex items-center justify-center gap-2 text-xs font-black uppercase tracking-wider transition-transform hover:-translate-y-0.5 rounded-xl shadow-md whitespace-nowrap"
              style={{ backgroundColor: primaryColor, color: tertiaryColor }}
            >
              <Icons.Plus className="w-4 h-4" /> Add Game
            </button>
          )}
        </div>
      </div>
      {isAddingGame && (
        <div className="p-5 bg-surface border-b border-white/30 flex flex-col sm:flex-row gap-3">
          <input
            aria-label="Game date"
            type="date"
            value={newGameForm.date}
            onChange={(e) =>
              setNewGameForm({ ...newGameForm, date: e.target.value })
            }
            className="p-2.5 bg-surface border border-line rounded-xl text-sm font-bold outline-none focus:ring-2 focus:ring-[var(--team-primary)] flex-1 shadow-inner"
          />
          <input
            type="time"
            aria-label="Game time"
            value={newGameForm.time}
            onChange={(e) =>
              setNewGameForm({ ...newGameForm, time: e.target.value })
            }
            className="p-2.5 bg-surface border border-line rounded-xl text-sm font-bold outline-none focus:ring-2 focus:ring-[var(--team-primary)] shadow-inner"
          />
          <input
            aria-label="Opponent name"
            type="text"
            value={newGameForm.opponent}
            onChange={(e) =>
              setNewGameForm({ ...newGameForm, opponent: e.target.value })
            }
            placeholder="Opponent Name"
            className="p-2.5 bg-surface border border-line rounded-xl text-sm font-bold outline-none focus:ring-2 focus:ring-[var(--team-primary)] flex-1 uppercase shadow-inner"
          />
          <input
            aria-label="Field or location"
            type="text"
            value={newGameForm.location}
            onChange={(e) =>
              setNewGameForm({ ...newGameForm, location: e.target.value })
            }
            placeholder="Field / Location"
            className="p-2.5 bg-surface border border-line rounded-xl text-sm font-bold outline-none focus:ring-2 focus:ring-[var(--team-primary)] flex-1 shadow-inner"
          />
          <select
            aria-label="Game rules"
            value={newGameForm.leagueRuleSet}
            onChange={(e) => {
              const newLeague = e.target.value;
              const allowed = allowedPitchingFormats(newLeague, teamAge);
              setNewGameForm({
                ...newGameForm,
                leagueRuleSet: newLeague,
                pitchingFormat: allowed.includes(newGameForm.pitchingFormat)
                  ? newGameForm.pitchingFormat
                  : allowed[0],
              });
            }}
            className="p-2.5 bg-surface border border-line rounded-xl text-sm font-bold outline-none focus:ring-2 focus:ring-[var(--team-primary)] cursor-pointer shadow-sm"
          >
            <option value="USSSA">Tournament</option>
            <option value="NKB">Rec</option>
          </select>
          {(() => {
            const allowedFormats = allowedPitchingFormats(
              newGameForm.leagueRuleSet,
              teamAge,
            );
            // One legal format for this league + age (9U+ is always kid
            // pitch) — no dropdown, just the fact.
            if (allowedFormats.length === 1) {
              return (
                <div className="p-2.5 bg-surface border border-line rounded-xl text-sm font-bold text-ink-2 shadow-sm">
                  {allowedFormats[0]}
                </div>
              );
            }
            return (
              <select
                aria-label="Pitching format"
                value={newGameForm.pitchingFormat}
                onChange={(e) =>
                  setNewGameForm({
                    ...newGameForm,
                    pitchingFormat: e.target.value,
                  })
                }
                className="p-2.5 bg-surface border border-line rounded-xl text-sm font-bold outline-none focus:ring-2 focus:ring-[var(--team-primary)] cursor-pointer shadow-sm"
              >
                {allowedFormats.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            );
          })()}
          <label className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-ink whitespace-nowrap px-1">
            <input
              type="checkbox"
              checked={newGameForm.isHome}
              onChange={(e) =>
                setNewGameForm({
                  ...newGameForm,
                  isHome: e.target.checked,
                })
              }
              className="w-4 h-4 accent-[var(--team-primary)]"
            />
            Home
          </label>
          <label className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-ink whitespace-nowrap px-1">
            <input
              type="checkbox"
              checked={newGameForm.isScrimmage}
              onChange={(e) =>
                setNewGameForm({
                  ...newGameForm,
                  isScrimmage: e.target.checked,
                })
              }
              className="w-4 h-4 accent-[var(--team-primary)]"
            />
            Scrimmage
          </label>
          <button
            onClick={() => addGame(newGameForm)}
            className="tap-h font-black uppercase tracking-widest text-xs px-6 py-2.5 rounded-lg shadow-md transition-opacity hover:opacity-90 flex items-center justify-center gap-2"
            style={{
              backgroundColor: "var(--team-primary)",
              color: "var(--team-on-primary)",
            }}
          >
            <Icons.Save className="w-4 h-4" /> Save
          </button>
          <button
            onClick={() => setIsAddingGame(false)}
            className="tap-h bg-surface hover:bg-surface-2 text-ink font-bold uppercase tracking-widest text-xs px-6 py-2.5 rounded-lg shadow-sm border border-line transition-colors flex items-center justify-center"
          >
            Cancel
          </button>
        </div>
      )}
      {/* Stored tournaments + "name this tournament" suggestions. */}
      <TournamentsSection />
      {/* Desktop control-panel: game list left + season-summary rail right.
          On lg+ the list is flex-1 and the rail is a fixed-width sidebar. */}
      <div className="lg:flex lg:items-start lg:gap-6 mt-4">
        <div className="lg:flex-1 lg:min-w-0 p-0 border border-line rounded-2xl overflow-hidden">
          {games.length === 0 ? (
            <EmptyState
              glyph="📅"
              title="No Games Scheduled"
              body="Add a game manually or head to Settings to import your schedule."
              {...(canEdit
                ? {
                    action: "Add Your First Game",
                    onAction: () => setIsAddingGame(true),
                  }
                : {})}
            />
          ) : (
            <div className="flex flex-col">
              {sortedGames.map((game) => {
                const status = game.status || "scheduled";
                const isFinal = isGameFinalized(game);
                const isPostponed = status === "postponed";
                const teamScoreNum = Number(game.teamScore);
                const oppScoreNum = Number(game.opponentScore);
                const result = isFinal
                  ? teamScoreNum > oppScoreNum
                    ? "win"
                    : teamScoreNum < oppScoreNum
                      ? "loss"
                      : "tie"
                  : null;
                const isEnteringScore = scoringGameId === game.id;
                const isToday = game.date === todayStr;
                const canStartInGame =
                  isToday && !isPostponed && !isFinal && game.lineup;
                const [gy, gm, gd] = (game.date || "").split("-");
                const moDate = gy
                  ? new Date(Number(gy), Number(gm) - 1, Number(gd))
                  : null;
                const mo = moDate
                  ? moDate
                      .toLocaleDateString(undefined, { month: "short" })
                      .toUpperCase()
                  : "";
                const dnum = gd ? String(Number(gd)) : "";

                const isDesktopPreview = desktopPreviewId === game.id;
                return (
                  <div
                    key={game.id}
                    className={`relative border-b border-line transition-colors hover:bg-surface-2 ${
                      isPostponed ? "opacity-60" : ""
                    } ${isDesktopPreview ? "lg:bg-surface-2" : ""}`}
                  >
                    {/* Left accent edge: today's game uses team primary; desktop-selected uses a secondary accent. */}
                    <div
                      className="absolute inset-y-0 left-0 w-1"
                      style={{
                        backgroundColor: isToday
                          ? "var(--team-primary)"
                          : isDesktopPreview
                            ? "var(--color-line-strong)"
                            : "transparent",
                      }}
                    />
                    {/* Invisible desktop click target over the info area to set the preview panel. */}
                    <button
                      className="hidden lg:block absolute inset-0 z-0 cursor-pointer bg-transparent border-0"
                      aria-label={`Preview ${game.opponent}`}
                      tabIndex={-1}
                      onClick={() =>
                        setDesktopPreviewId(isDesktopPreview ? null : game.id)
                      }
                    />
                    <div className="relative z-10 py-3.5 pl-5 pr-1 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                      <div className="flex items-start gap-4 sm:gap-5 min-w-0">
                        {/* Scoreboard-style date block */}
                        <div className="shrink-0 w-11 text-center rounded-md border border-line overflow-hidden">
                          <div
                            className="text-[8px] font-black uppercase tracking-widest py-0.5"
                            style={{
                              backgroundColor: "var(--team-primary)",
                              color: "var(--team-on-primary)",
                            }}
                          >
                            {mo}
                          </div>
                          <div className="text-xl font-black tabular-nums text-ink py-0.5 bg-surface">
                            {dnum}
                          </div>
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2 mb-1.5">
                            {isToday && !isFinal && !isPostponed && (
                              <span
                                className="t-chip px-2 py-1 rounded-md text-white"
                                style={{
                                  backgroundColor: "var(--team-primary)",
                                  color: "var(--team-on-primary)",
                                }}
                              >
                                Today
                              </span>
                            )}
                            <h3 className="text-base sm:text-lg font-extrabold tracking-tight leading-tight text-ink">
                              {game.isHome === false ? "@ " : "VS. "}
                              {game.opponent}
                            </h3>
                            {game.isScrimmage && (
                              <span className="t-chip bg-surface-2 text-ink-2 px-2 py-1 rounded-md border border-line-strong">
                                Scrimmage
                              </span>
                            )}
                            {isFinal ? (
                              <span
                                className={`t-chip px-2.5 py-1 rounded-md border tabular-nums ${
                                  result === "win"
                                    ? "bg-win-bg text-win border-line"
                                    : result === "loss"
                                      ? "bg-loss-bg text-loss border-line"
                                      : "bg-warn-bg text-warnfg border-line"
                                }`}
                              >
                                {result === "win"
                                  ? "W"
                                  : result === "loss"
                                    ? "L"
                                    : "T"}{" "}
                                {game.teamScore}-{game.opponentScore}
                              </span>
                            ) : isPostponed ? (
                              <span className="t-chip bg-surface-2 text-ink px-2.5 py-1 rounded-md border border-line-strong">
                                Postponed
                              </span>
                            ) : game.lineup ? (
                              <>
                                <span className="t-chip bg-win-bg text-win px-2 py-1 rounded-md border border-line">
                                  Lineup Ready
                                </span>
                              </>
                            ) : (
                              <span className="t-chip bg-warn-bg text-warnfg px-2 py-1 rounded-md border border-line">
                                Lineup Needed
                              </span>
                            )}
                          </div>
                          <MetaRow className="text-[11px] font-bold text-ink-3 uppercase tracking-widest">
                            <>
                              <Icons.Clock className="w-3.5 h-3.5 shrink-0" />
                              <span className="whitespace-nowrap">
                                {formatGameDateDisplay(game.date)}
                              </span>
                              {isoInstantToLocalTime(game.startUtc) && (
                                <>
                                  <span>·</span>
                                  <span className="whitespace-nowrap">
                                    {isoInstantToLocalTime(game.startUtc)}
                                  </span>
                                </>
                              )}
                            </>
                            <span className="whitespace-nowrap">
                              {leagueRuleSetLabel(
                                game.leagueRuleSet || leagueRuleSet,
                              )}{" "}
                              {game.pitchingFormat || pitchingFormat}
                            </span>
                            {game.location && (
                              <span className="normal-case tracking-normal">
                                {String(game.location).split("\n")[0]}
                              </span>
                            )}
                            {tournamentByGameId.has(game.id) && (
                              <span
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded normal-case tracking-normal text-[10px] font-black"
                                style={{
                                  backgroundColor: "var(--team-primary-15)",
                                  color: "var(--team-ink)",
                                }}
                                title="Part of a tournament (pool + bracket on the same weekend)"
                              >
                                <Icons.Pitch className="w-3 h-3" />
                                {tournamentByGameId.get(game.id)}
                              </span>
                            )}
                          </MetaRow>

                          <div className="mt-2 flex flex-wrap items-center gap-3">
                            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={isPostponed}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  if (checked) {
                                    postponeGame(game.id);
                                    if (scoringGameId === game.id)
                                      setScoringGameId(null);
                                  } else {
                                    updateGame(game.id, {
                                      status: "scheduled",
                                    });
                                  }
                                }}
                                className="w-4 h-4 rounded border-line-strong cursor-pointer"
                              />
                              <span className="text-[10px] font-black uppercase tracking-widest text-ink-2">
                                Postponed
                              </span>
                            </label>
                            {isPostponed && (
                              <label className="inline-flex items-center gap-2 select-none">
                                <span className="text-[10px] font-black uppercase tracking-widest text-ink-2">
                                  Reschedule:
                                </span>
                                <input
                                  type="date"
                                  value={normalizeDateToIso(game.date) || ""}
                                  onChange={(e) => {
                                    const newDate = e.target.value;
                                    if (!newDate) return;
                                    // Setting a new date on a postponed game implicitly un-postpones it
                                    updateGame(game.id, {
                                      date: newDate,
                                      status: "scheduled",
                                    });
                                  }}
                                  className="text-[11px] font-bold p-1.5 bg-surface border border-line-strong rounded-md outline-none focus:ring-2 focus:ring-[var(--team-primary)] shadow-sm cursor-pointer"
                                />
                              </label>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-stretch gap-2 sm:gap-3 w-full sm:w-auto flex-wrap justify-end">
                        {(canEdit || game.lineup) && (
                          <button
                            onClick={() => {
                              setSelectedGameId(game.id);
                              setOpponentName(game.opponent);
                              setLineup(game.lineup || null);
                              setBattingLineup(game.battingLineup || null);
                              setCurrentGameAttendance(game.attendance || {});
                            }}
                            className="tap-h flex-1 sm:flex-none min-w-[6rem] text-xs px-3 sm:px-4 py-2.5 bg-surface text-ink border border-line font-black uppercase tracking-wider flex items-center justify-center gap-2 hover:bg-surface-2 transition-colors rounded-xl shadow-sm whitespace-nowrap"
                          >
                            {!canEdit ? (
                              <Icons.Clipboard className="w-4 h-4" />
                            ) : game.lineup ? (
                              <Icons.Edit className="w-4 h-4" />
                            ) : (
                              <Icons.Clipboard className="w-4 h-4" />
                            )}{" "}
                            {!canEdit
                              ? "Gameplan"
                              : game.lineup
                                ? "Edit Game"
                                : "Plan Game"}
                          </button>
                        )}
                        {game.lineup && (
                          <Link
                            to={`/schedule/game/${game.id}/lineup`}
                            title="Open the saved lineup read-only — nothing here can change it"
                            className="tap-h flex-1 sm:flex-none min-w-[6rem] text-xs px-3 sm:px-4 py-2.5 bg-surface text-ink border border-line font-black uppercase tracking-wider flex items-center justify-center gap-2 hover:bg-surface-2 transition-colors rounded-xl shadow-sm whitespace-nowrap"
                          >
                            <Icons.Eye className="w-4 h-4" />{" "}
                            {/* Three actions already compete for this row on
                                a phone; the short label keeps each of them
                                readable instead of squeezing out the icons. */}
                            <span className="sm:hidden">View</span>
                            <span className="hidden sm:inline">
                              View Lineup
                            </span>
                          </Link>
                        )}
                        {canStartInGame && (
                          <button
                            onClick={() => {
                              setInGameSelection(null);
                              setInGameId(game.id);
                            }}
                            className="tap-h flex-1 sm:flex-none min-w-[6rem] text-xs px-3 sm:px-4 py-2.5 bg-green-600 hover:bg-green-700 text-white font-black uppercase tracking-wider flex items-center justify-center gap-2 transition-transform hover:-translate-y-0.5 rounded-xl shadow-md whitespace-nowrap"
                          >
                            <Icons.Refresh className="w-4 h-4" /> In-Game
                          </button>
                        )}
                        {!isPostponed && canEdit && (
                          <button
                            onClick={() =>
                              setScoringGameId(isEnteringScore ? null : game.id)
                            }
                            className={`tap-h flex-1 sm:flex-none min-w-[6rem] text-xs px-3 sm:px-4 py-2.5 font-black uppercase tracking-wider flex items-center justify-center gap-2 transition-colors rounded-xl shadow-sm border whitespace-nowrap ${
                              isFinal
                                ? "bg-surface text-ink border-line hover:bg-surface-2"
                                : "text-white border-transparent hover:-translate-y-0.5"
                            }`}
                            style={
                              !isFinal
                                ? {
                                    backgroundColor: primaryColor,
                                    color: tertiaryColor,
                                  }
                                : {}
                            }
                          >
                            <Icons.FileText className="w-4 h-4" />{" "}
                            {isFinal ? "Edit Score" : "Final Score"}
                          </button>
                        )}
                        {canEdit && isFinal && (
                          <label
                            // sr-only (not display:none) keeps the input in
                            // the tab order, like every other import button;
                            // the ring shows where focus is, since the input
                            // itself can't be seen.
                            className="relative flex-1 sm:flex-none min-w-[6rem] text-xs px-3 sm:px-4 py-2.5 bg-surface text-ink border border-line font-black uppercase tracking-wider flex items-center justify-center gap-2 hover:bg-surface-2 transition-colors rounded-xl shadow-sm whitespace-nowrap cursor-pointer focus-within:ring-2 focus-within:ring-[var(--team-primary)]"
                            title={
                              game.isScrimmage
                                ? "Attach this scrimmage's stat line. It stays on the game — scrimmages never count toward season totals."
                                : "Attach this game's stat line — upload the GameChanger CSV filtered to just this game. Season totals re-sum from your game lines."
                            }
                          >
                            <input
                              type="file"
                              accept=".csv,text/csv"
                              className="sr-only"
                              onChange={(e) => uploadGameStatsCsv(game.id, e)}
                            />
                            <Icons.Upload className="w-4 h-4" />{" "}
                            {game.playerStats
                              ? "Re-Import Stats"
                              : "Import Stats"}
                          </label>
                        )}
                        {canEdit && (
                          <button
                            onClick={() => deleteSavedGame(game.id)}
                            aria-label="Delete game"
                            className="tap shrink-0 flex items-center justify-center text-ink-3 hover:text-loss bg-surface border border-line hover:border-line hover:bg-loss-bg p-3 transition-colors rounded-xl shadow-sm"
                          >
                            <Icons.Trash className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                    {isEnteringScore && !isPostponed && (
                      <ScoreEditor
                        game={game}
                        primaryColor={primaryColor}
                        tertiaryColor={tertiaryColor}
                        onSave={(ts: any, os: any, inningsPlayed: any) => {
                          finalizeGame(game.id, ts, os, inningsPlayed);
                          // A score entered on a game that already carries
                          // an imported box score (cleared earlier, now
                          // final again) brings its lines back into the
                          // season.
                          resyncSeasonStats(game.id, {
                            teamScore: Number(ts),
                            opponentScore: Number(os),
                            status: "final",
                          });
                          setScoringGameId(null);
                        }}
                        onClear={() => {
                          updateGameAndSeasonStats(game.id, {
                            teamScore: null,
                            opponentScore: null,
                            status: "scheduled",
                          });
                          setScoringGameId(null);
                        }}
                        onCancel={() => setScoringGameId(null)}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <ScheduleCalendarCard games={sortedGames} />
        </div>

        {/* Desktop season-summary rail — hidden on mobile/tablet */}
        {(() => {
          const finalGames = sortedGames.filter((g: any) => isGameFinalized(g));
          const upcomingGames = sortedGames.filter(
            (g: any) =>
              !isGameFinalized(g) && (g.status || "scheduled") !== "postponed",
          );
          const nextGame = upcomingGames[0] ?? null;
          const lineupReadyCount = upcomingGames.filter(
            (g: any) => !!g.lineup,
          ).length;
          const lineupNeededCount = upcomingGames.filter(
            (g: any) => !g.lineup,
          ).length;
          const postponedCount = sortedGames.filter(
            (g: any) => (g.status || "scheduled") === "postponed",
          ).length;

          const previewGame = desktopPreviewId
            ? (sortedGames.find((g: any) => g.id === desktopPreviewId) ?? null)
            : null;

          return (
            <aside className="hidden lg:flex lg:flex-col lg:w-72 lg:shrink-0 gap-4">
              {previewGame ? (
                /* ── Game detail panel ── */
                (() => {
                  const pg = previewGame;
                  const pgStatus = pg.status || "scheduled";
                  const pgFinal = isGameFinalized(pg);
                  const pgPostponed = pgStatus === "postponed";
                  const pgIsToday = pg.date === todayStr;
                  const pgResult = pgFinal
                    ? Number(pg.teamScore) > Number(pg.opponentScore)
                      ? "win"
                      : Number(pg.teamScore) < Number(pg.opponentScore)
                        ? "loss"
                        : "tie"
                    : null;
                  const pgCanStartInGame =
                    pgIsToday && !pgPostponed && !pgFinal && pg.lineup;
                  return (
                    <>
                      {/* Header with close */}
                      <div className="border border-line rounded-2xl bg-surface p-5">
                        <div className="flex items-start justify-between gap-2 mb-4">
                          <div>
                            <p className="text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-1">
                              Game Detail
                            </p>
                            <h3 className="t-h3 leading-tight">
                              {pg.isHome === false ? "@ " : "vs. "}
                              {pg.opponent}
                            </h3>
                          </div>
                          <button
                            onClick={() => setDesktopPreviewId(null)}
                            className="tap shrink-0 p-1.5 rounded-lg hover:bg-surface-2 text-ink-3 hover:text-ink transition-colors"
                            aria-label="Close preview"
                          >
                            <Icons.X className="w-4 h-4" />
                          </button>
                        </div>

                        {/* Status chip row */}
                        <div className="flex flex-wrap gap-2 mb-4">
                          {pgIsToday && !pgFinal && !pgPostponed && (
                            <span
                              className="t-chip px-2.5 py-1 rounded-md text-[10px] font-black uppercase tracking-wider"
                              style={{
                                backgroundColor: primaryColor,
                                color: tertiaryColor,
                              }}
                            >
                              Today
                            </span>
                          )}
                          {pgFinal && pgResult && (
                            <span
                              className={`t-chip px-2.5 py-1 rounded-md border text-[10px] font-black uppercase tracking-wider tabular-nums ${
                                pgResult === "win"
                                  ? "bg-win-bg text-win border-line"
                                  : pgResult === "loss"
                                    ? "bg-loss-bg text-loss border-line"
                                    : "bg-warn-bg text-warnfg border-line"
                              }`}
                            >
                              {pgResult === "win"
                                ? "W"
                                : pgResult === "loss"
                                  ? "L"
                                  : "T"}{" "}
                              {pg.teamScore}-{pg.opponentScore}
                            </span>
                          )}
                          {pgPostponed && (
                            <span className="t-chip bg-surface-2 text-ink px-2.5 py-1 rounded-md border border-line-strong text-[10px] font-black uppercase tracking-wider">
                              Postponed
                            </span>
                          )}
                          {!pgFinal &&
                            !pgPostponed &&
                            (pg.lineup ? (
                              <span className="t-chip bg-win-bg text-win px-2.5 py-1 rounded-md border border-line text-[10px] font-black uppercase tracking-wider">
                                Lineup Ready
                              </span>
                            ) : (
                              <span className="t-chip bg-warn-bg text-warnfg px-2.5 py-1 rounded-md border border-line text-[10px] font-black uppercase tracking-wider">
                                Lineup Needed
                              </span>
                            ))}
                          {pg.isScrimmage && (
                            <span className="t-chip bg-surface-2 text-ink-2 px-2.5 py-1 rounded-md border border-line-strong text-[10px] font-black uppercase tracking-wider">
                              Scrimmage
                            </span>
                          )}
                        </div>

                        {/* Detail rows */}
                        <div className="space-y-2 text-xs">
                          <div className="flex items-center gap-2 text-ink-2">
                            <Icons.Clock className="w-3.5 h-3.5 shrink-0 text-ink-3" />
                            <span className="font-bold">
                              {formatGameDateDisplay(pg.date)}
                              {isoInstantToLocalTime(pg.startUtc) && (
                                <> · {isoInstantToLocalTime(pg.startUtc)}</>
                              )}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-ink-2">
                            <Icons.FileText className="w-3.5 h-3.5 shrink-0 text-ink-3" />
                            <span className="font-bold">
                              {leagueRuleSetLabel(
                                pg.leagueRuleSet || leagueRuleSet,
                              )}
                              {" · "}
                              {pg.pitchingFormat || pitchingFormat}
                            </span>
                          </div>
                          {pg.location && (
                            <div className="flex items-start gap-2 text-ink-2">
                              <Icons.Pitch className="w-3.5 h-3.5 shrink-0 text-ink-3 mt-0.5" />
                              <span className="font-bold">
                                {String(pg.location).split("\n")[0]}
                              </span>
                            </div>
                          )}
                          {pg.lineup && (
                            <div className="flex items-center gap-2 text-ink-2">
                              <Icons.Users className="w-3.5 h-3.5 shrink-0 text-ink-3" />
                              <span className="font-bold">
                                {pg.lineup.length} inning
                                {pg.lineup.length !== 1 ? "s" : ""} planned
                              </span>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Action buttons */}
                      <div className="flex flex-col gap-2">
                        {(canEdit || pg.lineup) && (
                          <button
                            onClick={() => {
                              setSelectedGameId(pg.id);
                              setOpponentName(pg.opponent);
                              setLineup(pg.lineup || null);
                              setBattingLineup(pg.battingLineup || null);
                              setCurrentGameAttendance(pg.attendance || {});
                            }}
                            className="tap-h w-full py-2.5 px-4 flex items-center justify-center gap-2 text-xs font-black uppercase tracking-wider rounded-xl shadow-sm border border-line bg-surface text-ink hover:bg-surface-2 transition-colors whitespace-nowrap"
                          >
                            {!canEdit ? (
                              <Icons.Clipboard className="w-4 h-4" />
                            ) : pg.lineup ? (
                              <Icons.Edit className="w-4 h-4" />
                            ) : (
                              <Icons.Clipboard className="w-4 h-4" />
                            )}
                            {!canEdit
                              ? "Gameplan"
                              : pg.lineup
                                ? "Edit Game"
                                : "Plan Game"}
                          </button>
                        )}
                        {pg.lineup && (
                          <Link
                            to={`/schedule/game/${pg.id}/lineup`}
                            title="Open the saved lineup read-only — nothing here can change it"
                            className="tap-h w-full py-2.5 px-4 flex items-center justify-center gap-2 text-xs font-black uppercase tracking-wider rounded-xl shadow-sm border border-line bg-surface text-ink hover:bg-surface-2 transition-colors whitespace-nowrap"
                          >
                            <Icons.Eye className="w-4 h-4" /> View Lineup
                          </Link>
                        )}
                        {pgCanStartInGame && (
                          <button
                            onClick={() => {
                              setInGameSelection(null);
                              setInGameId(pg.id);
                            }}
                            className="tap-h w-full py-2.5 px-4 flex items-center justify-center gap-2 text-xs font-black uppercase tracking-wider rounded-xl shadow-md bg-green-600 hover:bg-green-700 text-white transition-transform hover:-translate-y-0.5 whitespace-nowrap"
                          >
                            <Icons.Refresh className="w-4 h-4" /> In-Game
                          </button>
                        )}
                        {!pgPostponed && canEdit && (
                          <button
                            onClick={() =>
                              setScoringGameId(
                                scoringGameId === pg.id ? null : pg.id,
                              )
                            }
                            className={`tap-h w-full py-2.5 px-4 flex items-center justify-center gap-2 text-xs font-black uppercase tracking-wider rounded-xl shadow-sm border transition-colors whitespace-nowrap ${
                              pgFinal
                                ? "bg-surface text-ink border-line hover:bg-surface-2"
                                : "border-transparent text-white"
                            }`}
                            style={
                              !pgFinal
                                ? {
                                    backgroundColor: primaryColor,
                                    color: tertiaryColor,
                                  }
                                : {}
                            }
                          >
                            <Icons.FileText className="w-4 h-4" />
                            {pgFinal ? "Edit Score" : "Final Score"}
                          </button>
                        )}
                      </div>
                    </>
                  );
                })()
              ) : (
                /* ── Season summary panels (default) ── */
                <>
                  {/* Season record panel */}
                  <div className="border border-line rounded-2xl bg-surface p-5">
                    <p className="text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-3">
                      Season Record
                    </p>
                    {record.wins > 0 || record.losses > 0 || record.ties > 0 ? (
                      <>
                        <div className="flex items-end gap-1 mb-4">
                          <span className="text-4xl font-black text-ink tabular-nums leading-none">
                            {record.wins}
                          </span>
                          <span className="text-xl font-black text-ink-3 mb-0.5">
                            -
                          </span>
                          <span className="text-4xl font-black text-ink tabular-nums leading-none">
                            {record.losses}
                          </span>
                          {record.ties > 0 && (
                            <>
                              <span className="text-xl font-black text-ink-3 mb-0.5">
                                -
                              </span>
                              <span className="text-4xl font-black text-ink tabular-nums leading-none">
                                {record.ties}
                              </span>
                            </>
                          )}
                        </div>
                        <div className="grid grid-cols-3 gap-2 pt-3 border-t border-line">
                          <div className="text-center">
                            <div className="text-lg font-black text-win tabular-nums">
                              {record.wins}
                            </div>
                            <div className="text-[9px] font-extrabold text-ink-3 uppercase tracking-widest">
                              Wins
                            </div>
                          </div>
                          <div className="text-center">
                            <div className="text-lg font-black text-loss tabular-nums">
                              {record.losses}
                            </div>
                            <div className="text-[9px] font-extrabold text-ink-3 uppercase tracking-widest">
                              Losses
                            </div>
                          </div>
                          <div className="text-center">
                            <div className="text-lg font-black text-ink tabular-nums">
                              {finalGames.length}
                            </div>
                            <div className="text-[9px] font-extrabold text-ink-3 uppercase tracking-widest">
                              Played
                            </div>
                          </div>
                        </div>
                      </>
                    ) : (
                      <p className="text-xs font-semibold text-ink-3">
                        No results yet
                      </p>
                    )}
                  </div>

                  {/* Upcoming panel */}
                  <div className="border border-line rounded-2xl bg-surface p-5">
                    <p className="text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-3">
                      Upcoming
                    </p>
                    <div className="space-y-3">
                      <div className="flex justify-between items-center">
                        <span className="text-xs font-bold text-ink-2">
                          Remaining
                        </span>
                        <span className="text-sm font-black text-ink tabular-nums">
                          {upcomingGames.length}
                        </span>
                      </div>
                      <div className="flex justify-between items-center">
                        <span className="text-xs font-bold text-ink-2">
                          Lineup Ready
                        </span>
                        <span className="text-sm font-black text-win tabular-nums">
                          {lineupReadyCount}
                        </span>
                      </div>
                      {lineupNeededCount > 0 && (
                        <div className="flex justify-between items-center">
                          <span className="text-xs font-bold text-ink-2">
                            Lineup Needed
                          </span>
                          <span className="text-sm font-black text-warnfg tabular-nums">
                            {lineupNeededCount}
                          </span>
                        </div>
                      )}
                      {postponedCount > 0 && (
                        <div className="flex justify-between items-center">
                          <span className="text-xs font-bold text-ink-2">
                            Postponed
                          </span>
                          <span className="text-sm font-black text-ink-3 tabular-nums">
                            {postponedCount}
                          </span>
                        </div>
                      )}
                    </div>
                    <p className="text-[10px] font-semibold text-ink-3 mt-4 pt-3 border-t border-line">
                      Click a game to see details
                    </p>
                  </div>

                  {/* Next game spotlight */}
                  {nextGame && (
                    <div className="border border-line rounded-2xl bg-surface p-5">
                      <p className="text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-3">
                        Next Game
                      </p>
                      <p className="text-base font-black text-ink uppercase tracking-tight mb-1">
                        {nextGame.isHome === false ? "@ " : "vs. "}
                        {nextGame.opponent}
                      </p>
                      <p className="text-xs font-bold text-ink-3 mb-3">
                        {formatGameDateDisplay(nextGame.date)}
                        {isoInstantToLocalTime(nextGame.startUtc) && (
                          <> · {isoInstantToLocalTime(nextGame.startUtc)}</>
                        )}
                      </p>
                      {nextGame.lineup ? (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-win-bg text-win text-[10px] font-black uppercase tracking-wider">
                          <Icons.Check className="w-3 h-3" /> Lineup Ready
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-warn-bg text-warnfg text-[10px] font-black uppercase tracking-wider">
                          <Icons.Clock className="w-3 h-3" /> Lineup Needed
                        </span>
                      )}
                      {nextGame.date === todayStr && (
                        <div
                          className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider ml-2"
                          style={{
                            backgroundColor: primaryColor,
                            color: tertiaryColor,
                          }}
                        >
                          Today
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </aside>
          );
        })()}
      </div>
    </div>
  );
});
