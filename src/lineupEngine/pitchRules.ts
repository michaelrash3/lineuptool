// lineupEngine/pitchRules.ts
// Pitch-count rule sets (daily max + required rest by age / league), same-day
// eligibility, pitching plans, and arm-care workload analysis. Pure.
import type { Game, Player } from "../types";
import { dateToIsoLocal } from "../utils/dates";

// ---------- Pitch count eligibility ----------

// Little League / Pitch Smart daily max by age — the default rule set. Also the
// `limits` of the littleLeague preset below.
//
// "15U to 18U" is ONE team-age option covering two published tiers: 95 for
// 15-16 (Pitch Smart; Little League caps 13-16 at 95) and 105 for 17-18 only.
// The bucket can't tell a 15-year-old from an 18-year-old, so it takes the
// lower number — a 17U/18U team that wants 105 sets a custom limit, rather
// than every 15U team being silently allowed 10 pitches over.
export const PITCH_LIMITS: Record<string, number> = {
  "6U": 50,
  "7U": 50,
  "8U": 50,
  "9U": 75,
  "10U": 75,
  "11U to 12U": 85,
  "13U to 14U": 95,
  "15U to 18U": 95,
};

// A league's pitch-count rules: daily max by age + the rest-days tiers (most
// pitches first). Coaches pick a preset or "custom" per team so eligibility,
// the in-game limit, the lineup card, and the availability planner all match
// their league instead of one hardcoded spec.
export interface PitchRuleSet {
  id: string;
  label: string;
  limits: Record<string, number>;
  fallbackLimit: number;
  restTiers: Array<{ min: number; days: number }>;
}

export const LITTLE_LEAGUE_REST: Array<{ min: number; days: number }> = [
  { min: 66, days: 4 },
  { min: 51, days: 3 },
  { min: 36, days: 2 },
  { min: 21, days: 1 },
];

export const PITCH_RULE_SETS: Record<string, PitchRuleSet> = {
  littleLeague: {
    id: "littleLeague",
    label: "Little League / Pitch Smart",
    limits: PITCH_LIMITS,
    fallbackLimit: 105,
    restTiers: LITTLE_LEAGUE_REST,
  },
};

export const DEFAULT_PITCH_RULE_SET = PITCH_RULE_SETS.littleLeague;

// Resolve a team's effective rule set. "custom" uses team.customPitchLimit (one
// daily max for the team's age group) plus optional team.customRestTiers;
// any named preset is looked up; anything unknown/absent falls back to Little
// League — so existing teams keep today's behavior.
export function resolvePitchRuleSet(
  team:
    | {
        pitchRuleSet?: string;
        customPitchLimit?: number | string;
        customRestTiers?: { min: number; days: number }[];
      }
    | null
    | undefined,
): PitchRuleSet {
  const id = team?.pitchRuleSet;
  if (id === "custom") {
    const lim = Number(team?.customPitchLimit);
    const tiers =
      Array.isArray(team?.customRestTiers) && team.customRestTiers.length
        ? [...team.customRestTiers].sort((a, b) => b.min - a.min)
        : LITTLE_LEAGUE_REST;
    return {
      id: "custom",
      label: "Custom",
      limits: {},
      fallbackLimit: Number.isFinite(lim) && lim > 0 ? lim : 105,
      restTiers: tiers,
    };
  }
  return (id ? PITCH_RULE_SETS[id] : undefined) || DEFAULT_PITCH_RULE_SET;
}

// The age span a limits key covers: "9U" -> [9, 9], "11U to 12U" -> [11, 12].
const ageSpanOf = (key: string): [number, number] | null => {
  const nums = (key.match(/\d+/g) || []).map((n) => parseInt(n, 10));
  if (!nums.length) return null;
  return [Math.min(...nums), Math.max(...nums)];
};

