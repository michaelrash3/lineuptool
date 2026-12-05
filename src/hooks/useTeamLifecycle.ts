// src/hooks/useTeamLifecycle.ts
// Team lifecycle commands (switch / create / advance-season / upload-logo /
// delete / leave) extracted from TeamProvider. Pure DI: component state and
// setters are injected; Firestore + season-rollover utilities are imported
// directly. Logic is verbatim; the provider destructures the same six commands.
import { useCallback } from "react";
import type { User } from "firebase/auth";
import {
  doc,
  collection,
  setDoc,
  getDoc,
  getDocs,
  writeBatch,
  updateDoc,
  arrayRemove,
  deleteField,
  FieldPath,
} from "firebase/firestore";
import type { DocumentReference } from "firebase/firestore";
import { db, appId } from "../firebase";
import type {
  ConfirmContextValue,
  Player,
  ToastContextValue,
  TryoutSignup,
} from "../types";
import { errCode, errMessage } from "../utils/diagnostics";
import { portalLinkRef } from "../utils/portalLinks";
import { portalScheduleRef } from "../utils/portalSchedule";
import { downloadTeamBackup } from "../utils/teamBackup";
import { downscaleImageToDataURL } from "../components/shared";
import { buildPlayerSeasonSummaries } from "../utils/playerDevelopment";
import {
  readEvalCategoryConfig,
  scoredCustomCategories,
} from "../utils/evalCategories";
import { rolloverDevPlan } from "../utils/developmentPlan";
import {
  buildOpponentSeasonAggregates,
  appendOpponentArchive,
} from "../utils/opponentHistory";
import { saveEvalRound, deleteEvalRound } from "../utils/evalRounds";
import { CALENDAR_FEED_TOKEN_RE, calendarFeedRef } from "../utils/calendarFeed";
import {
  deleteAllSignupDocs,
  dropLegacySignupArray,
} from "../utils/tryoutSignupDocs";
import {
  blankStats,
  buildPreseasonSeedRound,
  dateToIsoLocal,
  isReturning,
  countsTowardStats,
  mergeTeamEntries,
  financeSummary,
  formatCurrency,
  rollFinancesForNewSeason,
  shouldRollFinances,
  genId,
  isSubPlayer,
} from "../utils/helpers";
import {
  DEFAULT_TEAM_DATA,
  NEW_TEAM_DOC,
  allowedPitchingFormats,
  bumpAgeTier,
  computeNextSeason,
} from "../constants/ui";

interface UseTeamLifecycleArgs {
  user: User | null;
  teams: { id: string; name: string }[];
  activeTeamId: string | null;
  setActiveTeamId: (id: string | null) => void;
  setSyncStatus: (status: string) => void;
  // Ref to the live team doc — callbacks read teamDataRef.current at call time
  // so they keep a stable identity across Firestore snapshots (same pattern as
  // updateTeam in TeamProvider). The team carries more fields at runtime than
  // the strict Team interface models; typed permissively (any) to mirror the
  // TeamProvider surface.
  teamDataRef: React.MutableRefObject<any>;
  // Resolves to whether the patch was PERSISTED (false = rejected and rolled
  // back). advanceSeason waits on it before destroying anything. `void` is
  // accepted for callers/test doubles that report nothing, which reads as
  // "not rejected". quietFailure: this hook words the failure itself.
  updateTeam: (
    patch: Record<string, unknown>,
    opts?: { allowEmptyPlayers?: boolean; quietFailure?: boolean },
  ) => void | Promise<boolean>;
  toast: ToastContextValue;
  confirm: ConfirmContextValue["confirm"];
}

// The `teams` array on the user-settings doc must be rebuilt from the
// SERVER's current list on every write — local React state can be transiently
// empty or stale, and writing it wholesale orphans teams that are only on the
// server (see createTeam below). Returns null when there's nothing to merge
// (missing doc) or the read failed, so callers fall back to local state alone.
const readServerTeamList = async (
  userRef: DocumentReference,
): Promise<{ id: string; name: string }[] | null> => {
  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) return null;
    return (
      ((snap.data() as Record<string, unknown>)?.teams as
        | { id: string; name: string }[]
        | undefined) ?? null
    );
  } catch {
    return null;
  }
};

// How long a subcollection write gets to report a REAL failure before we stop
// waiting on it. Long enough that a slow-but-online write still reports; short
// enough that a coach never watches a dead spinner.
const WRITE_REPORT_WINDOW_MS = 4000;

// Count how many of these writes actually REJECTED, waiting at most one report
// window for them to settle.
//
// Firestore never rejects a write that is merely QUEUED offline — it simply
// doesn't settle until the device reconnects. So awaiting these subcollection
// sweeps outright pins whoever called us for as long as the coach is off the
// network, which at a ballfield is the normal case: AdvanceSeasonPage awaits
// advanceSeason() behind a busy spinner before it navigates, and deleteTeamCmd
// blocks the settings flow the same way. The queued writes still land on
// reconnect (and Firestore preserves their order), so what giving up early
// costs us is only the ability to REPORT on them: a 0 here means "nothing
// failed that we could see", never "everything landed".
//
// Promise.allSettled attaches a handler to every write up front, so losing the
// race below can never surface an unhandled rejection.
const failuresWithinReportWindow = async (
  writes: Promise<unknown>[],
): Promise<number> => {
  if (writes.length === 0) return 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = await Promise.race([
    Promise.allSettled(writes),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), WRITE_REPORT_WINDOW_MS);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
  return settled ? settled.filter((r) => r.status === "rejected").length : 0;
};

