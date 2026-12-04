import React, {
  useState,
  useRef,
  useEffect,
  useCallback,
  useMemo,
} from "react";
import { useNavigate, useLocation, useParams } from "react-router-dom";
import { UIContext, useTeam, useToast } from "../contexts";
import { playerPathFromId } from "../utils/playerSlug";
import { APP_NAME, getLocalDateString } from "../constants/ui";
import { applyLineupSwap, moveBatterTo } from "../utils/lineupSwap";
import { lineupSignature, battingSignature } from "../utils/lineupSignature";
import { stableStringify } from "../utils/teamEntityDocs";
import {
  isPlayerUnavailable,
  evalRoundRecency,
  playsGame,
} from "../utils/helpers";
import type {
  EvaluationEvent,
  Game,
  GradeMap,
  Inning,
  SlimPlayer,
  TournamentPlan,
} from "../types";

// UIProvider extracted from App.tsx: local UI state (selections,
// in-game session, attendance) exposed through UIContext.

const TAB_TITLE_LABELS: Record<string, string> = {
  home: "Dashboard",
  stats: "Stats",
  roster: "Roster",
  schedule: "Schedule",
  practices: "Practices",
  depthChart: "Depth Chart",
  evaluation: "Evaluation",
  tryouts: "Tryouts",
  families: "Families",
  interest: "Interest",
  playerInfo: "Player Info",
  availability: "Availability",
  finances: "Finances",
  settings: "Settings",
  // Standalone pages have no tab; activeTab carries their first URL segment
  // (useMainShellRouting's phantom ids). Without an entry the browser tab,
  // history and task switcher show only the team name for them.
  help: "Help",
  awards: "Awards",
  lineup: "What-If Lineup",
  "season-report": "Season Report",
  "playing-time": "Playing Time",
};