export function maxPitchesForAge(
  age: string,
  ruleSet: PitchRuleSet = DEFAULT_PITCH_RULE_SET,
): number {
  const exact = ruleSet.limits[age];
  if (exact !== undefined) return exact;
  // Not one of the keyed option strings ("12U", "14U", an imported label):
  // resolve by the NUMERIC age against the table's own spans instead of
  // dropping straight to the fallback, which is the oldest tier's number and
  // would hand a 12U arm 105. The leading number is used — for a range label
  // that is the youngest age, i.e. the stricter limit. An age below every
  // span takes the youngest tier; no number, an age past every span, or a
  // rule set with no table (custom: one team-wide limit) keeps the fallback.
  const lead = String(age || "").match(/\d+/);
  if (!lead) return ruleSet.fallbackLimit;
  const n = parseInt(lead[0], 10);
  let youngest: { lo: number; limit: number } | null = null;
  for (const [key, limit] of Object.entries(ruleSet.limits)) {
    const span = ageSpanOf(key);
    if (!span) continue;
    if (n >= span[0] && n <= span[1]) return limit;
    if (!youngest || span[0] < youngest.lo) youngest = { lo: span[0], limit };
  }
  if (youngest && n < youngest.lo) return youngest.limit;
  return ruleSet.fallbackLimit;
}
export function requiredRestDays(
  p: number,
  ruleSet: PitchRuleSet = DEFAULT_PITCH_RULE_SET,
): number {
  for (const t of ruleSet.restTiers) if (p >= t.min) return t.days;
  return 0;
}

// The stored workload every function here reads: the rolling outing log plus
// the legacy single-day mirror fields kept for data saved before the log
// existed. Structurally compatible with Player.pitching.
export interface PitchingRecord {
  log?: Array<{ date?: string; pitches?: number; gameId?: string }>;
  recentPitches?: number;
  // null is the stored "hasn't pitched" state (see Player.pitching).
  lastPitchDate?: string | null;
}

// Pitches on a pitcher's most-recent throwing DAY, summed across outings so a
// doubleheader (two games same date) counts as one day's workload for rest —
// not just the last outing. Prefers the rolling log; falls back to the single
// recentPitches/lastPitchDate fields for data saved before the log existed.
export function mostRecentDayPitches(
  pitching: PitchingRecord | null | undefined,
): { pitches: number; date: string | null } {
  const log = pitching?.log;
  if (Array.isArray(log) && log.length) {
    let maxDate: string | null = null;
    for (const o of log)
      if (o?.date && (!maxDate || o.date > maxDate)) maxDate = o.date;
    if (maxDate) {
      const pitches = log.reduce(
        (s, o) => (o?.date === maxDate ? s + (Number(o.pitches) || 0) : s),
        0,
      );
      return { pitches, date: maxDate };
    }
  }
  return {
    pitches: Number(pitching?.recentPitches) || 0,
    date: pitching?.lastPitchDate || null,
  };
}

// Per-DAY pitch totals: every logged outing summed onto its own date, so two
// games on one date read as ONE day's workload. `excludeGameId` drops a single
// game's own outing — what a surface asks when it wants the load a pitcher
// carries INTO that game (the lineup card, an in-game relief decision) rather
// than after it. The legacy recentPitches/lastPitchDate pair is used only when
// the log holds no dated entry at all, matching mostRecentDayPitches.
function pitchDayTotals(
  pitching: PitchingRecord | null | undefined,
  excludeGameId?: string,
): Map<string, number> {
  const totals = new Map<string, number>();
  const log = pitching?.log;
  if (Array.isArray(log) && log.some((o) => o?.date)) {
    for (const o of log) {
      if (!o?.date) continue;
      if (excludeGameId && o.gameId === excludeGameId) continue;
      totals.set(o.date, (totals.get(o.date) || 0) + (Number(o.pitches) || 0));
    }
    return totals;
  }
  const legacyDate = pitching?.lastPitchDate;
  const legacy = Number(pitching?.recentPitches) || 0;
  if (legacyDate && legacy > 0) totals.set(legacyDate, legacy);
  return totals;
}

// Pitches already on the books for one calendar date — every outing that date
// summed. Both halves of a doubleheader land here.
export function pitchesOnDate(
  pitching: PitchingRecord | null | undefined,
  date: string | null | undefined,
  excludeGameId?: string,
): number {
  if (!date) return 0;
  return pitchDayTotals(pitching, excludeGameId).get(date) || 0;
}