// How the season patch fared, as far as we can tell within one report window:
// persisted, rejected, or still in flight (queued offline, or just slow).
const patchOutcomeWithinReportWindow = async (
  persisted: void | Promise<boolean>,
): Promise<"persisted" | "rejected" | "pending"> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    Promise.resolve(persisted).then(
      (ok): "persisted" | "rejected" =>
        ok === false ? "rejected" : "persisted",
      (): "rejected" => "rejected",
    ),
    new Promise<"pending">((resolve) => {
      timer = setTimeout(() => resolve("pending"), WRITE_REPORT_WINDOW_MS);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
  return outcome;
};

// Delete every doc in a team's evalRounds subcollection (batched). The
// eval-rounds twin of deleteAllSignupDocs, for team deletion only: rounds
// hold per-player grades and notes, and — like every subcollection — they do
// not go when the team doc does. Listing and deleting them all is the head's
// lane in the rules, which the owner deleting the team always is.
const EVAL_SWEEP_BATCH_SIZE = 400;
const deleteAllEvalRounds = async (teamId: string): Promise<number> => {
  const snap = await getDocs(
    collection(
      db,
      "artifacts",
      appId,
      "public",
      "data",
      "teams",
      teamId,
      "evalRounds",
    ),
  );
  const refs = snap.docs.map((d) => d.ref);
  for (let i = 0; i < refs.length; i += EVAL_SWEEP_BATCH_SIZE) {
    const batch = writeBatch(db);
    for (const ref of refs.slice(i, i + EVAL_SWEEP_BATCH_SIZE))
      batch.delete(ref);
    await batch.commit();
  }
  return refs.length;
};

// A value that can be used as a Firestore doc id as-is (a join code, a share
// slug). Anything else is skipped rather than allowed to throw mid-delete.
const isPlainDocId = (id: string): boolean =>
  id.length > 0 &&
  id.length <= 200 &&
  !id.includes("/") &&
  id !== "." &&
  id !== ".." &&
  !/^__.*__$/.test(id);

// May team `teamId`'s delete take this sibling doc with it? The invite, the
// parent-form link and the form schedule are keyed by a VALUE the team holds
// (its join code, its share id), not by its id — and each stores which team
// it belongs to. A team that came to hold another team's share id (a backup
// of team A restored into team B used to carry it) must not take A's live
// parent-form link down when B is deleted: the same coach is on both teams,
// so the rules would allow it. Only a positive "this names another team"
// vetoes the delete; a missing doc is a harmless no-op in the batch, and an
// unreadable one (offline) is left to the rules, which resolve the doc's own
// teamId on the server.
const siblingBelongsElsewhere = async (
  ref: DocumentReference,
  teamId: string,
): Promise<boolean> => {
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return false;
    const owner = snap.data()?.teamId;
    return typeof owner === "string" && owner !== teamId;
  } catch {
    return false;
  }
};

