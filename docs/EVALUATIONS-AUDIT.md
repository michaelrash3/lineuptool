# Evaluations & Tryout Grades — Audit & Feature-Gap Analysis

_Audited 2026-07-05 against `main` (#504). Feature dispositions in §4 are the
auditor's **recommendations**, pending the coach's sign-off — unlike
`FINANCES-AUDIT.md`, they have not yet been reviewed with the coach._

Companion to `docs/FINANCES-AUDIT.md`, same shape: (1) what the Evaluations
area does today, (2) defects and risks found in the implementation, (3) a
coach-centered feature-gap check against comparable products (TeamSnap,
GameChanger, SportsEngine, scouting tools). Each gap carries an explicit
disposition so follow-up PRs can cite this doc.

_Updated Dec 2026: a team now has one coach. Assistant coaches, their grading
screen and the head/assistant blending this audit originally described are
gone, and §1–§3 below describe the app as it stands._

The concurrency-clobber class that dominated the finances audit (finding 3.2)
is **already fixed here** — `saveTeamEvaluation` / `deleteEvaluation` write one
doc per round, and tryout grades are written one leaf per kid. This audit is
therefore lighter on data-loss findings and leans on server-side authorization,
legacy-data hygiene, maintainability, and test coverage.

---

## 1. Scope and architecture constraints

Like the rest of the app, evaluations are assembled client-side under the team
doc (`artifacts/{appId}/public/data/teams/{teamId}`):

- **`evaluationEvents`** — the roster-eval rounds, one doc each in the
  `evalRounds` subcollection, assembled into this array by `TeamProvider`.
  Each round: `{ id, date, createdAt, coachRole: "Head", evaluatorId,
evaluatorName, grades: { [playerId]: GradeMap }, label? }`. Types at
  `src/types.ts` (`EvaluationEvent`, `GradeMap`).
- **`tryoutSessions`** — date-grouped tryout grades, separate from roster
  rounds: `{ id, date, signupIds[], gradesByEvaluator: { [uid]: { coachRole,
grades: { [signupId]: GradeMap } } } }`, folded on read from the team doc's
  `tryoutGradeEntries` map (one leaf per kid). Legacy tryout grades that lived
  as `evaluationEvents` carrying a `tryoutSignupId` were moved into sessions by
  the v11 schema step.
- One authenticated role: the team's coach. No player/parent users. Data
  written by older versions can still hold evaluations filed by assistant
  coaches; they are left out wherever stored data enters the app and deleted by
  the owner's app (`src/utils/coachEvaluations.ts`, and **One coach per team**
  in `docs/ARCHITECTURE.md`).

**Core files**

| File                                      | Role                                              |
| ----------------------------------------- | ------------------------------------------------- |
| `src/screens/EvaluationTab.tsx`           | Eval dashboard                                    |
| `src/hooks/useEvaluationCrud.ts`          | save/delete round persistence (one doc per round) |
| `src/utils/evaluations.ts`                | Cadence, seeding (pure, unit-tested)              |
| `src/utils/tryouts.ts`                    | Tryout-session normalize + grades (pure)          |
| `src/utils/coachEvaluations.ts`           | Which stored evaluations are the coach's (pure)   |
| `src/components/EvalGradeCard.tsx` (~300) | Shared per-player grade card                      |

## 2. What the Evaluations area does today

Substantially complete for a cadence-driven eval workflow:

- **Dashboard** (`EvaluationTab`) — create/edit rounds, per-player grade
  cards grouped by category tab (Hitting/Fielding/… + Kid-Pitch Pitching/
  Catching add-ons), round picker, objective stat hints per category
  (`evalStatHint`, `evaluations.ts:21`), "Save as New Round" vs a two-tap
  overwrite confirm (`EvaluationTab.tsx:1648`), and per-round delete.
- **Sub-panels** (inline in EvaluationTab): `RosterDecisionsPanel`
  (strong/fit/watch/younger buckets + pitcher-premium scoring),
  `InsightsPanel`, `RoundComparisonView` (two-round diff), `GradeChipRow`,
  `EvalTrendPage` (per-player trend across rounds).
