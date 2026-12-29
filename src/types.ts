// Lightweight shared types. Kept loose because the legacy App.jsx code
// constructs these shapes ad-hoc; tightening them would cascade through
// thousands of lines. Use `Partial<...>` or extend as needed.

// Category taxonomies live with the catalog they mirror (type-only import — no
// runtime cycle: the constants module imports only types from here).
import type {
  FinanceCategoryId,
  RevenueCategoryId,
} from "./constants/financeCategories";
import type { TeamFeatureId } from "./constants/features";

export type PlayerId = string;

export interface PlayerStats {
  ops?: number;
  obp?: number;
  avg?: number;
  // Walks, hit-by-pitch and slugging from the GameChanger batting export —
  // the on-base and power hitting grades read them (lineupEngine/grades.ts).
  bb?: number;
  hbp?: number;
  slg?: number;
  contact?: number;
  totalPitches?: number;
  ip?: number;
  era?: number;
  // Plate appearances — every trip to the plate, including the walks,
  // hit-by-pitch and sacrifices an at-bat leaves out. GameChanger's batting
  // section carries it as "PA"; stat lines imported before it was read simply
  // have no value here.
  pa?: number;
  ab?: number;
  h?: number;
  doubles?: number;
  triples?: number;
  hr?: number;
  rbi?: number;
  sb?: number;
  k?: number;
  fpct?: number;
  tc?: number;
  a?: number;
  po?: number;
  ld?: number;
  fb?: number;
  gb?: number;
  hard?: number;
  qab?: number;
  babip?: number;
  // GameChanger advanced stats, section-namespaced to avoid the duplicate
  // column names GameChanger reuses across Batting/Pitching/Fielding.
  // Pitching (p*): control/efficiency, run prevention, bat-missing/weak contact,
  // and (when tracked or hand-entered) velocity.
  pIp?: number;
  pBf?: number;
  pStrikePct?: number; // S%
  pFps?: number; // first-pitch strike %
  pBbPerInn?: number;
  pKbb?: number; // K/BB
  pWhip?: number;
  pEra?: number;
  pBaa?: number; // batting avg against
  pKbf?: number; // K/BF
  pSwingMiss?: number; // SM%
  pWeak?: number; // WEAK%
  pHardPct?: number; // HHB% (hard-hit allowed)
  pGoAo?: number; // ground/air out ratio
  pTopMph?: number;
  pFbMph?: number;
  // Fielding (f*): reliability/range + catcher throwing/blocking.
  fFpct?: number;
  fErrors?: number;
  fTc?: number;
  fAssists?: number;
  fPutouts?: number;
  fCsPct?: number; // caught-stealing % (catcher)
  fPb?: number; // passed balls
  fSbAllowed?: number;
  fSbAtt?: number;
  // Defensive innings played, per position, from the GameChanger fielding
  // section's trailing innings block (C = innings caught; Total = total
  // defensive innings). These are the actual-innings source for defensive
  // innings, bench equity, and position variety — replacing the old
  // lineup-inferred counts. GameChanger's "SF" column is right-center field
  // (RCF) in coach parlance, so fInnSF maps to the RCF position label.
  fInnC?: number;
  fInnP?: number;
  fInn1B?: number;
  fInn2B?: number;
  fInn3B?: number;
  fInnSS?: number;
  fInnLF?: number;
  fInnCF?: number;
  fInnRF?: number;
  fInnSF?: number;
  fInnTotal?: number;
  // Internal computed fields injected by the blending / power-grade helpers.
  // Never persisted; only live during an engine run.
  __slg?: number;
  __xbh?: number;
  [key: string]: number | undefined;
}

// Compact per-season development summary archived by Advance Season. Derived
// from the season's game-level data (which is cleared at rollover) so
// year-over-year development views survive. Deliberately tiny — a few hundred
// bytes per player per season — because the whole team lives in one ~1MB
// Firestore doc; never archive raw game arrays here.
export interface PlayerPastSeasonSummary {
  // Finalized games that had an imported box-score line for this player.
  gamesWithLines?: number;
  // 0..1 across games + practices where attendance was recorded.
  attendanceRate?: number;
  evalRounds?: number;
  // currentEvaluationScore100 at the first / last Head-coach round.
  evalFirst100?: number;
  evalLast100?: number;
  // Defensive innings by position label (from the fInn* actuals fields).
  positionInnings?: Record<string, number>;
  distinctPositions?: number;
  // Development-plan outcomes for the season (goals resolved at rollover are
  // archived here; active goals carry into the new season instead).
  goalsSet?: number;
  goalsAchieved?: number;
  focusAreas?: EvalCategoryId[];
}

// One archived season on a player. Written by Advance Season (no `id`) and by
// the manual past-season import wizard (with `id`); all fields optional for
// back-compat with older docs.
export interface PlayerPastSeason {
  id?: string;
  season?: string;
  ageGroup?: string;
  pitchingFormat?: string;
  record?: {
    wins: number;
    losses: number;
    ties: number;
    runsScored: number;
    runsAllowed: number;
  };
  stats?: PlayerStats;
  summary?: PlayerPastSeasonSummary;
}

export interface Player {
  id: PlayerId;
  name: string;
  number?: string | number;
  dob?: string;
  stats?: PlayerStats;
  // Positive position model (v4+): positions the coach is comfortable with
  // this player playing. Empty/missing = "any". Replaces the v3 negative
  // `restrictions` field, which the engine still falls back to.
  comfortablePositions?: string[];
  // Whether this player is in the catching rotation. Pulled out of the
  // position list because C is special (equipment, continuity, smaller
  // group of trained kids).
  isCatcher?: boolean;
  // Coach-designated primary and secondary positions (big-game pre-pin logic).
  primaryPosition?: string;
  secondaryPosition?: string;
  // Per-season historical stats for multi-season stat blending. Each entry
  // carries a season label and the stats for that year; the engine uses the
  // two most recent past seasons when current-year AB count is low.
  pastSeasons?: PlayerPastSeason[];
  // Live pitching workload state — actively WRITTEN by the per-game stats
  // import (utils/helpers.recordPitchingOuting) and the Arm Care log editor,
  // and read by the engine's rest/eligibility rules. `log` is the rolling
  // outing history; recentPitches/lastPitchDate mirror the most recent
  // throwing day for players saved before the log existed. Only `topMph` is
  // legacy here — velocity moved to PlayerStats.pTopMph and this field
  // remains as a read fallback.
  pitching?: {
    // One entry per OUTING, not per day: a doubleheader keeps both games, and
    // every rest/eligibility rule sums a date's entries into one day's
    // workload. `gameId` is set by the box-score import (and is what a
    // re-import dedupes on); hand-entered outings have none.
    log?: Array<{ date?: string; pitches?: number; gameId?: string }>;
    recentPitches?: number;
    // null (not just absent) is the stored "hasn't pitched" state — addPlayer
    // writes it as null explicitly.
    lastPitchDate?: string | null;
    topMph?: number;
  };
  // Coach-maintained injury/health status. "out" gates game availability the
  // same way a scheduled absence does — until expectedReturn if set, else
  // until the coach clears it (see isPlayerHealthOut in utils/availability).
  // "limited" is informational only. Absent = healthy; nothing changes.
  health?: PlayerHealth;
  // Forward-looking development plan: focus areas (eval-category ids), goals,
  // assigned drills, and dated check-ins. See utils/developmentPlan.ts.
  devPlan?: PlayerDevPlan;
  // ISO yyyy-mm-dd dates the family already knows the kid is unavailable
  // (entered ahead of time on the profile). Games on these dates default
  // the kid to absent in Game Day Attendance; the coach can still toggle
  // them back per game.
  absences?: string[];
  availabilityBlocks?: AvailabilityBlock[];
  // ISO instant of the most recent parent Availability-form submission applied
  // to this player. Drives the Availability tab's completion tracker (who has /
  // hasn't filled out the form). Absent = no submission on file yet.
  availabilitySubmittedAt?: string;
  // ISO instant of the most recent Player Info form submission applied to this
  // player. Drives the Player Info tab's completion tracker. Absent = none yet.
  playerInfoSubmittedAt?: string;
  // Will this kid come back next season? Explicit boolean as of the
  // returning-Y/N change. For Advance Season, missing still means "yes"
  // for back-compat via isReturning(); Tryouts planning treats missing as
  // "unknown" via getReturningDecision().
  returning?: boolean;
  // Workflow status — slimmed to tryout-flow states only as of the
  // returning-Y/N change. The legacy "returning" / "released" values
  // still appear on existing player docs; isReturning() resolves them
  // transparently via the helper in src/utils/helpers.ts.
  playerStatus?:
    | "returning"
    | "released"
    | "tryout"
    | "offered"
    | "accepted"
    | "declined";
  // Tournament sub (guest player): borrowed for one weekend, never on the
  // season roster. Subs ride in the same `players` array so lineups,
  // attendance, pitch counts and the in-game view keep working unchanged —
  // every season-long surface (roster, stats, evals, development, practices,
  // availability, finances, tryouts, advance-season) filters them out via
  // isRosterPlayer(). See src/utils/subPlayers.ts.
  isSub?: boolean;
  // Tournaments this sub was brought in for. Their games are the ONLY ones
  // the sub is offered for in attendance and lineup generation. Empty or
  // missing = attached to nothing, so the sub is offered for no game.
  subTournamentIds?: string[];
  [key: string]: unknown;
}