const DAY_MS = 86_400_000;
const dayNumber = (iso: string): number =>
  Math.floor(Date.parse(`${iso}T00:00:00Z`) / DAY_MS);
// The calendar date `days` after an ISO date, or null when that date can't be
// parsed (an undated / "TBD" game) — callers skip the probe rather than throw.
const addDaysIso = (iso: string, days: number): string | null => {
  const n = dayNumber(iso);
  if (!Number.isFinite(n)) return null;
  return new Date((n + days) * DAY_MS).toISOString().slice(0, 10);
};

export interface PitchBudget {
  // The rule set's daily max for this age group.
  dailyMax: number;
  // Pitches already on the books for the target DATE — game 1 of a
  // doubleheader, whether logged from a box score or folded in from a plan.
  thrownToday: number;
  // What is left of the day's max. Both games of a doubleheader draw from
  // this one bucket.
  remaining: number;
  // The BINDING earlier throwing day (strictly before the target date), that
  // day's summed total, and the rest it demands. While any earlier day's rest
  // is still unserved this is the one that keeps the arm out LONGEST — not
  // necessarily the latest outing (70 on Friday still binds Sunday after a
  // 5-pitch Saturday). Once every debt is served it is simply the most recent
  // throwing day.
  priorDate: string | null;
  priorPitches: number;
  restRequired: number;
  // True only when EVERY earlier throwing day's rest has been served.
  restSatisfied: boolean;
  // Cleared to take the mound on the target date: budget left AND the rest
  // owed to earlier days served.
  eligible: boolean;
}

// The day-budget view of one pitcher on one date — the single place the
// "two games in one day" rule lives.
//
// A calendar day is ONE cumulative bucket: pitches thrown in game 1 count
// against game 2's ceiling, and a kid with budget left may absolutely throw in
// both. Rest is owed only to EARLIER days and is sized by that day's summed
// total (a 30 + 30 doubleheader rests like 60, not like 30), so an outing
// earlier today never by itself blocks the nightcap — only a spent budget or
// an unpaid debt from a previous day does.
//
// EVERY earlier day is checked, not just the latest one: rest is a debt each
// outing creates, and a later light outing does not cancel it. (Measuring
// only the most recent day let a 5-pitch appearance the day after a 70-pitch
// start "launder" the four days the start required.) Pure.
export function pitchBudgetFor(
  pitching: PitchingRecord | null | undefined,
  targetDateStr: string,
  ageGroup: string,
  ruleSet: PitchRuleSet = DEFAULT_PITCH_RULE_SET,
  opts?: { excludeGameId?: string },
): PitchBudget {
  const dailyMax = maxPitchesForAge(ageGroup, ruleSet);
  const totals = pitchDayTotals(pitching, opts?.excludeGameId);
  const thrownToday = (targetDateStr && totals.get(targetDateStr)) || 0;
  const remaining = Math.max(0, dailyMax - thrownToday);

  // A missing or unparseable target date can't be measured against, so every
  // outing that demands rest stays an unpaid debt rather than waving a pitcher
  // through (an undated game keeps the conservative answer).
  const targetDay = targetDateStr ? dayNumber(targetDateStr) : Number.NaN;
  let latest: string | null = null;
  // The unserved day that clears LAST (its date + its rest), if any.
  let binding: { date: string; clearsAfter: number } | null = null;
  for (const [d, p] of totals) {
    if (p <= 0) continue;
    if (targetDateStr && d >= targetDateStr) continue;
    if (!latest || d > latest) latest = d;
    const rest = requiredRestDays(p, ruleSet);
    if (rest === 0) continue;
    const gapDays = targetDay - dayNumber(d);
    if (Number.isFinite(gapDays) && gapDays > rest) continue;
    // Last calendar day this outing still keeps the arm out. A day whose own
    // date can't be parsed sorts last, so it is the one reported.
    const clearsAfter = dayNumber(d) + rest;
    const key = Number.isFinite(clearsAfter)
      ? clearsAfter
      : Number.POSITIVE_INFINITY;
    if (
      !binding ||
      key > binding.clearsAfter ||
      (key === binding.clearsAfter && d > binding.date)
    )
      binding = { date: d, clearsAfter: key };
  }
  const restSatisfied = binding === null;
  const priorDate = binding ? binding.date : latest;
  const priorPitches = priorDate ? totals.get(priorDate) || 0 : 0;
  const restRequired = priorPitches
    ? requiredRestDays(priorPitches, ruleSet)
    : 0;

  return {
    dailyMax,
    thrownToday,
    remaining,
    priorDate,
    priorPitches,
    restRequired,
    restSatisfied,
    eligible: remaining > 0 && restSatisfied,
  };
}

