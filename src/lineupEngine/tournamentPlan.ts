// lineupEngine/tournamentPlan.ts
// Tournament (competitive) generator: a scripted best-XI plan with unit subs,
// starter returns, and a ranked relief list. A distinct algorithm from the Rec
// fairness solver in generator.ts.
import type {
  EngineInput,
  EngineResult,
  Game,
  Inning,
  PlayingTimeMode,
  SlimPlayer,
  TournamentPlan,
  TournamentSubstitution,
} from "../types";
import type { ProfiledPlayer } from "./types";
import { buildProfiledPlayers, resolveGameContext } from "./engineContext";
import { buildPitchingPlan, checkPitchEligibility } from "./pitchRules";
import {
  calcPitcherScore,
  calcCatcherScore,
  dualRoleBlocked,
} from "./evaluation";
import {
  isPositionBlocked,
  isHardRestricted,
  isCatcherEligible,
  resolveCatcherPolicy,
  getPositionsForInning,
} from "./eligibility";
import { maxPositionMatching } from "./benchSchedule";
import { generateBattingOrder } from "./battingOrder";

// ---------- Tournament playing time ----------
// How much the bench fields is the coach's call (input.playingTime, see
// PlayingTimeMode). The starting lineup is identical in every mode — the best
// nine/ten the generator seats in inning 1 — and "bench players" are the
// present players who did not earn one of those spots.
//   balanced  the lean-fair rotation further down (the default; an absent or
//             unrecognised value lands here, so old callers are unchanged)
//   min2/min1 planStarterFirstRotation with 2 / 1 guaranteed innings
//   starters  planStarterFirstRotation with 0: nobody comes off the bench
//             unless the defense can't be fielded without him
const resolvePlayingTime = (value: unknown): PlayingTimeMode =>
  value === "min2" || value === "min1" || value === "starters"
    ? value
    : "balanced";
const GUARANTEED_INNINGS: Record<PlayingTimeMode, number> = {
  balanced: 0,
  min2: 2,
  min1: 1,
  starters: 0,
};

// Seating weights for one inning of the starter-first rotation, largest
// first. Each tier outweighs everything below it added together (at most ten
// players are seated), so the list reads as a strict order of priorities.
const SEAT = {
  // A sub the coach sent in for the rest of the game: he does not sit, not
  // even to give a bench player an inning he is owed.
  STAYS_IN: 1e14,
  // A bench player with no innings planned this inning: only when the field
  // can't be covered without him.
  UNPLANNED: 1e12,
  // A bench player whose guaranteed inning this is: he plays.
  OWED: 1e9,
  // A starter who sat last inning comes back — no starter sits two in a row
  // while anyone else can take the turn.
  RETURN: 1e7,
  // A starter already at the balanced rotation's sit cap stays in: these
  // modes never cost a starter more innings than "balanced" would.
  CAP: 1e5,
  // A starter away from his starting spot. Above the whole strength range,
  // so a sub goes in FOR a starter he can replace rather than the defense
  // being reshuffled to sit a weaker one.
  SHIFT: 2e3,
  // One step of starter strength: the weakest starters give up innings first.
  RANK: 100,
  // Nudge an entering bench player to his primary position when it's open.
  PRIMARY: 10,
} as const;

// The best one-player-per-position seating by total value (`value` returns
// null where the player may not stand). Exact, by dynamic programming over
// the set of filled positions — eight positions is 256 states, so this is
// cheap — and deterministic: ties keep the earlier player / position. Null
// when the positions can't all be filled.
function bestSeating(
  positions: string[],
  playerIds: string[],
  value: (pos: string, pid: string) => number | null,
): Map<string, string> | null {
  const n = positions.length;
  const full = (1 << n) - 1;
  let best = new Float64Array(full + 1).fill(Number.NEGATIVE_INFINITY);
  best[0] = 0;
  // took[j][mask]: the position index player j was given on the way to
  // `mask`, or -1 when he sat.
  const took: Int8Array[] = [];
  for (const pid of playerIds) {
    const worth = positions.map((pos) => value(pos, pid));
    const next = best.slice();
    const mine = new Int8Array(full + 1).fill(-1);
    for (let mask = 0; mask <= full; mask++) {
      if (best[mask] === Number.NEGATIVE_INFINITY) continue;
      for (let k = 0; k < n; k++) {
        const w = worth[k];
        if (w === null || mask & (1 << k)) continue;
        const to = mask | (1 << k);
        if (best[mask] + w > next[to]) {
          next[to] = best[mask] + w;
          mine[to] = k;
        }
      }
    }
    took.push(mine);
    best = next;
  }
  if (best[full] === Number.NEGATIVE_INFINITY) return null;
  const seating = new Map<string, string>();
  let mask = full;
  for (let j = playerIds.length - 1; j >= 0; j--) {
    const k = took[j][mask];
    if (k < 0) continue;
    seating.set(positions[k], playerIds[j]);
    mask ^= 1 << k;
  }
  return seating;
}

// Read the substitutions straight off a finished grid, so the plan can never
// say something the innings don't. For every inning after the first, each
// player who goes TO the bench is paired with the player who comes OFF it to
// make that possible, plus the inning the outgoing player is next back on the
// field. Usually that is a straight swap (the sub takes the starter's spot).
// When the field shifts instead — a returning starter takes his own spot back
// and the sub already out there slides over to the next starter's — the pair
// is found by following the vacated spot from one mover to the next until it
// reaches the player who was on the bench. `position` is where the entering
// player takes the field. A player who only changes position (the catcher
// moving to third) is not a substitution; the grid shows that.
export function describeSubstitutions(
  innings: Inning[],
): TournamentSubstitution[] {
  type Seated = { pos: string; player: NonNullable<SlimPlayer> };
  const onField = innings.map((inn) => {
    const byId = new Map<string, Seated>();
    const byPos = new Map<string, Seated>();
    for (const [pos, player] of Object.entries(inn)) {
      if (pos === "BENCH" || !player || Array.isArray(player)) continue;
      const seat = { pos, player };
      byId.set(player.id, seat);
      byPos.set(pos, seat);
    }
    return { byId, byPos };
  });
  const out: TournamentSubstitution[] = [];
  for (let i = 1; i < innings.length; i++) {
    const prev = onField[i - 1];
    const cur = onField[i];
    const entering = new Map(
      [...cur.byId].filter(([id]) => !prev.byId.has(id)),
    );
    for (const leaving of prev.byId.values()) {
      if (cur.byId.has(leaving.player.id)) continue;
      // Who has his spot now? If that player was already on the field, he
      // left a spot of his own behind — follow it.
      let seat = cur.byPos.get(leaving.pos);
      for (let hops = 0; seat && hops < cur.byPos.size; hops++) {
        const before = prev.byId.get(seat.player.id);
        if (!before) break;
        seat = cur.byPos.get(before.pos);
      }
      // A trail that doesn't end at a bench player (the positions in play
      // changed between innings) takes the next unpaired entrant.
      const sub =
        seat && entering.has(seat.player.id)
          ? seat
          : entering.values().next().value;
      if (!sub) continue;
      entering.delete(sub.player.id);
      let back: number | null = null;
      for (let j = i + 1; j < innings.length && back === null; j++)
        if (onField[j].byId.has(leaving.player.id)) back = j + 1;
      out.push({
        inning: i + 1,
        returnInning: back,
        position: sub.pos,
        in: sub.player,
        out: leaving.player,
      });
    }
  }
  return out;
}