export type SlimPlayer =
  | (Pick<Player, "id" | "name" | "number"> & { photoUrl?: string })
  | null;

// An inning maps position labels to a single player, except BENCH which is
// an array of players sitting that inning.
export interface Inning {
  BENCH?: SlimPlayer[];
  [position: string]: SlimPlayer | SlimPlayer[] | undefined;
}

export type GameStatus = "draft" | "final" | "in_progress" | string;

// The coach's read on the other team, set on the game editor. It never
// changes the engine's lineup math — it shifts the coaching guidance: who
// starts on the mound, how hard to chase tiebreaker currency, when to rest
// arms. Absent = no read yet ("even" is an explicit choice, not the default).
export type OpponentStrength = "weaker" | "even" | "stronger";

// Tournament classification — drives engine pitcher pool sizes for 9U+
// Kid Pitch. Pool = spread across the staff (top 5); Bracket = your aces
// (top 3); League = regular season default (top 3). Independent of
// `isBigGame` (a Bracket game is often also a Big Game).
export type GameType = "league" | "pool" | "bracket";

export interface Game {
  id: string;
  date?: string;
  time?: string;
  opponent?: string;
  status?: GameStatus;
  // null (not just absent) is the stored "no lineup yet" state — addGame
  // writes both as null explicitly.
  lineup?: Inning[] | null;
  battingLineup?: SlimPlayer[] | null;
  originalLineup?: Inning[];
  // Durable in-game manual position picks (field position → playerId). When the
  // coach moves a player to a spot during a game, that choice is remembered and
  // fed into every rest-of-game re-flow so it sticks (and later re-flows from
  // other changes don't undo it). See InGameView + the engine's
  // stickyOverridesById.
  manualLocks?: Record<string, string>;
  // Players the coach sent in off the bench "for the rest of the game" (their
  // spots are in manualLocks). The re-plan never sits them. Tournament games
  // only; see heldSubIds in lineup/inGameSwap.
  staysInIds?: PlayerId[];
  // The inning In-Game mode is on (0-based), saved as the coach steps through
  // the game so reopening resumes there, on this device or another. Absent =
  // not started.
  liveInning?: number;
  attendance?: Record<PlayerId, boolean>;
  gameType?: GameType;
  // Marks an exhibition/scrimmage: stays on the schedule and is playable, but
  // is excluded from the record, all stats, defensive innings, bench equity,
  // and engine seasonal fairness.
  isScrimmage?: boolean;
  // Imported from a GameChanger feed (see utils/gcSync). gcUid is the feed's
  // stable per-game id used to de-dupe on re-sync.
  gcUid?: string;
  // Per-game pitching-format override (e.g. one Machine Pitch tournament game
  // on a Kid Pitch team). Falls back to team.pitchingFormat everywhere.
  pitchingFormat?: string;
  // Per-game override of the team's Tournament playing-time mode. Absent / ""
  // = use team.tournamentPlayingTime. Read only for Tournament (USSSA) games.
  playingTime?: PlayingTimeMode | "";
  // Per-game imported stat lines (the season CSV filtered to this game), keyed
  // by player id. When per-game lines exist for a player, their season stats
  // are DERIVED by summing these lines (counting stats sum, rates recompute /
  // weight) — with pitching only ever stored for Kid Pitch games, so a mixed
  // machine+kid schedule never pollutes kid-pitch pitching numbers.
  playerStats?: Record<PlayerId, PlayerStats>;
  // When the per-game stat line was last imported (ISO instant).
  statsImportedAt?: string;
  // Planned pitching assignments for a STANDALONE game (one not claimed by a
  // stored Tournament). Games inside a stored tournament keep their plan in
  // tournament.pitchPlan[gameId] — utils/weekPlanning.planForGame resolves the
  // right source, so the week planner and the tournament panel never disagree.
  // null (not just absent) is the "plan cleared" write shape.
  pitchPlan?: PlannedOuting[] | null;
  isHome?: boolean | null;
  location?: string;
  // ISO instant of first pitch; drives the displayed time. null for all-day
  // feed events (no clock time shown).
  startUtc?: string | null;
  // Coach's scouting read on this opponent (see OpponentStrength).
  opponentStrength?: OpponentStrength;
  [key: string]: unknown;
}

// Coach-maintained player health status. Deliberately a PARALLEL gate to the
// scheduled-absence machinery (absences/availabilityBlocks): an open-ended
// "out until further notice" can't be expressed as a finite date list, and
// clearing a healed player is one field write instead of surgical date
// deletion. isPlayerUnavailable in utils/availability.ts combines both gates.
export interface PlayerHealth {
  status: "healthy" | "limited" | "out";
  note?: string; // clamped ~200 chars at write time
  expectedReturn?: string; // ISO yyyy-mm-dd; absent = until the coach clears it
  updatedAt?: string; // ISO instant
}

// One forward-looking development goal on a player's plan.
export interface DevGoal {
  id: string;
  text: string; // clamped ~200 chars at write time
  targetDate?: string; // ISO yyyy-mm-dd
  status: "active" | "achieved" | "dropped";
  createdAt: string; // ISO yyyy-mm-dd
}

// A dated coach note tracking progress against the plan. Capped (newest kept)
// so a season of check-ins can't bloat the 1 MB team doc.
export interface DevCheckIn {
  id: string;
  date: string; // ISO yyyy-mm-dd
  note: string; // clamped ~500 chars at write time
}

// A player's development plan — the forward-looking counterpart to the
// retrospective PlayerDevelopmentReport. Focus areas use the SAME ids as the
// eval grade system (EvalCategoryId) so the weakest graded categories can
// auto-suggest focus, and drills reference the team drill library by id.
export interface PlayerDevPlan {
  focusAreas?: EvalCategoryId[]; // soft cap 3
  goals?: DevGoal[]; // soft cap 10
  drillIds?: string[]; // DrillDefinition ids from team.drillLibrary
  checkIns?: DevCheckIn[]; // hard cap 20, newest kept
  updatedAt?: string; // ISO instant
}

// One planned pitching assignment inside a tournament game — who the coach
// intends to put on the mound, before anything is logged. plannedPitches is
// the coach's budget for the outing; when absent, consumers assume the age
// group's full daily max so later-game availability never over-promises.
export interface PlannedOuting {
  playerId: PlayerId;
  role: "start" | "relief";
  plannedPitches?: number;
}

