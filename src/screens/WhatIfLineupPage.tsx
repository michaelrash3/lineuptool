import React, { memo, useMemo, useState, useId } from "react";
import { useToday } from "../hooks/useToday";
import { Navigate, useNavigate } from "react-router-dom";
import { useTeam, useUI, useConfirm, useToast } from "../contexts";
import { PageShell } from "../components/PageShell";
import { useBackOrFallback } from "../hooks/usePageNav";
import { Icons } from "../icons";
import { generateLineup, generateTournamentLineup } from "../lineupEngine";
import {
  isGameFinalized,
  formatGameDateDisplay,
  playersForGame,
} from "../utils/helpers";
import { effectivePlayingTimeMode, leagueRuleSetLabel } from "../constants/ui";
import { isActiveRosterPlayer } from "../utils/rosterIntegrity";
import {
  summarizeScenario,
  buildRationale,
  diffScenarios,
  buildGameAttendance,
  type ScenarioSummary,
} from "../utils/lineupWhatIf";

// /lineup/what-if — a lineup sandbox. The coach picks an upcoming game, toggles
// who's available, and the SAME engine the real lineup uses regenerates live. A
// "Baseline" (everyone available) runs alongside so the two can be compared, and
// each shows the engine's own rationale. Regenerating never touches the game;
// only the explicit "Apply to this game" button writes the scenario's lineup
// (and syncs attendance). Head-coach only.
export const WhatIfLineupPage = memo(() => {
  const fieldId = useId();
  const { team, currentRole, updateGame } = useTeam() as any;
  const { setSelectedGameId, setActiveTab } = useUI();
  const { confirm } = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();
  const back = useBackOrFallback("/roster");
  const {
    players,
    games,
    evaluationEvents,
    teamAge,
    leagueRuleSet,
    defenseSize,
    positionLock,
    battingSize,
    pitchingFormat,
    inningsCount,
    catcherMaxInnings,
    catcherConsecutive,
    tournamentPlayingTime,
  } = team as any;

  // Live, not read once inside the memo (see useToday).
  const today = useToday();
  const upcoming = useMemo(() => {
    return (games || [])
      .filter((g: any) => (g.status || "scheduled") !== "postponed")
      .filter((g: any) => !isGameFinalized(g))
      .filter((g: any) => g.date && g.date >= today)
      .sort((a: any, b: any) => a.date.localeCompare(b.date));
  }, [games, today]);

  const [gameId, setGameId] = useState<string>(() => upcoming[0]?.id || "");
  const [outIds, setOutIds] = useState<Set<string>>(() => new Set());

  const game = useMemo(
    () => upcoming.find((g: any) => g.id === gameId) || upcoming[0],
    [upcoming, gameId],
  );

  // The pool for the selected game: active roster plus the tournament subs
  // brought in for THAT game, so a sandbox run matches who would actually
  // be available.
  const roster = useMemo(
    () =>
      playersForGame(
        ((players || []) as any[]).filter(isActiveRosterPlayer),
        game?.id,
        team.tournaments,
      ),
    [players, game, team.tournaments],
  );

  const runFor = useMemo(() => {
    if (!game) return null;
    const buildInput = (activePlayers: any[]) => {
      const ruleSet = game.leagueRuleSet || leagueRuleSet;
      return {
        input: {
          activePlayers,
          allPlayers: players,
          games,
          evaluationEvents,
          currentGame: game,
          totalInnings: parseInt(game.inningsCount || inningsCount, 10) || 6,
          leagueRuleSet: ruleSet,
          teamAge,
          defenseSize: game.defenseSize || defenseSize,
          positionLock: game.positionLock || positionLock,
          battingSize: game.battingSize || battingSize,
          pitchingFormat: game.pitchingFormat || pitchingFormat,
          catcherMaxInnings,
          catcherConsecutive,
          // The same Tournament playing-time mode the real Generate passes
          // (useLineupActions): this game's own choice, else the team's.
          playingTime: effectivePlayingTimeMode(game, {
            tournamentPlayingTime,
          }),
          seed: 7,
        },
        ruleSet,
      };
    };
    const exec = (activePlayers: any[]) => {
      const { input, ruleSet } = buildInput(activePlayers);
      return ruleSet === "USSSA"
        ? generateTournamentLineup(input as any)
        : generateLineup(input as any);
    };
    return exec;
  }, [
    game,
    players,
    games,
    evaluationEvents,
    teamAge,
    leagueRuleSet,
    defenseSize,
    positionLock,
    battingSize,
    pitchingFormat,
    inningsCount,
    catcherMaxInnings,
    catcherConsecutive,
    tournamentPlayingTime,
  ]);

  const scenarioPlayers = useMemo(
    () => roster.filter((p: any) => !outIds.has(p.id)),
    [roster, outIds],
  );

  const baseline = useMemo<ScenarioSummary | null>(
    () => (runFor ? summarizeScenario(runFor(roster), roster) : null),
    [runFor, roster],
  );
  // Keep the raw engine result too — "Apply to game" needs the actual
  // lineup/battingLineup, not just the summary.
  const scenarioRaw = useMemo(
    () => (runFor ? runFor(scenarioPlayers) : null),
    [runFor, scenarioPlayers],
  );
  const scenario = useMemo<ScenarioSummary | null>(
    () =>
      scenarioRaw ? summarizeScenario(scenarioRaw, scenarioPlayers) : null,
    [scenarioRaw, scenarioPlayers],
  );

  const diff = useMemo(
    () => (baseline && scenario ? diffScenarios(baseline, scenario) : null),
    [baseline, scenario],
  );

  if (currentRole === "assistant") {
    return <Navigate to="/roster" replace />;
  }

  const toggleOut = (id: string) =>
    setOutIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // Commit the scenario's lineup to the real game and sync attendance (the
  // toggled-out players are marked absent). Reuses the same updateGame write
  // the normal generate flow uses; then opens the game on the Schedule.
  const applyScenario = async () => {
    if (!game || !scenario?.ok || !scenarioRaw?.lineup) return;
    const outCount = outIds.size;
    const ok = await confirm({
      title: `Apply to ${game.opponent || "this game"}?`,
      message: `This replaces the saved lineup for this game${
        outCount > 0
          ? ` and marks ${outCount} player${outCount === 1 ? "" : "s"} absent`
          : ""
      }. You can still regenerate or edit it on the Schedule.`,
      confirmLabel: "Apply",
      danger: true,
    });
    if (!ok) return;
    updateGame(game.id, {
      lineup: scenarioRaw.lineup,
      battingLineup: scenarioRaw.battingLineup,
      attendance: buildGameAttendance(roster, outIds),
    });
    setSelectedGameId(game.id);
    setActiveTab?.("schedule");
    toast.push({
      kind: "success",
      title: "Lineup applied",
      message:
        outCount > 0
          ? `Saved and marked ${outCount} absent for ${game.opponent || "the game"}.`
          : `Saved for ${game.opponent || "the game"}.`,
    });
    navigate("/schedule");
  };

  return (
    <PageShell eyebrow="Lineup" title="What-If Sandbox" onBack={back}>
      {upcoming.length === 0 || !game ? (
        <div className="cc-card p-6 text-sm font-bold text-ink-3">
          Add an upcoming game on the Schedule to explore lineups here.
        </div>
      ) : (
        <div className="space-y-5 max-w-4xl">
          <p className="text-xs font-medium text-ink-3 leading-snug">
            Mark players out to see how the fair-play engine reshuffles the
            defense, compare against the baseline where everyone's available,
            and apply the one you like to the game (regenerating never saves on
            its own).
          </p>

          {/* Game picker */}
          <div className="cc-card p-4">
            <label
              htmlFor={`${fieldId}-game`}
              className="block text-[10px] font-extrabold text-ink-3 uppercase tracking-widest mb-1.5"
            >
              Game
            </label>
            <select
              id={`${fieldId}-game`}
              value={game.id}
              onChange={(e) => setGameId(e.target.value)}
              className="w-full p-2.5 bg-surface border border-line rounded-xl text-sm font-bold outline-none focus:ring-2 focus:ring-[var(--team-primary)] cursor-pointer shadow-sm"
            >
              {upcoming.map((g: any) => (
                <option key={g.id} value={g.id}>
                  {formatGameDateDisplay(g.date)} ·{" "}
                  {g.isHome === false ? "@ " : "vs "}
                  {g.opponent || "TBD"} ·{" "}
                  {leagueRuleSetLabel(g.leagueRuleSet || leagueRuleSet)}
                </option>
              ))}
            </select>
          </div>

          {/* Availability toggles */}
          <div className="cc-card p-4">
            <div className="flex items-center justify-between gap-3 mb-3">
              <h3 className="t-eyebrow flex items-center gap-2">
                <Icons.Users className="w-4 h-4" /> Available (
                {scenarioPlayers.length}/{roster.length})
              </h3>
              {outIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => setOutIds(new Set())}
                  className="t-chip px-2.5 py-1 rounded-md border border-line-strong hover:bg-surface-2"
                >
                  Reset
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {roster.map((p: any) => {
                const out = outIds.has(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => toggleOut(p.id)}
                    className={`t-chip px-2.5 py-1 rounded-md border transition-colors ${
                      out
                        ? "bg-surface-2 border-line text-ink-3 line-through"
                        : "bg-surface border-line-strong text-ink"
                    }`}
                  >
                    {p.number ? `#${p.number} ` : ""}
                    {p.name}
                  </button>
                );
              })}
            </div>
          </div>

          {/* A/B diff banner */}
          {diff && diff.bothOk && diff.penaltyDelta != null && (
            <div
              className={`cc-card p-4 text-xs font-bold flex items-start gap-2 ${
                diff.penaltyDelta > 0
                  ? "text-loss"
                  : diff.penaltyDelta < 0
                    ? "text-win"
                    : "text-ink-2"
              }`}
            >
              <Icons.Bat className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {diff.penaltyDelta === 0
                  ? "Same fair-play cost as the baseline."
                  : diff.penaltyDelta > 0
                    ? `This scenario is less balanced than the baseline (fair-play cost +${diff.penaltyDelta}).`
                    : `This scenario is more balanced than the baseline (fair-play cost ${diff.penaltyDelta}).`}
              </span>
            </div>
          )}

          {/* Side-by-side scenarios */}
          <div className="grid gap-4 lg:grid-cols-2">
            <ScenarioColumn
              title="Baseline — everyone available"
              summary={baseline}
            />
            <ScenarioColumn
              title={
                outIds.size === 0
                  ? "What-If (mark players out above)"
                  : `What-If — ${outIds.size} out`
              }
              summary={scenario}
              highlight
              onApply={applyScenario}
            />
          </div>
        </div>
      )}
    </PageShell>
  );
});