type StarterFirstCtx = {
  profiled: ProfiledPlayer[];
  totalInnings: number;
  // The rotating positions — everything but P and C.
  fieldPositions: string[];
  // pos -> starter, P and C included.
  assigned: Map<string, ProfiledPlayer>;
  fixedPId: string | null;
  // Who catches each inning (already decided by the catcher policy).
  catcherByInning: (string | null)[];
  // Field innings every bench player is owed (0 for "starters"), already
  // capped to the innings after the first.
  guaranteed: number;
  // The engine's own clearance for a rotating position.
  fieldEligible: (pos: string, pid: string) => boolean;
  slim: (p: ProfiledPlayer) => SlimPlayer;
  // Mid-game re-plan: the innings already played (or set by the coach), kept
  // exactly as they are. Only the innings after them are planned, and what
  // happened in them counts — a bench player's innings so far come off what he
  // is owed, a starter's sits so far count toward his cap. Empty for a build
  // from scratch.
  fixed: Inning[];
  // Subs the coach sent in for the rest of the game (mid-game only). They are
  // starters who never sit and never leave their spot (fieldEligible already
  // clears them for that spot alone).
  staysIn: Set<string>;
};

// True when the player is at a position (not on the bench) in the inning.
const onFieldIn = (inn: Inning | undefined, id: string): boolean =>
  !!inn &&
  Object.entries(inn).some(
    ([pos, pl]) =>
      pos !== "BENCH" &&
      !!pl &&
      !Array.isArray(pl) &&
      (pl as NonNullable<SlimPlayer>).id === id,
  );
const onBenchIn = (inn: Inning | undefined, id: string): boolean =>
  (inn?.BENCH || []).some((b) => b?.id === id);