// How the tournament field is structured — the numbers that change how a
// coach plays pool games. 16 teams in 4 pools with 6 advancing means pool
// winners are safe and everyone else is fighting for 2 wildcard spots on
// tiebreakers. All fields optional: coaches fill in what they know.
export interface TournamentStructure {
  teamCount?: number; // total teams in the event
  poolCount?: number; // how many pools they're split into
  advanceCount?: number; // teams that make the top (championship) bracket
  // Whether each pool winner gets an automatic bid; the remaining
  // advanceCount − poolCount spots become wildcards decided on tiebreakers.
  poolWinnersAdvance?: boolean;
}

// Criteria a tournament uses to break pool-play ties, applied IN ORDER after
// overall record. "h2h" conventionally applies to two-team ties only (three-way
// ties skip to the next criterion) — the guidance copy says so.
export type TiebreakerId =
  | "h2h" // head-to-head result
  | "runsAllowed" // fewest runs allowed
  | "runDiff" // run differential (optionally capped per game)
  | "runsScored" // most runs scored
  | "coinFlip"; // organizer coin flip / draw

export interface TiebreakerRule {
  id: TiebreakerId;
  // Per-game cap on the counted margin, only meaningful for runDiff
  // (USSSA caps it at 8 — winning by more than 8 counts as +8).
  cap?: number;
}

// A first-class tournament: an explicitly linked weekend of games plus the
// coach's cross-game pitching plan. Stored on the team doc (tiny — a heavy
// season of plans is ~14 KB). Distinct from the engine's per-game
// TournamentPlan below, which scripts substitutions within ONE game.
//
// pitchPlan maps gameId → planned outings for that game. Planned outings in
// EARLIER tournament games count against pitch-count daily maxes and rest-day
// rules when assessing LATER games (see utils/tournamentPitching.ts) — that
// cross-game folding is the whole point of the entity. A plan entry is
// "consumed" once its game is finalized or a real pitching.log entry for that
// game exists (the real log then carries the load instead).
export interface Tournament {
  id: string;
  name: string;
  // Explicit membership. Render-side consumers filter dangling ids (a deleted
  // game also gets stripped at delete time — see useGameCrud.deleteSavedGame).
  gameIds: string[];
  pitchPlan?: Record<string, PlannedOuting[]>;
  notes?: string;
  createdAt?: string;
  // The deriveTournaments cluster id this was promoted from, so the
  // "Name this tournament" suggestion for that cluster stops showing even if
  // the coach unlinked some of the cluster's games.
  seedKey?: string;
  // Field structure (pools / advancement) — drives the stakes guidance in
  // utils/tournamentStakes.ts. The app coaches to the structure; it never
  // computes standings (other pools' results aren't known to it).
  structure?: TournamentStructure;
  // Ordered tie-break ladder after overall record. Absent = the USSSA
  // default ladder (see DEFAULT_TIEBREAKERS in utils/tournamentStakes.ts).
  tiebreakers?: TiebreakerRule[];
}

// Skill bucket a drill works on. Mirrors the EvalGroup vocabulary
// (src/constants/ui.ts) plus "Conditioning" and "Team" for warm-ups and
// situational/scrimmage work that don't map onto a single eval group.
export type DrillCategory =
  | "Hitting"
  | "Fielding"
  | "Baserunning"
  | "Pitching"
  | "Catching"
  | "Conditioning"
  | "Team";

// A reusable drill definition in the team's drill library. The library is
// shared across practices (one small array on the team doc) so coaches build a
// plan by picking from it instead of re-typing the same drills every week.
export interface DrillDefinition {
  id: string;
  name: string;
  category: DrillCategory;
  // Default block length, dropped onto the practice agenda when picked.
  defaultMinutes?: number;
  // Which setting the drill suits; "both" shows in indoor and outdoor plans.
  environment?: "indoor" | "outdoor" | "both";
  equipment?: string;
  description?: string;
  // Optional link to ONE eval category this drill trains (finer than the
  // coarse `category` group). Lets a player's weakest graded categories
  // suggest matching drills for their development plan.
  evalCategory?: EvalCategoryId;
}

// A single drill on a practice — both the plan (added before practice) and the
// record (what was worked on). Lives on Practice.drills. libraryId/category are
// set when the entry was added from the drill library; free-typed drills leave
// them blank.
export interface DrillLogEntry {
  id: string;
  name: string;
  notes?: string;
  minutes?: number;
  category?: DrillCategory;
  libraryId?: string;
}

// A scheduled (or completed) team practice. Manually created or imported from
// a GameChanger calendar feed (source/gcUid mirror Game). attendance keys are
// player ids → present(true)/absent(false), defaulting to present when absent
// from the map. environment drives the indoor/outdoor practice-plan
// suggestions.
export interface Practice {
  id: string;
  date: string; // YYYY-MM-DD
  // ISO instants for timed feed events; null/absent for all-day or manual
  // practices with no clock time.
  startUtc?: string | null;
  endUtc?: string | null;
  location?: string;
  environment?: "indoor" | "outdoor";
  // playerId → status. Legacy values: true = present, false = absent. Current
  // values use the string union; "excused" does NOT count as a missed practice.
  attendance?: Record<string, boolean | "present" | "absent" | "excused">;
  drills?: DrillLogEntry[];
  planNotes?: string;
  source?: "manual" | "gamechanger";
  gcUid?: string;
  status?: "scheduled" | "cancelled";
}

// Objective showcase measurements recorded at a tryout station. DEFINITIVE:
// they live on the signup itself (not inside a grade map) and override the
// subjective grades for their categories. All optional — an unrecorded
// station never penalizes a player.
export interface TryoutMeasurements {
  pitchMph?: number; // top fastball, radar
  runToFirstSec?: number; // home-to-first over the age's basepath
  maxThrowVeloMph?: number; // hardest throw, any position (not pitch velo)
  exitVeloMph?: number; // hardest batted ball off the tee/toss
  pitchStrikes?: number; // strikes thrown out of pitchAttempts
  pitchAttempts?: number; // default 10
  fieldingGround?: number; // coach 1–5 eyeball grade
  fieldingFly?: number; // coach 1–5 eyeball grade
}

export interface TryoutSignup {
  id: string;
  submittedAt: string;
  firstName: string;
  lastName: string;
  dob?: string;
  number?: string;
  bats?: string;
  throws?: string;
  primaryPosition?: string;
  secondaryPosition?: string;
  comfortablePositions?: string[];
  canPitch?: boolean;
  canCatch?: boolean;
  isCatcher?: boolean;
  parentName?: string;
  email?: string;
  phone?: string;
  // Where the kid played last — the portal form collects it on both signup
  // kinds (TryoutsPortal writes the same lead shape to either destination).
  currentTeam?: string;
  notes?: string;
  status?: "tryout" | "offered" | "accepted" | "declined";
  tryoutDate?: string;
  // Deposit commitment captured during Advance Season for accepted tryouts.
  // The Tryouts tab does not collect deposits during the current season; when
  // promoted, these fields can seed the new season finances ledger as that
  // player's first club-fee payment.
  depositPaid?: boolean;
  depositPaidAt?: string;
  // Attendance + check-in fields (set by the coach at tryouts).
  // present === true → showed up; false → no-show (eligible for bulk
  // delete via the End Tryout flow). Missing → not yet marked.
  present?: boolean;
  tryoutNumber?: string;
  // Objective showcase-station numbers (see TryoutMeasurements) — shared
  // across all evaluators, definitive over subjective grade blending.
  measurements?: TryoutMeasurements;
}

