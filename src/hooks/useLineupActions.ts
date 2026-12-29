import { useCallback } from "react";
import {
  generateLineup as engineGenerateLineup,
  generateBattingOnly as engineGenerateBattingOnly,
  generateTournamentLineup as engineGenerateTournamentLineup,
  resolvePitchRuleSet,
} from "../lineupEngine";
import {
  isCatcherEligible,
  isPositionBlocked,
} from "../lineupEngine/eligibility";
import { heldSubIds, removeFromInning } from "../lineup/inGameSwap";
import { sameDayRoleSets, genId, playsGame, slimGame } from "../utils/helpers";
import { lineupSignature } from "../utils/lineupSignature";
import type { EngineInput, EngineResult, ToastContextValue } from "../types";

// ----- One place that decides what the engine is told -----
// Generate, Re-roll Defense, Re-roll Batting and the mid-game rebuild all
// describe the SAME game to the engine. They used to each spell the input out
// by hand, and drifted: Re-roll Defense forgot the pitching format (so a
// Kid-Pitch game lost its game-long pitcher and the pitch/catch rule), both
// re-rolls skipped the sub gate, and Re-roll Defense always ran the Rec engine
// even on a Tournament game. Everything below is shared so they cannot.

// Tournament (USSSA) games use the scripted tournament pipeline; Rec keeps the
// fairness engine.
const isTournamentGame = (team: any, game: any): boolean =>
  (game?.leagueRuleSet || team?.leagueRuleSet) === "USSSA";

const isKidPitchGame = (team: any, game: any): boolean =>
  /kid/i.test(String(game?.pitchingFormat || team?.pitchingFormat || ""));

// Who is in the player pool for a game.
//  - Roster-inactive kids never play, even if a stale attendance map still has
//    them marked present from before they went inactive.
//  - playsGame is the sub gate: a tournament sub is only in the pool for the
//    games of the tournament they were brought in for, whatever an attendance
//    map carried over from another game happens to say.
const playersInGame = (team: any, game: any, attendance: any): any[] =>
  (team?.players || []).filter(
    (p: any) =>
      p?.id &&
      p.present !== false &&
      (attendance || {})[p.id] !== false &&
      playsGame(p, game?.id, team?.tournaments),
  );

// Everything about the team + game the engine needs, apart from what differs
// per action (who is active, the seed, pins, fairness, a mid-game history) —
// those come in through `over`.
const buildEngineInput = (
  team: any,
  game: any,
  over: Partial<EngineInput> & { activePlayers: any[] },
): EngineInput => ({
  allPlayers: team.players || [],
  games: team.games || [],
  evaluationEvents: team.evaluationEvents || [],
  currentGame: game,
  totalInnings: parseInt(game?.inningsCount || team.inningsCount, 10) || 6,
  leagueRuleSet: game?.leagueRuleSet || team.leagueRuleSet,
  competitive: isTournamentGame(team, game),
  depthChart: team.depthChart,
  pitchRuleSet: resolvePitchRuleSet({
    pitchRuleSet: team.pitchRuleSet,
    customPitchLimit: team.customPitchLimit,
    customRestTiers: team.customRestTiers,
  }),
  sameDayRoles: sameDayRoleSets(team.players, game?.date, game?.id),
  teamAge: team.teamAge,
  defenseSize: game?.defenseSize || team.defenseSize,
  positionLock: game?.positionLock || team.positionLock,
  battingSize: game?.battingSize || team.battingSize,
  pitchingFormat: game?.pitchingFormat || team.pitchingFormat,
  catcherMaxInnings: game?.catcherMaxInnings || team.catcherMaxInnings,
  catcherConsecutive: game?.catcherConsecutive ?? team.catcherConsecutive,
  // Tournament playing-time mode: the game's own choice, else the team's,
  // else today's balanced rotation. Only the tournament pipeline reads it.
  playingTime: game?.playingTime || team.tournamentPlayingTime || "balanced",
  isBigGame: game?.isBigGame === true,
  ...over,
});

// Run an engine entry point without letting an exception escape the tap
// handler: a thrown error comes back as an ordinary `{ error }` result, so the
// caller shows its usual "couldn't build" toast instead of the button doing
// nothing (and, mid-game, the removal silently not happening).
const runEngineSafely = (
  fn: (input: EngineInput) => EngineResult,
  input: EngineInput,
): EngineResult => {
  try {
    return fn(input);
  } catch (err) {
    console.error("[lineup] engine threw:", err);
    return {
      error: `Something went wrong building the lineup (${
        err instanceof Error ? err.message : String(err)
      }). Nothing was changed.`,
    };
  }
};

// Soft notes the engine attached to a lineup it DID build (a catcher innings
// limit the roster can't meet, a bench player the playing-time setting
// couldn't place) — the coach has a lineup, but should know which rule gave.
const engineNotesOf = (result: EngineResult): string[] =>
  (Array.isArray(result.warnings) ? result.warnings : []).filter(
    (w: unknown): w is string => typeof w === "string" && !!w,
  );