// The rotation for the starter-first playing-time modes ("min2", "min1",
// "starters"). Where the balanced rotation asks "whose turn is it to sit?",
// this one starts from the starting lineup playing the whole game and takes a
// starter off only to make room for an inning a bench player is owed:
//
//  1. FORCED innings. If the starters left for an inning can't cover the field
//     between them (the catcher was handed on and the old catcher can't play
//     the spot that opened), the strongest bench player who fixes it goes in.
//     This is the only way a bench player fields in "starters".
//  2. OWED innings. Each bench player is given `guaranteed` innings — less any
//     he catches or was forced into — as ONE stint (enter once, play them in a
//     row) wherever he can actually be placed. Stints are laid side by side
//     through the middle of the game so the fewest subs are on the field at
//     once; the last inning is used only when the middle would otherwise force
//     a starter to sit twice running. The first inning is never used: it
//     belongs to the starting lineup in every mode. A bench player with no
//     workable stint gets single innings instead, as many as fit.
//  3. SEATING. Each inning is then seated exactly (bestSeating) with the SEAT
//     priorities: owed bench players play; the starter who makes room is the
//     weakest one who did not sit the inning before and is under the balanced
//     sit cap; starters keep their starting spots, so a sub enters for a
//     starter whose position he is cleared for.
//
// The pitcher never comes out, and the catcher is whoever the catcher policy
// already named for the inning. Returns the innings plus the bench players who
// could not be given their full count (for a coach-facing note).
function planStarterFirstRotation(ctx: StarterFirstCtx): {
  innings: Inning[];
  short: Array<{ player: ProfiledPlayer; got: number }>;
} {
  const {
    profiled,
    totalInnings: T,
    fieldPositions,
    assigned,
    fixedPId,
    catcherByInning,
    fieldEligible,
    slim,
    fixed,
    staysIn,
  } = ctx;
  // Innings 0..F-1 are fixed; planning starts at F.
  const F = fixed.length;
  const spots = fieldPositions.length;
  const owed = ctx.guaranteed;
  const byId = new Map(profiled.map((p) => [p.id, p]));
  const starterIds = new Set([...assigned.values()].map((p) => p.id));
  const homePosOf = new Map<string, string>();
  for (const pos of fieldPositions) {
    const s = assigned.get(pos);
    if (s) homePosOf.set(s.id, pos);
  }
  const benchPlayers = profiled.filter((p) => !starterIds.has(p.id));
  // The same score (and id tiebreak) the balanced rotation benches by.
  const weakestFirst = (a: ProfiledPlayer, b: ProfiledPlayer) =>
    (a.profile.overallScore || 0) - (b.profile.overallScore || 0) ||
    (a.id < b.id ? -1 : 1);
  const strongestFirst = (a: ProfiledPlayer, b: ProfiledPlayer) =>
    weakestFirst(b, a);
  const rankOf = new Map<string, number>();
  profiled
    .filter((p) => starterIds.has(p.id) && p.id !== fixedPId)
    .sort(weakestFirst)
    .forEach((p, i) => rankOf.set(p.id, i));

  // A starter may always stand at his own starting spot (a coach's pin can put
  // him somewhere his Comfortable Positions don't list); anyone else needs the
  // engine's clearance.
  const canPlay = (pos: string, pid: string) =>
    homePosOf.get(pid) === pos || fieldEligible(pos, pid);
  const matched = (ids: string[]) =>
    maxPositionMatching(fieldPositions, ids, canPlay).size;

  // Starters free to take the field each inning (not pitching, not catching).
  const fieldStarters = Array.from({ length: T }, (_, i) =>
    profiled.filter(
      (p) =>
        starterIds.has(p.id) &&
        p.id !== fixedPId &&
        p.id !== catcherByInning[i],
    ),
  );
  // Bench players planned into the field, per inning.
  const fielding = Array.from({ length: T }, () => new Set<string>());
  // Starters who sit in inning i under the plan so far (+ `extra` more subs).
  // A fixed inning reports what actually happened.
  const sitting = (i: number, extra = 0) =>
    i < F
      ? [...starterIds].filter((id) => onBenchIn(fixed[i], id)).length
      : Math.max(0, fieldStarters[i].length + fielding[i].size + extra - spots);

  // 1. Forced innings.
  for (let i = F; i < T; i++) {
    const base = fieldStarters[i].map((p) => p.id);
    let have = matched(base);
    if (have >= spots) continue;
    for (const b of [...benchPlayers].sort(strongestFirst)) {
      if (b.id === catcherByInning[i]) continue;
      const withHim = matched([...base, ...fielding[i], b.id]);
      if (withHim <= have) continue;
      fielding[i].add(b.id);
      have = withHim;
      if (have >= spots) break;
    }
  }

  // 2. Owed innings. (Nothing to place when the fixed innings leave none.)
  if (owed > 0 && Math.max(1, F) <= T - 1) {
    const fieldInningsOf = (id: string) => {
      let n = 0;
      for (let i = 0; i < F; i++) if (onFieldIn(fixed[i], id)) n++;
      for (let i = F; i < T; i++)
        if (fielding[i].has(id) || catcherByInning[i] === id) n++;
      return n;
    };
    // He can take a spot in inning i alongside the subs already planned there.
    // The spots of subs who stay in are not open to anyone else.
    const canAdd = (i: number, id: string) => {
      if (catcherByInning[i] === id || fielding[i].has(id)) return false;
      const must = [...staysIn].filter((x) => x !== catcherByInning[i]);
      must.push(...fielding[i], id);
      return matched(must) === must.length;
    };
    // The "middle of the game": after the first inning (and after the fixed
    // ones), and before the last when a stint fits without it.
    const lo = Math.max(1, F);
    const hi = T - 1 - lo >= owed ? T - 2 : T - 1;
    const width = hi - lo + 1;
    const perLane = Math.max(1, Math.floor(width / owed));
    // Most constrained first, so a kid with one playable spot isn't left the
    // innings where that spot's starter can't be spared; then strongest.
    const openSpots = (p: ProfiledPlayer) =>
      fieldPositions.filter((pos) => fieldEligible(pos, p.id)).length;
    const queue = benchPlayers
      .filter((p) => fieldInningsOf(p.id) < owed && openSpots(p) > 0)
      .sort((a, b) => openSpots(a) - openSpots(b) || strongestFirst(a, b));

    // Lower is better, compared left to right.
    const costOf = (start: number, len: number, ideal: number): number[] => {
      const after = (i: number) =>
        sitting(i, i >= start && i < start + len ? 1 : 0);
      let crowded = 0; // adjacent innings that would force a back-to-back sit
      for (let i = 0; i + 1 < T; i++)
        if (after(i) + after(i + 1) > spots) crowded++;
      let peak = 0;
      let load = 0;
      for (let i = start; i < start + len; i++) {
        peak = Math.max(peak, after(i));
        load += sitting(i);
      }
      return [
        crowded,
        start + len === T ? 1 : 0,
        peak,
        load,
        Math.abs(start - ideal),
        start,
      ];
    };
    const cheaper = (a: number[], b: number[]) => {
      for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return a[k] < b[k];
      return false;
    };

    queue.forEach((b, j) => {
      const need = owed - fieldInningsOf(b.id);
      // Where an even side-by-side layout would put this stint: `perLane`
      // stints fill the middle end to end, then the next lane starts over
      // (offset by half a slot on alternate lanes, so the overlaps spread).
      const lane = Math.floor(j / perLane);
      const inLane = Math.min(perLane, queue.length - lane * perLane);
      const slack = Math.max(0, width - inLane * owed);
      // A sub already on the field when the fixed innings end finishes his
      // stint first — he doesn't sit down and come back for the rest of it.
      const midStint = F > 0 && onFieldIn(fixed[F - 1], b.id);
      const ideal = midStint
        ? lo
        : lo +
          (lane % 2 === 0 ? Math.floor(slack / 2) : Math.ceil(slack / 2)) +
          (j % perLane) * owed;

      let pick: { start: number; cost: number[] } | null = null;
      for (let start = lo; start + need <= T; start++) {
        let ok = true;
        for (let i = start; ok && i < start + need; i++) ok = canAdd(i, b.id);
        if (!ok) continue;
        const cost = costOf(start, need, ideal);
        if (!pick || cheaper(cost, pick.cost)) pick = { start, cost };
      }
      if (pick) {
        for (let i = pick.start; i < pick.start + need; i++)
          fielding[i].add(b.id);
        return;
      }
      // No single stint works (his spot isn't open two innings running):
      // separate innings, best first, as many as can be placed.
      for (let left = need; left > 0; left--) {
        let one: { i: number; cost: number[] } | null = null;
        for (let i = lo; i < T; i++) {
          if (!canAdd(i, b.id)) continue;
          const cost = costOf(i, 1, ideal);
          if (!one || cheaper(cost, one.cost)) one = { i, cost };
        }
        if (!one) break;
        fielding[one.i].add(b.id);
      }
    });
  }

  // 3. Seat every inning.
  const sitCap = Math.max(1, Math.floor(T / 3));
  const sits = new Map<string, number>();
  let satLast = new Set<string>();
  // What the fixed innings already cost each starter.
  for (const id of starterIds) {
    const sat = fixed.filter((inn) => onBenchIn(inn, id)).length;
    if (sat > 0) sits.set(id, sat);
    if (F > 0 && onBenchIn(fixed[F - 1], id)) satLast.add(id);
  }
  const benchRank = new Map(
    [...benchPlayers].sort(weakestFirst).map((p, i) => [p.id, i]),
  );
  const innings: Inning[] = [...fixed];
  for (let i = F; i < T; i++) {
    const catcherId = catcherByInning[i];
    const pool = profiled.filter(
      (p) => p.id !== fixedPId && p.id !== catcherId,
    );
    const value = (pos: string, pid: string): number | null => {
      if (starterIds.has(pid)) {
        if (!canPlay(pos, pid)) return null;
        return (
          (staysIn.has(pid) ? SEAT.STAYS_IN : 0) +
          (satLast.has(pid) ? SEAT.RETURN : 0) +
          ((sits.get(pid) || 0) >= sitCap ? SEAT.CAP : 0) +
          (rankOf.get(pid) || 0) * SEAT.RANK -
          (homePosOf.get(pid) === pos ? 0 : SEAT.SHIFT)
        );
      }
      if (!fieldEligible(pos, pid)) return null;
      if (fielding[i].has(pid))
        return (
          SEAT.OWED +
          (byId.get(pid)?.primaryPosition === pos ? SEAT.PRIMARY : 0)
        );
      return -SEAT.UNPLANNED + (benchRank.get(pid) || 0);
    };
    const seating =
      bestSeating(
        fieldPositions,
        pool.map((p) => p.id),
        value,
      ) ||
      // Can't happen while the starting lineup itself was seatable; if it
      // ever does, field as many spots as the roster allows.
      maxPositionMatching(
        fieldPositions,
        pool.map((p) => p.id),
        canPlay,
      );

    const inn: Inning = {};
    const fixedP = fixedPId ? byId.get(fixedPId) : undefined;
    if (fixedP) inn.P = slim(fixedP);
    const catcher = catcherId ? byId.get(catcherId) : undefined;
    if (catcher) inn.C = slim(catcher);
    const fieldedIds = new Set<string>();
    for (const pos of fieldPositions) {
      const pl = byId.get(seating.get(pos) || "");
      if (!pl) continue;
      inn[pos] = slim(pl);
      fieldedIds.add(pl.id);
    }
    inn.BENCH = pool.filter((p) => !fieldedIds.has(p.id)).map(slim);
    innings.push(inn);

    const satNow = new Set<string>();
    for (const p of pool) {
      if (!starterIds.has(p.id) || fieldedIds.has(p.id)) continue;
      satNow.add(p.id);
      sits.set(p.id, (sits.get(p.id) || 0) + 1);
    }
    satLast = satNow;
  }

  const short: Array<{ player: ProfiledPlayer; got: number }> = [];
  for (const b of benchPlayers) {
    const got = innings.filter((inn) => onFieldIn(inn, b.id)).length;
    if (got < owed) short.push({ player: b, got });
  }
  return { innings, short };
}