// Year-round "I might want to try out" interest. Separate collection
// from TryoutSignup so a coach can collect interest leads without
// tryouts being open. The coach can later convert one of these into a
// real TryoutSignup when tryouts open.
export interface InterestSignup {
  id: string;
  submittedAt: string;
  firstName: string;
  lastName: string;
  dob?: string;
  parentName?: string;
  email: string;
  phone: string;
  currentTeam?: string;
  tryoutDate?: string;
  // The portal writes ONE lead shape to either destination, so these ride
  // along on interest leads too (and convertInterestToTryout carries them
  // into the real TryoutSignup).
  number?: string;
  bats?: string;
  throws?: string;
  primaryPosition?: string;
  secondaryPosition?: string;
  comfortablePositions?: string[];
  canPitch?: boolean;
  canCatch?: boolean;
  isCatcher?: boolean;
  notes?: string;
}

// Parent-submitted player info (uniform/equipment sizing + logistics) for a
// rostered kid, collected via the public Player Info Portal on the standing
// share link. The coach reviews each submission and applies it onto a matching
// roster Player. Append-only on the team doc, mirroring TryoutSignup.
export interface PlayerInfoSubmission {
  id: string;
  submittedAt: string;
  firstName: string;
  lastName: string;
  // ISO yyyy-mm-dd. Collected so the coach can disambiguate same-name kids
  // when matching a submission to a roster player.
  dob?: string;
  // Preferred jersey number.
  number?: string;
  // Uniform / equipment sizing.
  hatSize?: string;
  shirtSize?: string;
  pantsSize?: string;
  height?: string;
  weight?: string;
  // School logistics.
  school?: string;
  grade?: string;
  // Parent / guardian 1 contact (parentName/email/phone are the legacy names,
  // kept as Parent 1 so existing data and matching keep working).
  parentName?: string;
  email?: string;
  phone?: string;
  // Parent / guardian 2 contact.
  parent2Name?: string;
  parent2Phone?: string;
  parent2Email?: string;
  // Legacy emergency contact — superseded by Parent 2. Still read for back-compat
  // and migrated into parent2Name/parent2Phone.
  emergencyName?: string;
  emergencyPhone?: string;
  notes?: string;
  // Set once the coach matches + applies this submission onto a roster player,
  // so the inbox can mark it handled instead of re-prompting.
  appliedToPlayerId?: string;
  appliedAt?: string;
}

// Parent-submitted availability: the dates a family marked their kid as
// unavailable, collected via the public Availability Portal. When the name +
// DOB uniquely identify a roster player the coach client auto-merges `dates`
// into that player's `absences`; ambiguous ones wait in a match queue.
export interface AvailabilityBlock {
  date: string;
  startTime?: string;
  endTime?: string;
  reason?: string;
}

export interface AvailabilitySubmission {
  id: string;
  submittedAt: string;
  firstName: string;
  lastName: string;
  // ISO yyyy-mm-dd — required by the form so submissions can auto-match.
  dob?: string;
  parentName?: string;
  email?: string;
  phone?: string;
  // ISO yyyy-mm-dd dates the kid is unavailable. Legacy entries are all-day.
  dates: string[];
  blocks?: AvailabilityBlock[];
  // Stamped once merged onto a roster player's absences.
  appliedToPlayerId?: string;
  appliedAt?: string;
}

export interface TryoutSessionEvaluatorGrades {
  // "Head" on everything the app writes. Not read for scoring.
  coachRole?: string;
  evaluatorId?: string;
  evaluatorName?: string;
  grades?: Record<string, GradeMap>;
  updatedAt?: number;
}

export interface TryoutSession {
  id: string;
  date: string;
  label?: string;
  createdAt?: number;
  updatedAt?: number;
  signupIds?: string[];
  gradesByEvaluator?: Record<string, TryoutSessionEvaluatorGrades>;
}

// Per-opponent aggregate archived at season rollover. Games reset each
// season, so "how have we done against these guys" survives here — the
// game editor's head-to-head line combines this with the current season.
export interface OpponentSeasonRecord {
  season: string;
  opponent: string; // display name exactly as scheduled that season
  wins: number;
  losses: number;
  ties: number;
  runsFor: number;
  runsAgainst: number;
}

// ---- Per-team eval categories (docs/EVALUATIONS-AUDIT.md §4) ---------------
// Display/visibility override for ONE eval category, keyed by its id — which
// may be a built-in id or a custom one. A rename NEVER changes the id, so
// every grade already stored under that id keeps resolving forever.
export interface EvalCategoryOverride {
  // Renamed display label. Absent = the category's own label.
  label?: string;
  // Hidden from NEW grading. Never deletes stored grades and never removes the
  // category from scoring — see src/utils/evalCategories.ts.
  hidden?: boolean;
}

// A category this team added on top of the default catalog. `id` is always
// prefixed `custom_` (see CUSTOM_EVAL_CATEGORY_PREFIX) so it can never collide
// with a built-in id — including built-ins that don't exist yet.
export interface EvalCustomCategory {
  id: string;
  label: string;
  // A grading-UI group name; validated against CUSTOM_EVAL_CATEGORY_GROUPS on
  // read, so a bad value can never break the grading screen.
  group: string;
  description?: string;
}

export interface Team {
  name?: string;
  primaryColor?: string;
  secondaryColor?: string;
  tertiaryColor?: string;
  // Inline team logo as a data URL (Spark-plan: no Cloud Storage). Rendered on
  // the lineup card and the public Tryouts Portal.
  logoUrl?: string;
  players?: Player[];
  games?: Game[];
  practices?: Practice[];
  // Stored tournaments (explicit weekend game groupings + cross-game pitching
  // plans). Absent/empty = the schedule falls back to the derived weekend
  // clustering (deriveTournaments) for display, exactly as before this field.
  tournaments?: Tournament[];
  // Per-opponent season aggregates written by advanceSeason (newest last).
  // See OpponentSeasonRecord; utils/opponentHistory.ts builds and reads it.
  opponentArchive?: OpponentSeasonRecord[];
  // Reusable team drill library — coaches pick from this to plan a practice
  // agenda. Seeded from DEFAULT_DRILL_LIBRARY for new teams; older teams fall
  // back to the seed for display until they edit it.
  drillLibrary?: DrillDefinition[];
  // Optional feature modules the head turned OFF in Settings (absent/empty =
  // everything on). See src/constants/features.ts for the toggleable catalog.
  disabledFeatures?: TeamFeatureId[];
  // Publish the team's game / practice DAYS (dates only) to the parent
  // availability form. Off unless the head turns it on; false = turned off
  // after being on (so the published days get taken down). See
  // src/utils/portalSchedule.ts.
  availabilityShowsSchedule?: boolean;
  // Tryouts (PR M)
  tryoutShareId?: string;
  // The secret in the team's calendar subscription link; null/absent = no
  // link. Head-coach-only in the rules. See src/utils/calendarFeed.ts.
  calendarFeedToken?: string | null;
  // Which season the public signup page recruits for — "current" shows the
  // team's own season + age group, "next" (absent = next) the next spring
  // tryout cycle. See tryoutSignupLabels in utils/tryouts.ts.
  tryoutTarget?: "current" | "next";
  tryoutsOpen?: boolean;
  tryoutsPhase?: "open" | "intake_closed" | "completed";
  rosterCap?: number;
  // The coach has finalized the roster: the add-player form blocks new adds
  // until unlocked (absent/false = open). Enforced in the UI, not the mutation,
  // so season-advance promotions and imports are unaffected.
  rosterLocked?: boolean;
  tryoutSignups?: TryoutSignup[];
  tryoutSessions?: TryoutSession[];
  // Year-round interest survey leads (PR 2). Lives outside tryoutsOpen
  // gate — the public form is always available at the standing share
  // URL so flyers stay useful between tryout cycles.
  interestSignups?: InterestSignup[];
  // Parent-submitted uniform/equipment sizing + logistics (PR: Player Info
  // Portal). Collected year-round on the standing share link; the coach
  // applies each onto a matching roster player from the Player Info tab.
  playerInfoSubmissions?: PlayerInfoSubmission[];
  // Parent-submitted availability (unavailable dates). Collected year-round on
  // the standing share link; the coach client auto-merges confident matches
  // onto player.absences from the Availability tab.
  availabilitySubmissions?: AvailabilitySubmission[];