export const useTeamLifecycle = ({
  user,
  teams,
  activeTeamId,
  setActiveTeamId,
  setSyncStatus,
  teamDataRef,
  updateTeam,
  toast,
  confirm,
}: UseTeamLifecycleArgs) => {
  const switchTeam = useCallback(
    async (id: string) => {
      setActiveTeamId(id);
      if (!user) return;
      try {
        const ref = doc(
          db,
          "artifacts",
          appId,
          "users",
          user.uid,
          "settings",
          "teams",
        );
        await setDoc(ref, { activeTeamId: id }, { merge: true });
      } catch {
        /* non-fatal */
      }
    },
    [user, setActiveTeamId],
  );

  const createTeam = useCallback(
    async (
      name: string = "",
      leagueRuleSet?: "NKB" | "USSSA",
      setup?: { teamAge?: string; pitchingFormat?: string },
    ) => {
      if (!user || !name.trim()) return false;
      const id = genId("team");
      setSyncStatus("Creating");
      try {
        const teamRef = doc(
          db,
          "artifacts",
          appId,
          "public",
          "data",
          "teams",
          id,
        );
        await setDoc(teamRef, {
          ...NEW_TEAM_DOC,
          // The coach picks Rec (NKB) or Tournament (USSSA) at creation; this
          // drives the play-style (fairness vs competitive) and the rules
          // auto-config (defense size / pitching format).
          leagueRuleSet: leagueRuleSet || DEFAULT_TEAM_DATA.leagueRuleSet,
          // Age group and pitching format are asked up front now — they
          // drive defense size, pitch rules and the lineup engine, and the
          // old silent 8U Kid Pitch default was wrong for most teams.
          ...(setup?.teamAge ? { teamAge: setup.teamAge } : {}),
          ...(setup?.pitchingFormat
            ? { pitchingFormat: setup.pitchingFormat }
            : {}),
          name: name.trim(),
          ownerId: user.uid,
          members: [user.uid],
        });
        const userRef = doc(
          db,
          "artifacts",
          appId,
          "users",
          user.uid,
          "settings",
          "teams",
        );
        // Merge with the server's CURRENT team list, never just local state:
        // if this create was reached through a wrongly-shown welcome page
        // (teams state transiently empty), `[...teams, new]` would overwrite
        // the settings doc and orphan every existing team.
        const serverTeams = await readServerTeamList(userRef);
        await setDoc(
          userRef,
          {
            teams: mergeTeamEntries(serverTeams, teams, [
              { id, name: name.trim() },
            ]),
            activeTeamId: id,
          },
          { merge: true },
        );
        toast.push({ kind: "success", title: "Team created" });
        setSyncStatus("");
        return true;
      } catch (e) {
        setSyncStatus("");
        toast.push({
          kind: "error",
          title: "Could not create team",
          message: errMessage(e),
        });
        return false;
      }
    },
    [user, teams, toast, setSyncStatus],
  );

  const advanceSeason = useCallback(
    async (
      opts: {
        skipConfirm?: boolean;
        tryoutsToPromote?: string[];
        tryoutDepositPayments?: Record<string, string>;
      } = {},
    ) => {
      const teamData = teamDataRef.current;
      const { skipConfirm = false, tryoutsToPromote = [] } = opts;
      const computed = computeNextSeason(teamData.currentSeason);
      if (!computed) {
        toast.push({
          kind: "warn",
          title: "Cannot determine next season",
          message: "Current season label needs to be like 'Spring 2026'.",
        });
        return;
      }
      const { nextSeason, shouldBump } = computed;
      const newAgeGroup = shouldBump
        ? bumpAgeTier(teamData.teamAge)
        : teamData.teamAge;

      // Compute team-level record from final games for the season being archived
      let wins = 0,
        losses = 0,
        ties = 0,
        runsScored = 0,
        runsAllowed = 0;
      for (const g of teamData.games) {
        if (!countsTowardStats(g)) continue;
        const ts = Number(g.teamScore);
        const os = Number(g.opponentScore);
        if (Number.isNaN(ts) || Number.isNaN(os)) continue;
        runsScored += ts;
        runsAllowed += os;
        if (ts > os) wins++;
        else if (ts < os) losses++;
        else ties++;
      }
      const seasonRecord = { wins, losses, ties, runsScored, runsAllowed };
      const archivedSeason = teamData.currentSeason;
      const archivedAge = teamData.teamAge;
      const archivedFormat = teamData.pitchingFormat;
      // Tournament subs are weekend guests, not roster — but their stats and
      // pitching log are real and are KEPT: they archive to pastSeasons like
      // everyone else and carry into the new season as subs, listed under
      // Tournament Subs on the Roster tab. The tournaments they were attached
      // to are wiped below, which leaves the attachment stale and makes them
      // inert for games (playsGame resolves nothing) — exactly right for a
      // record of who played for you last year. The Returning Y/N question is
      // never put to a guest, so isReturning must not decide their fate.
      const subCount = teamData.players.filter((p: Player) =>
        isSubPlayer(p),
      ).length;
      const playerCount = teamData.players.length - subCount;

      // Split current roster by the returning Y/N answer (with legacy
      // playerStatus fallback via isReturning). Returners keep their
      // slot; non-returners (explicit returning:false OR legacy
      // released/declined) are archived but dropped from the next
      // roster.
      const isDropped = (p: Player) => !isSubPlayer(p) && !isReturning(p);
      const droppedCount = teamData.players.filter(isDropped).length;
      // Tryout accepts ride on the same `team.players` array with
      // playerStatus === "accepted" — they join the new roster directly.
      const acceptedCount = teamData.players.filter(
        (p: Player) => !isSubPlayer(p) && p.playerStatus === "accepted",
      ).length;

      // The season YEAR runs Fall → Spring: the mid-year Fall→Spring advance
      // leaves the ledger and collections running untouched, and the money
      // rolls only when a new Fall begins. The full policy (and its tests)
      // lives in shouldRollFinances (utils/finances.ts).
      const hadFinanceActivity =
        ((teamData.finances?.payments || []).length ||
          (teamData.finances?.incomes || []).length ||
          (teamData.finances?.expenses || []).length) > 0;
      const rollFinances = shouldRollFinances(nextSeason, teamData.finances);
      const closingBalance =
        rollFinances && hadFinanceActivity
          ? financeSummary(teamData.finances, []).balanceNow
          : 0;

      // Confirmation
      const confirmMsg =
        `• ${playerCount} player${
          playerCount === 1 ? "" : "s"
        } will have stats archived to history\n` +
        (droppedCount > 0
          ? `• ${droppedCount} marked Released/Declined will be dropped\n`
          : "") +
        (acceptedCount > 0
          ? `• ${acceptedCount} tryout accept${
              acceptedCount === 1 ? "" : "s"
            } will join the new roster\n`
          : "") +
        (subCount > 0
          ? `• ${subCount} tournament sub${
              subCount === 1 ? "" : "s"
            } keep their stats and stay under Tournament Subs\n`
          : "") +
        `• Record being archived: ${wins}-${losses}${
          ties > 0 ? "-" + ties : ""
        }` +
        (wins + losses + ties === 0 ? " (no final games logged)" : "") +
        `\n` +
        `• Current stats and games will be cleared\n` +
        (rollFinances && hadFinanceActivity
          ? `• Club balance carried into the new season year: ${formatCurrency(
              closingBalance,
            )} (fee collections reset)\n`
          : rollFinances
            ? `• The planned team fee (${formatCurrency(
                teamData.finances?.nextClubFee,
              )}) takes effect for the new season\n`
            : hadFinanceActivity
              ? `• Finances keep running through the spring (fees cover the Fall–Spring year)\n`
              : "") +
        `• New season: ${nextSeason}` +
        (shouldBump
          ? ` (age advances ${archivedAge} → ${newAgeGroup})`
          : ` (age stays ${archivedAge})`) +
        `\n\n` +
        `A backup file downloads first so you can restore if needed. This cannot be undone.`;

      // The Advance Season page already walked the head through every
      // marking and showed a full summary, so the confirm here is a
      // duplicate gate when the call came from the wizard. Direct
      // callers (anywhere besides that page) still see the confirm
      // dialog.
      if (!skipConfirm) {
        const ok = await confirm({
          title: `Archive ${archivedSeason}?`,
          message: `${archivedAge}, ${archivedFormat}\n\n${confirmMsg}`,
          confirmLabel: "Advance Season",
          danger: true,
        });
        if (!ok) return;
      }

      // Auto-snapshot before the irreversible wipe (games, practices,
      // tournaments, tryouts, released players, cleared stats). Runs in both
      // the wizard (skipConfirm) and direct-caller paths.
      downloadTeamBackup(teamData, activeTeamId, "snapshot");

      const nowIso = new Date().toISOString();

      // Compact per-player development summaries (positions played, eval
      // first/last, attendance rate, games with lines). Computed from the
      // same pre-advance snapshot as seasonRecord because the inputs — games,
      // practices, eval rounds — are all cleared below; this is the only
      // development data that survives into pastSeasons. Bounded at a few
      // hundred bytes per player per season (1MB team-doc cap).
      const devSummaries = buildPlayerSeasonSummaries({
        players: teamData.players,
        games: teamData.games || [],
        practices: teamData.practices || [],
        evaluationEvents: teamData.evaluationEvents || [],
        teamAge: teamData.teamAge,
        pitchingFormat: teamData.pitchingFormat,
        // The team's own eval categories, so an archived summary scores the
        // same way the live screens did (utils/evalCategories.ts).
        extraCategories: scoredCustomCategories(
          readEvalCategoryConfig(teamData),
        ),
      });

      // Per-opponent W-L/runs aggregates from the closing season's games —
      // the games array is wiped below, and this archive is what keeps the
      // head-to-head history ("5-3 all-time vs the Cubs") alive across
      // seasons. Bounded (oldest entries fall off) so it can't bloat the doc.
      const opponentArchive = appendOpponentArchive(
        teamData.opponentArchive,
        buildOpponentSeasonAggregates(teamData.games || [], archivedSeason),
      );

      // Archive each player's current stats into pastSeasons[]; drop the
      // ones marked Released/Declined; reset surviving statuses to
      // "returning" so the next cycle starts clean.
      const updatedPlayers = teamData.players
        .filter((p: Player) => !isDropped(p))
        .map((p: Player) => {
          // pastSeasons entries carry richer fields (ageGroup/record) than the
          // slim shared type, so widen locally before appending the archive row.
          const past: Array<Record<string, unknown>> = Array.isArray(
            p.pastSeasons,
          )
            ? [...(p.pastSeasons as Array<Record<string, unknown>>)]
            : [];
          // Only archive if there's something meaningful: a non-empty stat
          // line, or a development summary (a kid can have eval rounds and
          // attendance worth keeping even with no imported stats).
          const stats = p.stats || blankStats();
          const hasAnyData = Object.values(stats).some((v) => Number(v) > 0);
          const summary = devSummaries.get(p.id);
          if (hasAnyData || summary) {
            past.push({
              season: archivedSeason,
              ageGroup: archivedAge,
              pitchingFormat: archivedFormat,
              record: seasonRecord,
              stats: { ...stats },
              ...(summary ? { summary } : {}),
            });
          }
          // Injury statuses belong to the closed season — a stale "out"
          // would silently bench a healthy kid next spring. The dev plan
          // partially carries: focus areas, assigned drills, and still-active
          // goals continue; resolved goals (archived in the summary above)
          // and old-season check-ins are dropped (rolloverDevPlan).
          //
          // Two more leftovers of the closed season go the same way:
          //  - the explicit Returning Y/N answer. It was given about the
          //    season now starting; kept, next year's planning would open
          //    with every kid already answered "yes" (getReturningDecision)
          //    before a single family had been asked.
          //  - the catching log (innings caught per game, which feeds the
          //    catcher-rest rules): its games are being deleted below, and
          //    the pitching log beside it is already reset.
          const {
            health: _staleHealth,
            devPlan: _oldPlan,
            returning: _answeredForLastYear,
            catching: _lastSeasonLog,
            ...rest
          } = p as Player & { catching?: unknown };
          const carriedPlan = rolloverDevPlan(p.devPlan);
          return {
            ...rest,
            ...(carriedPlan ? { devPlan: carriedPlan } : {}),
            pastSeasons: past,
            stats: blankStats(),
            pitching: { recentPitches: 0, lastPitchDate: null },
            // After advance, every surviving ROSTER player is treated as
            // returning for the new season. A sub was never asked the
            // Returning question — stamping one "returning" would file a
            // guest as a returner in next year's tryout planning.
            ...(isSubPlayer(p) ? {} : { playerStatus: "returning" }),
          };
        });

      // Tryout signups selected for promotion become full Player rows on
      // the new roster. Mirrors acceptTryout's mapping but bulk and at
      // advance-time. Every tryout signup is cleared from the team
      // afterward — they don't carry over to the new season regardless of
      // whether they were promoted (interest signups are untouched).
      const promotionSet = new Set(tryoutsToPromote);
      const promotedPairs = (teamData.tryoutSignups || [])
        .filter((s: TryoutSignup) => promotionSet.has(s.id))
        .map((s: TryoutSignup) => {
          const player = {
            id: genId("p"),
            name: `${s.firstName || ""} ${s.lastName || ""}`.trim() || "Player",
            number: s.tryoutNumber || s.number || "",
            dob: s.dob || "",
            bats: s.bats || "R",
            throws: s.throws || "R",
            comfortablePositions: [
              ...(Array.isArray(s.comfortablePositions)
                ? s.comfortablePositions
                : []
              ).filter((p: string) => p !== "C"),
              ...(s.isCatcher === true ? ["C"] : []),
            ],
            parentName: s.parentName || "",
            email: s.email || "",
            phone: s.phone || "",
            present: true,
            playerStatus: "returning",
            pastSeasons: [],
            stats: blankStats(),
            pitching: { recentPitches: 0, lastPitchDate: null },
            tryoutSignupId: s.id,
          };
          return { signup: s, player };
        });
      const promotedPlayers = promotedPairs.map(
        ({ player }: { signup: TryoutSignup; player: Player }) => player,
      );

      // Seed the new season's Preseason eval round: returning players carry
      // their most recent eval forward, promoted tryouts carry their tryout
      // evaluation. Null when there's nothing to seed → start with no rounds.
      const preseasonRound = buildPreseasonSeedRound(
        teamData.evaluationEvents || [],
        updatedPlayers,
        promotedPlayers,
        {
          date: dateToIsoLocal(new Date()),
          evaluatorId: user?.uid,
          tryoutSessions: teamData.tryoutSessions || [],
          // Showcase measurements ride the signups — the seed overlays them
          // as definitive values on top of the subjective tryout blend.
          tryoutSignups: teamData.tryoutSignups || [],
          teamAge: teamData.teamAge,
        },
      );

      const newSeasonFinances = rollFinances
        ? rollFinancesForNewSeason(
            teamData.finances,
            archivedSeason,
            nowIso,
            // The PRE-advance roster: the families who owed the closing year.
            teamData.players || [],
          )
        : teamData.finances;
      const depositAmount = Math.max(
        0,
        Number(newSeasonFinances?.depositAmount) || 0,
      );
      const tryoutDepositPayments = (opts?.tryoutDepositPayments ||
        {}) as Record<string, string>;
      const promotedDepositPayments =
        depositAmount > 0
          ? promotedPairs
              .filter(
                ({ signup }: { signup: TryoutSignup; player: Player }) =>
                  tryoutDepositPayments[signup.id] != null,
              )
              .map(
                ({
                  signup,
                  player,
                }: {
                  signup: TryoutSignup;
                  player: Player;
                }) => ({
                  id: genId(`pay-deposit-${signup.id}`),
                  playerId: player.id,
                  date: String(
                    tryoutDepositPayments[signup.id] || nowIso,
                  ).slice(0, 10),
                  amount: depositAmount,
                  // Attribution stamp (audit finding 3.7) — the advancing
                  // coach recorded these promoted deposits.
                  ...(user?.uid ? { recordedBy: user.uid } : {}),
                  recordedAt: nowIso,
                }),
              )
          : [];

      // Players leaving the roster in this advance. Their ids must not be
      // left behind in the two team-level lists that name players: a fee
      // exemption for a kid who is gone, and depth-chart slots pointing at
      // nobody (which read as holes at that position).
      const droppedIds = new Set<string>(
        teamData.players.filter(isDropped).map((p: Player) => p.id),
      );
      const exemptIds: unknown = newSeasonFinances?.feeExemptIds;
      const keptExemptIds = Array.isArray(exemptIds)
        ? exemptIds.filter((id: string) => !droppedIds.has(id))
        : null;
      const exemptPruned =
        !!keptExemptIds && keptExemptIds.length !== (exemptIds as []).length;

      // finances is always sent WHOLE when it is sent at all (the provider
      // turns keys missing from a finances patch into deletes), so a mid-year
      // advance that only needs the exemption pruned still carries the rest
      // of the object unchanged.
      const financesWithTryoutDeposits =
        promotedDepositPayments.length > 0 || rollFinances || exemptPruned
          ? {
              ...(newSeasonFinances || {}),
              ...(exemptPruned ? { feeExemptIds: keptExemptIds } : {}),
              payments: [
                ...(newSeasonFinances?.payments || []),
                ...promotedDepositPayments,
              ],
            }
          : undefined;

      const prunedDepthChart = (() => {
        const chart = teamData.depthChart;
        if (!chart || typeof chart !== "object" || droppedIds.size === 0)
          return null;
        let changed = false;
        const next: Record<string, string[]> = {};
        for (const [pos, ids] of Object.entries(
          chart as Record<string, unknown>,
        )) {
          if (!Array.isArray(ids)) {
            next[pos] = ids as string[];
            continue;
          }
          const kept = ids.filter((id: string) => !droppedIds.has(id));
          if (kept.length !== ids.length) changed = true;
          next[pos] = kept;
        }
        return changed ? next : null;
      })();

      // allowEmptyPlayers: a roster where nobody returns (and no tryout
      // promotions) is legitimately empty after an explicitly-confirmed
      // advance — the persistTeam wipe guard must not block it.
      // The age bump can change what's legal to pitch (8U Machine/Coach →
      // 9U is always Kid Pitch); correct the format in the same write.
      const allowedNextFormats = allowedPitchingFormats(
        teamData.leagueRuleSet,
        newAgeGroup,
      );
      const persisted = updateTeam(
        {
          currentSeason: nextSeason,
          teamAge: newAgeGroup,
          ...(allowedNextFormats.includes(teamData.pitchingFormat)
            ? {}
            : { pitchingFormat: allowedNextFormats[0] }),
          players: [...updatedPlayers, ...promotedPlayers],
          // `games: []` stays, and is NOT the field-recreating hazard the
          // tryoutSignups note below describes: persistTeam ROUTES a games
          // key (Phase 3a) — it strips it from the team-doc merge and turns
          // it into per-doc deletes — so the array never lands on the doc and
          // the ratchet is never tripped.
          //
          // Keeping it is load-bearing for a reason that has nothing to do
          // with persistence: it clears teamData.games OPTIMISTICALLY. The
          // pitching-format auto-heal effect in TeamProvider triggers on
          // teamAge (which this patch bumps) and rewrites every non-finalized
          // game whose format is now illegal, reading games from teamDataRef
          // — which is assigned during render, so it sees this patch. Without
          // the optimistic clear it would find the OUTGOING season's games
          // still there and write them all back as subdocs, racing the sweep
          // below and resurrecting last season's schedule.
          games: [],
          // Tournaments reference games by id; with games cleared they'd be
          // zombie entries (dangling gameIds + pitch plans), so they reset
          // with the schedule they described.
          tournaments: [],
          // Head-to-head history survives the games wipe as per-opponent
          // aggregates (built above from the closing season's results).
          opponentArchive,
          // Practices belong to the season just closed — start the new season
          // with a clean slate rather than carrying last year's dates forward.
          practices: [],
          // GameChanger issues a new calendar feed per season, so the prior
          // season's URL is dead here. Clear it alongside the games reset so
          // the Schedule auto-sync doesn't fire against the stale feed and the
          // import modal starts blank, prompting the coach for the new link.
          gcCalendarUrl: "",
          tryoutSessions: [],
          tryoutGradeEntries: {},
          // `tryoutSignups` is deliberately NOT here. Signups live in the
          // tryoutSignups SUBCOLLECTION (Phase 1) and the legacy array is being
          // retired by a deleteField drop; writing `tryoutSignups: []` would
          // recreate the very field the migration removes — the same thing the
          // evaluationEvents note below forbids. Both homes are cleared after
          // this patch instead (sweep + deleteField).
          tryoutsOpen: false,
          // The phase goes back with the switch: a stale "completed" (or
          // "open") from the closed cycle otherwise labels next season's
          // Tryouts tab before registration has even been set up.
          tryoutsPhase: "intake_closed",
          // Award overrides ("give Most Improved to Ada instead of the auto
          // pick") were decisions about the season just archived. Left in
          // place they silently override next season's nominations.
          seasonAwards: {},
          ...(prunedDepthChart ? { depthChart: prunedDepthChart } : {}),
          lastSeasonAdvanceAt: nowIso,
          ...(financesWithTryoutDeposits
            ? {
                finances: financesWithTryoutDeposits,
              }
            : {}),
        },
        { allowEmptyPlayers: true, quietFailure: true },
      );

      // Everything below DESTROYS data that only the season patch above makes
      // obsolete — last season's eval rounds, tryout signups and games. It
      // used to run unconditionally, straight after the patch was issued:
      // when the rules rejected the patch (a session whose head role had been
      // removed, an oversized doc) the season was rolled back on screen while
      // the rounds and signups were already gone, with "restore the backup"
      // unable to bring either back. So the sweeps now WAIT for the patch:
      //   - rejected  → nothing is deleted; say so and stop.
      //   - persisted → sweep, as before.
      //   - still in flight after the report window (offline at the field, or
      //     just slow) → don't hold the page, and don't sweep on a guess: the
      //     sweeps run when the patch lands, and never if it is rejected.
      // The team doc and these subcollections are still separate writes that
      // only a server-side batch could make atomic; what this guarantees is
      // the ORDER — nothing is destroyed for a season that did not advance.
      const reportRejected = () =>
        toast.push({
          kind: "error",
          title: "Season not advanced",
          message: `The save was rejected, so ${archivedSeason} is still the current season and nothing was deleted. Check your connection and that you're still a head coach on this team, then try again.`,
          duration: 0,
        });

      const runSweeps = async () => {
        if (!activeTeamId) return;
        // Season reset of eval rounds, per-doc in the evalRounds subcollection:
        // the closing season's rounds are deleted (the head may delete any
        // round) and the preseason seed is written as a fresh subcollection
        // doc — the legacy array key is omitted from updateTeam entirely so the
        // advance never recreates the dropped field (the rules reject that).
        //
        // Failures are surfaced rather than swallowed so the head knows the
        // reset was partial.
        const deletions: Promise<void>[] = [];
        for (const ev of teamData.evaluationEvents || []) {
          if (ev?.id) {
            deletions.push(deleteEvalRound(db, appId, activeTeamId, ev.id));
          }
        }
        const failed = await failuresWithinReportWindow(deletions);
        if (failed > 0) {
          toast.push({
            kind: "warn",
            title: "Some old eval rounds are still there",
            message: `${failed} round${
              failed === 1 ? "" : "s"
            } from ${archivedSeason} couldn't be deleted. Delete them from Evaluations.`,
          });
        }
        if (preseasonRound) {
          const seedFailed = await failuresWithinReportWindow([
            saveEvalRound(db, appId, activeTeamId, preseasonRound),
          ]);
          if (seedFailed > 0) {
            toast.push({
              kind: "error",
              title: "Preseason eval seed didn't save",
              message:
                "The season advanced, but the seeded eval round failed to write. Start a new eval round manually.",
            });
          }
        }

        // Season reset of tryout signups. They have TWO homes mid-migration
        // and the advance has to clear both, or the ones it misses come
        // straight back through the provider's union read:
        //   - the tryoutSignups SUBCOLLECTION (where they live now), swept
        //     with the same best-effort collection sweep deleteTeamCmd uses.
        //     A client cannot recursively delete a collection — that needs the
        //     Admin SDK — so this queries and batch-deletes, and inherits
        //     every limit documented on deleteAllSignupDocs. It queries rather
        //     than walking teamData's ids because that union only holds what
        //     this client's subscription delivered: a denied or not-yet-landed
        //     subscription would have swept nothing at all and quietly left
        //     last season's families on next season's Tryouts tab.
        //   - the LEGACY array on the team doc, for a team the drop hasn't
        //     reached yet — cleared with deleteField, never `[]`, so the
        //     advance can't recreate a field the migration is removing (see
        //     dropLegacySignupArray). deleteField on an already-dropped team
        //     is a no-op.
        // Interest signups are deliberately untouched in BOTH homes — standing
        // leads survive the rollover (see the intake comment above).
        //
        // Deliberately ordered AFTER the season patch is issued so a rejected
        // team-doc write doesn't find the signups already destroyed — the same
        // shrunken-but-open window as the eval-rounds reset above. Failures
        // are surfaced rather than swallowed so the head knows the reset was
        // partial, but only within a bounded window: a coach advancing the
        // season from a dead-zone field would otherwise sit on this await
        // until they reconnect (failuresWithinReportWindow).
        const signupsFailed = await failuresWithinReportWindow([
          deleteAllSignupDocs(db, appId, activeTeamId, "tryoutSignups"),
          dropLegacySignupArray(db, appId, activeTeamId, "tryoutSignups"),
        ]);
        if (signupsFailed > 0) {
          toast.push({
            kind: "warn",
            title: "Some old tryout signups are still there",
            message: `Signups from ${archivedSeason} couldn't all be deleted. Check the Tryouts tab and remove any that are left.`,
          });
        }

        // Season reset of GAMES — the Phase 3a twin of the signup sweep
        // above, clearing both homes: the games subcollection (query-based
        // sweep — the client's assembled union only holds what its
        // subscription delivered, so a diff-based wipe would quietly miss
        // undelivered docs) and the legacy team-doc array (deleteField,
        // never `[]`). The head-to-head history survives as the
        // opponentArchive aggregates written in the season patch.
        const gamesFailed = await failuresWithinReportWindow([
          deleteAllSignupDocs(db, appId, activeTeamId, "games"),
          dropLegacySignupArray(db, appId, activeTeamId, "games"),
        ]);
        if (gamesFailed > 0) {
          toast.push({
            kind: "warn",
            title: "Some old games are still there",
            message: `Games from ${archivedSeason} couldn't all be deleted. Check the Schedule tab and remove any that are left.`,
          });
        }
      };

      const outcome = await patchOutcomeWithinReportWindow(persisted);
      if (outcome === "rejected") {
        reportRejected();
        return;
      }
      if (outcome === "pending") {
        void Promise.resolve(persisted).then(
          (ok) => (ok === false ? void reportRejected() : runSweeps()),
          () => void reportRejected(),
        );
        toast.push({
          kind: "info",
          title: `Advancing to ${nextSeason}`,
          message: `Still saving — this device may be offline. ${archivedSeason}'s eval rounds, tryout signups and games are cleared once the save goes through; keep the app open until it syncs.`,
          duration: 0,
        });
        return;
      }
      await runSweeps();

      // The local team is already advanced (updateTeam patches optimistically),
      // but its write is still in flight and rolls back with its own "Save
      // failed" toast if it doesn't land — so this can't claim a durable save.
      toast.push({
        kind: "success",
        title: `Advanced to ${nextSeason}`,
        message:
          (shouldBump
            ? `Age group is now ${newAgeGroup}.`
            : `Age group stays ${newAgeGroup}.`) +
          (promotedPlayers.length > 0
            ? ` ${promotedPlayers.length} tryout${
                promotedPlayers.length === 1 ? "" : "s"
              } promoted to roster.`
            : "") +
          " Still syncing — we'll tell you if the save doesn't go through.",
      });
    },
    [teamDataRef, updateTeam, toast, confirm, user, activeTeamId],
  );

  const uploadLogo = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const teamData = teamDataRef.current;
      const file = e.target.files?.[0];
      if (!file) return;
      // Instead of rejecting an oversized logo, auto-shrink it: downscale to a
      // sensible logo size and re-encode (WebP when supported — keeps
      // transparency and compresses well) so it always fits inline under the
      // Firestore 1 MiB document cap. Images already small enough pass through
      // untouched, so we never degrade a good logo.
      downscaleImageToDataURL(file, { maxDim: 512, targetBytes: 200_000 })
        .then((dataUrl: string) => {
          const wasShrunk = dataUrl.length < (file.size || 0);
          // Final safety net: even a shrunk logo can't save if the rest of the
          // team doc is already near the cap. This should essentially never
          // fire now, but warn rather than let the write silently fail.
          const HARD_LIMIT = 900_000; // leave headroom for Firestore overhead
          // Migrated lanes are excluded from the estimate: teamData carries
          // the assembled UNION for games/signups/submissions, but those live
          // in subcollections and occupy no team-doc bytes (Phases 1/1b/3a).
          // Counting them would falsely block a logo on a team with a long
          // schedule — precisely after the migration relieved the pressure.
          const {
            games: _g,
            tryoutSignups: _ts,
            interestSignups: _is,
            playerInfoSubmissions: _pi,
            availabilitySubmissions: _as,
            ...docResident
          } = teamData as Record<string, unknown>;
          const approxSize = JSON.stringify({
            ...docResident,
            logoUrl: dataUrl,
          }).length;
          if (approxSize > HARD_LIMIT) {
            toast.push({
              kind: "error",
              title: "Logo still too large to save",
              message:
                "Even after shrinking, your team data would exceed Firestore's 1 MB document limit. Try removing old data before adding a logo.",
              duration: 8000,
            });
            return;
          }
          updateTeam({ logoUrl: dataUrl });
          toast.push({
            kind: "success",
            title: wasShrunk ? "Logo resized & saved" : "Logo updated",
            message: wasShrunk
              ? "Your image was automatically compressed to fit."
              : undefined,
          });
        })
        .catch(() =>
          toast.push({
            kind: "error",
            title: "Could not process image",
            message: "That file didn't look like a valid image.",
          }),
        );
    },
    [teamDataRef, updateTeam, toast],
  );

  const deleteTeamCmd = useCallback(async () => {
    if (!user || teams.length <= 1) return;
    // Owner only, checked BEFORE anything is destroyed. The rules let only the
    // owner delete the team doc — but every sweep below is a member-level
    // delete, and they run first. A co-head (who sees this button too) used to
    // get as far as wiping the roster, schedule and every family's signup
    // before the last step was refused: "Delete failed", on a team that had
    // just been hollowed out. An unloaded team (no ownerId on the placeholder)
    // is refused the same way.
    if (teamDataRef.current?.ownerId !== user.uid) {
      toast.push({
        kind: "error",
        title: "Only the team owner can delete this team",
        message:
          "Nothing was deleted. You can leave the team instead, or ask the coach who created it to delete it.",
      });
      return;
    }
    const ok = await confirm({
      title: "Permanently delete this team?",
      message:
        "Roster, schedule, stats, and evaluations are all deleted. A backup file downloads first so you can restore later. This cannot be undone.",
      confirmLabel: "Delete Team",
      danger: true,
    });
    if (!ok) return;
    // Auto-snapshot before the team document is deleted.
    downloadTeamBackup(teamDataRef.current, activeTeamId, "snapshot");
    try {
      const teamId = activeTeamId!;
      // Deleting the team doc does NOT delete its subcollections — Firestore
      // has no cascade — so without this sweep every tryout signup, interest
      // lead, player-info and availability submission (real family names,
      // emails and phone numbers) would outlive the team forever. Swept
      // FIRST, while the team doc still exists: the
      // subcollection delete rule resolves membership by reading that parent
      // doc, so anything still here after the team doc is gone can never be
      // deleted by a client again.
      //
      // Evaluation rounds are swept with them (deleteAllEvalRounds): they are
      // a subcollection like the rest, hold per-player grades and notes, and
      // were the one lane this sweep used to miss.
      //
      // Honest caveat: a client-side sweep is best-effort, not the recursive
      // delete this wants (that needs the Admin SDK). A failed or partial
      // sweep leaves orphaned PII behind, and we say so below instead of
      // reporting a clean delete. We still proceed with the team deletion the
      // coach asked for — refusing would leave both the team AND the orphans.
      //
      // Awaited to COMPLETION, deliberately NOT through
      // failuresWithinReportWindow. This is the one caller that destroys the
      // parent doc the sweep's own delete rule depends on: every
      // subcollection rule resolves membership via get() on the team doc, so
      // a delete enqueued after the parent is gone evaluates get() -> null
      // and is denied PERMANENTLY — unreadable and undeletable by any client,
      // with no Admin-SDK path in this app. deleteAllSignupDocs opens with an
      // await getDocs(), so under the report window a still-in-flight read at
      // T+4s meant ZERO delete mutations were enqueued before deleteDoc(team)
      // went out (same for chunks past the first, which enqueue only after
      // the previous commit acks). The window also bought this flow nothing:
      // the deleteDoc and settings setDoc immediately below already block
      // unboundedly offline, so it shed no user-visible wait — it only gave
      // up the ordering guarantee the sweep is built on. advanceSeason keeps
      // the window: it never deletes the team doc, so abandoning there is
      // harmless.
      const sweepResults = await Promise.allSettled([
        deleteAllSignupDocs(db, appId, teamId, "tryoutSignups"),
        deleteAllSignupDocs(db, appId, teamId, "interestSignups"),
        deleteAllSignupDocs(db, appId, teamId, "playerInfoSubmissions"),
        deleteAllSignupDocs(db, appId, teamId, "availabilitySubmissions"),
        deleteAllSignupDocs(db, appId, teamId, "games"),
        deleteAllSignupDocs(db, appId, teamId, "players"),
        deleteAllEvalRounds(teamId),
      ]);
      const sweepFailures = sweepResults.filter(
        (r) => r.status === "rejected",
      ).length;

      // The team's PUBLIC sibling docs. Each one's delete rule resolves
      // membership through the team doc, so — like the calendar feed — they
      // must go in the SAME commit as the team doc: deleted earlier, another
      // coach's open app republishes them before the team doc goes; left for
      // later, nobody can ever remove them, and a public tryout page, a join
      // code and a parent-form link outlive the team they point at.
      const team = teamDataRef.current || {};
      const teamRef = doc(
        db,
        "artifacts",
        appId,
        "public",
        "data",
        "teams",
        teamId,
      );
      // The published calendar feed: readable by anyone holding the link.
      // The rules refuse to delete a team out from under its feed
      // (retiredFeedGone in firestore.rules), so it rides both shapes below.
      const feedToken = String(team.calendarFeedToken || "");
      const feedRef = CALENDAR_FEED_TOKEN_RE.test(feedToken)
        ? calendarFeedRef(db, appId, teamId, feedToken)
        : null;
      // Keyed by team id: only ever this team's.
      const mirrorRef = doc(
        db,
        "artifacts",
        appId,
        "public",
        "data",
        "teamPublic",
        teamId,
      );
      // Keyed by a value the team holds — the same spelling the provider
      // publishes them under (invite backfill / portal-link backfill).
      const joinCode = String(team.joinCode || "")
        .trim()
        .toUpperCase();
      const shareId = String(team.tryoutShareId || "").trim();
      const valueKeyed: DocumentReference[] = [
        ...(isPlainDocId(joinCode)
          ? [
              doc(
                db,
                "artifacts",
                appId,
                "public",
                "data",
                "teamInvites",
                joinCode,
              ),
            ]
          : []),
        ...(isPlainDocId(shareId)
          ? [
              portalLinkRef(db, appId, shareId),
              portalScheduleRef(db, appId, shareId),
            ]
          : []),
      ];
      const elsewhere = await Promise.all(
        valueKeyed.map((ref) => siblingBelongsElsewhere(ref, teamId)),
      );
      const siblingRefs = [
        mirrorRef,
        ...valueKeyed.filter((_ref, i) => !elsewhere[i]),
      ];

      // ONE small commit: feed, siblings, tombstone, team doc (7 writes at
      // most — every sibling rule reads the team doc, and a commit is capped
      // on those reads, which is why the subcollections are swept above in
      // their own batches rather than here).
      //
      // The tombstone (deletedTeams/{teamId}) is what stops this team id from
      // ever being created again: whatever a sweep missed stays under the id,
      // and whoever re-created the id would own it. Its rule demands exactly
      // these two fields, from the owner, in the commit that deletes the team
      // — and it is write-only: nothing ever reads it back.
      const fullDelete = writeBatch(db);
      if (feedRef) fullDelete.delete(feedRef);
      for (const ref of siblingRefs) fullDelete.delete(ref);
      fullDelete.set(
        doc(db, "artifacts", appId, "public", "data", "deletedTeams", teamId),
        { deletedAt: new Date().toISOString(), deletedBy: user.uid },
      );
      fullDelete.delete(teamRef);
      try {
        await fullDelete.commit();
      } catch (e) {
        // Rules that predate the tombstone refuse that commit WHOLE (nothing
        // in it is applied), which must not leave the coach unable to delete
        // their team while a rules deploy is pending: retry ONCE in the shape
        // every rules version accepts — the team doc and its calendar feed.
        // Any other failure (offline, a real refusal) is reported as before.
        if (errCode(e) !== "permission-denied") throw e;
        const teamAndFeed = writeBatch(db);
        if (feedRef) teamAndFeed.delete(feedRef);
        teamAndFeed.delete(teamRef);
        await teamAndFeed.commit();
      }
      const userRef = doc(
        db,
        "artifacts",
        appId,
        "users",
        user.uid,
        "settings",
        "teams",
      );
      // Rewrite the list from the SERVER's current one minus this team, never
      // from `teams` alone — createTeam's hazard in reverse: a transiently
      // empty or stale local list here would drop every OTHER team from the
      // settings doc instead of just the deleted one.
      const remaining = mergeTeamEntries(
        await readServerTeamList(userRef),
        teams,
      ).filter((t) => t.id !== activeTeamId);
      await setDoc(
        userRef,
        { teams: remaining, activeTeamId: remaining[0]?.id || null },
        { merge: true },
      );
      if (sweepFailures > 0) {
        toast.push({
          kind: "warn",
          title: "Some team records couldn't be deleted",
          message:
            "The team is gone, but some of its records (signups, submissions, evaluations or games) stayed behind and can no longer be reached from the app. Contact support if you need them purged.",
        });
      }
      toast.push({ kind: "success", title: "Team deleted" });
    } catch (e) {
      toast.push({
        kind: "error",
        title: "Delete failed",
        message: errMessage(e),
      });
    }
  }, [user, teams, activeTeamId, teamDataRef, toast, confirm]);

  const leaveTeamCmd = useCallback(async () => {
    if (!user || teams.length <= 1) return;
    const ok = await confirm({
      title: "Leave this team?",
      message: "A coach can re-invite you with a join code later.",
      confirmLabel: "Leave Team",
      danger: true,
    });
    if (!ok) return;
    try {
      const teamRef = doc(
        db,
        "artifacts",
        appId,
        "public",
        "data",
        "teams",
        activeTeamId!,
      );
      // Atomic self-removal: arrayRemove drops only this user without a
      // read-modify-write of the whole members array, so a concurrent join
      // can't be clobbered. The selfRemoveOnly() rule permits exactly this.
      //
      // The leaver's own coachRoles entry goes with them (one key, by field
      // path — never the roles map): left behind, a co-head who walked away
      // still read as "head" in the roles list and in anything that trusted
      // the map without checking membership. Only when this device knows of
      // an entry, so the write names nothing that isn't there. Rules that
      // predate that allowance refuse the two-field write whole, so on a
      // refusal it is retried ONCE as the members-only write every rules
      // version accepts — leaving must never be blocked by a pending deploy.
      const roles = teamDataRef.current?.coachRoles;
      const hasRole =
        !!roles &&
        typeof roles === "object" &&
        Object.prototype.hasOwnProperty.call(roles, user.uid);
      if (hasRole) {
        try {
          // FieldPath, not "coachRoles.<uid>": a dotted string path would
          // split on any "." inside the uid.
          await updateDoc(
            teamRef,
            "members",
            arrayRemove(user.uid),
            new FieldPath("coachRoles", user.uid),
            deleteField(),
          );
        } catch (e) {
          if (errCode(e) !== "permission-denied") throw e;
          await updateDoc(teamRef, { members: arrayRemove(user.uid) });
        }
      } else {
        await updateDoc(teamRef, { members: arrayRemove(user.uid) });
      }
      const userRef = doc(
        db,
        "artifacts",
        appId,
        "users",
        user.uid,
        "settings",
        "teams",
      );
      // Same server-merge rule as deleteTeamCmd: leaving one team must never
      // rewrite the settings list from local state and orphan the others.
      const remaining = mergeTeamEntries(
        await readServerTeamList(userRef),
        teams,
      ).filter((t) => t.id !== activeTeamId);
      await setDoc(
        userRef,
        { teams: remaining, activeTeamId: remaining[0]?.id || null },
        { merge: true },
      );
      toast.push({ kind: "success", title: "Left team" });
    } catch (e) {
      toast.push({
        kind: "error",
        title: "Could not leave",
        message: errMessage(e),
      });
    }
  }, [user, teams, activeTeamId, teamDataRef, toast, confirm]);

  return {
    switchTeam,
    createTeam,
    advanceSeason,
    uploadLogo,
    deleteTeamCmd,
    leaveTeamCmd,
  };
};