- **Cadence** — `evalPromptStatus(team, uid)` (Feb 1 preseason + monthly
  first-of-month, ±3-day window) drives the "eval due" badge.
- **Tryout grades** — date-grouped sessions, grades keyed by signup id;
  `combinedTryoutGradeForSignup` is the coach's grades for a signup at one
  tryout, `unifiedTryoutGradeForSignup` averages a kid's tryouts.
- **Scoring** — `getCombinedGrades` (`src/lineupEngine/grades.ts`) reads the
  coach's most recent roster round and overlays the stat-derived grades.
- **Migrations / seeding** — `restampEvalDueDates` snaps existing rounds onto
  cadence due dates and de-dupes per (evaluator, date); the
  `EVAL_SCHEMA_VERSION` ladder (v1→v3 wipe, v2→v3 halve 1–10→1–5, v3→v4
  positive positions) runs on read (see `docs/ARCHITECTURE.md`);
  `buildPreseasonSeedRound` seeds the new season from returning players' latest
  grades + promoted tryouts' tryout grade.

- **Per-team categories** — the default catalog is a starting point, not a
  cage: the coach renames any category, hides one this team doesn't grade,
  and adds its own from Settings → Evaluations. Resolution + the back-compat
  contract live in `src/utils/evalCategories.ts`; the team doc carries
  `evalCategoryOverrides` + `evalCustomCategories` (absent = the stock catalog,
  byte-for-byte).

What it deliberately does **not** do: no video/photo attachments, no
parent/player-facing eval view, no external scout sharing.

## 3. Audit findings

| #   | Severity   | Area            | Finding                                                                                                                                       |
| --- | ---------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Medium** | Security        | `evaluationEvents` was one array any account listed on the team could read, rewrite or delete whole                                           |
| 2   | Low        | Data hygiene    | Legacy tryout grades on `evaluationEvents` are folded into sessions on every read but never migrated off — permanent dual storage + doc bloat |
| 3   | Low        | Correctness     | Compounding `Math.round` in the tryout grade                                                                                                  |
| 4   | Low        | Maintainability | `EvaluationTab.tsx` is a ~2,920-line file with 7 inline sub-components + 8 module-level helpers                                               |
| 5   | Low        | Test coverage   | Most eval components were untested (RosterDecisions, Insights, RoundComparison, EvalTrendPage)                                                |

### 3.1 `evaluationEvents` is not authorization-scoped — Medium (fixed)

Rounds lived in one `evaluationEvents` array on the team doc, and
`firestore.rules` put no constraint on that field: every account listed on the
team could read every round and rewrite or delete the whole array directly
through the SDK, whatever the UI showed them.

**Resolved**, in two steps. Rounds first moved off the shared doc into the
`evalRounds` subcollection, one doc each, with the legacy array dropped and
ratcheted so it can never come back (`docs/eval-authz-design.md`). Then teams
became single-coach: only the coach can read or write a team's private data at
all, rounds included. A new round must still carry the writer's own uid as
`evaluatorId`.

### 3.2 Legacy tryout-grade dual storage — Low (fixed)

`normalizeTryoutSessions` (`tryouts.ts:199`) folds every `evaluationEvents`
entry carrying a `tryoutSignupId` into the session map on **every read**, but
nothing ever writes those legacy events back out of `evaluationEvents`. On a
team that graded tryouts before `tryoutSessions` existed, the grades live in
two places forever, re-normalized on each render and re-counted toward the 1 MB
doc cap. **Fix direction:** a one-time migration (mirror `restampEvalDueDates`)
that moves `tryoutSignupId` events into `tryoutSessions` and drops them from
`evaluationEvents`, guarded by a schema-version bump.

**Resolved:** exactly that migration shipped as the v11 schema step —
`migrateLegacyTryoutGrades` (`src/utils/tryouts.ts`) folds `tryoutSignupId`
events into `tryoutSessions` once and drops them from the events list, guarded
by the `EVAL_SCHEMA_VERSION` bump to 11 (see the migration ladder in
`docs/ARCHITECTURE.md`; unit-tested in `src/utils/tryouts.test.ts`).