  // ----- Season / game configuration (mirrors DEFAULT_TEAM_DATA) -----
  currentSeason?: string;
  teamAge?: string;
  leagueRuleSet?: string;
  pitchingFormat?: string;
  defenseSize?: string;
  battingSize?: string;
  inningsCount?: string;
  // How much bench players field in Tournament (USSSA) games — see
  // PlayingTimeMode. Absent = "balanced". Rec games ignore it.
  tournamentPlayingTime?: PlayingTimeMode;
  // When the coach last downloaded a backup (ms). Drives the Home reminder —
  // see utils/backupReminder.
  lastBackupAt?: number;
  // Pitch-count rule set: a preset id ("littleLeague", …) or "custom". Custom
  // reads customPitchLimit (one daily max for the team's age) + optional
  // customRestTiers. Absent = Little League / Pitch Smart default.
  pitchRuleSet?: string;
  customPitchLimit?: number;
  customRestTiers?: Array<{ min: number; days: number }>;

  // Depth Chart manual overrides: position -> ordered player ids. When a
  // position has an entry, it defines the coach's chosen order; comfortable
  // players not listed are appended in auto-ranked order. Absent = pure
  // auto-ranking from evals. Drives the Depth Chart tab.
  depthChart?: Record<string, string[]>;

  // ----- Evaluations -----
  evaluationEvents?: EvaluationEvent[];
  evalSchemaVersion?: number;
  // Per-team eval category configuration (see src/utils/evalCategories.ts for
  // the resolution rules and the back-compat contract). Both fields absent =
  // the stock catalog, byte-for-byte.
  evalCategoryOverrides?: Record<string, EvalCategoryOverride>;
  evalCustomCategories?: EvalCustomCategory[];

  // Stat-surface density: "rich" (full charts/tiles/cards) or "stripped"
  // (compact, glanceable rows). One global toggle in Settings flips every
  // stat surface. Defaults to "rich".
  statDisplay?: "rich" | "stripped";

  // ----- Ownership (mirrors firestore.rules) -----
  // A team has one coach. `members` only ever lists that coach; it exists
  // because the team list is found by querying it. See utils/teamAccess.ts.
  ownerId?: string;
  members?: string[];

  // Where the team plays, as "City, ST" or a ZIP (Settings → Team). The
  // game-day forecast is looked up here when a game's location is a field
  // name with no town in it. Optional; absent = no fallback.
  homeLocation?: string;

  // ----- Tryouts config -----
  tryoutDates?: string[];
  // The coach's phone, captured in Settings purely so recruiting/offer
  // letters can fill in "call me at …". Never shown publicly.
  headCoachPhone?: string;
  // Coach's Venmo for deposit collection on offer letters. Account name (e.g.
  // "@CoachVenmo") + an explicit deep link. Settings → Tryouts; never public.
  coachVenmoAccountName?: string;
  coachVenmoLink?: string;
  // The coach's own wording for the letters families get (offers,
  // returning, not-returning, tryout decline, tryout invite), keyed by letter
  // kind; a kind with no entry uses the built-in letter. Uses [Field] blanks
  // filled per family — see src/constants/offerLetters.ts. Head-only (rules):
  // the letters tell families where to send money.
  letterTemplates?: Record<string, { subject: string; body: string }>;
  // Optional public-facing head-coach contact shown on the tryouts portal so
  // prospective families can reach out. Opt-in; mirrored into the public doc.
  headCoachName?: string;
  headCoachPublicEmail?: string;

  // ----- Finances (head-coach-only tab) -----
  finances?: TeamFinances;

  // Season awards: per-award coach override of the auto-nominated winner.
  // awardId → playerId, or "__none__" for "no winner". Absent = use auto pick.
  seasonAwards?: Record<string, string>;

  // The long tail of dynamic/rarely-typed fields (templates, past seasons,
  // mid-game removals, catcher limits, etc.) stays permissive and is promoted
  // to explicit fields incrementally. Note: typing the full bag onto
  // TeamContextValue.team (replacing the `any` index signature there) cascades
  // ~160 type errors across consumers, so that tightening is intentionally a
  // separate, incremental effort — this just makes the known fields accurate.
  [key: string]: unknown;
}

// ---- Team finances --------------------------------------------------------
// All amounts are dollars (floats; the UI rounds to cents on display). The
// whole structure lives on the single team doc like everything else.

// A planned season cost in the Budget Planner (tournament entry, balls, …).
// Two shapes: a flat `amount`, or quantity mode — when BOTH `qty` and
// `unitAmount` are present the effective amount is qty × unitAmount (e.g.
// 8 tournaments × $450 entry). budgetItemAmount() in utils/helpers.ts is the
// single reader; `amount` remains the fallback so legacy items keep working.
export interface BudgetItem {
  id: string;
  label: string;
  amount: number;
  qty?: number;
  unitAmount?: number;
  // When true, finances.salesTaxPct is added on top of this item's cost in
  // all planner math (tournament entries are often pre-tax quotes).
  taxable?: boolean;
  // Spending area for by-category reporting (docs/finance-categories.md PR2).
  // Optional and non-breaking: when absent it's inferred from the label at read
  // time (see budgetItemCategory in utils/finances.ts), so legacy items and
  // items typed without a category still roll up.
  category?: FinanceCategoryId;
  // Who covers this line: the team fee (default) or FUNDRAISING — items the
  // club plans to fundraise for "so that it is all covered without an
  // additional team fee". Absent = "fees" (full back-compat: legacy items
  // keep driving the fee suggestions exactly as before). Fundraise-marked
  // items stay inside budgetTotal/nextBudgetTotal (meters and the archive
  // want the whole plan) but are EXCLUDED from suggestedFeePerPlayer /
  // suggestedNextFeePerPlayer and roll up into the fundraising goal instead
  // (see fundraisingGoalSummary in utils/finances.ts). Orthogonal to
  // `category` — a fundraised tournament still reports under Tournaments.
  fundedBy?: "fees" | "fundraising";
}

// Who entered a money record and when (audit finding 3.7). Stamped at
// creation only; the creation stamps are preserved across edits. Absent on
// rows that predate the feature.
//
// Edit + void stamps (all optional → full back-compat; legacy rows carry
// none): `lastEditedBy/At` record the most recent in-place edit, and the
// `voided*` trio implements a soft-delete — a voided row stays visible in the
// ledger (struck through, with a badge) as an audit trail but is excluded from
// every money total by the `isVoided` predicate in utils/finances.ts.
export interface FinanceAttribution {
  recordedBy?: string; // auth uid of the coach who entered it
  recordedAt?: string; // ISO instant of entry
  lastEditedBy?: string; // auth uid of the coach who last edited it
  lastEditedAt?: string; // ISO instant of the last edit
  voidedBy?: string; // auth uid of the coach who voided it
  voidedAt?: string; // ISO instant of the void (its presence = voided)
  voidReason?: string; // optional free-text reason for the void
}

// Money actually spent, shown in the ledger with a running balance.
export interface ExpenseEntry extends FinanceAttribution {
  id: string;
  date: string; // ISO yyyy-mm-dd
  label: string;
  amount: number;
  // Links this expense to a Budget Planner category for budget-vs-actual
  // meters. Unlinked expenses count as "unplanned" spending.
  budgetItemId?: string;
}