// Cleared to take the mound on `targetDateStr`. Thin wrapper over the day
// budget — see pitchBudgetFor for the doubleheader semantics. `excludeGameId`
// drops that game's own logged outing: a lineup being (re)built FOR a game
// asks what the arm carries INTO it, so a box score already imported for the
// same game must not count against its own starter.
export function checkPitchEligibility(
  player: Player,
  targetDateStr: string,
  ageGroup: string,
  ruleSet: PitchRuleSet = DEFAULT_PITCH_RULE_SET,
  opts?: { excludeGameId?: string },
): boolean {
  return pitchBudgetFor(
    player?.pitching,
    targetDateStr,
    ageGroup,
    ruleSet,
    opts,
  ).eligible;
}

// How "used" an arm is going into a game, for choosing between arms that are
// all allowed to pitch. Date-aware on purpose: the raw recentPitches field is
// just the size of the last outing, whenever that was — sorting on it called
// an arm that threw 30 yesterday "fresher" than one that threw 40 nine days
// ago.
export interface ArmFreshness {
  // Cleared by the pitch-count rules (budget left, every rest debt served).
  eligible: boolean;
  // What is left of today's max (smaller after game 1 of a doubleheader).
  remaining: number;
  // Pitches thrown in the 7 days before the game date. An outing older than
  // that no longer marks an arm as recently used.
  last7: number;
  // Size of the latest outing day on the books, whenever it was — the legacy
  // "recent pitches" number, kept only as a late tiebreak so staffs idle for
  // weeks still spread starts the way they always have.
  lastDayPitches: number;
}

export function armFreshnessFor(
  pitching: PitchingRecord | null | undefined,
  targetDateStr: string,
  ageGroup: string,
  ruleSet: PitchRuleSet = DEFAULT_PITCH_RULE_SET,
  opts?: { excludeGameId?: string },
): ArmFreshness {
  const budget = pitchBudgetFor(
    pitching,
    targetDateStr,
    ageGroup,
    ruleSet,
    opts,
  );
  const targetDay = targetDateStr ? dayNumber(targetDateStr) : Number.NaN;
  let last7 = 0;
  let lastDate: string | null = null;
  let lastDayPitches = 0;
  for (const [d, p] of pitchDayTotals(pitching, opts?.excludeGameId)) {
    if (p <= 0) continue;
    if (!lastDate || d > lastDate) {
      lastDate = d;
      lastDayPitches = p;
    }
    const gap = targetDay - dayNumber(d);
    // Today's own pitches are already in `remaining`. An unmeasurable gap
    // (undated game) counts the outing — the conservative reading.
    if (!Number.isFinite(gap) || (gap > 0 && gap <= 7)) last7 += p;
  }
  return {
    eligible: budget.eligible,
    remaining: budget.remaining,
    last7,
    lastDayPitches,
  };
}

// Sort comparator, freshest arm first: cleared arms ahead of resting/maxed
// ones, then the fullest budget today, then the lightest trailing week, then
// the lighter last outing. 0 leaves the caller's own tiebreak (pitcher score,
// id) to decide.
export function compareArmFreshness(a: ArmFreshness, b: ArmFreshness): number {
  if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
  if (a.remaining !== b.remaining) return b.remaining - a.remaining;
  if (a.last7 !== b.last7) return a.last7 - b.last7;
  return a.lastDayPitches - b.lastDayPitches;
}