### 3.3 Compounding rounding in the tryout grade — Low (fixed)

`combinedTryoutGradeForSignup` rounded an intermediate average and then
rounded again — two rounding passes over integer grades, which could drift a
grade point from the true average.

**Resolved:** means are kept raw and rounded exactly once, at the end
(unit-tested in `src/utils/tryouts.test.ts`). A signup's tryout grade is now
the coach's grades alone; `src/utils/tryouts.coachOnly.test.ts` pins that a
tryout which only ever held the coach's grades scores exactly as before.

### 3.4 EvaluationTab monolith — Low (maintainability)

`EvaluationTab.tsx` was ~2,920 lines: the main component (~1,190 lines) plus
`memo`'d sub-components (`RosterDecisionsPanel`, `InsightsPanel`,
`RoundComparisonView`, `GradeChipRow`, `EvalTrendPage`, …) and 8 module-level
helpers (`pitcherPremium`,
`avgUniversal`, `computeFlags`, `sanitizeGrades`, `formatRoundName`,
`DEFAULT_GRADES`, …). The sub-components have clean seams (each is `memo`'d with
an explicit props interface), so an extraction into `screens/evaluation/*` +
`utils/evalScoring.ts` is low-risk and unblocks focused testing. **This is the
subject of the split PR that follows this audit.**

### 3.5 Test coverage gaps — Low

`EvaluationTab.test.tsx` covered the dashboard shell, save labeling, and the
two-tap overwrite. Untested: `RosterDecisionsPanel` (the bucketing + pitcher-
premium math is the highest-value untested logic), `InsightsPanel`,
`RoundComparisonView`, `EvalTrendPage`.
Extracting the scoring helpers (3.4) makes them unit-testable without rendering
the whole tab.