// Money received that ISN'T a club-fee payment — sponsorships, fundraising,
// donations. Counts toward the club balance and offsets the suggested
// per-player fee (sponsors covering costs means families owe less).
export interface IncomeEntry extends FinanceAttribution {
  id: string;
  date: string; // ISO yyyy-mm-dd
  label: string;
  amount: number;
  // Revenue source for by-source accounting (docs/finance-categories.md PR3).
  // Optional and non-breaking: absent entries infer from the label at read
  // time (see incomeCategory in utils/finances.ts). Club-fee payments are
  // implicitly "Registration & dues" and never carry this field.
  category?: RevenueCategoryId;
  // Fundraising entries reduce what families still owe on THIS season's club
  // fee. Unattributed, they split evenly across paying players (a car wash that
  // nets $300 on a 12-payer roster knocks $25 off everyone's dues). Attributed
  // to a `playerId`, the money credits that child's fee first; any surplus over
  // their fee rolls into the even split for everyone else.
  fundraising?: boolean;
  // Optional child this fundraising entry is credited to (raffle/sponsor a kid
  // brought in). Only meaningful when `fundraising` is true.
  playerId?: PlayerId;
  // Set when the coach answers "No" to applying a carried-over surplus as a
  // dues discount. The money stays in the bank as plain income; this flag just
  // stops the "apply it?" prompt from ever returning. Only set on carryover
  // entries.
  dismissed?: boolean;
  // Pass-through fee-relief fundraiser: the proceeds are HELD for
  // disbursement back out to families (e.g. toward an outside org's fee),
  // not club money. The cash is real, so it counts in balanceNow — but it is
  // excluded from free cash, the fall-roll carryover, and the Season
  // Outlook's carryover, and it NEVER touches dues math, suggested fees, or
  // the fundraising dues-credit machinery. Disbursements are feeRelief
  // payout rows in `reimbursements` linked back via `sourceIncomeId`.
  // Mutually exclusive with `fundraising` (the ledger form enforces it); if
  // a row somehow carries both, the earmark wins and no dues credit applies.
  earmark?: "familyPayout";
  // A named CURRENT-season sponsor (business/family) recorded in the Budget
  // Planner rather than the ledger's generic income form. Whether it lowers
  // what families owe is that entry's own choice: paired with
  // `fundraising: true` it credits this season's dues; without it the money is
  // plain club income. The next-season equivalent is SponsorshipEntry (whose
  // per-entry switch is `reducesFees`).
  sponsor?: boolean;
}

// A sponsorship pledged toward NEXT season's budget, entered in the Budget
// Planner with the sponsor's name. Unlike IncomeEntry (this year's ledger),
// these reduce the suggested next-season fee; when the season advances they
// convert into income entries in the new year's ledger.
export interface SponsorshipEntry {
  id: string;
  sponsor: string;
  amount: number;
  date?: string; // ISO yyyy-mm-dd, when pledged
  // Per-pledge switch: whether this money offsets the suggested next-season
  // fee. Default (unset/true) = it does; false = the pledge is planned as
  // plain club income and families split the full budget.
  reducesFees?: boolean;
}

// Money collected from a family toward the club fee. Multiple entries per
// player = partial payments.
export interface PaymentEntry extends FinanceAttribution {
  id: string;
  playerId: PlayerId;
  date: string; // ISO yyyy-mm-dd
  amount: number;
  // Money returned to this family (drop-out, overpayment, returned deposit).
  // The amount stays POSITIVE — all math treats a refund as negative, so a
  // refunded family's paid total shrinks and their owed balance grows back.
  // Faking refunds as expenses corrupted category spend (audit §3.5/§4).
  refund?: boolean;
}

// A per-player fee adjustment beyond the all-or-nothing feeExemptIds waiver:
// a partial scholarship, a sibling/multi-child discount, or a custom override.
// Unlike an exemption (which removes the player from the split divisor), an
// adjusted player is STILL a payer — they just owe a reduced fee. Exactly one
// of `amount` (fixed dollars off) or `pct` (percent off the base fee) is set.
// Coach-internal; extends FinanceAttribution for the audit trail.
export interface FeeAdjustment extends FinanceAttribution {
  id: string;
  playerId: PlayerId;
  kind: "scholarship" | "sibling" | "override";
  amount?: number;
  pct?: number;
  note?: string;
}

// Money owed back to a coach/parent who fronted a team expense (bought
// equipment, paid an entry fee). An UNPAID reimbursement is a liability that
// does NOT touch the club balance; on mark-paid it posts a single ExpenseEntry
// (linkedExpenseId) so the cash leaves exactly once. `to` is a free-text name
// (same PII class as a sponsor name — no user/player link). Coach-internal.
export interface Reimbursement extends FinanceAttribution {
  id: string;
  to: string;
  amount: number;
  note?: string;
  status: "unpaid" | "paid";
  date?: string; // ISO yyyy-mm-dd, when logged
  paidDate?: string; // ISO yyyy-mm-dd, when reimbursed
  linkedExpenseId?: string; // the ExpenseEntry created on mark-paid
  // What kind of payout this is. Absent = "volunteer" (the classic
  // reimbursement above — full back-compat). "feeRelief" = a pass-through
  // payout to a family from an earmarked fundraiser (IncomeEntry.earmark):
  // it posts "Fee relief — {to}" on mark-paid, is listed as owed to FAMILIES
  // rather than volunteers, and — paid or unpaid — draws down its source
  // fundraiser's remaining balance. Unpaid feeRelief rows are already inside
  // the undisbursed pass-through liability, so free cash never subtracts
  // them a second time.
  kind?: "volunteer" | "feeRelief";
  // The child whose family a feeRelief payout is for (display/linkage only).
  playerId?: PlayerId;
  // The earmarked IncomeEntry a feeRelief payout draws down.
  sourceIncomeId?: string;
}

// A month-end reconciliation: the real bank/cash balance the coach entered for
// a month, snapshotted against the ledger balance at that moment. Variance
// (bank − ledger) is derived at read time; the ledger snapshot lets the app
// flag DRIFT when the ledger changes after a month was reconciled. One per
// month (deduped). Coach-internal.
export interface Reconciliation extends FinanceAttribution {
  id: string;
  month: string; // "2026-03"
  bankBalance: number;
  ledgerBalanceAtReconcile: number;
  note?: string;
}

// Compact per-season money summary kept when the season is advanced — the
// row-level ledger resets each season (the closing balance carries over as an
// opening entry), but the season's totals stay reviewable.
export interface FinancePastSeason {
  season: string;
  collected: number;
  otherIncome: number;
  spent: number;
  closingBalance: number;
  // Snapshot of unpaid dues at year-close: the rollover wipes the collection
  // cycle (unpaid fees die with the year), so who-still-owed is preserved
  // here. Names are resolved at roll time — those players may leave the
  // roster afterwards.
  outstanding?: Array<{ playerId: string; name: string; owed: number }>;
  // Snapshot of the OUTGOING year's budget plan, taken at roll time so
  // "what did we plan vs spend last year" survives the roll (the live
  // budgetItems list is replaced by the promoted draft, or kept and then
  // edited for the new year). `budgetPlanned` is the plan's total;
  // `budgetCategories` is the per-category planned-vs-spent rollup
  // (budgetByCategory at the moment of the roll). Absent when the closed
  // year had no budget plan, and on rows archived before this feature.
  budgetPlanned?: number;
  budgetCategories?: Array<{
    category: FinanceCategoryId;
    label: string;
    planned: number;
    spent: number;
  }>;
}

// A per-player fee families pay DIRECTLY to an outside organization (e.g. a
// parent org collecting $525/player for insurance/tournaments/facilities).
// Pure display context: it never enters budget totals, dues math, the club
// balance, suggested fees, or the ledger — it exists so the coach sees the
// TOTAL family burden while setting the team fee.
export interface ExternalOrgFee {
  label: string;
  amount: number;
}

