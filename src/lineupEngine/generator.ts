// lineupEngine/generator.ts
// The Rec / Competitive fairness solver: generateLineup (the main entry point,
// including the mid-game rebuild and the attempt/relax loop) plus
// buildCompetitiveLineup (a thin competitive wrapper).
import type {
  EngineInput,
  EngineResult,
  Game,
  Inning,
  SlimPlayer,
} from "../types";
import { canonicalizeOutfield, evalRoundRecency } from "../utils/helpers";
import {
  checkPitchEligibility,
  armFreshnessFor,
  compareArmFreshness,
} from "./pitchRules";
import type { PitchRuleSet } from "./pitchRules";
import { buildProfiledPlayers, resolveGameContext } from "./engineContext";
import { calcPitcherScore, calcCatcherScore } from "./evaluation";
import {
  isPositionBlocked,
  isHardRestricted,
  isCatcherEligible,
  resolveCatcherPolicy,
  getPositionsForInning,
} from "./eligibility";
import { getPitcherPoolSize } from "./primaryPosition";
import { mulberry32, leftyInfieldPenalty } from "./prng";
import {
  buildPositionHistory,
  buildFirstInningBenchHistory,
  buildExtraSitHistory,
  buildSlotIdResolver,
} from "./profile";
import { tryBuildLineup } from "./benchSchedule";
import { generateBattingOrder } from "./battingOrder";
import type { BenchFailure, ExtraSitEntry } from "./types";

// ---------- Main generator ----------