**Resolved:** the extracted eval sub-components now have render/behavior tests
(`screens/evaluation/panels.test.tsx`, `RosterDecisionsPanel.test.tsx`,
`EvalTrendPage.test.tsx`) covering the four roster-decision buckets + card→trend
wiring, the round-over-round Insights flags, the side-by-side comparison deltas,
and the trend modal's empty / single-eval / own-rounds-only states. The scoring math itself was unit-tested in
`utils/evalScoring.test.ts` (#507).

### 3.6 Roster-decision eval cutoffs on the wrong scale — Medium (fixed)

Found while writing the 3.5 tests: `RosterDecisionsPanel` fed
`currentEvaluationScore100` — a **0–100** score (a percentage of the grading
ceiling) — into a variable named `latestEvalAvg` and then compared it against
**1–5**-scale cutoffs (`>= 3.3`, `< 2.8`, `<= 2.5`), plus an `evalDelta` against
`0.2`/`0.5`. On the 100 scale those below-bar branches were unreachable (a real
score never dips to ≤ 2.5), so the absolute eval signal read as _always above
bar_: the "Cut / Drop a Division" age branch could never fire on eval, and the
trend was almost never "flat".

**Fixed (scale):** the value is renamed `latestEvalScore` and the cutoffs moved
onto the same 0–100 percentage scale (the ×20 equivalents, as named constants):
`EVAL_ABOVE_BAR = 66`, `EVAL_BELOW_BAR = 56`, `EVAL_FLAT_BAND = 4`,
`EVAL_STRONG_IMPROVE = 10`. The composite grading score and its display were
already correct; only these advisory bucket cutoffs were mis-scaled.

**Refined (fluid cut):** the first scale fix left the "Cut / Drop a Division"
recommendation firing on an _absolute_ score bar (`<= 50`). Cut decisions should
be **fluid** — relative to the team's own standard-deviation cut line — so the
over-matched call was moved into the relative-cut pass alongside the Cut
Candidate line: among players below that line, the ones playing up (and not on
the rise) are Cut / Drop a Division, the rest are Cut Candidates.

**Refined again (absolute floor):** a purely-relative line has a hole — a
uniformly-weak team has no spread, so it would clear _everyone_, which isn't
fair. So the cut line is now a **hybrid**: a player is flagged if they are more
than one SD below the team mean **OR** below an absolute competitive floor
(`CUT_FLOOR_SCORE = 40/100`, tunable). The relative line catches the weakest on a
strong team; the floor catches genuinely-weak players when there's no spread; a
solid, tightly-bunched team trips neither and flags nobody. Tests pin all three:
a weak playing-up kid among strong teammates is dropped (relative); a uniformly-
weak team still surfaces its weakest (floor); a uniformly-average team flags
nobody.

## 4. Coach feature-gap check

Benchmark: what an eval/scouting workflow in TeamSnap, GameChanger, or a club
scouting sheet offers that this doesn't. Feasibility judged against §1.

**Shipped:** Eval export is done — a round's grade grid downloads as CSV (#514)
for spreadsheets and as a formatted, landscape PDF grade grid for a printable
staff/board handout (lazy `jspdf`, mirroring `feeSheetPdf`).

### Recommend approving

| Feature                        | Why coaches want it                                                              | Feasibility                                                                                                                                     |
| ------------------------------ | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **Eval export (PDF/CSV)**      | Share roster decisions with a coaching staff / club board at season's end.       | **Shipped** (#514). Lazy-jspdf pattern (`src/finances/feeSheetPdf.ts`) over a round's grade grid, plus a CSV. Pure client change.               |
| **Per-team custom categories** | Different orgs weight different tools; categories were fixed by pitching format. | **Shipped** — see §4.1. `evalCategoryOverrides` + `evalCustomCategories` on the team doc feed every category selector; no migration was needed. |

### 4.1 Per-team categories — what shipped, and what was cut

**Shipped.** The coach edits the team's grading list in Settings →
Evaluations: rename any category into their own words, hide one this team
doesn't grade, add its own (capped at 8), and delete an added one that no round
has graded yet. Stored as two optional team-doc fields —
`evalCategoryOverrides` (`{ [id]: { label?, hidden? } }`) and
`evalCustomCategories` (`[{ id, label, group, description? }]`). It flows
through the grading UI, the per-round and combined scoring
(`totalScoreParts` / `currentEvaluationScore100` / `getCombinedGrades`),
round-over-round insights, comparison and trend views, the development plan and
report, the season report / awards deltas, and both exports (CSV + PDF).

**The back-compat contract** is written out at the top of
`src/utils/evalCategories.ts` and pinned by
`src/utils/evalCategories.backcompat.test.ts` against a rich legacy fixture
(schema-v7 grade keys, the coach's latest round, a seeded Preseason round, a
tryout round, pitcher / catcher / dual-role / never-graded kids) with FROZEN
expected numbers. In short:

1. **An unconfigured team is byte-identical.** With no config, every resolver
   returns the same array reference it was handed and every scorer gets an
   empty extras list. `resolveEvalCategories(base) === base` is the contract,
   not an optimization.
2. **Ids are forever; renames are display-only.** A rename writes a label
   override and never touches the id, so no migration exists or is needed.
3. **Hiding is forward-only.** A hidden category leaves the grading UI and the
   new-round seed; it stays in scoring, stays on every history surface
   (which resolve with `includeHidden`), and no stored grade is ever deleted.
   Because every scorer already reads a missing category as the neutral 3,
   hiding is score-neutral by construction.
4. **Custom categories score per-round, never retroactively.** A category
   counts only for rounds that actually carry a grade for it, entering the
   numerator and the denominator together — so a round saved before the
   category existed keeps its score forever. A custom category with graded
   history cannot be deleted at all; the Settings panel only offers Hide.

**Opt-in preset, not a default change.** The stock catalog is unchanged for
every team. Kid-pitch teams are offered a one-click starter set of the two
pitching intangibles a box score can't see — Mechanics and Fields the Position
(`KID_PITCH_CATEGORY_PRESET`) — added as ordinary custom categories the coach
can then rename or hide. Velocity/Strikes/Off-Speed are already stats-graded
and Composure is already universal, so the preset deliberately adds only what
is genuinely missing.

**Cut, honestly:**

- **Per-category weights are not editable.** Every added category scores at a
  fixed `CUSTOM_EVAL_CATEGORY_WEIGHT` (1.5, between Speed and Approach), and
  the built-in weights stay where they are. Editable weights are a real
  feature — they need a UI, a sane normalization story, and their own
  back-compat argument about restating history — and belong in their own PR.
- **The tryout card is untouched.** `TRYOUT_GRADE_CATEGORIES` is a separate,
  deliberately tiny list (see §2); custom categories are roster-eval only, so
  tryout scoring is unchanged.
- **The Stats tab's Total Score column is unchanged.** That number is the
  engine's fixed cross-team scale, not the eval composite; it keeps the stock
  catalog on purpose.
- **Custom categories are always a 1–5 grade.** No custom measurement fields
  (the `mph` input kind stays exclusive to Pitch Velocity).
- **New categories never appear on the mph/data-driven paths.** A custom
  category is never `dataDriven`, so nothing tries to derive it from stats.

**Observed while wiring this (pre-existing, since fixed):**
`sanitizeGrades` used to clamp EVERY catalog id into 1–5, including the `mph`
measurement `pitchVelo` — so "Copy From Last Round" turned a 44 mph reading into
`5`. Measurement categories are now exempt from the grade clamp
(`src/utils/evalScoring.ts`).

### Considered, recommend not planning

| Feature                                   | Note                                                                                                                                |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Parent/player-facing eval summary         | Coach evals are deliberately private; the trusted-coach model (§3.1) assumes no player reads. Declined.                             |
| Video / photo attachments on a grade      | No Cloud Storage (Spark), 1 MB doc cap. Poor fit — same call as finances receipt photos.                                            |
| External scout share link                 | Would need the anonymous-portal + `teamPublic` mirror pattern; exposes private evals. Declined.                                     |
| Weighted composite / auto-ranking overall | `RosterDecisionsPanel` buckets already approximate this; a single "overall score" invites over-trust in a subjective 1–5. Declined. |

## 5. Roadmap

Recommended order (each an independent PR); all five have since shipped:

1. **Test the eval sub-components** — cover `RosterDecisionsPanel` scoring,
   `RoundComparisonView`, `EvalTrendPage`, plus `AvailabilityTab` and
   `components/PlayerProfilePage.tsx` (the last untested surfaces). Do this **before** the
   split so the refactor is guarded. **Done** — see 3.5's resolved note;
   `AvailabilityTab.test.tsx` and `PlayerProfilePage.test.tsx` landed too.
2. **Split `EvaluationTab.tsx`** (finding 3.4) — extract the 7 sub-components
   into `src/screens/evaluation/` and the scoring helpers into
   `src/utils/evalScoring.ts`. Pure refactor, no behavior change. **Done** —
   both live at those paths.
3. **Rules test pinning `evaluationEvents` behavior** (finding 3.1) — assert
   what the rules allowed at the time, so any future tightening is a
   deliberate, tested change. **Done, then overtaken** — the tightening itself
   shipped (the `evalRounds` subcollection and coach-only access, see 3.1's
   resolved note), and `firestore-tests/rules.test.ts` now pins the fixed
   behavior, including the legacy-array ratchet.
4. **Legacy tryout-grade migration** (finding 3.2) — schema-versioned one-time
   move off `evaluationEvents`. **Done** — the v11 `migrateLegacyTryoutGrades`
   step (see 3.2's resolved note).

5. **Per-team eval categories** (§4, approved but long unshipped) — rename /
   hide / add categories from Settings, with a written back-compat contract so
   years of saved rounds keep their exact numbers. **Done** — see §4.1 for what
   shipped and what was deliberately cut.

Opportunistic (bundle when touching the code): single-pass tryout rounding
(3.3) — **done**, rounds once at the end. The `sanitizeGrades` mph-clamp bug
noted at the end of §4.1 is **done**. Still open: editable per-category weights.

Everything in "not planning" stays out of scope until a coach reopens it.

## 6. Hitting recalibration (Nov 2026)

**Why.** The coach flagged a disconnect: OBP is the biggest hitting
signal in youth baseball, but it barely moved the score. It was one fifth of
a 1–10 offensive score that was rounded to a whole number, so two kids with
.350 and .550 OBP over 60 PA scored the same. Walks weren't imported at all,
strikeouts weren't used, and a default Power grade of 3 saved into every new
round sat in front of the player's real stats wherever a round was scored
directly (the eval card and Roster Decisions).

**What hitting is now** (`lineupEngine/grades.ts`, `totalScore.ts`):

- Approach (hand-graded, weight 2.5) is the coach's half: swing decisions.
  The stats grade the results in three stat-only parts. **On-base** is OBP,
  or (H + BB + HBP) / PA. **Contact** is strikeout avoidance (SO / PA), plus
  C% and QAB%; AVG is dropped. **Power** is extra bases per PA plus ISO and
  Hard%.
- The weights depend on the tier (`hittingTier`), from the team's age group
  and pitching format. Each tier sums to 6.5, so hitting keeps about 39% of
  the score, `TOTAL_SCORE_MAX` stays 115, and every cut line keeps its
  meaning.

  | Tier                  | On-base | Contact | Power |
  | --------------------- | ------- | ------- | ----- |
  | Machine / coach pitch | 2.25    | 3.5     | 0.75  |
  | Kid pitch through 12U | 4.0     | 1.75    | 0.75  |
  | Kid pitch 13U+        | 3.0     | 1.5     | 2.0   |

- At kid pitch through 12U a walk or HBP counts as an extra base, like a
  double, which is the coach's read of the run value at 9–11U. At machine and
  coach pitch, on-base is hits only, because errors aren't reliably scored
  there.
- Each part is shrunk by sample size, confidence = PA / (PA + k), with
  k = 35 / 20 / 60 PA for on-base / contact / power. Stats count about
  halfway at ~35 PA, as the coach chose. Power starts from a tryout exit-velo
  grade when there is one, instead of dropping it after one at-bat.
- Stats come first, and a stored value is only the fallback. New rounds no
  longer seed the data-driven categories (Power, Glove, Arm).
- The GameChanger import now reads BB, HBP and SLG, and prefers QAB% over the
  QAB count. The season blend (`getEffectiveStats`) weights by PA and no
  longer counts a stat missing from a past season as 0.
- A kid with no stats is now exactly neutral (60/100). The old offensive
  slot's neutral sat below the grades' neutral, so no-stats kids move
  58 → 60. The frozen back-compat record was regenerated with that note.

**Batting order and Roster Decisions (follow-up).** Both now use the same
idea, through `hittingRates` / the profile's `battingValue` in
`lineupEngine/profile.ts`. The batting value is
100 × (1.8 × OBP + bases per PA) / 2.8. Both inputs are shrunk toward the
tier's average by sample size, and a walk counts as two bases through 12U
kid pitch. The order's leadoff, contact, power and overall scores read
shrunk on-base, strikeout and ISO rates plus the coach's Approach grade, and
no longer use RBI or home-run totals, which just grow with games played. The
NKB 6U–8U "big bat" slots read the batting value instead of raw OPS. Roster
Decisions compares each kid's batting value to the team average and counts
only kids with 15+ PA, replacing the raw OPS ratio, which had no minimum.

**Hitting trends.** The development trends (`playerDevelopment.ts`
`battingTrend`) and the Stats tab's Recent Form used to call a kid hot or
cold from AVG over the last 3 games against ±.020. At about 10 PA that's
noise. Both now go through `utils/hittingForm.ts`:

- They compare on-base percentage, falling back to AVG and then QAB% only
  when a game line can't give on-base, with the same basis on both sides.
  On-base comes from H + BB + HBP when walks were imported, and from the
  line's own OBP otherwise. Lines imported before walks were read still
  carry that OBP.
- A move counts only when it beats one standard error of the difference for
  the trips on each side, with a .050 floor.
- The development trend compares the second half of the season's games
  against the first half (10+ trips each). Recent Form compares the last 3
  games against the games before them (8+ and 10+ trips), falling back to
  the season line when earlier games weren't imported one by one.
- Scrimmages are left out of both.