export interface TeamFinances {
  // THIS season's per-player club fee in dollars — what Collections tracks.
  // Fees are an annual (Spring) cycle; Fall pickups are typically waived.
  clubFee?: number;
  // Outside org fee CONTEXT (see ExternalOrgFee) — display-only, maintained
  // by the coach in the planner settings. Survives the season roll (a
  // standing fact about the club, not a ledger entry).
  externalOrgFee?: ExternalOrgFee;
  // Optional up-front deposit each family pays toward the team fee, with its
  // own earlier due date; the remaining balance is due by feeDueDate. Payments
  // count toward the single fee total — the deposit is just the first slice a
  // family is expected to cover by depositDueDate. All dates are ISO
  // yyyy-mm-dd. Unset = no deposit / no scheduled due dates.
  depositAmount?: number;
  depositDueDate?: string;
  feeDueDate?: string;
  // NEXT season's fee, set from the Budget Planner's suggestion. The season
  // year runs Fall → Spring, so this is promoted to clubFee when the season
  // advances into a new Fall — planning never disturbs the in-progress
  // collection cycle.
  nextClubFee?: number;
  // NEXT season's planned up-front deposit and due date, captured with the
  // Budget Planner so offer letters can quote the incoming year without
  // disturbing this season's collection schedule. Promoted to depositAmount /
  // depositDueDate when the season advances.
  nextDepositAmount?: number;
  nextDepositDueDate?: string;
  // NEXT season's outside-org fee, staged like nextClubFee: editable in the
  // draft planner, used by the DRAFT's burden context (Season Outlook /
  // next-fee guidance), and promoted to externalOrgFee at the fall roll.
  // Absent → the draft's burden context falls back to the current
  // externalOrgFee (a standing fact about the club). Display-only like its
  // sibling — never enters any money math.
  nextExternalOrgFee?: ExternalOrgFee;
  // Players exempt from the club fee (fall-only pickups, full scholarships).
  // They never count toward "still owed" or the suggested-fee split.
  feeExemptIds?: PlayerId[];
  // Per-player partial fee adjustments (scholarships / sibling discounts /
  // custom overrides). Unlike feeExemptIds these players still count as payers;
  // their effective fee is just reduced. Cleared on the season roll.
  feeAdjustments?: FeeAdjustment[];
  // Sales tax % (e.g. 8.25) applied to budget items flagged `taxable` in all
  // planner math, so pre-tax quotes project as real costs.
  salesTaxPct?: number;
  // Round the suggested fee UP to this increment (25 or 50) so incidentals
  // are buffered and the fee lands on a clean number. 0/unset = exact dollar.
  feeBufferIncrement?: number;
  // How many paying players the coach anticipates NEXT season — the divisor
  // for the suggested-fee split. Unset = this season's paying roster size.
  plannedPlayerCount?: number;
  // THIS club year's working budget: drives the budget-vs-actual meters and
  // this year's fee guidance (what clubFee should be). Mid-season edits are
  // normal and only touch this year's numbers.
  budgetItems?: BudgetItem[];
  // NEXT club year's DRAFT budget (same item shape). Editable any time
  // without disturbing this year's meters; drives the next-season suggested
  // fee and Season Outlook. On the fall roll a non-empty draft is consumed
  // and becomes the new year's budgetItems (the nextClubFee → clubFee
  // pattern); when absent, the current budget survives as the new year's
  // reference exactly as before.
  nextBudgetItems?: BudgetItem[];
  // Sponsorships pledged toward NEXT season's budget (Budget Planner).
  // The only money that offsets the suggested next-season fee — this
  // year's ledger never leaks into next year's planning.
  sponsorships?: SponsorshipEntry[];
  expenses?: ExpenseEntry[];
  incomes?: IncomeEntry[];
  payments?: PaymentEntry[];
  // Money owed back to volunteers who fronted expenses. Unpaid entries are a
  // liability (not in the balance); paid ones post an expense. Unpaid entries
  // carry across the season roll (real debt); paid ones are dropped.
  reimbursements?: Reimbursement[];
  // Month-end reconciliations against the real bank balance (one per month).
  // Dropped on the season roll — a new year starts unreconciled.
  reconciliations?: Reconciliation[];
  pastSeasons?: FinancePastSeason[];
}

export interface Toast {
  push: (t: {
    kind: "success" | "error" | "info";
    title: string;
    message?: string;
  }) => void;
  dismiss?: (id: string) => void;
}

// ---- React context value shapes ------------------------------------------
// A toast notification request. `kind` defaults to "info"; "warn" is used for
// soft fallbacks (e.g. one-game-balance lineups).
export interface ToastInput {
  kind?: "success" | "error" | "info" | "warn";
  title: string;
  message?: string;
  duration?: number;
  action?: { label: string; onClick: () => void };
}

export interface ToastContextValue {
  push: (t: ToastInput) => number;
  dismiss: (id: number | string) => void;
}

// In-app replacements for window.confirm / window.prompt. Resolved by the
// ConfirmProvider dialog (src/components/ConfirmDialog.tsx); the promise
// settles when the coach picks a button (or dismisses via Escape/scrim).
export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Destructive actions get the danger accent + button. */
  danger?: boolean;
}