const ScenarioColumn = memo(
  ({
    title,
    summary,
    highlight,
    onApply,
  }: {
    title: string;
    summary: ScenarioSummary | null;
    highlight?: boolean;
    onApply?: () => void;
  }) => {
    if (!summary) return null;
    const rationale = buildRationale(summary);
    return (
      <div
        className={`cc-card p-4 ${highlight ? "ring-1 ring-[var(--team-primary)]" : ""}`}
      >
        <h3 className="t-eyebrow mb-2">{title}</h3>
        {!summary.ok ? (
          <p className="text-xs font-bold text-loss flex items-start gap-1.5">
            <Icons.Alert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            {summary.error || "Couldn't build a lineup."}
          </p>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap gap-1.5">
              {summary.perPlayer
                .slice()
                .sort((a, b) => b.benchInnings - a.benchInnings)
                .map((p) => (
                  <span
                    key={p.id}
                    className="t-chip px-2 py-0.5 rounded-md border border-line bg-surface-2 text-ink-2"
                    title={`${p.distinctPositions} position${p.distinctPositions === 1 ? "" : "s"}: ${p.positions.join(", ")}`}
                  >
                    {p.name}
                    {p.benchInnings > 0 ? ` · sits ${p.benchInnings}` : ""}
                  </span>
                ))}
            </div>
            <div className="border-t border-line pt-2 space-y-1">
              <p className="t-eyebrow text-ink-3 flex items-center gap-1.5">
                <Icons.Help className="w-3.5 h-3.5" /> Why
              </p>
              {rationale.map((line, i) => (
                <p key={i} className="text-[11px] font-medium text-ink-2">
                  {line}
                </p>
              ))}
            </div>
            {onApply && (
              <button
                type="button"
                onClick={onApply}
                className="tap-h mt-3 w-full py-2 rounded-lg text-xs font-black uppercase tracking-widest shadow-md hover:-translate-y-0.5 transition-transform"
                style={{
                  backgroundColor: "var(--team-primary)",
                  color: "var(--team-on-primary)",
                }}
              >
                Apply to this game
              </button>
            )}
          </>
        )}
      </div>
    );
  },
);