// Lineup generation, undo, save, templates, and mid-game player removal —
// extracted from App.tsx's TeamProvider. These reach into the engine plus the
// shared UI bridge (in-progress lineup inputs/results) and a previous-lineup
// ref for undo, so the hook takes those refs alongside persistence deps.
// Bodies are moved verbatim; behavior is unchanged.
interface UseLineupActionsArgs {
  // Ref to the freshest team (see TeamProvider.teamDataRef): callbacks
  // read it at call time so their identities survive Firestore snapshots.
  teamDataRef: React.MutableRefObject<any>;
  updateTeam: (patch: Record<string, unknown>) => void;
  updateGame: (gameId: any, updates: any) => void;
  persistTeam: (updates: any) => void;
  toast: ToastContextValue;
  uiBridge: { current: any };
  previousLineupRef: { current: any };
  // Id of the one live generate/re-roll Undo toast (null when none). Owned by
  // TeamProvider beside previousLineupRef because the two go stale together:
  // the toast's Undo button is the snapshot's only reader, so whoever drops
  // the snapshot (team-switch teardown, the game-switch dismiss) must dismiss
  // the toast too — a still-visible Undo over a cleared/mismatched snapshot is
  // a silent no-op button.
  undoToastIdRef: { current: number | null };
}

export const useLineupActions = ({
  teamDataRef,
  updateTeam,
  updateGame,
  persistTeam,
  toast,
  uiBridge,
  previousLineupRef,
  undoToastIdRef,
}: UseLineupActionsArgs) => {
  // At most ONE Undo toast is ever live. Called right before each arm of the
  // buffer overwrites previousLineupRef: an earlier toast's Undo no longer
  // describes what tapping it would restore (it reads the shared ref at click
  // time), so it is dismissed rather than left as a misleading/dead button.
  // Dismissing an id that already timed out is a no-op in ToastProvider.
  const dismissLiveUndoToast = useCallback(() => {
    if (undoToastIdRef.current != null) {
      toast.dismiss(undoToastIdRef.current);
      undoToastIdRef.current = null;
    }
  }, [toast, undoToastIdRef]);
  // Restore the undo snapshot into the editor — the single reader behind the
  // generate/re-roll toasts' "Undo" action.
  // The snapshot is GAME-scoped: it is stamped with the id of the game it was
  // captured from, and applying it while a DIFFERENT game is selected would
  // push game A's pre-roll lineup into game B's editor (the toast outlives a
  // game switch — ToastProvider sits above TeamProvider — and the next Save
  // writes the editor onto the currently selected game). So refuse unless the
  // selected game at CLICK time still matches. `undefined === undefined`
  // deliberately passes: a snapshot captured without an id (scratch inputs in
  // tests / defensive against malformed games) still undoes while no other
  // game has been selected, so the common single-game flow keeps working.
  // A stale toast's Undo becoming a no-op matches the team-switch precedent
  // (#586); the sibling team-switch leak is handled by TeamProvider clearing
  // this ref on team-doc teardown.
  const applyUndoSnapshot = useCallback(() => {
    const snap = previousLineupRef.current;
    if (!snap) return;
    const currentGameId = uiBridge.current.getInputs?.()?.currentGame?.id;
    if (snap.gameId !== currentGameId) return;
    // Roster guard: the snapshot may predate a player removal (the toast can
    // outlive a roster edit), and restoring it would write the deleted player
    // back into the editor — the next Save then persists them onto the game.
    // Same silent no-op contract as the game/team mismatch guards above: if
    // ANY snapshot player is gone from the current roster, refuse.
    const rosterIds = new Set(
      ((teamDataRef.current?.players as any[]) || []).map((p: any) => p?.id),
    );
    const snapshotIds: any[] = [];
    for (const inning of Array.isArray(snap.lineup) ? snap.lineup : []) {
      if (!inning || typeof inning !== "object") continue;
      for (const pos of Object.keys(inning)) {
        if (pos === "BENCH") {
          for (const b of inning.BENCH || []) if (b?.id) snapshotIds.push(b.id);
        } else if (inning[pos]?.id) {
          snapshotIds.push(inning[pos].id);
        }
      }
    }
    for (const b of Array.isArray(snap.battingLineup) ? snap.battingLineup : [])
      if (b?.id) snapshotIds.push(b.id);
    if (snapshotIds.some((id) => !rosterIds.has(id))) return;
    uiBridge.current.applyResult({
      lineup: snap.lineup,
      battingLineup: snap.battingLineup,
      // The grid is only half of a Tournament lineup: restoring it without the
      // starters/subs/relief plan (and the quality chip) left the editor with
      // a null plan that the next Save then persisted.
      qualityPenalty: snap.qualityPenalty,
      tournament: snap.tournamentPlan,
    });
  }, [teamDataRef, uiBridge, previousLineupRef]);

  // ----- Lineup generation (uses the engine) -----
  // uiBridge / previousLineupRef are owned by TeamProvider and passed in; the
  // UI sets inputs via useUI() which we read at call time through uiBridge.
  const _runGenerate = useCallback(
    (seed: any, options: any = {}) => {
      const inputs = uiBridge.current.getInputs();
      if (!inputs) return;
      const {
        currentGame,
        currentGameAttendance,
        firstInningLineup,
        previousLineup,
        previousBattingLineup,
        lineupQualityPenalty,
        tournamentPlan,
      } = inputs;
      if (!currentGame) {
        toast.push({ kind: "error", title: "No game selected" });
        return;
      }
      // Per-game toggle drives default; explicit options override (used by the
      // failure-prompt "Retry Relaxed" action).
      const gameSaysRelaxed = currentGame.applySeasonalFairness === false;
      const relaxFairness =
        options.relaxFairness != null ? options.relaxFairness : gameSaysRelaxed;

      // First-inning position locks (e.g. the Starting Pitcher picker's chosen
      // P). Callers may pass the change DIRECTLY via options.firstInningOverrides
      // so a re-run uses the new pick deterministically — without depending on a
      // setFirstInningLineup state update landing before this read.
      const firstInningOverridesById = {
        ...(firstInningLineup || {}),
        ...(options.firstInningOverrides || {}),
      };

      const team = teamDataRef.current;
      const presentPlayers = playersInGame(
        team,
        currentGame,
        currentGameAttendance,
      );
      if (presentPlayers.length < 7) {
        toast.push({
          kind: "error",
          title: "Not enough players",
          message: "Need at least 7 present.",
        });
        return;
      }

      // Tournament (USSSA) games build the scripted starters/subs plan via the
      // parallel tournament pipeline; Rec keeps the fairness engine untouched.
      const tournamentGame = isTournamentGame(team, currentGame);
      const result = runEngineSafely(
        tournamentGame ? engineGenerateTournamentLineup : engineGenerateLineup,
        buildEngineInput(team, currentGame, {
          activePlayers: presentPlayers,
          firstInningOverridesById,
          seed,
          relaxFairness,
        }),
      );

      if (result.error) {
        // Engine internally retries with relaxed fairness if strict fairness
        // fails. So an error here means the constraints are genuinely
        // unsatisfiable (restrictions / locks / setup conflicts). The engine
        // gives us a specific message about WHAT broke.
        toast.push({
          kind: "error",
          title: "Could not build lineup",
          message: result.error,
          duration: 0,
        });
        return;
      }

      // Snapshot for undo, stamped with the game it belongs to so a later
      // undo can refuse once a different game is selected. The buffer is being
      // overwritten, so the previous Undo toast (if any) is dismissed first.
      dismissLiveUndoToast();
      previousLineupRef.current = {
        gameId: currentGame.id,
        lineup: previousLineup,
        battingLineup: previousBattingLineup,
        qualityPenalty: lineupQualityPenalty,
        tournamentPlan,
      };
      uiBridge.current.applyResult(result);

      // Push success toast with Undo action (only meaningful if there *was* a previous)
      const hasPrev = !!previousLineup;
      // Engine may have internally relaxed fairness when strict failed.
      // Treat that as a soft note, not an error.
      const internallyRelaxed = result.fairnessRelaxed === true;
      if (internallyRelaxed) {
        // Structured detail for diagnosis — surfaces the dominant strict-pass
        // failure (type/position/inning) alongside the coach-facing message.
        console.warn("[lineup] strict fairness relaxed:", {
          type: result.fairnessRelaxedType,
          reason: result.fairnessRelaxedReason,
        });
      }
      // Tournament (competitive) games intentionally ignore the seasonal
      // fairness ledger (best-XI + a per-game minimum-play floor), so the
      // "one-game balance" caveat is expected behavior there — not a warning
      // worth surfacing on every build. Suppress the relaxed-fairness note for
      // Tournament games; Rec games keep it. (internallyRelaxed can't even fire
      // in competitive mode — see effectiveRelax in lineupEngine — so the only
      // thing this hides for Tournament is the intentional relaxFairness path.)
      const showAsRelaxed =
        (relaxFairness || internallyRelaxed) && !tournamentGame;
      // When the engine fell back, show the ACTUAL blocker that defeated
      // strict fairness (e.g. "Bench schedule couldn't satisfy…") so the
      // cause can be locked down, not just a generic note.
      const relaxedBlocker =
        result.fairnessRelaxedReason ||
        "the bench distribution couldn't be scheduled";
      // The engine eases the rotation lock for an inning when keeping everyone
      // in their slot would otherwise make a fair, full defense impossible.
      const relaxedInns = Array.isArray(result.lockRelaxedInnings)
        ? result.lockRelaxedInnings
        : [];
      const lockNote =
        relaxedInns.length > 0
          ? ` Rotation eased in inning ${relaxedInns.join(", ")} to keep a full, fair defense.`
          : "";
      const engineWarnings = engineNotesOf(result);
      const warningNote =
        engineWarnings.length > 0 ? ` ${engineWarnings.join(" ")}` : "";
      const successMessage = (
        (!showAsRelaxed
          ? hasPrev
            ? `Tap Undo to restore the previous lineup.${lockNote}`
            : lockNote.trim()
          : internallyRelaxed
            ? `Strict fairness blocked — ${relaxedBlocker} Built one-game balanced instead; catch up over future games.`
            : "Built without considering past games. Some kids may bench more than others this season.") +
        warningNote
      ).trim();
      const toastId = toast.push({
        kind: showAsRelaxed || engineWarnings.length > 0 ? "warn" : "success",
        title: showAsRelaxed
          ? "Lineup built (one-game balance)"
          : "Lineup generated",
        message: successMessage,
        duration: 10000,
        action: hasPrev
          ? {
              label: "Undo",
              onClick: applyUndoSnapshot,
            }
          : undefined,
      });
      // Track only armed toasts — an Undo-less first build has no button for
      // the game/team-switch seams to dismiss.
      if (hasPrev) undoToastIdRef.current = toastId;
    },
    [
      teamDataRef,
      toast,
      uiBridge,
      previousLineupRef,
      undoToastIdRef,
      applyUndoSnapshot,
      dismissLiveUndoToast,
    ],
  );

  const generateLineup = useCallback(
    (options: any = {}) => _runGenerate(Date.now(), options),
    [_runGenerate],
  );
  const regenerateLineup = useCallback(
    () => _runGenerate(Date.now() + Math.floor(Math.random() * 1e6)),
    [_runGenerate],
  );

  // Re-roll just the defensive schedule, preserving the current batting
  // order. The engine still computes both halves, but we throw away its
  // batting output and reapply the existing one. Mirror of
  // `regenerateBatting` from the other direction.
  //
  // It is the SAME build as Generate with a new seed — same player pool, same
  // engine for the game's league, same rules (see buildEngineInput). A
  // Tournament game therefore goes back through the tournament pipeline and
  // keeps its starters/subs/relief plan instead of being replaced by a Rec
  // rotation with the plan wiped.
  const regenerateDefense = useCallback(() => {
    const inputs = uiBridge.current.getInputs();
    if (!inputs) return;
    const {
      currentGame,
      currentGameAttendance,
      firstInningLineup,
      lineup,
      battingLineup,
      lineupQualityPenalty,
      tournamentPlan,
    } = inputs;
    if (!currentGame) {
      toast.push({ kind: "error", title: "No game selected" });
      return;
    }
    if (!lineup) {
      toast.push({
        kind: "error",
        title: "Generate a lineup first",
        message: "Re-roll defense works on top of an existing lineup.",
      });
      return;
    }
    const team = teamDataRef.current;
    const presentPlayers = playersInGame(
      team,
      currentGame,
      currentGameAttendance,
    );
    if (presentPlayers.length < 7) {
      toast.push({
        kind: "error",
        title: "Not enough players",
        message: "Need at least 7 present.",
      });
      return;
    }

    const tournamentGame = isTournamentGame(team, currentGame);
    const result = runEngineSafely(
      tournamentGame ? engineGenerateTournamentLineup : engineGenerateLineup,
      buildEngineInput(team, currentGame, {
        activePlayers: presentPlayers,
        firstInningOverridesById: firstInningLineup || {},
        seed: Date.now() + Math.floor(Math.random() * 1e6),
        relaxFairness: currentGame.applySeasonalFairness === false,
      }),
    );

    if (result.error) {
      toast.push({
        kind: "error",
        title: "Couldn't re-roll defense",
        message: result.error,
        duration: 0,
      });
      return;
    }

    // A Tournament defense is scripted — best nine by depth chart around the
    // chosen pitcher — so a re-roll with nothing changed lands on the same
    // grid. Say so rather than announce a re-roll that moved nobody (and arm
    // an Undo with nothing to undo).
    if (
      tournamentGame &&
      lineupSignature(result.lineup) === lineupSignature(lineup)
    ) {
      toast.push({
        kind: "info",
        title: "Defense unchanged",
        message:
          "A Tournament defense is your best lineup from the depth chart and starting pitcher, so re-rolling gives the same one. Change the depth chart or the pitcher, or tap two players to swap them.",
        duration: 8000,
      });
      return;
    }

    dismissLiveUndoToast();
    previousLineupRef.current = {
      gameId: currentGame.id,
      lineup,
      battingLineup,
      qualityPenalty: lineupQualityPenalty,
      tournamentPlan,
    };
    uiBridge.current.applyResult({
      lineup: result.lineup,
      // Preserve the existing batting order — re-roll only touched defense.
      battingLineup,
      // The new defense's own quality score and (Tournament) plan ride along;
      // dropping them cleared the chip and nulled the substitution plan.
      qualityPenalty: result.qualityPenalty,
      tournament: result.tournament,
    });
    // Same notes Generate shows — a re-roll builds the same lineup rules.
    const notes = engineNotesOf(result);
    const toastId = toast.push({
      kind: notes.length > 0 ? "warn" : "success",
      title: "Defense re-rolled",
      message: [
        lineup ? "Tap Undo to restore the previous defense." : "",
        ...notes,
      ]
        .filter(Boolean)
        .join(" "),
      duration: notes.length > 0 ? 9000 : 6000,
      action: lineup
        ? {
            label: "Undo",
            onClick: applyUndoSnapshot,
          }
        : undefined,
    });
    if (lineup) undoToastIdRef.current = toastId;
  }, [
    teamDataRef,
    toast,
    uiBridge,
    previousLineupRef,
    undoToastIdRef,
    applyUndoSnapshot,
    dismissLiveUndoToast,
  ]);

  // Re-roll JUST the batting order. Defensive lineup, attendance, and
  // first-inning overrides are all left alone. Useful when the defense
  // looks right but the order doesn't, or when the coach wants to try a
  // different shuffle of similarly-rated kids in the middle of the order.
  const regenerateBatting = useCallback(() => {
    const inputs = uiBridge.current.getInputs();
    if (!inputs) return;
    const {
      currentGame,
      currentGameAttendance,
      lineup,
      battingLineup,
      lineupQualityPenalty,
      tournamentPlan,
    } = inputs;
    if (!currentGame) {
      toast.push({ kind: "error", title: "No game selected" });
      return;
    }
    if (!lineup) {
      toast.push({
        kind: "error",
        title: "Generate a lineup first",
        message: "Re-roll batting works on top of an existing lineup.",
      });
      return;
    }
    const team = teamDataRef.current;
    // Same pool as Generate — including the sub gate, so a guest sub from
    // another tournament can't be rolled into this game's order.
    const presentPlayers = playersInGame(
      team,
      currentGame,
      currentGameAttendance,
    );
    if (presentPlayers.length < 1) {
      toast.push({ kind: "error", title: "No players present to bat" });
      return;
    }

    const result = runEngineSafely(
      engineGenerateBattingOnly,
      buildEngineInput(team, currentGame, {
        activePlayers: presentPlayers,
        seed: Date.now() + Math.floor(Math.random() * 1e6),
      }),
    );

    if (result.error) {
      toast.push({
        kind: "error",
        title: "Couldn't build batting order",
        message: result.error,
      });
      return;
    }

    // Snapshot for undo (preserve current defensive lineup, swap batting).
    dismissLiveUndoToast();
    previousLineupRef.current = {
      gameId: currentGame.id,
      lineup,
      battingLineup,
      qualityPenalty: lineupQualityPenalty,
      tournamentPlan,
    };
    uiBridge.current.applyResult({
      lineup,
      battingLineup: result.battingLineup,
      // The defense didn't change, so neither did its quality score or the
      // Tournament plan built on it — carry both through (omitting them told
      // the editor to clear them).
      qualityPenalty: lineupQualityPenalty,
      tournament: tournamentPlan,
    });
    const toastId = toast.push({
      kind: "success",
      title: "Batting order re-rolled",
      message: battingLineup ? "Tap Undo to restore the previous order." : "",
      duration: 6000,
      action: battingLineup
        ? {
            label: "Undo",
            onClick: applyUndoSnapshot,
          }
        : undefined,
    });
    if (battingLineup) undoToastIdRef.current = toastId;
  }, [
    teamDataRef,
    toast,
    uiBridge,
    previousLineupRef,
    undoToastIdRef,
    applyUndoSnapshot,
    dismissLiveUndoToast,
  ]);

  const saveCurrentGame = useCallback(() => {
    const inputs = uiBridge.current.getInputs();
    if (!inputs?.currentGame) return;
    const {
      currentGame,
      currentGameAttendance,
      lineup,
      battingLineup,
      lineupQualityPenalty,
      tournamentPlan,
    } = inputs;
    if (!lineup) {
      toast.push({ kind: "warn", title: "No lineup to save" });
      return;
    }
    // persistTeam slims the lineup down to {id, name, number} per player to
    // stay under Firestore's 1MB document limit. Full player data is in
    // team.players and rehydrated on read.
    updateGame(currentGame.id, {
      lineup,
      battingLineup,
      attendance: currentGameAttendance,
      // Tournament plan (starters/subs/relief) rides with the lineup so the
      // substitution card survives a reload; null clears a stale plan when a
      // Rec lineup overwrites a tournament one.
      tournamentPlan: tournamentPlan || null,
      // Persist quality penalty so the chip survives a reload. Cleared
      // when the lineup is reset.
      qualityPenalty:
        typeof lineupQualityPenalty === "number" ? lineupQualityPenalty : null,
    });
    toast.push({ kind: "success", title: "Game saved" });
    uiBridge.current.markSaved?.();
  }, [updateGame, toast, uiBridge]);

  // Persist ONLY who's present/absent for the current game — no lineup
  // required. Lets a coach record attendance as RSVPs come in and plan the
  // lineup later (saveCurrentGame still refuses lineup-less saves so a full
  // "Save Game" stays meaningful).
  const saveAttendance = useCallback(() => {
    const inputs = uiBridge.current.getInputs();
    if (!inputs?.currentGame) return;
    const { currentGame, currentGameAttendance, lineup } = inputs;
    updateGame(currentGame.id, { attendance: currentGameAttendance || {} });
    const absent = Object.values(currentGameAttendance || {}).filter(
      (v) => v === false,
    ).length;
    const presentCount = (teamDataRef.current.players || []).filter(
      (p: any) =>
        p &&
        p.present !== false &&
        (currentGameAttendance || {})[p.id] !== false,
    ).length;
    // Kid Pitch: the coach picks the starting pitcher first (Starting Pitcher
    // picker), and THAT selection rolls the projected lineup — so don't
    // auto-build here. Other formats have no pitcher step, so once attendance
    // is set we roll the projected lineup straight away for confirmation.
    const fmt =
      currentGame.pitchingFormat || teamDataRef.current.pitchingFormat || "";
    const isKidPitch = /kid/i.test(fmt);
    const enough = !lineup && presentCount >= 7;
    const autoBuild = enough && !isKidPitch;
    toast.push({
      kind: "success",
      title: "Attendance saved",
      message: autoBuild
        ? "Rolling out your projected lineup for confirmation…"
        : enough && isKidPitch
          ? "Now pick your starting pitcher to roll the lineup."
          : absent > 0
            ? `${absent} marked out — plan the lineup whenever you're ready.`
            : "Everyone's in — plan the lineup whenever you're ready.",
    });
    if (autoBuild) {
      // Defer one tick so the attendance state settles before the engine reads
      // present players.
      setTimeout(() => generateLineup(), 0);
    }
  }, [updateGame, toast, uiBridge, teamDataRef, generateLineup]);

  // ----- Lineup templates -----
  // Save the current lineup + batting order as a named template the coach
  // can apply to future games (especially useful for tournaments with
  // repeating opponents). Capped at 10 templates per team to keep the doc
  // size in check.
  const saveLineupTemplate = useCallback(
    (name: any) => {
      const inputs = uiBridge.current.getInputs();
      const { lineup, battingLineup } = inputs || {};
      if (!lineup) {
        toast.push({ kind: "warn", title: "No lineup to save as template" });
        return;
      }
      const trimmed = (name || "").trim() || "Untitled Template";
      // Slim like a game ({id, name, number} per slot) — a template straight
      // off the engine is ~330 KB and two or three fill the team doc.
      const tpl = slimGame({
        id: genId("tpl"),
        name: trimmed,
        lineup,
        battingLineup,
        createdAt: new Date().toISOString(),
      } as any);
      const existing = Array.isArray(teamDataRef.current.lineupTemplates)
        ? teamDataRef.current.lineupTemplates
        : [];
      const next = [...existing, tpl].slice(-10);
      updateTeam({ lineupTemplates: next });
      toast.push({
        kind: "success",
        title: "Template Saved",
        message: `"${trimmed}" is now available to apply to other games.`,
      });
    },
    [teamDataRef, updateTeam, toast, uiBridge],
  );

  // Apply a template to the currently-selected game's in-flight editor.
  // Stored lineups reference players by id; we leave them as-is and let
  // the editor flag any roster-gone players visually.
  const applyLineupTemplate = useCallback(
    (templateId: any) => {
      const tpl = (teamDataRef.current.lineupTemplates || []).find(
        (t: any) => t.id === templateId,
      );
      if (!tpl) return;
      uiBridge.current.applyTemplate?.(tpl);
      toast.push({
        kind: "info",
        title: "Template Applied",
        message: `Loaded "${tpl.name}". Tweak and save to keep the changes.`,
      });
    },
    [teamDataRef, toast, uiBridge],
  );

  const deleteLineupTemplate = useCallback(
    (templateId: any) => {
      const next = (teamDataRef.current.lineupTemplates || []).filter(
        (t: any) => t.id !== templateId,
      );
      updateTeam({ lineupTemplates: next });
    },
    [teamDataRef, updateTeam],
  );

  // Mid-game player removal. The inning the coach is on changes as little as
  // possible: the removed player's spot goes to the bench kid who has sat the
  // most so far (and can play it), nobody else moves, and only the innings
  // AFTER it are re-planned around what has happened. When that can't work —
  // the pitcher left (a new arm is a pitch-count decision), or nobody on the
  // bench can take the spot — the engine re-solves from the current inning
  // instead. Either way the player leaves the batting order (the rest of the
  // order stays) and the removal is recorded so the fairness math prorates
  // their played innings.
  const removePlayerMidGame = useCallback(
    (playerId: any, opts: any = {}) => {
      const { fromInning = 0, reason = "injury" } = opts;
      const inputs = uiBridge.current.getInputs?.() || {};
      const game =
        inputs.currentGame ||
        (teamDataRef.current.games || []).find(
          (g: any) => g.id === (opts.gameId || teamDataRef.current?.inGameId),
        );
      const gameId = game?.id || opts.gameId;
      if (!gameId) {
        toast.push({ kind: "error", title: "No game selected" });
        return;
      }
      // Re-read the game from teamData to make sure we have the latest
      // persisted lineup (InGameView passes its pendingLineup via opts).
      const persistedGame = (teamDataRef.current.games || []).find(
        (g: any) => g.id === gameId,
      );
      const existingLineup = opts.currentLineup || persistedGame?.lineup || [];
      const existingBatting =
        opts.currentBatting || persistedGame?.battingLineup || [];
      if (!Array.isArray(existingLineup) || existingLineup.length === 0) {
        toast.push({
          kind: "warn",
          title: "No lineup to rebuild",
          message: "Generate a lineup first before removing a player.",
        });
        return;
      }
      const existingRemovals = persistedGame?.midGameRemovals || {};
      // Active set = currently-rostered players who are still on the field
      // for this game: present (or no attendance flag) AND not previously
      // removed AND not the player we're removing now.
      const team = teamDataRef.current;
      // The game's pool (same gate as Generate — roster-inactive kids and
      // other tournaments' subs stay out), less everyone removed so far.
      const activePlayers = playersInGame(
        team,
        { ...(persistedGame || {}), id: gameId },
        persistedGame?.attendance,
      ).filter((p: any) => p.id !== playerId && !existingRemovals[p.id]);

      const fromInn = Math.min(
        Math.max(0, fromInning),
        existingLineup.length - 1,
      );

      // Tournament games redraft best-available from the depth chart
      // (competitive mode — no fairness ledger); rec games keep the relaxed
      // rec rebuild. Played innings 0..fromInn-1 are preserved verbatim
      // either way; the min-play floor is approximate across the replayed
      // innings, same in kind as the relaxed rec rebuild.
      const isTournament = isTournamentGame(team, persistedGame);

      const nextRemovals = {
        ...existingRemovals,
        [playerId]: { fromInning: fromInn, reason },
      };

      // Both engines can replay the innings already played (fromInning +
      // currentLineup). Which one re-plans the rest:
      //  - a Tournament game on a starter-first playing-time mode ("Bench
      //    plays 2+/1+ innings", "Starters play all game") continues with the
      //    tournament planner, so the coach's mode still holds for the innings
      //    left — the lineup on the field is the starting lineup from here on,
      //    with whoever stepped in for the removed player as one of them. If
      //    the planner can't build (the roster can no longer field a legal
      //    defense its way), the fairness engine below takes over;
      //  - so does any Tournament game with a sub the coach sent in for the
      //    rest of the game: only the planner can promise he never sits;
      //  - everything else runs the fairness engine, in competitive mode for
      //    a Tournament game, exactly as before.
      // An exception comes back as an error result, so a failed re-plan falls
      // through to the full re-solve and a failed re-solve to the toast —
      // never a dead button with the hurt kid still in the lineup.
      const engineInput = (fromInningArg: number, currentLineupArg: any[]) =>
        buildEngineInput(
          team,
          // The removal being made is part of the game the engine is told
          // about: it is how the planner knows whose spot was taken over.
          {
            ...(persistedGame || {}),
            id: gameId,
            midGameRemovals: nextRemovals,
          },
          {
            activePlayers,
            totalInnings: existingLineup.length,
            teamAge: persistedGame?.teamAge || team.teamAge,
            seed: Date.now() & 0xffffffff,
            relaxFairness: true,
            fromInning: fromInningArg,
            currentLineup: currentLineupArg,
          },
        );
      const staysInIds = heldSubIds(
        existingLineup,
        fromInn,
        persistedGame?.manualLocks,
        persistedGame?.staysInIds,
      ).filter((id) => id !== playerId);
      const usesPlanner =
        isTournament &&
        (staysInIds.length > 0 ||
          ["min2", "min1", "starters"].includes(
            String(engineInput(0, existingLineup).playingTime),
          ));
      // Set when the lineup that is saved came from the tournament planner:
      // its plan (starters, swaps, relief list) is saved with it.
      let continuedPlan: EngineResult | null = null;
      const runEngine = (
        fromInningArg: number,
        currentLineupArg: any[],
      ): EngineResult => {
        const input = engineInput(fromInningArg, currentLineupArg);
        continuedPlan = null;
        if (usesPlanner) {
          const planned = runEngineSafely(engineGenerateTournamentLineup, {
            ...input,
            // Spots the coach has held by hand stay held.
            stickyOverridesById: persistedGame?.manualLocks || {},
            staysInIds,
          });
          if (
            !planned.error &&
            Array.isArray(planned.lineup) &&
            planned.lineup.length >= existingLineup.length
          ) {
            continuedPlan = planned;
            return planned;
          }
        }
        return runEngineSafely(engineGenerateLineup, input);
      };

      // Minimal change to the current inning: hand the vacated spot to the
      // bench kid who has sat the most innings so far this game (ties: bench
      // order) and is cleared for it. P is left to the engine (see above).
      //
      // "Cleared" is the engine's own rule — isPositionBlocked, i.e. the
      // comfortable-positions whitelist (or a legacy restriction). This is an
      // AUTOMATIC pick, not the coach's: checking only the legacy
      // `restrictions` list dropped an outfield-only kid at shortstop on every
      // modern team, which stores comfortable positions and nothing else. In
      // Kid Pitch a kid who has pitched (this game or earlier today) is not
      // sent behind the plate either. Nobody qualifies -> the engine re-solves
      // the inning instead.
      const rosterById = new Map<string, any>(
        (team.players || []).map((p: any) => [p.id, p]),
      );
      const activeIds = new Set(activePlayers.map((p: any) => p.id));
      const satSoFar = (id: string) =>
        existingLineup
          .slice(0, fromInn + 1)
          .filter((inn: any) =>
            (inn?.BENCH || []).some((b: any) => b?.id === id),
          ).length;
      const kidPitch = isKidPitchGame(team, persistedGame);
      const pitchedToday = sameDayRoleSets(
        team.players,
        persistedGame?.date,
        gameId,
      ).pitched;
      const hasPitched = (id: string) =>
        pitchedToday.has(id) ||
        existingLineup
          .slice(0, fromInn + 1)
          .some((inn: any) => inn?.P?.id === id);
      const minimal = removeFromInning(
        existingLineup[fromInn] || {},
        playerId,
        (pos, benchKids) => {
          if (pos === "P") return undefined;
          let best: any;
          for (const b of benchKids) {
            const rp = rosterById.get(b.id);
            if (!rp || !activeIds.has(b.id)) continue;
            const cleared =
              pos === "C"
                ? isCatcherEligible(rp) && !(kidPitch && hasPitched(b.id))
                : !isPositionBlocked(rp, pos);
            if (!cleared) continue;
            if (!best || satSoFar(b.id) > satSoFar(best.id)) best = b;
          }
          return best;
        },
      );

      let nextLineup: any[] | null = null;
      let filled: { pos?: string; filledBy?: any } = {};
      let rebuiltCurrent = false;
      if (minimal) {
        const edited = existingLineup.map((inn: any, i: number) =>
          i === fromInn ? minimal.inning : inn,
        );
        if (fromInn >= edited.length - 1) {
          nextLineup = edited;
        } else {
          const replan = runEngine(fromInn + 1, edited);
          if (!replan.error && Array.isArray(replan.lineup)) {
            const rebuilt = replan.lineup;
            // Innings up to and including the current one stay exactly as set.
            nextLineup = edited.map((inn: any, i: number) =>
              i <= fromInn ? inn : rebuilt[i] || inn,
            );
          }
        }
        if (nextLineup) filled = minimal;
      }
      if (!nextLineup) {
        const result = runEngine(fromInn, existingLineup);
        if (result.error) {
          toast.push({
            kind: "error",
            title: "Rebuild failed",
            message: result.error,
          });
          return;
        }
        // Innings already played stay exactly as recorded. The engine replays
        // them from the players still in the game, so its copy has dropped
        // this player from every bench he sat on before leaving — and with it
        // his sat innings from the playing-time record.
        nextLineup = Array.isArray(result.lineup)
          ? result.lineup.map((inn: any, i: number) =>
              i < fromInn ? existingLineup[i] || inn : inn,
            )
          : existingLineup;
        rebuiltCurrent = true;
      }

      const nextBatting = (existingBatting || []).filter(
        (p: any) => p && p.id !== playerId,
      );
      // `continuedPlan` is whatever the LAST engine run left: the planner's
      // result when the saved innings are its own, null when the fairness
      // engine built them (or nothing after the current inning needed
      // planning).
      const plan = (continuedPlan as EngineResult | null)?.tournament || null;

      updateGame(gameId, {
        lineup: nextLineup,
        battingLineup: nextBatting,
        midGameRemovals: nextRemovals,
        // A Tournament game's saved plan describes the grid before this
        // change (and possibly the removed player). The planner's own
        // continuation replaces it; a fairness-engine redraft has no plan, so
        // the stale one is cleared.
        ...(isTournament ? { tournamentPlan: plan } : {}),
      });

      const removedPlayer = (team.players || []).find(
        (p: any) => p.id === playerId,
      );
      // What the playing-time setting couldn't deliver in the innings left.
      const planNotes = continuedPlan ? engineNotesOf(continuedPlan) : [];
      const hasLater = fromInn < nextLineup.length - 1;
      const defenseNote = rebuiltCurrent
        ? plan
          ? "Defense re-planned on your playing-time setting"
          : isTournament
            ? "Defense redrafted best-available from the depth chart"
            : "Defense rebuilt"
        : filled.filledBy
          ? `${filled.filledBy.name} takes over at ${filled.pos}${
              hasLater ? "; later innings re-planned" : ""
            }`
          : hasLater
            ? "Later innings re-planned"
            : "Lineup updated";
      toast.push({
        kind: "success",
        title: "Player removed",
        message: `${removedPlayer?.name || "Player"} removed from inning ${
          fromInn + 1
        } on. ${defenseNote}; batting order shrunk by one.${
          planNotes.length ? ` Heads up: ${planNotes.join(" ")}` : ""
        }`,
        duration: planNotes.length ? 9000 : 6000,
      });
    },
    [teamDataRef, updateGame, toast, uiBridge],
  );

  // Undo is deliberately NOT exported: the pre-roll snapshot is only ever
  // restored through the generate/re-roll toasts' Undo action
  // (applyUndoSnapshot above) — no other UI surface may reach it.
  return {
    generateLineup,
    regenerateLineup,
    regenerateDefense,
    regenerateBatting,
    saveCurrentGame,
    saveAttendance,
    saveLineupTemplate,
    applyLineupTemplate,
    deleteLineupTemplate,
    removePlayerMidGame,
  };
};