export interface PitcherAvailability {
  id: string;
  name: string;
  // Mirrors Player.number, which jersey numbers may be stored as either string
  // or number; passed through verbatim from the roster.
  number?: string | number;
  // ready: can pitch on the game date (possibly on a part-spent budget — the
  // second game of a doubleheader). resting: owes rest to an earlier day
  // (eligible again in daysUntilReady). maxed: the game date's pitch budget is
  // gone, so nothing is left for another appearance THAT day.
  status: "ready" | "resting" | "maxed";
  recentPitches: number;
  lastPitchDate: string | null;
  // The rule set's daily max for the age group.
  maxPitches: number;
  // Pitches already on the books for the game DATE — game 1 of a doubleheader,
  // logged or (in the cross-game folds) planned.
  pitchedToday: number;
  // What is left of the daily max for this date: what this arm can actually
  // throw in this game. Equals maxPitches for an arm with nothing yet today.
  remainingToday: number;
  daysUntilReady: number | null;
}

// Pitching plan/availability for a single upcoming game date. Considers players
// cleared to pitch (comfortablePositions includes "P") and classifies each
// against the age rest rules. Ready arms come first (most budget left, then
// freshest) so a coach can line up a rotation; resting arms follow with
// days-until-ready, then arms whose day is spent.
//
// A doubleheader shares one budget: an arm that threw 30 in game 1 comes back
// for game 2 as ready with remainingToday cut by 30, and only drops to "maxed"
// once the day's max is gone. Pure; mirrors checkPitchEligibility's UTC day
// math.
export function buildPitchingPlan(
  players: Player[] | null | undefined,
  gameDateStr: string,
  ageGroup: string,
  ruleSet: PitchRuleSet = DEFAULT_PITCH_RULE_SET,
  // excludeGameId: see checkPitchEligibility — the plan FOR a game ignores
  // that game's own already-logged outing.
  opts?: { excludeGameId?: string },
): PitcherAvailability[] {
  const maxP = maxPitchesForAge(ageGroup, ruleSet);
  const pool = (players || []).filter(
    (p) =>
      Array.isArray(p.comfortablePositions) &&
      p.comfortablePositions.includes("P"),
  );
  const out: PitcherAvailability[] = pool.map((p) => {
    const budget = pitchBudgetFor(
      p.pitching,
      gameDateStr,
      ageGroup,
      ruleSet,
      opts,
    );
    // Most recent throwing day (doubleheaders summed) — what the roster and
    // arm-care surfaces display as "recent pitches".
    const { pitches: recent, date: last } = mostRecentDayPitches(p.pitching);
    const status: PitcherAvailability["status"] = budget.eligible
      ? "ready"
      : budget.remaining <= 0
        ? "maxed"
        : "resting";
    let daysUntilReady: number | null = null;
    if (status !== "ready") {
      for (let d = 1; d <= 14; d++) {
        // An undated / unparseable game date has no "N days later" to probe
        // (building the probe used to throw "Invalid time value" and take the
        // whole lineup build with it) — the arm just reports no ready date.
        const probeStr = addDaysIso(gameDateStr, d);
        if (!probeStr) break;
        if (checkPitchEligibility(p, probeStr, ageGroup, ruleSet, opts)) {
          daysUntilReady = d;
          break;
        }
      }
    }
    return {
      id: p.id,
      name: p.name,
      number: p.number,
      status,
      recentPitches: recent,
      lastPitchDate: last,
      maxPitches: maxP,
      pitchedToday: budget.thrownToday,
      remainingToday: budget.remaining,
      daysUntilReady,
    };
  });
  const rank = { ready: 0, resting: 1, maxed: 2 };
  return out.sort((a, b) => {
    if (rank[a.status] !== rank[b.status])
      return rank[a.status] - rank[b.status];
    if (a.status === "ready") {
      // Fullest budget first, so a doubleheader-spent arm sorts below the
      // untouched ones even though both can pitch.
      if (a.remainingToday !== b.remainingToday)
        return b.remainingToday - a.remainingToday;
      if (a.recentPitches !== b.recentPitches)
        return a.recentPitches - b.recentPitches;
      return (a.lastPitchDate || "").localeCompare(b.lastPitchDate || "");
    }
    if (a.status === "resting")
      return (a.daysUntilReady || 0) - (b.daysUntilReady || 0);
    return 0;
  });
}

// ---------- Arm-care workload analysis ----------