// Separate entry point for Tournament (competitive) games. It owns the
// competitive STRATEGY — best-XI/premium defense, a per-game minimum-play floor
// (in precomputeBenchSchedule), ability batting, and no fairness ledger — while
// REUSING every shared SAFETY rail: catcher caps, pitcher rest / pitch-count
// limits, position eligibility, and the per-inning assignment. The app routes
// Tournament games here; Rec/Machine-Pitch games never enter it.
export function buildCompetitiveLineup(input: EngineInput): EngineResult {
  return generateLineup({ ...input, competitive: true });
}
export function generateLineup(input: EngineInput): EngineResult {
  const {
    activePlayers,
    allPlayers,
    games = [],
    evaluationEvents = [],
    currentGame,
    firstInningOverridesById = {},
    stickyOverridesById = {},
    totalInnings = 6,
    leagueRuleSet = "USSSA",
    teamAge = "8U",
    defenseSize = "10",
    positionLock = "0",
    battingSize = "roster",
    seed,
    // When true, ignore the cumulative seasonal fairness pressure
    // (priorExtraSits). Useful when constraints have stacked up and the
    // strict fairness solver can't find a valid lineup.
    relaxFairness = false,
    // When true, the lineup is built for a high stakes game:
    //  Seasonal fairness is automatically relaxed
    //  Strong players are pulled toward premium defensive positions
    //   (8U: C/1B/SS, 9U+: P/SS/3B/C/1B)
    //  Weak players are pushed toward the OF
    isBigGame = false,
    // Competitive (Tournament) mode — see EngineInput. Plays best-XI like Big
    // Game, but swaps seasonal fairness for a per-game minimum-play floor and
    // never reads/writes the fairness ledger. All catcher/pitch SAFETY rotation
    // is reused unchanged.
    competitive = false,
    // Team's pitch-count rule set (limits + rest tiers). Defaults to Little
    // League so existing callers are unchanged.
    pitchRuleSet,
    // Who already pitched/caught earlier TODAY in other games (doubleheaders),
    // for the same-day catch<->pitch rule. { pitched: Set, caught: Set }.
    sameDayRoles,
    // Depth Chart (position -> ordered player ids). Competitive-only; see below.
    depthChart,
    // Mid-game rebuild path: when `fromInning > 0` and `currentLineup` is
    // provided, innings 0..fromInning-1 are pre-locked from currentLineup and
    // the engine only fills the remaining innings — seeding its per-player
    // state (catcher cap, position history, bench tally) from the locked
    // innings so all rotation rules carry across the rebuild.
    fromInning = 0,
    currentLineup = null,
    // D4: drives pitcher pool selection for 9U+ Kid Pitch. Pool = top 5,
    // Bracket = top 3, League/unset = top 3. Read from currentGame if not
    // explicitly passed.
    gameType: gameTypeInput,
    pitchingFormat,
    // Catcher playing-time team settings. Default "auto" preserves the
    // historical behavior exactly (see resolveCatcherPolicy).
    catcherMaxInnings,
    catcherConsecutive,
  } = input;
  const {
    ruleSet: pitchRules,
    gameDate: targetDateStr,
    kidPitch: isKidPitchFormat,
  } = resolveGameContext({
    pitchRuleSet: pitchRuleSet as PitchRuleSet,
    currentGame,
    pitchingFormat,
  });
  const sameDay = (sameDayRoles as {
    pitched?: Set<string>;
    caught?: Set<string>;
  }) || { pitched: new Set<string>(), caught: new Set<string>() };
  const gameType =
    (gameTypeInput as string | undefined) ||
    input.currentGame?.gameType ||
    "league";

  if (!Array.isArray(activePlayers) || activePlayers.length < 7) {
    return {
      error: "You need at least 7 active players to generate a lineup.",
    };
  }

  // Every defensive alignment (9- and 10-fielder) fields a catcher, and
  // catcher is gated on "C" being in a player's comfortable positions. If
  // no present player is cleared for C, fail fast with an actionable message rather
  // than letting it surface downstream as a cryptic bench-schedule error.
  if (!activePlayers.some((p) => isCatcherEligible(p))) {
    return {
      error:
        "No present player is set as a catcher. Open a player and check “Catcher” to add them to the catching rotation.",
    };
  }

  const currentGameId = currentGame?.id ?? null;

  const { combinedGrades, profiled } = buildProfiledPlayers({
    activePlayers,
    allPlayers,
    evaluationEvents,
    games,
    teamAge,
    pitchingFormat,
  });

  // Pitch-count checks ask what an arm carries INTO this game, so the game's
  // own logged outing (a box score imported before a re-roll or a mid-game
  // rebuild) is left out — the same exclusion the Starting Pitcher picker
  // applies. Without it, regenerating after the import dropped the coach's
  // own starter as "maxed".
  const pitchOpts = currentGameId
    ? { excludeGameId: currentGameId }
    : undefined;
  // The pitch-count gate follows the FORMAT, not the league: Kid Pitch is a
  // real mound in Rec (NKB) and Tournament (USSSA) alike. NKB keeps its
  // historical gate even with no format string (teams saved before it).
  const pitchGated = isKidPitchFormat || leagueRuleSet === "NKB";

  // D4 — pitcher pool. For 9U+ Kid Pitch we rank the staff by
  // `calcPitcherScore` (eval-driven), filter to those eligible to pitch
  // on the target date, and slice down to the top-N where N is set by
  // `gameType` (Pool 5, Bracket 3, League 3). The engine's P-slot
  // picker draws exclusively from this pool, preferring the freshest arm
  // within it (fairness across the staff).
  const teamAgeNumForPool = (() => {
    const m = String(teamAge || "").match(/(\d+)/g);
    if (!m) return 99;
    return parseInt(m[m.length - 1], 10);
  })();
  const usePitcherPool = isKidPitchFormat && teamAgeNumForPool >= 9;
  let pitcherPoolIds: Set<string> = new Set();
  if (usePitcherPool) {
    const ranked = activePlayers
      .map((p) => ({
        p,
        score: calcPitcherScore(combinedGrades[p.id], p.stats, {
          topMph: p.stats?.pTopMph ?? p.pitching?.topMph,
          teamAge,
        }),
      }))
      .filter((row) => row.score > 0)
      .filter((row) =>
        checkPitchEligibility(
          row.p,
          targetDateStr,
          teamAge,
          pitchRules,
          pitchOpts,
        ),
      )
      .sort((a, b) => b.score - a.score);
    const n = getPitcherPoolSize(gameType);
    pitcherPoolIds = new Set(ranked.slice(0, n).map((row) => row.p.id));

    // Dual-role tournament deployment: in a POOL game, save the #1 catcher's
    // arm — they catch in pool and pitch in bracket. Drop them from the pitcher
    // pool so a dual-#1 (your top catcher who's also a pool arm) is steered to C
    // in pool play; the same-day rule then keeps them off the mound that game.
    // Bracket games keep them in the pool, so your ace catcher can pitch to win.
    if (gameType === "pool" && pitcherPoolIds.size > 1) {
      const chartC = depthChart?.["C"];
      let topCatcherId: string | null = null;
      if (Array.isArray(chartC)) {
        for (const id of chartC) {
          const p = activePlayers.find((x) => x.id === id);
          if (p && isCatcherEligible(p)) {
            topCatcherId = id;
            break;
          }
        }
      }
      if (!topCatcherId) {
        let best = -Infinity;
        for (const p of activePlayers) {
          if (!isCatcherEligible(p)) continue;
          const s = calcCatcherScore(combinedGrades[p.id], p.stats);
          if (s > best) {
            best = s;
            topCatcherId = p.id;
          }
        }
      }
      // Only drop them if it leaves a usable pool (don't strand pool play with
      // no arms when the top catcher is also your only listed pitcher).
      if (topCatcherId && pitcherPoolIds.has(topCatcherId)) {
        pitcherPoolIds.delete(topCatcherId);
      }
    }
  }

  // Competitive-only: a per-position rank lookup from the coach's depth chart,
  // outfield-canonicalized so a CF entry covers LCF/RCF (and vice-versa) across
  // 9- vs 10-fielder alignments. pickBestForPosition uses this to make the chart
  // authoritative over skill among already-legal candidates. Built empty on the
  // Rec path (competitive === false), so Rec behavior is unchanged.
  const depthChartRank: Map<string, Map<string, number>> = new Map();
  // Every player who appears in ANY depth-chart position. Used to reserve a
  // charted player for their charted spot(s): they're repelled from positions
  // they're NOT charted at, so an earlier-filled slot can't grab them and
  // strand their charted position with a worse fit.
  const chartedPlayerIds: Set<string> = new Set();
  if (competitive && depthChart) {
    for (const [pos, ids] of Object.entries(depthChart)) {
      if (!Array.isArray(ids) || ids.length === 0) continue;
      const key = canonicalizeOutfield(pos);
      let m = depthChartRank.get(key);
      if (!m) {
        m = new Map();
        depthChartRank.set(key, m);
      }
      // First occurrence wins if a player is listed under both CF and LCF/RCF.
      // const capture so the closure sees the non-null map without a `!`.
      const rank = m;
      ids.forEach((id, i) => {
        if (!rank.has(id)) rank.set(id, i);
        chartedPlayerIds.add(id);
      });
    }
  }

  // Big Game and Competitive both relax seasonal fairness (Competitive ignores
  // the ledger entirely and uses a per-game floor instead).
  const effectiveRelax = relaxFairness || isBigGame || competitive;

  // Fairness ledger partition (hybrid teams): a game's playing-time history is
  // only shared with games of the SAME mode. So Tournament (USSSA) games never
  // add to — or draw from — the Rec fairness ledger, and vice-versa. (When
  // competitive, the ledger is empty anyway via effectiveRelax; this also keeps
  // a Rec game from counting Tournament games against its fairness.)
  const ledgerGames = games.filter(
    (g) => ((g.leagueRuleSet || leagueRuleSet) === "USSSA") === competitive,
  );

  // Resolver maps orphaned snapshot ids (from a roster delete+re-add) to the
  // current roster id, so season fairness/rotation history follows re-added
  // players instead of stranding it under their old ids.
  const resolveSlotId = buildSlotIdResolver(allPlayers || activePlayers);
  const positionHistory = buildPositionHistory(
    ledgerGames,
    currentGameId,
    resolveSlotId,
  );
  const firstInningBenchHx = effectiveRelax
    ? new Map()
    : buildFirstInningBenchHistory(ledgerGames, currentGameId, resolveSlotId);
  // Cumulative seasonal fairness pressure. When relaxed, we feed the solver
  // an empty history so this game's bench distribution doesn't get skewed by
  // accumulated debt  useful when the strict solver has failed.
  const benchHistory = effectiveRelax
    ? new Map()
    : buildExtraSitHistory(ledgerGames, currentGameId, resolveSlotId);

  // Mid-game rebuild fairness: the innings already played (fromInning +
  // currentLineup) are NOT folded into this season ledger. The bench scheduler
  // takes them directly as this game's history (tryBuildLineup -> `replayed`):
  // sits already taken count toward each kid's share of THIS game and innings
  // already caught toward the catcher cap. Folding them in here as well counted
  // them twice and skewed the re-plan.

  const battingLineup = generateBattingOrder(profiled, battingSize, {
    leagueRuleSet,
    teamAge,
    seed,
  });

  const isStarter = new Set<string>();
  if (battingSize === "roster") {
    for (const p of profiled) isStarter.add(p.id);
  } else {
    const N = Math.min(parseInt(battingSize, 10), profiled.length);
    for (let i = 0; i < N; i++) isStarter.add(battingLineup[i].id);
  }

  let latestHead = null;
  for (const e of evaluationEvents) {
    if (e.coachRole !== "Head") continue;
    if (!latestHead || evalRoundRecency(e, latestHead) < 0) latestHead = e;
  }
  const headGrades = latestHead?.grades || {};

  const positionsToFill = getPositionsForInning(
    activePlayers.length,
    defenseSize,
  );
  const numToBench = Math.max(0, activePlayers.length - positionsToFill.length);
  const leftyPenalty = leftyInfieldPenalty(leagueRuleSet, teamAge);

  // Resolve the catcher playing-time policy (team/game settings). When the
  // coach sets an explicit cap, fail fast with an actionable message if the
  // roster simply doesn't have enough catcher-eligible kids to cover every
  // inning under that cap — this is the one "truly impossible" case where
  // relaxing fairness can't help (catcher supply is independent of fairness).
  const catcherPolicy = resolveCatcherPolicy(
    catcherMaxInnings,
    catcherConsecutive,
    defenseSize,
    activePlayers.length,
  );
  if (catcherPolicy.enforceCap && Number.isFinite(catcherPolicy.cap)) {
    const eligibleCatchers = activePlayers.filter((p) =>
      isCatcherEligible(p),
    ).length;
    const required = Math.ceil(totalInnings / catcherPolicy.cap);
    if (eligibleCatchers < required) {
      return {
        error: `Need at least ${required} catcher-eligible player${
          required === 1 ? "" : "s"
        } for a ${totalInnings}-inning game when each catches at most ${
          catcherPolicy.cap
        } inning${catcherPolicy.cap === 1 ? "" : "s"}. ${eligibleCatchers} ${
          eligibleCatchers === 1 ? "is" : "are"
        } cleared for catcher — open more players and check “Catcher,” or raise the catcher innings limit in Settings.`,
      };
    }
  }

  // ---------- Kid-Pitch game-long pitcher pin ----------
  // Kid Pitch reality: you can't change pitchers on a whim — the pitcher is in
  // until he is done. So for Kid-Pitch games the Rec fairness engine pins ONE
  // starting pitcher to P for every inning it generates (structurally the same
  // as tournamentPlan's `fixedP`, but inside the fairness solver so everyone
  // else still rotates fairly around him). Machine/coach pitch is untouched:
  // `fixedPitcherId` stays null there and P rotates like any other slot.
  //
  // Resolution order:
  //   1. The coach's explicit pick — firstInningOverridesById.P (the Starting
  //      Pitcher picker pregame, or an in-game pitching change re-pin on a
  //      mid-game rebuild). Authoritative: same isHardRestricted-only gate the
  //      override seat in buildSlots applies.
  //   2. Mid-game rebuild with no new pick: the incumbent (the arm on the
  //      mound in the last already-played inning) stays in.
  //   3. Otherwise the engine picks the best available starter from the same
  //      ranking the per-inning pool logic used — pool arms first, freshest
  //      arm (date-aware, see ArmFreshness) before the stronger pitcher score
  //      — falling back to every P-cleared kid when there is no pool (8U Kid
  //      Pitch has none). Arms the defense can't spare (a sole cover, or a
  //      catcher the catcher cap needs) are passed over when anyone else can
  //      pitch.
  //
  // Dead-arm rule: an arm that pitched replayed innings and was then relieved
  // can never return — choices 2–3 exclude such arms, and the pin itself keeps
  // every later inning on the pinned arm, so a relieved pitcher can't
  // resurface mid-rebuild. If NO valid arm resolves (every candidate dead,
  // blocked, or resting), the pin is skipped and the legacy per-inning
  // rotation remains as a fallback rather than failing the build outright.
  let fixedPitcherId: string | null = null;
  if (isKidPitchFormat && positionsToFill.includes("P")) {
    const profiledById = new Map(profiled.map((p) => [p.id, p]));
    const mgFrom =
      fromInning > 0 && Array.isArray(currentLineup) && currentLineup.length > 0
        ? Math.min(fromInning, currentLineup.length, totalInnings)
        : 0;
    // Arms/gloves used in the replayed innings of a mid-game rebuild.
    const replayedArms = new Set<string>();
    const replayedCatchers = new Set<string>();
    // Innings each kid has already caught — what the catcher cap has left.
    const replayedCaught = new Map<string, number>();
    let incumbentId: string | null = null;
    for (let i = 0; i < mgFrom; i++) {
      const pid = (currentLineup![i]?.P as SlimPlayer | undefined)?.id;
      if (pid) replayedArms.add(pid);
      const cid = (currentLineup![i]?.C as SlimPlayer | undefined)?.id;
      if (cid) {
        replayedCatchers.add(cid);
        replayedCaught.set(cid, (replayedCaught.get(cid) || 0) + 1);
      }
    }
    if (mgFrom > 0) {
      incumbentId =
        (currentLineup![mgFrom - 1]?.P as SlimPlayer | undefined)?.id ?? null;
    }
    // Players the coach pinned to a NON-P spot this (re)build — e.g. the old
    // pitcher moved to SS by an in-game swap. They can't also be the pitcher.
    const pinnedElsewhere = new Set<string>();
    for (const [pos, pid] of Object.entries(firstInningOverridesById)) {
      if (pos !== "P" && pid) pinnedElsewhere.add(pid);
    }

    const overridePid = firstInningOverridesById["P"];
    const overrideP = overridePid ? profiledById.get(overridePid) : undefined;
    if (
      overrideP &&
      isStarter.has(overrideP.id) &&
      !isHardRestricted(overrideP, "P") &&
      !pinnedElsewhere.has(overrideP.id)
    ) {
      fixedPitcherId = overrideP.id;
    } else if (
      incumbentId &&
      profiledById.has(incumbentId) &&
      isStarter.has(incumbentId) &&
      !pinnedElsewhere.has(incumbentId)
    ) {
      fixedPitcherId = incumbentId;
    } else {
      // A kid who is the SOLE cover for another position can't be parked on
      // the mound all game — whatever inning needs them there would strand.
      // (Mirrors the anchor logic in precomputeBenchSchedule.)
      const soleCover = new Set<string>();
      for (const pos of positionsToFill) {
        if (pos === "P") continue;
        let only: string | null = null;
        let n = 0;
        for (const p of profiled) {
          const ok =
            pos === "C" ? isCatcherEligible(p) : !isPositionBlocked(p, pos);
          if (ok) {
            n++;
            only = p.id;
            if (n > 1) break;
          }
        }
        if (n === 1 && only) soleCover.add(only);
      }
      // CATCHER SUPPLY: the game-long pitcher can never catch (he is on the
      // mound every inning, and Kid Pitch bans pitch + catch in one game), so
      // pinning a catcher-eligible arm takes a glove out of the rotation. With
      // exactly two catchers and a 3-inning cap that left one kid to catch six
      // innings and every attempt died at "No eligible player for C in inning
      // 4". An arm is "needed behind the plate" when the OTHER catchers'
      // remaining cap can't cover the innings still to play.
      const inningsLeft = totalInnings - mgFrom;
      const neededAtCatcher = (arm: (typeof profiled)[number]): boolean => {
        if (!positionsToFill.includes("C") || !isCatcherEligible(arm))
          return false;
        let capacity = 0;
        for (const c of profiled) {
          if (c.id === arm.id || !isCatcherEligible(c)) continue;
          // Already pitched this game / earlier today: can't catch either.
          if (replayedArms.has(c.id) || sameDay.pitched?.has(c.id)) continue;
          capacity += Math.max(
            0,
            catcherPolicy.cap - (replayedCaught.get(c.id) || 0),
          );
          if (capacity >= inningsLeft) return false;
        }
        return true;
      };
      const candidates = profiled.filter(
        (p) =>
          isStarter.has(p.id) &&
          !isPositionBlocked(p, "P") &&
          // Dead arms never return.
          !replayedArms.has(p.id) &&
          // Kid-Pitch dual-role: a kid who caught earlier this game or
          // earlier today can't take the mound.
          !replayedCatchers.has(p.id) &&
          !sameDay.caught?.has(p.id) &&
          !pinnedElsewhere.has(p.id) &&
          // Same pitch-count gate the per-inning generic picker applies.
          !(
            pitchGated &&
            !checkPitchEligibility(
              p,
              targetDateStr,
              teamAge,
              pitchRules,
              pitchOpts,
            )
          ),
      );
      // The pool (9U+ Kid Pitch, already eligibility-filtered) owns P when it
      // has an available arm; otherwise any cleared arm may start.
      let armPool = candidates;
      if (pitcherPoolIds.size > 0) {
        const pooled = candidates.filter((p) => pitcherPoolIds.has(p.id));
        if (pooled.length > 0) armPool = pooled;
      }
      // Arms the defense can spare, pool first; then any spare cleared arm
      // (a non-pool arm on the mound beats a lineup that can't be built);
      // only then an arm the defense needs.
      const spare = (p: (typeof profiled)[number]) =>
        !soleCover.has(p.id) && !neededAtCatcher(p);
      const sparePool = armPool.filter(spare);
      const spareAny = candidates.filter(spare);
      const pickFrom =
        sparePool.length > 0
          ? sparePool
          : spareAny.length > 0
            ? spareAny
            : armPool;
      if (pickFrom.length > 0) {
        const scoreOf = new Map(
          pickFrom.map((p) => [
            p.id,
            calcPitcherScore(combinedGrades[p.id], p.stats, {
              topMph: p.stats?.pTopMph ?? p.pitching?.topMph,
              teamAge,
            }),
          ]),
        );
        // Freshness is date-aware (see ArmFreshness): the raw recentPitches
        // number ranked an arm that threw 30 yesterday ahead of one that threw
        // 40 nine days ago.
        const freshOf = new Map(
          pickFrom.map((p) => [
            p.id,
            armFreshnessFor(
              p.pitching,
              targetDateStr,
              teamAge,
              pitchRules,
              pitchOpts,
            ),
          ]),
        );
        const bestArm = [...pickFrom].sort((a, b) => {
          // Freshest arm first — mirrors the per-inning pool preference.
          const byFresh = compareArmFreshness(
            freshOf.get(a.id)!,
            freshOf.get(b.id)!,
          );
          if (byFresh !== 0) return byFresh;
          const sa = scoreOf.get(a.id) || 0;
          const sb = scoreOf.get(b.id) || 0;
          if (sa !== sb) return sb - sa;
          return a.id < b.id ? -1 : 1;
        })[0];
        fixedPitcherId = bestArm.id;
      }
    }
  }

  const baseSeed = (seed ?? Date.now()) >>> 0;
  const MAX_ATTEMPTS = 200;

  // Try generation with given history maps. Returns { lineup, penalty } or null.
  const runAttempts = (
    firstInnHx: Map<string, number>,
    seasonHx: Map<string, ExtraSitEntry>,
  ) => {
    let bestLineup: Inning[] | null = null;
    let bestPenalty = Infinity;
    let bestLockRelaxed: number[] = [];
    const failureReasons: BenchFailure[] = []; // accumulate every failure for diagnostic
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const rand = mulberry32(baseSeed + attempt * 2654435761);
      const result = tryBuildLineup({
        profiled,
        positionsToFill,
        numToBench,
        totalInnings,
        isStarter,
        firstInningOverridesById,
        stickyOverridesById,
        positionHistory,
        firstInningBenchHx: firstInnHx,
        benchHistory: seasonHx,
        headGrades,
        defenseSize,
        positionLock,
        leagueRuleSet,
        teamAge,
        targetDateStr,
        leftyPenalty,
        // Competitive plays best-XI like Big Game (premium-position pull).
        isBigGame: isBigGame || competitive,
        competitive,
        pitcherPoolIds,
        depthChartRank,
        chartedPlayerIds,
        isKidPitch: isKidPitchFormat,
        pitchRules,
        sameDayRoles: sameDay,
        currentGameId,
        catcherPolicy,
        fixedPitcherId,
        rand,
        fromInning,
        currentLineup,
      });
      if (!result || !result.ok) {
        if (result && !result.ok && result.failure)
          failureReasons.push(result.failure as BenchFailure);
        continue;
      }
      const { lineup, penalty, lockRelaxedInnings } = result;
      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        bestLineup = lineup;
        bestLockRelaxed = lockRelaxedInnings || [];
        if (penalty === 0) break;
      }
    }
    if (bestLineup)
      return {
        lineup: bestLineup,
        penalty: bestPenalty,
        lockRelaxedInnings: bestLockRelaxed,
      };
    // No lineup found  pick the most common failure reason for diagnostic
    return { failures: failureReasons };
  };

  // Turn the per-attempt failures accumulated by runAttempts into one
  // human-readable blocker. Picks the most common failure (type + position +
  // inning) — that's the likeliest real cause. Returns both a coach-facing
  // message and the raw dominant type so callers can branch / log on it.
  const describeFailures = (
    failures: BenchFailure[],
  ): {
    msg: string;
    type: string | null;
    position?: string;
    inning?: number;
  } => {
    const counts = new Map();
    for (const f of failures || []) {
      const key = JSON.stringify({
        type: f.type,
        position: f.position,
        inning: f.inning,
        playerName: f.playerName,
      });
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    let topKey = null;
    let topCount = 0;
    for (const [k, c] of counts) {
      if (c > topCount) {
        topCount = c;
        topKey = k;
      }
    }
    if (!topKey) return { msg: "Couldn't build a lineup.", type: null };
    const top = JSON.parse(topKey);
    let msg = "Couldn't build a lineup.";
    const clearedForP = activePlayers.filter((p) => !isPositionBlocked(p, "P"));
    if (
      top.type === "no-candidate-for-position" &&
      top.position === "P" &&
      pitchGated &&
      clearedForP.length > 0 &&
      clearedForP.every(
        (p) =>
          !checkPitchEligibility(
            p,
            targetDateStr,
            teamAge,
            pitchRules,
            pitchOpts,
          ),
      )
    ) {
      // Nobody is "restricted" here — the arms exist, the pitch-count rules
      // have them all sitting. Say that, not "check player restrictions".
      msg = `No pitcher available for inning ${top.inning}: every player cleared for P is on required rest or out of pitches for ${targetDateStr} under the pitch-count rules. Clear another player for P, or check the pitch log.`;
    } else if (top.type === "no-candidate-for-position") {
      const candidates = activePlayers.filter(
        (p) => !isPositionBlocked(p, top.position),
      );
      const restrictedCount = activePlayers.length - candidates.length;
      msg = `No eligible player for ${top.position} in inning ${top.inning}.`;
      if (restrictedCount > 0) {
        msg += ` ${restrictedCount} present player${
          restrictedCount === 1 ? " is" : "s are"
        } restricted from ${top.position}.`;
      }
      if (candidates.length > 0 && candidates.length <= 2) {
        msg += ` Only ${candidates.map((p) => p.name).join(" and ")} ${
          candidates.length === 1 ? "is" : "are"
        } cleared for ${top.position} — consider adding it to another player's comfortable positions.`;
      }
      msg +=
        " Check player restrictions or first inning setup for this position.";
    } else if (top.type === "first-inning-override-benched") {
      msg = `${top.playerName} is set to play ${top.position} in inning 1 but the bench schedule has them benched. Adjust first inning setup.`;
    } else if (top.type === "bench-schedule-impossible") {
      // The pre-schedule reports what it ran out of; name the most common
      // blocker instead of one sentence that blamed attendance for all of
      // them.
      const reasons = new Map<string, { n: number; inning?: number }>();
      for (const f of failures || []) {
        if (f.type !== top.type || !f.benchReason) continue;
        const r = reasons.get(f.benchReason) || { n: 0, inning: f.benchInning };
        r.n++;
        reasons.set(f.benchReason, r);
      }
      const [reason, at] = [...reasons.entries()].sort(
        (a, b) => b[1].n - a[1].n,
      )[0] || [undefined, undefined];
      const inn = at?.inning ? ` in inning ${at.inning}` : "";
      if (reason === "bench-rotation") {
        msg = `Couldn't work out who sits${inn}: with ${activePlayers.length} players for ${positionsToFill.length} field spots, ${numToBench} sit every inning, and resting that many would leave a position with nobody cleared to play it. Give more players those Comfortable Positions, or check who's marked present.`;
      } else if (reason === "coverage") {
        msg = `The players left on the field${inn} can't cover every position between them once the bench is set. Add Comfortable Positions for the scarce spots.`;
      } else if (reason === "catcher-supply") {
        msg = `Not enough catchers to cover every inning${inn}. Check “Catcher” on more players, or raise the catcher innings limit in Settings.`;
      } else {
        msg =
          "Bench schedule couldn't satisfy attendance + catcher continuity rules. Check who's marked present.";
      }
    } else if (top.type === "bench-schedule-mismatch") {
      msg = `Bench math doesn't add up in inning ${top.inning}. This usually means too many position locks or first inning overrides.`;
    }
    return { msg, type: top.type, position: top.position, inning: top.inning };
  };

  // First pass: try with the user's chosen fairness settings.
  let attempt = runAttempts(firstInningBenchHx, benchHistory);

  // Second pass: if the user wanted fairness ON but the engine couldn't satisfy
  // all the constraints, internally fall back to relaxed fairness rather than
  // failing. The kid imbalance can be made up over future games  this game
  // just needs a working lineup. We capture WHY the strict pass failed so the
  // UI can show the real blocker instead of a generic note.
  let fairnessRelaxed = false;
  let fairnessRelaxedReason: string | undefined;
  let fairnessRelaxedType: string | null | undefined;
  if (!attempt.lineup && !effectiveRelax) {
    fairnessRelaxed = true;
    const strict = describeFailures(attempt.failures || []);
    fairnessRelaxedReason = strict.msg;
    fairnessRelaxedType = strict.type;
    attempt = runAttempts(new Map(), new Map());
  }

  if (!attempt.lineup) {
    return { error: describeFailures(attempt.failures || []).msg };
  }
  return {
    lineup: attempt.lineup,
    battingLineup,
    fairnessRelaxed,
    // Why strict season-fairness couldn't be scheduled (only set when the
    // engine fell back to one-game balance). Surfaced in the UI toast.
    fairnessRelaxedReason,
    fairnessRelaxedType,
    // Innings (1-based) where the rotation lock was relaxed to keep a valid,
    // fair defense (rather than stranding a scarce position).
    lockRelaxedInnings: attempt.lockRelaxedInnings || [],
    qualityPenalty: attempt.penalty,
  };
}