// ---------- Tournament-mode lineup (parallel pipeline) ----------
// A scripted tournament plan instead of the Rec rotation: the best nine start
// at their best positions, the bench rotates in behind them the way the
// coach's playing-time mode says (see "Tournament playing time" above), and a
// ranked relief-pitcher list (pitch-count eligibility included) rides along
// for mid-game pitching changes. Reuses the engine's grade merge, profiles,
// depth chart, eligibility rules, batting order, and pitching plan — but never
// touches the Rec generator's fairness machinery.
export function generateTournamentLineup(input: EngineInput): EngineResult {
  const {
    activePlayers,
    allPlayers,
    games = [],
    evaluationEvents = [],
    currentGame = {} as Partial<Game>,
    totalInnings = 6,
    teamAge = "10U",
    defenseSize = "9",
    battingSize = "roster",
    leagueRuleSet = "USSSA",
    pitchingFormat,
    depthChart,
    pitchRuleSet,
    catcherMaxInnings,
    catcherConsecutive,
    seed,
    // Who already pitched / caught earlier TODAY in other games — the same
    // sets the Rec engine reads for the Kid-Pitch catch<->pitch rule.
    sameDayRoles,
    // Coach-selected starting pitcher comes through here as { P: playerId },
    // same channel the Rec path uses for first-inning position locks.
    firstInningOverridesById = {},
    // Durable in-game manual position picks; seated in the starting nine so the
    // scripted-starter rotation keeps them at the spot for the rest of the game.
    stickyOverridesById = {},
    playingTime,
    // Mid-game re-plan (a player removed, or the coach edited the inning in
    // play): innings 0..fromInning-1 of currentLineup are kept exactly as they
    // are and only the innings after them are planned — see "Mid-game
    // continuation" below.
    fromInning = 0,
    currentLineup = null,
    // Mid-game only: players the coach sent in for the rest of the game. Each
    // also has his spot in stickyOverridesById.
    staysInIds = [],
  } = input as any;
  const requestedMode = resolvePlayingTime(playingTime);
  const fixedCount =
    fromInning > 0 && Array.isArray(currentLineup) && currentLineup.length > 0
      ? Math.min(fromInning, currentLineup.length, totalInnings)
      : 0;
  const fixed: Inning[] =
    fixedCount > 0 ? (currentLineup as Inning[]).slice(0, fixedCount) : [];
  const lastFixed: Inning | undefined = fixed[fixedCount - 1];
  const slotId = (inn: Inning | undefined, pos: string): string | null => {
    const pl = inn?.[pos];
    return pl && !Array.isArray(pl) ? (pl as NonNullable<SlimPlayer>).id : null;
  };

  if (!Array.isArray(activePlayers) || activePlayers.length < 7) {
    return {
      error: "Need at least 7 players present to build a tournament lineup.",
    };
  }

  const {
    combinedGrades: grades,
    profiled,
    byId,
  } = buildProfiledPlayers({
    activePlayers,
    allPlayers,
    evaluationEvents,
    games,
    teamAge,
    pitchingFormat,
  });

  const defSizeNum = parseInt(defenseSize, 10) || 9;
  const positions = getPositionsForInning(
    Math.min(profiled.length, defSizeNum),
    defenseSize,
  );
  const { ruleSet, gameDate, kidPitch } = resolveGameContext({
    pitchRuleSet,
    currentGame,
    pitchingFormat,
  });
  const slim = (p: ProfiledPlayer): SlimPlayer => ({
    id: p.id,
    name: p.name,
    number: p.number ?? "",
  });

  // Pitch-count checks ask what an arm carries INTO this game, so the game's
  // own logged outing is left out (same as the Starting Pitcher picker) —
  // otherwise regenerating after the box score is imported drops the coach's
  // own starter as "maxed".
  const pitchOpts = currentGame?.id
    ? { excludeGameId: currentGame.id as string }
    : undefined;
  // Kid-Pitch same-day rule across a doubleheader: whoever caught earlier
  // today can't pitch this game, and whoever pitched can't catch it. The same
  // predicate the Rec engine applies (dualRoleBlocked); within THIS game the
  // rule holds by construction, since one arm is fixed at P and is never in
  // the catcher chain. Machine/coach pitch is exempt, as in Rec.
  // Mid-game, the innings already played count as "earlier today" too: an
  // arm that has pitched in this game is not sent behind the plate for the
  // rest of it, and a kid who has caught is not handed the ball.
  const earlierToday = sameDayRoles as
    | { pitched?: Set<string>; caught?: Set<string> }
    | undefined;
  const sameDay =
    fixedCount > 0
      ? {
          pitched: new Set([
            ...(earlierToday?.pitched || []),
            ...(fixed
              .map((inn) => slotId(inn, "P"))
              .filter(Boolean) as string[]),
          ]),
          caught: new Set([
            ...(earlierToday?.caught || []),
            ...(fixed
              .map((inn) => slotId(inn, "C"))
              .filter(Boolean) as string[]),
          ]),
        }
      : earlierToday;
  const sameDayBlocked = (pos: string, p: ProfiledPlayer): boolean =>
    kidPitch && dualRoleBlocked(undefined, pos, p.id, sameDay);

  const eligibleFor = (pos: string, p: ProfiledPlayer | undefined): boolean => {
    if (!p) return false;
    if (sameDayBlocked(pos, p)) return false;
    if (pos === "C") return isCatcherEligible(p);
    if (isPositionBlocked(p, pos)) return false;
    if (pos === "P" && kidPitch)
      return checkPitchEligibility(p, gameDate, teamAge, ruleSet, pitchOpts);
    return true;
  };
  // Eligibility for a MANUAL override (coach's explicit pick). Authoritative —
  // honor the pick even out of the player's comfortable spots — but still
  // respect a hard restriction, the catcher opt-in, and (for P/C) the
  // pitch-count and same-day pitch/catch rules, which are safety/legality,
  // not preference.
  const eligibleForOverride = (
    pos: string,
    p: ProfiledPlayer | undefined,
  ): boolean => {
    if (!p) return false;
    if (sameDayBlocked(pos, p)) return false;
    if (pos === "C") return isCatcherEligible(p);
    if (isHardRestricted(p, pos)) return false;
    if (pos === "P" && kidPitch)
      return checkPitchEligibility(p, gameDate, teamAge, ruleSet, pitchOpts);
    return true;
  };

  // Higher = better for this slot. Depth chart is authoritative when the
  // coach ranked the position; otherwise position-appropriate engine scores.
  const depthRank = (pos: string, pid: string): number => {
    const list = depthChart?.[pos];
    if (!Array.isArray(list)) return -1;
    return list.indexOf(pid);
  };
  const scoreFor = (pos: string, p: ProfiledPlayer): number => {
    let s: number;
    if (pos === "P")
      s = calcPitcherScore(p.profile.grades, p.stats, {
        topMph:
          p.stats?.pTopMph ??
          (p as unknown as { pitching?: { topMph?: number } }).pitching
            ?.topMph ??
          null,
        teamAge,
      });
    else if (pos === "C") s = calcCatcherScore(p.profile.grades, p.stats);
    else s = p.profile.defensiveScore + (p.profile.overallScore || 0) * 0.05;
    const r = depthRank(pos, p.id);
    if (r >= 0) s += 1000 - r * 50;
    // Utilize primary positions: a kid you've tagged with this primaryPosition
    // is preferred for it. The nudge sits ABOVE the raw skill gradient (so a
    // primary-2B kid plays 2B over a slightly-better-overall kid) but BELOW the
    // depth chart (≥500 when charted), so your explicit chart still wins.
    else if (p.primaryPosition === pos) s += 200;
    return s;
  };

  // Assign starters scarcity-first (fewest eligible candidates first), each
  // pick validated with the bipartite matching so a greedy choice can never
  // strand a later position.
  const eligCount = (pos: string) =>
    profiled.filter((p) => eligibleFor(pos, p)).length;
  const fillOrder = [...positions].sort((a, b) => eligCount(a) - eligCount(b));
  const assigned = new Map<string, ProfiledPlayer>(); // pos → profiled player
  const used = new Set<string>();

  // Honor coach position pins for inning 0: the Starting Pitcher picker (P), and
  // in-game manual moves / pitching changes that re-run this generator (the
  // swapped spots + the kept battery). Seat each pinned player at their position
  // BEFORE the scarcity fill so the lineup is built around the coach's choices,
  // not the top-ranked option. A pin is skipped if the player isn't present, is
  // already seated, or isn't eligible there (so P still falls back to the normal
  // pick when the chosen arm can't go).
  // Manual picks are seated authoritatively (eligibleForOverride honors out-of-
  // comfort spots while still respecting hard restrictions / catcher opt-in /
  // pitch rules). Sticky locks (durable manual picks) seat the same way; in the
  // tournament path they ride the starting nine, which the scripted starters
  // hold for the rest of the game. firstInningOverridesById wins ties.
  const overridePins = { ...stickyOverridesById, ...firstInningOverridesById };

  // ---------- Mid-game continuation ----------
  // When innings are already fixed, the "starting lineup" the rest of the game
  // is planned around is the one on the field, not a fresh best-nine:
  //   - the battery in play stays: whoever is pitching and catching in the
  //     last fixed inning (a fact on the field, so no eligibility check);
  //   - a sub the coach sent in for the rest of the game keeps the spot he
  //     was sent to, on the same terms — and never sits (staysIn);
  //   - the coach's held spots (manual moves) come next, through the same pin
  //     loop a build from scratch uses;
  //   - every other spot keeps its first-inning starter. Where that starter
  //     has left the game, the spot belongs to whoever took it over in the
  //     inning he left (followed again if that player left too);
  //   - a spot still open goes to whoever stands there in the last fixed
  //     inning, and anything left after that is filled the normal way.
  // Everyone else still in the game is a bench player for the innings left.
  const seat = (pos: string, pid: string | null | undefined): boolean => {
    const pp = pid ? byId.get(pid) : undefined;
    if (
      !pp ||
      used.has(pp.id) ||
      assigned.has(pos) ||
      !(positions as string[]).includes(pos)
    )
      return false;
    assigned.set(pos, pp);
    used.add(pp.id);
    return true;
  };
  const staysIn = new Set<string>();
  if (fixedCount > 0) {
    seat("P", slotId(lastFixed, "P"));
    seat("C", slotId(lastFixed, "C"));
    for (const [pos, pid] of Object.entries(
      stickyOverridesById as Record<string, string>,
    ))
      if (
        pos !== "P" &&
        pos !== "C" &&
        (staysInIds as string[]).includes(pid) &&
        seat(pos, pid)
      )
        staysIn.add(pid);
  }
  for (const pos of fillOrder) {
    const pid = overridePins[pos];
    if (!pid || assigned.has(pos)) continue;
    const pp = byId.get(pid);
    if (
      pp &&
      !used.has(pp.id) &&
      positions.includes(pos) &&
      eligibleForOverride(pos, pp)
    ) {
      assigned.set(pos, pp);
      used.add(pp.id);
    }
  }
  if (fixedCount > 0) {
    const removals = ((currentGame as { midGameRemovals?: unknown })
      ?.midGameRemovals || {}) as Record<string, { fromInning?: number }>;
    const rotating = positions.filter((pos) => pos !== "P" && pos !== "C");
    for (const pos of rotating) {
      let pid = slotId(fixed[0], pos);
      // Follow the spot through anyone who has left the game since.
      for (let hops = 0; pid && !byId.has(pid) && hops < fixedCount; hops++) {
        const leftAt = removals[pid]?.fromInning;
        pid =
          typeof leftAt === "number" && leftAt >= 0 && leftAt < fixedCount
            ? slotId(fixed[leftAt], pos)
            : null;
      }
      seat(pos, pid);
    }
    for (const pos of rotating) seat(pos, slotId(lastFixed, pos));
  }
  const pendingOrder = fillOrder.filter((pos) => !assigned.has(pos));

  for (const pos of pendingOrder) {
    const candidates = profiled
      .filter((p) => !used.has(p.id) && eligibleFor(pos, p))
      .sort((a, b) => scoreFor(pos, b) - scoreFor(pos, a));
    if (candidates.length === 0) {
      // Name the same-day rule when it is what emptied the slot — "check
      // Comfortable Positions" alone sends the coach to the wrong screen.
      const sameDayHint = profiled.some(
        (p) => !used.has(p.id) && sameDayBlocked(pos, p),
      )
        ? pos === "P"
          ? " A player who caught earlier today can't pitch this game."
          : " A player who pitched earlier today can't catch this game."
        : "";
      return {
        error: `No eligible player available for ${pos}. Check Comfortable Positions${
          pos === "P" && kidPitch ? " and pitch-count rest days" : ""
        }.${sameDayHint}`,
      };
    }
    const remainingPos = fillOrder.filter((x) => x !== pos && !assigned.has(x));
    let picked: ProfiledPlayer | null = null;
    for (const cand of candidates) {
      const remainingIds = profiled
        .filter((p) => !used.has(p.id) && p.id !== cand.id)
        .map((p) => p.id);
      const match = maxPositionMatching(remainingPos, remainingIds, (mp, pid) =>
        eligibleFor(mp, byId.get(pid)),
      );
      if (match.size === remainingPos.length) {
        picked = cand;
        break;
      }
    }
    if (!picked) {
      return {
        error: `Couldn't seat a full defense: assigning ${pos} strands another position. Loosen Comfortable Positions and retry.`,
      };
    }
    assigned.set(pos, picked);
    used.add(picked.id);
  }

  // ---------- Fair, rec-style rotation ----------
  // Tournaments still field your best nine to start, but the bench now rotates
  // across the WHOLE game instead of a single 3rd-4th window. "Lean fair": every
  // present player sits at most floor(totalInnings/3) innings (so everyone plays
  // roughly two-thirds — enough that no parent sees their kid riding the bench),
  // while the designated subs (players who didn't earn a starting spot) and then
  // the weakest starters give up their innings first, so the best kids still
  // play the most. Nobody is benched two innings back-to-back when it can be
  // avoided. The pitcher is fixed for the game (manual relief changes re-run
  // this generator) and the catcher follows the catcher policy below.
  const fixedP = assigned.get("P");

  // Positions that rotate each inning — everything but the fixed P and the
  // catcher (handled below).
  const fieldPositions = positions.filter((p) => p !== "P" && p !== "C");
  const benchPerInning = Math.max(0, profiled.length - positions.length);
  const sitCap = Math.max(1, Math.floor(totalInnings / 3));

  // A player's starting field position (if any) — used to keep starters at
  // their home spot and to bench non-starters first.
  const homePosOf = new Map<string, string>();
  for (const pos of fieldPositions) {
    const s = assigned.get(pos);
    if (s) homePosOf.set(s.id, pos);
  }

  const fieldEligible = (pos: string, pid: string): boolean => {
    // A sub who stays in plays the spot he was sent to and no other.
    if (staysIn.has(pid)) return homePosOf.get(pid) === pos;
    const pl = byId.get(pid);
    return !!pl && pos !== "C" && pos !== "P" && !isPositionBlocked(pl, pos);
  };
  const canCoverField = (players: ProfiledPlayer[]): boolean =>
    maxPositionMatching(
      fieldPositions,
      players.map((p) => p.id),
      fieldEligible,
    ).size === fieldPositions.length;

  // An EXPLICIT catcher cap (Settings → Catcher Innings, or the per-game
  // override) applies in tournament games too: the game is cut into stints of
  // `cap` innings and the mask is handed on at each boundary, so no kid
  // catches past the cap while another catcher is available. (It used to be
  // ONE handoff to "the rest of the game" — cap 2 over 7 innings left the
  // relief catching five — and only bench kids were considered, so a starting
  // third baseman who also catches was never used.) "auto"/"none" keep
  // tournament catcher continuity (one catcher all game).
  //
  // Every catcher-eligible player is a candidate, starters included: when a
  // fielder takes the mask, the rotation below fills his home spot like any
  // other open position. The next catcher is the coach's depth-chart order
  // for C first, then bench catchers, then starters (so a bench catcher comes
  // in before a starter is pulled off his spot), best catcher score within
  // each. A candidate is skipped when the rest of the roster couldn't cover
  // the field without him.
  //
  // Not enough catchers for the cap is NOT a build failure — a team with one
  // catcher still needs a lineup. The least-used other catcher goes back in
  // (so the load alternates), or the same kid stays on when he is the only
  // one, and the result carries a warning naming who goes over.
  const catcherPolicy = resolveCatcherPolicy(
    catcherMaxInnings,
    catcherConsecutive,
    defenseSize,
    profiled.length,
  );
  const starterC = assigned.get("C");
  const starterCId = starterC?.id ?? null;
  // Who catches each inning (0-indexed), and the handoff entering each inning.
  const catcherByInning: (string | null)[] = new Array(totalInnings).fill(
    starterCId,
  );
  const catcherHandoffs = new Map<number, TournamentSubstitution>();
  const warnings: string[] = [];

  // The playing-time mode this build actually runs. With nobody on the bench
  // there is nothing to choose. The guarantee can't be longer than the game
  // after its first inning — inning 1 is the starting lineup's in every mode,
  // so a "bench player" never plays more of a short game than the starter he
  // sits behind. And a bench so deep that its guaranteed innings outnumber
  // every rotating field inning left can't be given "starters stay in" at
  // all — that roster gets the balanced rotation, with a note, rather than a
  // lineup that quietly breaks the promise.
  let mode: PlayingTimeMode = benchPerInning > 0 ? requestedMode : "balanced";
  const guaranteed = Math.min(
    GUARANTEED_INNINGS[mode],
    Math.max(0, totalInnings - 1),
  );
  // Mid-game, what each bench player has already played comes off what he is
  // owed, and only the innings still to plan can carry the rest. From scratch
  // this is the bench count times the guarantee against every inning after
  // the first.
  const stillOwed = profiled
    .filter((p) => !used.has(p.id))
    .reduce(
      (sum, p) =>
        sum +
        Math.max(
          0,
          guaranteed - fixed.filter((inn) => onFieldIn(inn, p.id)).length,
        ),
      0,
    );
  if (
    stillOwed >
    (totalInnings - Math.max(1, fixedCount)) *
      (fieldPositions.length - staysIn.size)
  ) {
    warnings.push(
      fixedCount > 0
        ? `Playing time: the bench can't all be given ${guaranteed} inning${
            guaranteed === 1 ? "" : "s"
          } in the innings left, so the rest of this game uses the balanced rotation.`
        : `Playing time: ${benchPerInning} bench players can't each be given ${guaranteed} inning${
            guaranteed === 1 ? "" : "s"
          } in a ${totalInnings}-inning game, so this lineup uses the balanced rotation.`,
    );
    mode = "balanced";
  }
  if (
    starterC &&
    catcherPolicy.enforceCap &&
    catcherPolicy.cap < totalInnings
  ) {
    const cap = catcherPolicy.cap;
    // Innings already caught in this game count against the cap.
    const caught = new Map<string, number>();
    for (const inn of fixed) {
      const cid = slotId(inn, "C");
      if (cid) caught.set(cid, (caught.get(cid) || 0) + 1);
    }
    const catcherScore = (p: ProfiledPlayer) =>
      calcCatcherScore(p.profile.grades, p.stats);
    const chartRank = (p: ProfiledPlayer) => {
      const r = depthRank("C", p.id);
      return r >= 0 ? r : Number.POSITIVE_INFINITY;
    };
    const canCatch = profiled.filter(
      (p) =>
        p.id !== fixedP?.id &&
        isCatcherEligible(p) &&
        !sameDayBlocked("C", p) &&
        // Taking him off the field must still leave a full defense.
        canCoverField(
          profiled.filter((q) => q.id !== fixedP?.id && q.id !== p.id),
        ),
    );
    // "starters" turns the bench-first order around, ahead of everything
    // else: the mask goes to another STARTER whenever one can catch within
    // the cap, and a bench catcher comes in only when none can.
    const startersOnly = mode === "starters";
    const byPreference = (a: ProfiledPlayer, b: ProfiledPlayer) =>
      // Catching would take a sub who stays in off the spot he was sent to.
      (staysIn.has(a.id) ? 1 : 0) - (staysIn.has(b.id) ? 1 : 0) ||
      (startersOnly
        ? (used.has(a.id) ? 0 : 1) - (used.has(b.id) ? 0 : 1)
        : 0) ||
      chartRank(a) - chartRank(b) ||
      (homePosOf.has(a.id) ? 1 : 0) - (homePosOf.has(b.id) ? 1 : 0) ||
      catcherScore(b) - catcherScore(a) ||
      (a.id < b.id ? -1 : 1);
    let current = starterC;
    // The game is cut into stints. The catcher in place starts with whatever
    // he has left under the cap — all of it from scratch, the rest of his
    // block mid-game — and every stint after that begins with a handoff.
    let firstStint = true;
    for (let start = fixedCount, len = 0; start < totalInnings; start += len) {
      len = Math.min(cap, totalInnings - start);
      const left = cap - (caught.get(current.id) || 0);
      if (firstStint && left > 0) {
        len = Math.min(left, totalInnings - start);
      } else {
        const others = canCatch.filter((p) => p.id !== current.id);
        const next =
          // Someone with the whole stint left under the cap…
          others
            .filter((p) => (caught.get(p.id) || 0) + len <= cap)
            .sort(byPreference)[0] ||
          // …else the cap can't be met: whoever has caught least goes back in.
          [...others].sort(
            (a, b) =>
              (caught.get(a.id) || 0) - (caught.get(b.id) || 0) ||
              byPreference(a, b),
          )[0];
        if (next) {
          catcherHandoffs.set(start + 1, {
            inning: start + 1,
            returnInning: null,
            position: "C",
            in: slim(next),
            out: slim(current),
          });
          current = next;
        }
      }
      firstStint = false;
      for (let i = start; i < start + len; i++) catcherByInning[i] = current.id;
      caught.set(current.id, (caught.get(current.id) || 0) + len);
    }
    const over = profiled.filter((p) => (caught.get(p.id) || 0) > cap);
    if (over.length > 0) {
      const available = new Set([starterC.id, ...canCatch.map((p) => p.id)]);
      warnings.push(
        `Catcher limit of ${cap} inning${cap === 1 ? "" : "s"} can't be met — only ${
          available.size
        } player${available.size === 1 ? "" : "s"} can catch this game. ${over
          .map((p) => `${p.name} catches ${caught.get(p.id)}`)
          .join(", ")}.`,
      );
    }
  }

  // Sits so far and the last bench carry over from the fixed innings (both
  // empty from scratch), so the balanced rotation picks up where the game is.
  const sits = new Map<string, number>(
    profiled.map((p) => [
      p.id,
      fixed.filter((inn) => onBenchIn(inn, p.id)).length,
    ]),
  );
  const innings: Inning[] = [];
  const substitutions: TournamentSubstitution[] = [];
  const subEntered = new Set<string>(); // non-starter ids already recorded as subs
  let prevBench = new Set<string>(
    profiled.filter((p) => onBenchIn(lastFixed, p.id)).map((p) => p.id),
  );

  // Starter-first modes plan the whole game up front; the balanced loop below
  // is skipped for them (and is untouched for "balanced").
  const starterFirst =
    mode === "balanced"
      ? null
      : planStarterFirstRotation({
          profiled,
          totalInnings,
          fieldPositions,
          assigned,
          fixedPId: fixedP?.id ?? null,
          catcherByInning,
          guaranteed,
          fieldEligible,
          slim,
          fixed,
          staysIn,
        });
  if (starterFirst) {
    innings.push(...starterFirst.innings);
    // Read back off the grid, so the plan lists exactly the swaps it shows —
    // every entry, who it is for, and the inning that starter is back.
    substitutions.push(...describeSubstitutions(starterFirst.innings));
    for (const { player, got } of starterFirst.short)
      warnings.push(
        `Playing time: ${player.name} is in the field for ${got} of ${guaranteed} inning${
          guaranteed === 1 ? "" : "s"
        } — no spot ${player.name} is cleared to play opens up for more.`,
      );
  }

  if (!starterFirst) innings.push(...fixed);
  for (let i = fixedCount; !starterFirst && i < totalInnings; i++) {
    const catcherId = catcherByInning[i];
    // Rotation pool: everyone except the fixed pitcher and this inning's catcher.
    const pool = profiled.filter(
      (p) => p.id !== fixedP?.id && p.id !== catcherId,
    );

    // Bench priority (sit soonest first): non-starters before starters, then
    // weakest score first, deterministic id tiebreak.
    // A sub who stays in is not in the running to sit.
    const benchOrder = pool
      .filter((p) => !staysIn.has(p.id))
      .sort((a, b) => {
        const aS = homePosOf.has(a.id) ? 1 : 0;
        const bS = homePosOf.has(b.id) ? 1 : 0;
        if (aS !== bS) return aS - bS;
        const sa = a.profile.overallScore || 0;
        const sb = b.profile.overallScore || 0;
        if (sa !== sb) return sa - sb;
        return a.id < b.id ? -1 : 1;
      });

    const pickBench = (relaxBackToBack: boolean): Set<string> => {
      const bench = new Set<string>();
      const consider = (capped: boolean) => {
        for (const p of benchOrder) {
          if (bench.size >= benchPerInning) break;
          if (bench.has(p.id)) continue;
          if (!capped && (sits.get(p.id) || 0) >= sitCap) continue;
          if (!relaxBackToBack && prevBench.has(p.id)) continue;
          bench.add(p.id);
        }
      };
      consider(false);
      // If the cap left us short (huge bench), allow over-cap to fill the inning.
      if (bench.size < benchPerInning) consider(true);
      return bench;
    };
    let bench = pickBench(false);
    if (bench.size < benchPerInning) bench = pickBench(true);

    // Feasibility: the players left on the field must cover every field
    // position. If benching someone strands a hole, swap them back in for a
    // stronger on-field player until a full defense is possible.
    const onFieldOf = (b: Set<string>) => pool.filter((p) => !b.has(p.id));
    let guard = 0;
    while (!canCoverField(onFieldOf(bench)) && guard++ < pool.length + 2) {
      const strongestFirst = onFieldOf(bench)
        .filter((p) => !staysIn.has(p.id))
        .sort(
          (a, b) =>
            (b.profile.overallScore || 0) - (a.profile.overallScore || 0),
        );
      let fixed = false;
      for (const bid of [...bench]) {
        for (const victim of strongestFirst) {
          if (victim.id === bid) continue;
          const trial = new Set(bench);
          trial.delete(bid);
          trial.add(victim.id);
          if (canCoverField(onFieldOf(trial))) {
            bench = trial;
            fixed = true;
            break;
          }
        }
        if (fixed) break;
      }
      if (!fixed) break;
    }
    // One-for-one swaps can't mend an inning that needs TWO players traded at
    // once — three kids who can only play center field means two of them sit,
    // whatever the rotation would like. Left alone, that inning went out with
    // positions empty and the stranded players on neither the field nor the
    // bench. So re-pick the bench outright: walk the same sit-soonest order
    // and sit a player only if everyone left can still cover the field —
    // first within the sit cap and no-back-to-back, then without them. Only
    // innings the swaps couldn't fix get here; every other one is untouched.
    if (!canCoverField(onFieldOf(bench))) {
      const repick = new Set<string>();
      const sitWhere = (allowed: (p: ProfiledPlayer) => boolean) => {
        for (const p of benchOrder) {
          if (repick.size >= benchPerInning) break;
          if (repick.has(p.id) || !allowed(p)) continue;
          repick.add(p.id);
          if (!canCoverField(onFieldOf(repick))) repick.delete(p.id);
        }
      };
      sitWhere((p) => (sits.get(p.id) || 0) < sitCap && !prevBench.has(p.id));
      sitWhere((p) => !prevBench.has(p.id));
      sitWhere(() => true);
      if (repick.size === benchPerInning) bench = repick;
    }

    for (const id of bench) sits.set(id, (sits.get(id) || 0) + 1);

    // Seat the inning: P, C, starters at home, then fill the rest by matching.
    const inn: Inning = {};
    if (fixedP) inn.P = slim(fixedP);
    if (catcherId) {
      const c = byId.get(catcherId);
      if (c) inn.C = slim(c);
    }
    const onField = onFieldOf(bench);
    const onFieldIds = new Set(onField.map((p) => p.id));
    const placed = new Set<string>();
    const freePositions: string[] = [];
    for (const pos of fieldPositions) {
      const s = assigned.get(pos);
      if (s && onFieldIds.has(s.id) && !placed.has(s.id)) {
        inn[pos] = slim(s);
        placed.add(s.id);
      } else {
        freePositions.push(pos);
      }
    }
    if (freePositions.length > 0) {
      // Utilize primary positions for the fill-ins: a bench kid returning to
      // the field gets their primaryPosition first when it's open and they're
      // eligible (so they aren't parked in right field). Resolve two kids who
      // share a primary by defensive score. Then fill whatever's left.
      const openPositions = new Set(freePositions);
      const freePlayers = onField.filter((p) => !placed.has(p.id));
      for (const pos of freePositions) {
        if (inn[pos]) continue;
        const want = freePlayers
          .filter(
            (p) =>
              !placed.has(p.id) &&
              p.primaryPosition === pos &&
              fieldEligible(pos, p.id),
          )
          .sort(
            (a, b) => b.profile.defensiveScore - a.profile.defensiveScore,
          )[0];
        if (want) {
          inn[pos] = slim(want);
          placed.add(want.id);
          openPositions.delete(pos);
        }
      }
      const remainingPositions = [...openPositions];
      const freeIds = onField.filter((p) => !placed.has(p.id)).map((p) => p.id);
      let match = maxPositionMatching(
        remainingPositions,
        freeIds,
        fieldEligible,
      );
      // Safety net: if the home/primary placements boxed us in, rematch the
      // whole field from scratch (feasibility was guaranteed above).
      if (match.size < remainingPositions.length) {
        for (const pos of fieldPositions) delete inn[pos];
        match = maxPositionMatching(
          fieldPositions,
          [...onFieldIds],
          fieldEligible,
        );
      }
      for (const [pos, pid] of match) {
        const pl = byId.get(pid);
        if (pl) inn[pos] = slim(pl);
      }
    }

    inn.BENCH = profiled.filter((p) => bench.has(p.id)).map(slim);
    innings.push(inn);

    // Record substitution metadata — the first inning a non-starter takes over
    // a starter's home spot. (Display/record only; the grid above is authoritative.)
    for (const pos of fieldPositions) {
      const occupantId = (inn[pos] as SlimPlayer | undefined)?.id;
      const starter = assigned.get(pos);
      if (
        occupantId &&
        starter &&
        occupantId !== starter.id &&
        !subEntered.has(occupantId)
      ) {
        const subP = byId.get(occupantId);
        if (subP) {
          substitutions.push({
            inning: i + 1,
            returnInning: null,
            position: pos,
            in: slim(subP),
            out: slim(starter),
          });
          subEntered.add(occupantId);
        }
      }
    }
    const handoff = catcherHandoffs.get(i + 1);
    if (handoff) substitutions.push(handoff);

    prevBench = bench;
  }

  // A continued balanced game lists its swaps the truthful way too, read off
  // the grid (fixed innings included) rather than from the first-entry records
  // a build from scratch keeps.
  if (!starterFirst && fixedCount > 0) {
    substitutions.length = 0;
    substitutions.push(...describeSubstitutions(innings));
  }

  const battingLineup = generateBattingOrder(profiled, battingSize, {
    seed,
    leagueRuleSet,
    teamAge,
  });

  const starterPitcherId = assigned.get("P")?.id;
  const reliefOptions = (
    kidPitch
      ? buildPitchingPlan(activePlayers, gameDate, teamAge, ruleSet, pitchOpts)
      : []
  )
    .filter((r) => r.id !== starterPitcherId)
    .map((r) => ({
      id: r.id,
      name: r.name,
      number: r.number,
      status: r.status,
      recentPitches: r.recentPitches,
      daysUntilReady: r.daysUntilReady,
    }));

  const tournament: TournamentPlan = {
    starters: Object.fromEntries(
      [...assigned.entries()].map(([pos, p]) => [pos, slim(p)]),
    ),
    substitutions,
    reliefOptions,
  };

  return {
    lineup: innings,
    battingLineup,
    tournament,
    // Soft notes for the coach (e.g. a catcher limit the roster can't meet).
    // Present only when there is something to say.
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}