export interface WorkloadAlert {
  kind: "consecutive" | "shortRest";
  message: string;
}
export interface PitchingWorkloadAnalysis {
  totalPitches: number; // season
  outings: number;
  maxDay: number; // heaviest single day
  lastDate: string | null;
  last7: number; // pitches in the 7 days ending asOf
  last7Outings: number;
  consecutiveDays: number; // current run of back-to-back calendar days
  alerts: WorkloadAlert[];
}

// How long after an arm's last outing its overuse flags stay up — the same
// trailing week `last7` reports. Past that the outing is history, not a
// "right now" warning.
const ALERT_WINDOW_DAYS = 7;

// Summarize a pitcher's logged workload and flag overuse, all rule-set aware.
// Doubleheaders are summed per day. Alerts focus on "right now": a 3+ day run,
// and coming back before the rest the most recent outing required — both only
// while that last outing is within ALERT_WINDOW_DAYS of `asOfDate`, so a
// three-day run from March isn't still flagged in June. Pure.
export function analyzePitchingWorkload(
  pitching:
    | { log?: Array<{ date?: string; pitches?: number }> }
    | null
    | undefined,
  ruleSet: PitchRuleSet = DEFAULT_PITCH_RULE_SET,
  asOfDate?: string,
): PitchingWorkloadAnalysis {
  const empty: PitchingWorkloadAnalysis = {
    totalPitches: 0,
    outings: 0,
    maxDay: 0,
    lastDate: null,
    last7: 0,
    last7Outings: 0,
    consecutiveDays: 0,
    alerts: [],
  };
  const rawLog = pitching?.log;
  const log = Array.isArray(rawLog) ? rawLog : [];
  const dayMap = new Map<string, number>();
  let outings = 0;
  for (const o of log) {
    if (!o?.date) continue;
    outings++;
    dayMap.set(o.date, (dayMap.get(o.date) || 0) + (Number(o.pitches) || 0));
  }
  if (dayMap.size === 0) return empty;
  const days = [...dayMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const toDays = (d: string) =>
    Math.floor(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
  // Default "today" is the LOCAL calendar date: the UTC date is already
  // tomorrow for a US evening, which slid the 7-day window a day early.
  const asOfN = toDays(asOfDate || dateToIsoLocal(new Date()));

  const totalPitches = days.reduce((s, [, p]) => s + p, 0);
  const maxDay = Math.max(...days.map(([, p]) => p));
  const lastDate = days[days.length - 1][0];
  let last7 = 0;
  for (const [d, p] of days) {
    const diff = asOfN - toDays(d);
    if (diff >= 0 && diff < 7) last7 += p;
  }
  let last7Outings = 0;
  for (const o of log) {
    if (!o?.date) continue;
    const diff = asOfN - toDays(o.date);
    if (diff >= 0 && diff < 7) last7Outings++;
  }
  // The run is "current" only while its last day is recent. A stale run
  // reports 0 — the field is the CURRENT streak, and the months-old one used
  // to keep its alert up forever.
  const sinceLast = asOfN - toDays(lastDate);
  const isCurrent = !(sinceLast >= ALERT_WINDOW_DAYS);
  let consecutiveDays = isCurrent ? 1 : 0;
  if (isCurrent) {
    for (let i = days.length - 1; i > 0; i--) {
      if (toDays(days[i][0]) - toDays(days[i - 1][0]) === 1) consecutiveDays++;
      else break;
    }
  }

  const alerts: WorkloadAlert[] = [];
  if (consecutiveDays >= 3)
    alerts.push({
      kind: "consecutive",
      message: `Pitched ${consecutiveDays} days in a row`,
    });
  if (isCurrent && days.length >= 2) {
    const [prevDate, prevP] = days[days.length - 2];
    const gap = toDays(lastDate) - toDays(prevDate);
    const needed = requiredRestDays(prevP, ruleSet);
    if (needed > 0 && gap <= needed)
      alerts.push({
        kind: "shortRest",
        message: `Back on ${gap - 1}d rest after ${prevP} pitches (needs ${needed}d)`,
      });
  }

  return {
    totalPitches,
    outings,
    maxDay,
    lastDate,
    last7,
    last7Outings,
    consecutiveDays,
    alerts,
  };
}