export const UIProvider = ({ children }: { children: React.ReactNode }) => {
  const team = useTeam();
  const toast = useToast();
  const navigateToRoute = useNavigate();

  // Schedule tab state
  const [selectedGameId, setSelectedGameId] = useState<string | null>(null);
  const [isAddingGame, setIsAddingGame] = useState(false);
  const [newGameForm, setNewGameForm] = useState({
    date: getLocalDateString(),
    time: "",
    location: "",
    isHome: true,
    opponent: "",
    leagueRuleSet: "USSSA",
    pitchingFormat: "Kid Pitch",
    isScrimmage: false,
  });
  const [scoringGameId, setScoringGameId] = useState<string | null>(null); // game whose score is being entered inline
  const [inGameId, setInGameId] = useState<string | null>(null); // game currently in In-Game mode
  const [inGameInning, setInGameInning] = useState(0); // current inning during in-game mode (0-indexed)
  const [inGameSelection, setInGameSelection] = useState<{
    type: "position" | "bench";
    pos?: string;
    playerId?: string;
  } | null>(null); // first tap of a swap pair
  const [inGameUndoStack, setInGameUndoStack] = useState<unknown[]>([]); // last swap undo data
  const [activeTab, setActiveTab] = useState("home");
  // The past-season import review lives at /settings/import/past-season; the
  // parsed rows travel via navigation state, not provider state.
  const [currentGameAttendance, setCurrentGameAttendance] = useState<
    Record<string, boolean>
  >({});
  const [firstInningLineup, setFirstInningLineup] = useState<
    Record<string, string>
  >({});
  const [lineup, setLineup] = useState<Inning[] | null>(null);
  const [battingLineup, setBattingLineup] = useState<SlimPlayer[] | null>(null);
  // Penalty score emitted by the engine for the current in-editor lineup
  // (null when no generated lineup is in scope). Lower = better.
  const [lineupQualityPenalty, setLineupQualityPenalty] = useState<
    number | null
  >(null);
  // Tournament plan (starters / scripted subs / relief options) riding with
  // the current in-editor lineup. Null for Rec lineups.
  const [tournamentPlan, setTournamentPlan] = useState<TournamentPlan | null>(
    null,
  );
  const [swapSelection, setSwapSelection] = useState<{
    innIdx: number;
    pos: string;
    player: SlimPlayer;
  } | null>(null);
  const [gameSaved, setGameSaved] = useState(false);
  const [opponentName, setOpponentName] = useState("");

  // Header state
  const [isAddingTeam, setIsAddingTeam] = useState(false);
  const [newTeamName, setNewTeamName] = useState("");

  // Roster/profile state. Adding a player is a routed page (/roster/new) —
  // see openAddPlayer below.
  const [viewingPlayerId, setViewingPlayerId] = useState<string | null>(null);

  // Help lives at /help and /help/:topicId (routed pages) — deep links go
  // through navigate, not provider state.

  // Coach state
  const [isAddingCoach, setIsAddingCoach] = useState(false);
  const [newCoachForm, setNewCoachForm] = useState({
    name: "",
    role: "Head Coach",
  });

  // Eval state
  const [teamEvalGrades, setTeamEvalGrades] = useState<
    Record<string, GradeMap>
  >({});
  // Eval round selection: null = creating a new round, otherwise = id of an
  // existing eval event being viewed/edited.
  const [selectedRoundId, setSelectedRoundId] = useState<string | null>(null);
  // Eval trend lives at /evaluation/trend/:playerId (routed page).

  // Sync attendance/firstInning/lineup with the selected game
  const gamesRef = useRef(team.team.games);
  // Opening In-Game mode. A DIFFERENT game starts where it was left (its saved
  // liveInning) with a fresh undo history; re-opening the SAME game — after
  // closing it to check the schedule, say — comes back exactly as it was, undo
  // included. Covers every way in: Home, Schedule, and a reload of
  // /in-game/:gameId.
  const lastInGameIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!inGameId || inGameId === lastInGameIdRef.current) return;
    lastInGameIdRef.current = inGameId;
    const g = (gamesRef.current || []).find((x: Game) => x.id === inGameId);
    const total = Array.isArray(g?.lineup) ? g!.lineup!.length : 0;
    const live = typeof g?.liveInning === "number" ? g.liveInning : 0;
    setInGameInning(Math.min(Math.max(0, live), Math.max(0, total - 1)));
    setInGameSelection(null);
    setInGameUndoStack([]);
  }, [inGameId]);
  useEffect(() => {
    gamesRef.current = team.team.games;
  }, [team.team.games]);

  // Dynamic browser-tab title: "<Team Name> · <Screen>" so the tab (and any
  // bookmark) reflects which team and screen the coach is on. Falls back to
  // the brand name before a team has loaded. The public Tryouts Portal sets
  // its own title (see TryoutsPortal) — this provider doesn't wrap it.
  const teamName = team.team?.name;
  useEffect(() => {
    const screen = inGameId ? "In-Game" : TAB_TITLE_LABELS[activeTab] || "";
    const name = (teamName || "").trim();
    document.title = name ? (screen ? `${name} · ${screen}` : name) : APP_NAME;
  }, [teamName, activeTab, inGameId]);

  // Snapshot of the game data we last loaded into local editor state, used
  // by the conflict-detection effect below. We compare against this — not
  // against the live `team.team.games` reference — so we can tell whether
  // the *user* edited locally vs. whether a *remote* snapshot changed the
  // game underneath us.
  const loadedGameRef = useRef<{
    id: string;
    lineupSig: string;
    battingSig: string;
    // The game's attendance map as the SERVER last had it (not what is on
    // screen, which also carries defaults and unsaved taps). The baseline the
    // per-player merge in the conflict effect compares remote changes to.
    attendance: Record<string, boolean>;
  } | null>(null);
  // Which players' attendance THE COACH has changed on this game and not yet
  // written — as opposed to entries that are on screen only because they were
  // loaded or defaulted. Attendance is one value per kid and two coaches at a
  // game routinely mark different kids, so "who edited what" is tracked per
  // player: a remote change to an untouched player is adopted, a touched
  // player keeps the coach's tap, and a save writes only what was touched.
  const touchedAttendanceRef = useRef<{
    gameId: string | null;
    ids: Set<string>;
  }>({ gameId: null, ids: new Set() });

  // ----- Autosave -----
  // A built, re-rolled or hand-edited lineup used to live only on screen until
  // the coach tapped "Save Game Data" — and switching games (or closing the
  // app) quietly threw it away. Now every coach EDIT (build / re-roll / undo,
  // template, cell swap, batting move, attendance tap) marks the game edited,
  // and a short debounce writes it. Loading a game into the editor is not an
  // edit, so opening one never writes. The pending save is tied to the game
  // it was made on (captured at edit time) and is flushed on a game switch,
  // when the page hides, and on unmount — so it can never land on the wrong
  // game or be lost. If another coach changes the same game while an edit is
  // pending, autosave stands down for that game (see the conflict effect) and
  // the coach decides with the explicit Save.
  const AUTOSAVE_MS = 700;
  const selectedGameIdRef = useRef(selectedGameId);
  const latestEditorRef = useRef({
    lineup,
    battingLineup,
    currentGameAttendance,
    tournamentPlan,
    lineupQualityPenalty,
  });
  useEffect(() => {
    selectedGameIdRef.current = selectedGameId;
    latestEditorRef.current = {
      lineup,
      battingLineup,
      currentGameAttendance,
      tournamentPlan,
      lineupQualityPenalty,
    };
  });
  const pendingAutosaveRef = useRef<{
    gameId: string;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const autosaveBlockedRef = useRef<string | null>(null);
  const [editTick, setEditTick] = useState(0);
  const editedGameRef = useRef<string | null>(null);
  // WHAT was edited on the pending game. An attendance tap used to save the
  // whole editor — lineup, batting order and all — so a coach marking a kid
  // late re-wrote a lineup they had never touched over whatever another
  // coach had just saved. Each kind now writes only its own fields.
  const editedKindsRef = useRef<{
    gameId: string | null;
    lineup: boolean;
    attendance: boolean;
  }>({ gameId: null, lineup: false, attendance: false });
  const markEdited = useCallback((kind: "lineup" | "attendance" = "lineup") => {
    const gameId = selectedGameIdRef.current;
    editedGameRef.current = gameId;
    if (editedKindsRef.current.gameId !== gameId) {
      editedKindsRef.current = { gameId, lineup: false, attendance: false };
    }
    editedKindsRef.current[kind] = true;
    setEditTick((t) => t + 1);
  }, []);
  const updateGameForAutosave = team.updateGame;
  const flushAutosave = useCallback(() => {
    const pending = pendingAutosaveRef.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingAutosaveRef.current = null;
    if (autosaveBlockedRef.current === pending.gameId) return;
    const s = latestEditorRef.current;
    // A pending save with no record of what was edited cannot happen through
    // markEdited; if it ever did, write everything rather than drop an edit.
    const kinds =
      editedKindsRef.current.gameId === pending.gameId
        ? editedKindsRef.current
        : { lineup: true, attendance: true };
    // The attendance to store, built PER PLAYER against the freshest copy of
    // the game: the coach's own taps as tapped; every other player exactly as
    // already stored (so this save can never revert another coach's mark from
    // a copy that is seconds stale); and for a player nobody has recorded
    // yet, the default on screen — the one the lineup was built against, and
    // the durable record of who was there. The provider then writes only the
    // entries that actually differ.
    const stored: Record<string, boolean> =
      (gamesRef.current || []).find((g: Game) => g.id === pending.gameId)
        ?.attendance || {};
    const touched =
      touchedAttendanceRef.current.gameId === pending.gameId
        ? touchedAttendanceRef.current.ids
        : new Set<string>();
    const attendance: Record<string, boolean> = { ...stored };
    for (const [id, value] of Object.entries(s.currentGameAttendance || {})) {
      if (touched.has(id) || !(id in stored)) attendance[id] = value;
    }
    const writeLineup = !!s.lineup && kinds.lineup;
    const patch = writeLineup
      ? {
          lineup: s.lineup,
          battingLineup: s.battingLineup,
          attendance,
          tournamentPlan: s.tournamentPlan || null,
          qualityPenalty:
            typeof s.lineupQualityPenalty === "number"
              ? s.lineupQualityPenalty
              : null,
        }
      : { attendance };
    updateGameForAutosave?.(pending.gameId, patch);
    // What's on the server is now what was written — so the write's own echo
    // is never read as another coach's change. (The lineup baseline moves
    // only when the lineup was part of the write.)
    if (loadedGameRef.current?.id === pending.gameId) {
      loadedGameRef.current = {
        ...loadedGameRef.current,
        ...(writeLineup
          ? {
              lineupSig: lineupSignature(s.lineup),
              battingSig: battingSignature(s.battingLineup),
            }
          : {}),
        attendance,
      };
    }
    // Nothing is unwritten any more.
    editedKindsRef.current = { gameId: null, lineup: false, attendance: false };
    touched.clear();
    setGameSaved(true);
    setTimeout(() => setGameSaved(false), 2000);
  }, [updateGameForAutosave]);
  useEffect(() => {
    if (editTick === 0) return;
    const gameId = editedGameRef.current;
    if (!gameId || autosaveBlockedRef.current === gameId) return;
    if (
      pendingAutosaveRef.current &&
      pendingAutosaveRef.current.gameId !== gameId
    )
      flushAutosave();
    if (pendingAutosaveRef.current)
      clearTimeout(pendingAutosaveRef.current.timer);
    pendingAutosaveRef.current = {
      gameId,
      timer: setTimeout(flushAutosave, AUTOSAVE_MS),
    };
  }, [editTick, flushAutosave]);
  useEffect(() => {
    const onVis = () => {
      if (document.hidden) flushAutosave();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", flushAutosave);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", flushAutosave);
      flushAutosave();
    };
  }, [flushAutosave]);
  // Attendance taps from the Game Day grid: an edit — of exactly the players
  // whose value changed, which is what gets remembered (see
  // touchedAttendanceRef) and later written.
  const updateCurrentGameAttendance = useCallback(
    (next: Record<string, boolean>) => {
      const gameId = selectedGameIdRef.current;
      if (touchedAttendanceRef.current.gameId !== gameId) {
        touchedAttendanceRef.current = { gameId, ids: new Set() };
      }
      const prev = latestEditorRef.current.currentGameAttendance || {};
      for (const id of new Set([...Object.keys(prev), ...Object.keys(next)])) {
        if (prev[id] !== next[id]) touchedAttendanceRef.current.ids.add(id);
      }
      setCurrentGameAttendance(next);
      markEdited("attendance");
    },
    [markEdited],
  );

  // The generate/re-roll Undo toast is GAME-scoped: its snapshot refuses to
  // apply once a different game is selected (useLineupActions), which would
  // leave the still-visible button a silent no-op. TeamProvider owns the
  // toast id (beside the snapshot ref); this provider owns selectedGameId —
  // so the game-switch effect below reports the change through this callback
  // and the toast is dismissed at the seam. Stable (useCallback on toast).
  const dismissLineupUndoToast = team.dismissLineupUndoToast;
  useEffect(() => {
    // Any selection change — another game, or no game at all (deselect /
    // deleted game) — invalidates the toast. On first mount / first selection
    // there is no live undo toast and this is a no-op.
    dismissLineupUndoToast?.();
    // Land any pending autosave on the game it was made on before this
    // selection replaces the editor state.
    flushAutosave();
    autosaveBlockedRef.current = null;
    // A different game: nothing on it has been touched yet.
    touchedAttendanceRef.current = { gameId: selectedGameId, ids: new Set() };
    if (!selectedGameId) {
      loadedGameRef.current = null;
      return;
    }
    const game = gamesRef.current.find((g: Game) => g.id === selectedGameId);
    if (!game) return;
    loadedGameRef.current = {
      id: game.id,
      lineupSig: lineupSignature(game.lineup),
      battingSig: battingSignature(game.battingLineup),
      attendance: game.attendance || {},
    };
    setOpponentName(game.opponent || "");
    setLineup(game.lineup || null);
    setBattingLineup(game.battingLineup || null);
    setLineupQualityPenalty(
      typeof game.qualityPenalty === "number" ? game.qualityPenalty : null,
    );
    setTournamentPlan(game.tournamentPlan || null);
    setCurrentGameAttendance(game.attendance || {});
    setGameSaved(false);
  }, [selectedGameId, dismissLineupUndoToast, flushAutosave]);

  // Detect when a remote Firestore snapshot updates the game we're editing.
  // If the user has no unsaved local changes, silently re-sync. If they do,
  // surface a toast so they know their next save will clobber the remote
  // edit (better than silently overwriting another coach's work).
  //
  // All three comparisons run on lineupSignature/battingSignature — who is in
  // which slot — never on raw JSON. The in-editor lineup carries whole player
  // objects off the engine while the stored one is slimmed to
  // {id, name, number}, so the two are byte-different even when they are the
  // same lineup: a JSON compare read every save's own echo as a remote edit
  // and put this warning on screen every single time a coach hit Save.
  useEffect(() => {
    if (!selectedGameId || !loadedGameRef.current) return;
    if (loadedGameRef.current.id !== selectedGameId) return;
    const game = team.team.games.find((g: Game) => g.id === selectedGameId);
    if (!game) return;

    // ATTENDANCE first, and on its own terms: per player, not all-or-nothing.
    // The open editor used to ignore a remote attendance change entirely
    // (only the lineup was compared) and its next save then wrote the whole
    // stale map back — the assistant marks three kids absent at the gate, the
    // head's screen never shows it, and the head's next tap un-marks them.
    // Now every player whose stored value moved is adopted unless THIS coach
    // has an unsaved tap on that same player, which stands (and is the only
    // thing their save will write).
    const remoteAttendance: Record<string, boolean> = game.attendance || {};
    const baseAttendance = loadedGameRef.current.attendance;
    if (stableStringify(remoteAttendance) !== stableStringify(baseAttendance)) {
      const touched =
        touchedAttendanceRef.current.gameId === game.id
          ? touchedAttendanceRef.current.ids
          : new Set<string>();
      const moved = [
        ...new Set([
          ...Object.keys(remoteAttendance),
          ...Object.keys(baseAttendance),
        ]),
      ].filter(
        (id) => remoteAttendance[id] !== baseAttendance[id] && !touched.has(id),
      );
      loadedGameRef.current = {
        ...loadedGameRef.current,
        attendance: remoteAttendance,
      };
      if (moved.length > 0) {
        setCurrentGameAttendance((prev) => {
          let next = prev;
          for (const id of moved) {
            if (id in remoteAttendance) {
              if (next[id] === remoteAttendance[id]) continue;
              if (next === prev) next = { ...prev };
              next[id] = remoteAttendance[id];
            } else if (id in next) {
              // Removed on the server (the player left the roster): drop it
              // here too; a still-rostered player is re-defaulted below.
              if (next === prev) next = { ...prev };
              delete next[id];
            }
          }
          return next;
        });
      }
    }

    const remoteLineupSig = lineupSignature(game.lineup);
    const remoteBattingSig = battingSignature(game.battingLineup);
    const remoteChanged =
      remoteLineupSig !== loadedGameRef.current.lineupSig ||
      remoteBattingSig !== loadedGameRef.current.battingSig;
    if (!remoteChanged) return;

    const localLineupSig = lineupSignature(lineup);
    const localBattingSig = battingSignature(battingLineup);
    const localUnsaved =
      localLineupSig !== loadedGameRef.current.lineupSig ||
      localBattingSig !== loadedGameRef.current.battingSig;
    // The remote snapshot already matches what we have locally — our OWN save
    // echoing back, or another device landing on the identical lineup. Not a
    // conflict: adopt it silently.
    const remoteMatchesLocal =
      remoteLineupSig === localLineupSig &&
      remoteBattingSig === localBattingSig;

    if (!localUnsaved || remoteMatchesLocal) {
      loadedGameRef.current = {
        ...loadedGameRef.current,
        lineupSig: remoteLineupSig,
        battingSig: remoteBattingSig,
      };
      setLineup(game.lineup || null);
      setBattingLineup(game.battingLineup || null);
      // Attendance is NOT replaced wholesale here any more: the per-player
      // merge above already adopted everything the coach hasn't touched, and
      // replacing the map threw away their unsaved taps every time a lineup
      // save (their own included) echoed back.
    } else {
      // Don't let autosave silently overwrite the other coach: stand down for
      // this game until the coach saves explicitly (or reopens the game).
      autosaveBlockedRef.current = game.id;
      const pending = pendingAutosaveRef.current;
      if (pending && pending.gameId === game.id) {
        clearTimeout(pending.timer);
        pendingAutosaveRef.current = null;
      }
      toast.push({
        kind: "warn",
        title: "Another coach changed this game",
        message:
          "Their lineup is on the server; yours is still on screen and won't save automatically. Tap Save Game Data to keep yours, or reopen the game to load theirs.",
        duration: 8000,
      });
      // Update the snapshot so we don't fire the warning again for the
      // same remote version.
      loadedGameRef.current = {
        ...loadedGameRef.current,
        lineupSig: remoteLineupSig,
        battingSig: remoteBattingSig,
      };
    }
  }, [team.team.games, selectedGameId, lineup, battingLineup, toast]);

  // Clear any selected/scoring/in-game id whose underlying game has been
  // deleted (locally or via a remote snapshot). Without this, the UI would
  // try to render against a non-existent game until the next interaction.
  //
  // "Not in the list" only means "deleted" once the list can be trusted. On a
  // refresh or deep link the id arrives from the URL (/schedule/game/:id,
  // /in-game/:id) before the games do, and clearing it then threw the coach
  // out of the game they had open — mid-game, back to the schedule. So an id
  // is cleared when it WAS in the list and has left it (a delete, local or
  // remote — works offline too), or when the team has finished loading and
  // the server has confirmed the games it holds (a stale or mistyped link).
  const seenGameIdsRef = useRef<Set<string>>(new Set());
  const gamesListSettled = !team.loading && team.gamesServerConfirmed === true;
  useEffect(() => {
    const ids = new Set<string>(team.team.games.map((g: Game) => g.id));
    const seen = seenGameIdsRef.current;
    const gone = (id: string | null) =>
      !!id && !ids.has(id) && (gamesListSettled || seen.has(id));
    if (gone(selectedGameId)) setSelectedGameId(null);
    if (gone(scoringGameId)) setScoringGameId(null);
    if (gone(inGameId)) setInGameId(null);
    ids.forEach((id) => seen.add(id));
  }, [
    team.team.games,
    selectedGameId,
    scoringGameId,
    inGameId,
    gamesListSettled,
  ]);
  // When players list changes, fill in attendance defaults. A kid defaults
  // absent when inactive on the roster, scheduled out on the game's date
  // (absences entered ahead of time on the player profile), OR injured-out
  // (health status on the profile) — the coach can still toggle them back in
  // the Game Day Attendance grid.
  useEffect(() => {
    // The game itself, not just its date: a parent's "out 8–10 am" block
    // must not default the kid absent for a 5 pm game that day.
    const selectedGame = team.team.games.find(
      (g: Game) => g.id === selectedGameId,
    );
    const tournaments = team.team.tournaments || [];
    setCurrentGameAttendance((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const p of team.team.players) {
        if (next[p.id] === undefined) {
          // A tournament sub is only ever defaulted in for the games of the
          // tournament they were brought in for — every other game defaults
          // them out, so a borrowed weekend arm can't drift onto the rest of
          // the schedule via a stale attendance map.
          next[p.id] =
            playsGame(p, selectedGameId, tournaments) &&
            p.present !== false &&
            !isPlayerUnavailable(p, selectedGame);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [
    team.team.players,
    team.team.games,
    team.team.tournaments,
    selectedGameId,
  ]);

  // Sync teamEvalGrades based on selectedRoundId:
  //   - If a specific round is selected, load its grades for editing
  //   - If no round selected (= creating new), load from latest round as a
  //     starting baseline. Coach can then adjust and save as a new round.
  //
  // It SEEDS the form; it must never overwrite what the coach has typed
  // since. It used to re-seed on every evaluationEvents change — and that
  // list is replaced by every eval-rounds snapshot, including one caused by
  // an ASSISTANT saving their own round. A head coach halfway down the roster
  // lost every unsaved grade the moment anyone else on the staff hit Save.
  // So: a different round (or coach) always seeds; the same round re-seeds
  // only while the form still holds exactly what it was last seeded with.
  const teamEvalGradesRef = useRef(teamEvalGrades);
  useEffect(() => {
    teamEvalGradesRef.current = teamEvalGrades;
  });
  const evalSeedRef = useRef<{ key: string; sig: string } | null>(null);
  useEffect(() => {
    if (!team.user) return;
    const mine = team.team.evaluationEvents
      .filter(
        (e: EvaluationEvent) =>
          e.coachRole === "Head" && e.evaluatorId === team.user.uid,
      )
      // createdAt-aware: rounds snapped to the same due date used to tie and
      // resolve to the OLDER one, pre-filling stale grades.
      .sort(evalRoundRecency);
    // A selected round loads its own grades; "new round" pre-fills with the
    // latest round's.
    const seed: Record<string, GradeMap> | undefined = (
      selectedRoundId
        ? mine.find((e: EvaluationEvent) => e.id === selectedRoundId)
        : mine[0]
    )?.grades;
    const key = `${team.user.uid}:${selectedRoundId ?? ""}`;
    const formSig = stableStringify(teamEvalGradesRef.current);
    const last = evalSeedRef.current;
    const sameRound = last?.key === key;
    if (!seed) {
      // Nothing to seed from (yet). On a round change, what is on screen
      // becomes the baseline, so grades typed before the rounds arrive count
      // as the coach's edits rather than as a stale seed.
      if (!sameRound) evalSeedRef.current = { key, sig: formSig };
      return;
    }
    const seedSig = stableStringify(seed);
    if (sameRound && formSig !== last.sig) {
      // The coach has unsaved grades on this round: leave the form alone.
      // If the stored round now EQUALS the form, that is their own save
      // echoing back — the form is clean again.
      if (seedSig === formSig) evalSeedRef.current = { key, sig: seedSig };
      return;
    }
    evalSeedRef.current = { key, sig: seedSig };
    if (seedSig !== formSig) setTeamEvalGrades(seed);
  }, [team.user, team.team.evaluationEvents, selectedRoundId]);

  // Lineup edits (swap / add inning / remove inning / reorder batters)
  const handleCellClick = useCallback(
    (innIdx: number, pos: string, player: SlimPlayer) => {
      if (!swapSelection) {
        if (player) setSwapSelection({ innIdx, pos, player });
        return;
      }
      if (swapSelection.innIdx !== innIdx) {
        setSwapSelection({ innIdx, pos, player });
        return;
      }
      if (swapSelection.pos === pos) {
        setSwapSelection(null);
        return;
      }
      setLineup((cur: Inning[] | null) => {
        if (!cur) return cur;
        // Lineup edits carry forward to the remaining innings so the coach's
        // change holds for the rest of the game — not just the inning they
        // edited — while leaving the rule-capped catcher and any inning whose
        // arrangement already differs (rotation / scripted subs) alone. See
        // applyLineupSwap for the full contract.
        return applyLineupSwap(cur, {
          innIdx,
          sPos: swapSelection.pos,
          // swapSelection is only seeded from a truthy player tap, so non-null.
          sPlayer: swapSelection.player as NonNullable<SlimPlayer>,
          tPos: pos,
          tPlayer: player,
          carryForward: true,
        });
      });
      setSwapSelection(null);
      markEdited();
    },
    [swapSelection, markEdited],
  );

  const moveBatter = useCallback(
    (idx: number, delta: number) => {
      setBattingLineup((cur: SlimPlayer[] | null) => {
        if (!cur) return cur;
        const target = idx + delta;
        if (target < 0 || target >= cur.length) return cur;
        const next = [...cur];
        [next[idx], next[target]] = [next[target], next[idx]];
        return next;
      });
      markEdited();
    },
    [markEdited],
  );

  // Drop a batter into a new slot — the batting order's drag-and-drop. The
  // move itself is pure (moveBatterTo), which also makes a no-op drag return
  // the same array and re-render nothing.
  const reorderBatter = useCallback(
    (from: number, to: number) => {
      if (from === to) return;
      setBattingLineup((cur: SlimPlayer[] | null) =>
        cur ? moveBatterTo(cur, from, to) : cur,
      );
      markEdited();
    },
    [markEdited],
  );

  // Each player has their own page: /roster/<name-slug>. Callers still pass an
  // id — the identity everything else is keyed by — and the slug is derived
  // here so no call site has to know about the naming. PlayerProfilePage
  // resolves the segment back to a player and sets viewingPlayerId, which the
  // profile content reads.
  const players = team.team?.players;
  const openPlayerProfile = useCallback(
    (id: string) => navigateToRoute(playerPathFromId(id, players)),
    [navigateToRoute, players],
  );

  // Adding a player is the /roster/new page. A provider-level shortcut (like
  // openPlayerProfile) so Home, the palette, tours, and help CTAs can all
  // open it without each pulling in useNavigate.
  const openAddPlayer = useCallback(
    () => navigateToRoute("/roster/new"),
    [navigateToRoute],
  );

  // Wire the bridge that TeamProvider uses. The ref is a foreign object
  // owned by TeamProvider; mutating it during render would be a
  // setState-like side effect. Defer to an effect that runs after commit
  // so React's rules-of-hooks invariants hold and concurrent rendering
  // can't observe a half-written bridge.
  const uiBridgeRef = team.uiBridge;
  useEffect(() => {
    uiBridgeRef.current = {
      getInputs: () => {
        const currentGame = team.team.games.find(
          (g: Game) => g.id === selectedGameId,
        );
        return {
          currentGame,
          currentGameAttendance,
          firstInningLineup,
          previousLineup: lineup,
          previousBattingLineup: battingLineup,
          lineup,
          battingLineup,
          lineupQualityPenalty,
          tournamentPlan,
          teamEvalGrades,
          selectedRoundId,
        };
      },
      applyResult: ({
        lineup: newLineup,
        battingLineup: newBatting,
        qualityPenalty,
        tournament,
      }: {
        lineup: Inning[] | null;
        battingLineup: SlimPlayer[] | null;
        qualityPenalty?: number | null;
        tournament?: TournamentPlan | null;
      }) => {
        setLineup(newLineup);
        setBattingLineup(newBatting);
        setLineupQualityPenalty(
          typeof qualityPenalty === "number" ? qualityPenalty : null,
        );
        // A Rec result (no tournament field) clears any stale plan.
        setTournamentPlan(tournament || null);
        setSwapSelection(null);
        setGameSaved(false);
        markEdited();
      },
      applyTemplate: (
        tpl: {
          lineup?: Inning[] | null;
          battingLineup?: SlimPlayer[] | null;
        } | null,
      ) => {
        if (!tpl) return;
        setLineup(tpl.lineup || null);
        setBattingLineup(tpl.battingLineup || null);
        // Templates predate these fields — clear them so the chip doesn't
        // show a stale quality score or sub plan from a different lineup.
        setLineupQualityPenalty(null);
        setTournamentPlan(null);
        setSwapSelection(null);
        setGameSaved(false);
        markEdited();
      },
      // An explicit save writes everything on screen: nothing is pending any
      // more, and autosave resumes (the coach chose their version).
      markSaved: () => {
        if (pendingAutosaveRef.current) {
          clearTimeout(pendingAutosaveRef.current.timer);
          pendingAutosaveRef.current = null;
        }
        autosaveBlockedRef.current = null;
        // Every tap on screen was just written: none is "unsaved" any more,
        // and the stored attendance is what the coach sees.
        editedKindsRef.current = {
          gameId: null,
          lineup: false,
          attendance: false,
        };
        touchedAttendanceRef.current.ids.clear();
        if (loadedGameRef.current?.id === selectedGameIdRef.current) {
          loadedGameRef.current = {
            ...loadedGameRef.current,
            attendance: {
              ...loadedGameRef.current.attendance,
              ...(latestEditorRef.current.currentGameAttendance || {}),
            },
          };
        }
        setGameSaved(true);
        setTimeout(() => setGameSaved(false), 2000);
      },
    };
  });

  const value = useMemo(
    () => ({
      selectedGameId,
      setSelectedGameId,
      isAddingGame,
      setIsAddingGame,
      newGameForm,
      setNewGameForm,
      scoringGameId,
      setScoringGameId,
      activeTab,
      setActiveTab,
      inGameId,
      setInGameId,
      inGameInning,
      setInGameInning,
      inGameSelection,
      setInGameSelection,
      inGameUndoStack,
      setInGameUndoStack,
      currentGameAttendance,
      setCurrentGameAttendance,
      updateCurrentGameAttendance,
      firstInningLineup,
      setFirstInningLineup,
      lineup,
      setLineup,
      battingLineup,
      setBattingLineup,
      lineupQualityPenalty,
      tournamentPlan,
      swapSelection,
      gameSaved,
      handleCellClick,
      moveBatter,
      reorderBatter,
      opponentName,
      setOpponentName,
      isAddingTeam,
      setIsAddingTeam,
      newTeamName,
      setNewTeamName,
      openAddPlayer,
      viewingPlayerId,
      setViewingPlayerId,
      openPlayerProfile,
      isAddingCoach,
      setIsAddingCoach,
      newCoachForm,
      setNewCoachForm,
      teamEvalGrades,
      setTeamEvalGrades,
      selectedRoundId,
      setSelectedRoundId,
    }),
    [
      selectedGameId,
      isAddingGame,
      newGameForm,
      scoringGameId,
      activeTab,
      inGameId,
      inGameInning,
      inGameSelection,
      inGameUndoStack,
      currentGameAttendance,
      firstInningLineup,
      lineup,
      battingLineup,
      lineupQualityPenalty,
      tournamentPlan,
      swapSelection,
      gameSaved,
      handleCellClick,
      moveBatter,
      reorderBatter,
      opponentName,
      isAddingTeam,
      newTeamName,
      openAddPlayer,
      viewingPlayerId,
      openPlayerProfile,
      isAddingCoach,
      newCoachForm,
      teamEvalGrades,
      selectedRoundId,
      updateCurrentGameAttendance,
    ],
  );

  return <UIContext.Provider value={value}>{children}</UIContext.Provider>;
};