export interface PromptTextOptions {
  title: string;
  message?: string;
  label?: string;
  placeholder?: string;
  inputType?: "text" | "email";
  defaultValue?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export interface ConfirmContextValue {
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  promptText: (opts: PromptTextOptions) => Promise<string | null>;
}

// The Team/UI providers expose large bags of state, setters, and command
// functions (see App.tsx). The most-used fields are typed here; the long tail
// of command functions / setters stays permissive via the `any` index
// signature and is promoted to real signatures incrementally.
export interface TeamContextValue {
  // `team` (the full team-data bag) stays `any` for now via the index
  // signature — promoting it to `Team` is a dedicated follow-up because the
  // optional/unknown fields ripple into every consumer. The API surface
  // below is the high-value, low-cascade tightening.
  updateTeam: (patch: Partial<Team>) => void;
  // Concurrency-safe finance mutations (narrow per-op Firestore writes
  // instead of whole-object merges) — see src/utils/financeUpdates.ts.
  updateFinances: (
    update: import("./utils/financeUpdates").FinanceUpdate,
  ) => void;
  // Concurrency-safe mutations for the top-level team arrays (players /
  // games / evaluationEvents / practices) — see src/utils/teamArrayUpdates.ts.
  // A list of ops becomes one merged updateDoc (atomic multi-array cascade).
  updateTeamArrays: (
    input:
      | import("./utils/teamArrayUpdates").TeamArrayUpdate
      | import("./utils/teamArrayUpdates").TeamArrayUpdate[],
  ) => void;
  switchTeam: (id: string) => void | Promise<void>;
  createTeam: (
    name?: string,
    leagueRuleSet?: "NKB" | "USSSA",
    setup?: { teamAge?: string; pitchingFormat?: string },
  ) => void | Promise<any>;
  // Save the coach's tryout grades — for one signup, or for several in one
  // write. Typed so a stale extra argument is a compile error rather than
  // being read as the date. A tryout grade carries more than the 1–5 scores
  // (notes, suggested positions, measurements), so it is not a GradeMap.
  saveTryoutEvaluation?: (
    signupId: string,
    grades: Record<string, unknown>,
    date?: string,
  ) => void;
  saveTryoutEvaluations?: (
    entries: Array<{
      signupId: string;
      grades: Record<string, unknown>;
      date?: string;
    }>,
  ) => void;
  // Whether the active team's games / players list has been DELIVERED (its
  // subcollection and the team doc have both reported in). Until then the
  // list is empty or partial, so a by-id lookup that comes back empty means
  // "not loaded yet", not "doesn't exist". Optional only because partial
  // test doubles omit them; the real provider always sets both.
  gamesReady?: boolean;
  playersReady?: boolean;
  [key: string]: any;
}

export interface UIContextValue {
  activeTab: string;
  setActiveTab: (tab: string) => void;
  selectedGameId: string | null;
  setSelectedGameId: (id: string | null) => void;
  openPlayerProfile: (id: string) => void;
  [key: string]: any;
}

export interface CsvImportRow {
  csvName: string;
  number: string;
  stats: PlayerStats;
}

export interface CsvImportResult {
  rows: CsvImportRow[];
  error?: string;
}

/* ============================================================================
   Lineup engine — typed surface (Phase 8 TS conversion).
   The engine emits these shapes and consumers (App.jsx, ScheduleTab,
   EvaluationTab) read them. Kept intentionally permissive in places where
   the engine's runtime accepts looser shapes than strict TS would prefer.
   ============================================================================ */

// 11 standard youth-baseball positions. The engine accepts unknown strings as
// keys on `Inning` so this stays a literal union for places that need it.
export type Position =
  | "P"
  | "C"
  | "1B"
  | "2B"
  | "3B"
  | "SS"
  | "LF"
  | "LCF"
  | "CF"
  | "RCF"
  | "RF";

// 11 universal eval-category IDs from constants/ui.ts (Coach's Card v2).
// Kid-Pitch pitching + catching add-on IDs ride on the same Record because the
// engine's GradeMap is treated as `Record<string, number>` internally.
export type EvalCategoryId =
  | "contact"
  | "power"
  | "plateDiscipline"
  | "approach"
  | "glove"
  | "range"
  | "armStrength"
  | "armAccuracy"
  | "speed"
  | "baserunning"
  | "baseballIQ"
  | "coachability";

// Grade record per player per round. Numeric 1–10 on every category, plus an
// optional free-form notes string (added in the Phase 5a workflow PR).
export type GradeMap = Partial<Record<EvalCategoryId | string, number>> & {
  notes?: string;
};

// Eval round payload as persisted in team.evaluationEvents.
export interface EvaluationEvent {
  id: string;
  date: string;
  // Wall-clock creation stamp (ms). Tiebreaker for "latest round" sorts when
  // two rounds share a date; absent on rounds saved before it existed.
  createdAt?: number;
  // Always "Head": every round is the coach's.
  coachRole?: "Head";
  evaluatorId?: string;
  label?: string;
  grades?: Record<string, GradeMap>;
  [key: string]: unknown;
}

// Computed player profile — the engine builds one per active player as part
// of generateLineup. Score components feed batting-order strategies and
// position picking.
export interface PlayerProfile {
  grades: GradeMap;
  leadoffScore: number;
  powerScore: number;
  contactScore: number;
  overallScore: number;
  defensiveScore: number;
  // 0–100, on-base first: 100 × (1.8 × OBP + bases per PA) / 2.8, both
  // shrunk toward an average by sample size; at kid pitch through 12U a walk
  // counts as two bases, like a double (lineupEngine/profile.ts).
  battingValue: number;
}

// How much bench players (present players who did not earn a starting spot)
// field in a Tournament (USSSA) game. The starting lineup is the same in every
// mode; only the rotation behind it changes.
//   "balanced"  today's rotation: everyone sits at most a third of the game
//   "min2"      each bench player fields at least 2 innings; starters sit only
//               as much as that takes
//   "min1"      the same with 1 inning
//   "starters"  the starting lineup plays every inning; the bench only bats
export type PlayingTimeMode = "balanced" | "min2" | "min1" | "starters";

// Top-level argument bundle for generateLineup / generateBattingOnly. Stays
// permissive (lots of optionals) — call sites (useLineupActions and friends,
// extracted from App.tsx) pass a slightly different shape on each path.
// Tightening individual fields is an iterative follow-up, not part of this
// conversion PR.
export interface EngineInput {
  activePlayers: Player[];
  allPlayers?: Player[];
  games?: Game[];
  evaluationEvents?: EvaluationEvent[];
  currentGame?: Partial<Game> & { id?: string };
  firstInningOverridesById?: Record<string, string>;
  // Durable in-game manual position picks (position → playerId). Unlike
  // firstInningOverridesById (a single-inning pin), these are held for the rest
  // of the game: the engine seats the player at the spot in every inning from
  // the rebuild point on (best-effort, field positions only). See InGameView's
  // manualLocks.
  stickyOverridesById?: Record<string, string>;
  // Mid-game, generateTournamentLineup only: the players in
  // stickyOverridesById who were sent in for the rest of the game, so they
  // never sit.
  staysInIds?: PlayerId[];
  totalInnings?: number;
  leagueRuleSet?: string;
  teamAge?: string;
  defenseSize?: string;
  positionLock?: string;
  battingSize?: string;
  seed?: number;
  isBigGame?: boolean;
  // Competitive (Tournament) mode: best-XI defense + a per-game minimum-play
  // floor instead of seasonal fairness, and no fairness ledger. The app sets
  // this for Tournament (USSSA) games; Rec games leave it false. Reuses all the
  // shared safety rotation (catcher caps, pitcher rest/pitch limits).
  competitive?: boolean;
  // Depth Chart (position -> ordered player ids). Consumed ONLY in competitive
  // (Tournament) mode, where it makes the coach's per-position order
  // authoritative over skill among otherwise-legal candidates. Ignored in Rec.
  depthChart?: Record<string, string[]>;
  pitchingFormat?: string;
  // Catcher playing-time policy. "auto" (default) preserves the legacy
  // defense-size-driven behavior; "1".."6" sets a hard per-kid innings cap;
  // "none" removes the cap. `catcherConsecutive` (only consulted for an
  // explicit cap) forces a catcher's innings to be back-to-back.
  catcherMaxInnings?: string;
  catcherConsecutive?: boolean;
  // Tournament playing-time mode (see PlayingTimeMode). Read ONLY by
  // generateTournamentLineup; absent or unrecognised = "balanced".
  playingTime?: PlayingTimeMode;
  // Mid-game removal regeneration. When `fromInning > 0`, the engine pre-fills
  // innings `0..fromInning-1` from `currentLineup` and seeds its per-player
  // state from those placements, so the catcher 2-inning cap / P-cap / OF
  // rotation / fairness carry across the rebuild.
  fromInning?: number;
  currentLineup?: Inning[];
  [key: string]: unknown;
}

// Top-level engine return type. Most fields are optional because failure
// paths populate `error` only.
// One planned tournament substitution: `in` enters at `inning` replacing
// `out` at `position`; the starter returns at `returnInning` (null when the
// game is too short for a return stint). In the starter-first playing-time
// modes these are read back off the finished grid (describeSubstitutions):
// `in` comes off the bench at `position`, `out` goes to it, and
// `returnInning` is the inning `out` is next on the field.
export interface TournamentSubstitution {
  inning: number; // 1-based
  returnInning: number | null; // 1-based
  position: string;
  in: SlimPlayer;
  out: SlimPlayer;
}

// The tournament-mode plan layered on top of the innings grid: the starting
// nine at their best spots, the scripted sub windows, and the ranked relief
// options (pitch-count eligibility included) for mid-game pitching changes.
export interface TournamentPlan {
  starters: Record<string, SlimPlayer>;
  substitutions: TournamentSubstitution[];
  reliefOptions: Array<{
    id: PlayerId;
    name: string;
    number?: string | number;
    status: "ready" | "resting" | "maxed";
    recentPitches?: number;
    daysUntilReady?: number | null;
  }>;
}

export interface EngineResult {
  lineup?: Inning[];
  battingLineup?: SlimPlayer[];
  error?: string;
  details?: string[];
  // Present only when generateTournamentLineup built the result.
  tournament?: TournamentPlan;
  // True when the engine couldn't schedule strict season-fairness and fell
  // back to one-game balance. `fairnessRelaxedReason` is the human-readable
  // blocker that defeated the strict pass; `fairnessRelaxedType` is the raw
  // dominant failure type (e.g. "bench-schedule-impossible") for logging.
  fairnessRelaxed?: boolean;
  fairnessRelaxedReason?: string;
  fairnessRelaxedType?: string | null;
  [key: string]: unknown;
}
