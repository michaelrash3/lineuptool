# Architecture

This document describes how the Lineup Tool client is structured, what shape the Firestore data takes, and where the load-bearing pieces live. It's the orientation reference for anyone (human or AI) opening the codebase for the first time.

## Data model

The app uses Firebase Auth (Google + email-link) and three Firestore namespaces under a fixed `artifacts/{appId}` prefix. `appId` defaults to the literal string `"baseball_lineup_v1"` (overridable via a host-injected `window.__app_id`; see the bottom of `src/firebase.ts`).

### `artifacts/{appId}/public/data/teams/{teamId}`

The team's settings document: identity and ownership (owner, members), branding, engine settings, and the remaining team-wide state (practices, tournaments, tryout grades, finances, drill library, lineup templates, depth chart, awards). The high-growth data does **not** live here any more — games, players, eval rounds, tryout signups/interest leads and the player-info/availability submissions are one document per entry in subcollections under this doc (see `docs/firestore-data-migration.md`), and `TeamProvider` assembles them back into `teamData.games`, `teamData.players`, … so screens still read one team object. The full shape is defined by `DEFAULT_TEAM_DATA` in `src/constants/ui.ts`.

Key fields:

| Field                                                            | Type               | Purpose                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                                                           | string             | Display name                                                                                                                                                                                                                                                                                             |
| `ownerId`                                                        | string (uid)       | The coach. A team has one; nobody else can read or write its private data                                                                                                                                                                                                                                |
| `members`                                                        | string[]           | Only ever `[ownerId]`. Kept because the coach's team list is found by querying it                                                                                                                                                                                                                        |
| `primaryColor` / `secondaryColor` / `tertiaryColor`              | `#rrggbb`          | User-customizable team palette (Settings → Team Colors). The active team's triplet is pushed to CSS custom properties at runtime, so every `--team-primary` consumer updates reactively.                                                                                                                 |
| `logoUrl`                                                        | string             | Team logo, stored inline as a downscaled/compressed data URL (see Images below). Old teams may still hold a legacy Cloud Storage URL, which keeps rendering.                                                                                                                                             |
| `teamAge`, `leagueRuleSet`, `defenseSize`, `pitchingFormat`      | enums              | Engine inputs                                                                                                                                                                                                                                                                                            |
| `players` (subcollection)                                        | one doc per player | Roster — each entry carries `stats`, `pitching`, `comfortablePositions`, `restrictions`, `playerStatus` (no photo; see Images below). Also holds tournament subs, flagged `isSub` (see Tournament subs below). Lives in `teams/{teamId}/players/{playerId}` (Phase 3b)                                   |
| `games` (subcollection)                                          | one doc per game   | Schedule + lineups + final box scores, in `teams/{teamId}/games/{gameId}` (Phase 3a). Slimmed before persistence (see `slimGame` in `src/utils/helpers.ts`) so embedded player objects stay `{id, name, number}`.                                                                                        |
| `evaluationEvents`                                               | object[]           | **Dropped legacy field.** Eval rounds now live one doc each in the `evalRounds` subcollection and are assembled client-side into `teamData.evaluationEvents` by a subscription in `TeamProvider`; the rules ratchet the array so it can be removed but never recreated (see `docs/eval-authz-design.md`) |
| `evalSchemaVersion`                                              | number             | Bumped when the schema changes; clients migrate on read                                                                                                                                                                                                                                                  |
| `tryoutsOpen`, `tryoutsPhase`, `tryoutShareId`, `tryoutSessions` | tryouts state      | Drive the public portal and hold tryout grades. Signups and interest leads are per-entry docs in the `tryoutSignups` / `interestSignups` subcollections (Phase 1)                                                                                                                                        |
| `pastSeasons`                                                    | object[]           | Stat history surviving `advanceSeason`                                                                                                                                                                                                                                                                   |
| `lineupTemplates`                                                | object[]           | Saved presets (≤10). Slimmed like games on every write — a template straight off the engine was ~330 KB                                                                                                                                                                                                  |

### Tournament playing time

One more engine input, read only by the Tournament (USSSA) generator (`generateTournamentLineup` in `src/lineupEngine/tournamentPlan.ts`); Rec games ignore it. `team.tournamentPlayingTime` holds the team's default and `game.playingTime` an optional per-game override (absent or `""` = follow the team); `buildEngineInput` in `src/hooks/useLineupActions.ts` resolves the two into `EngineInput.playingTime`. The value is a `PlayingTimeMode` (`src/types.ts`): `balanced` (the default, and what an absent or unrecognised value means) rotates the whole roster through the bench as evenly as it can; `min2` and `min1` keep the starting lineup on the field and give every bench player at least two / one innings in the field, in one unbroken stint in the middle of the game, sitting the weakest starters to make room; `starters` plays the starting lineup every inning and uses a bench player only when it has to (a catcher handoff nobody on the field can take, a starter not cleared for any open spot). In every mode the first inning is the starting lineup, the pitcher never sits, and the catcher follows the catcher policy. When a guarantee can't be met (a bench player cleared for no open spot, or more bench players than innings to give) the engine says so in `warnings` rather than failing, and falls back to `balanced` when the bench is too deep to promise anything.

**Mid-game.** The same generator continues a game that is under way: pass `fromInning` and `currentLineup` (the convention `generateLineup` already uses) and innings `0..fromInning-1` come back exactly as given, with only the rest planned. The lineup on the field becomes the starting lineup for those innings — the pitcher and catcher of the last fixed inning, then the coach's held spots (`stickyOverridesById`, i.e. `game.manualLocks`), then each first-inning starter still in the game; a starter who has left (`currentGame.midGameRemovals`) hands his spot to whoever took it in the inning he left. What already happened counts: innings a bench player has fielded come off what he is owed, a starter's sits count toward his cap, innings caught count against the catcher cap, and anyone who has pitched or caught in the game is under the same-day pitch/catch rule. Both in-game re-plans use it — `removePlayerMidGame` in `src/hooks/useLineupActions.ts` and `replanAfter` in `src/screens/InGameView.tsx` — but only for a Tournament game on `min2`, `min1` or `starters`; `balanced` Tournament games and Rec games still re-plan with `generateLineup` (competitive / fair-play), and that engine is also the fallback when the planner returns an error. A removal saves the continued plan in `game.tournamentPlan`. A sub sent in "for the rest of the game" is recorded in `game.staysInIds` (his spot is in `manualLocks`; `heldSubIds` in `src/lineup/inGameSwap.ts` decides which holds are live) and passed as `staysInIds`: he never sits, never changes spot, and is the last choice for catcher. With one held, both re-plans use this generator in `balanced` too. A one-inning sub made in the first inning puts the replaced starter in `manualLocks`, because the first inning is where the planner reads the starters from.

### Backups

There is no server-side backup: `exportBackup` hands the coach the whole team as one JSON file and stamps `team.lastBackupAt`. `src/utils/backupReminder.ts` decides when Home asks for a new one (14 days with a game, practice or evaluation since, else 60; never on game day), and `src/screens/home/BackupReminderCard.tsx` shows it once games, players and signups have all loaded. "Not now" is kept per team in `localStorage`. The automatic snapshots before Advance Season, Restore and Delete Team do not count as a backup, and a restore ignores the file's own `lastBackupAt`.

### Tournament subs (guest players)

A coach who picks up a guest player for one tournament weekend should not have to put them on the roster. Subs are therefore stored **in the same `players` array** as everyone else, flagged with two fields (`src/types.ts`):

| Field              | Type     | Purpose                                                       |
| ------------------ | -------- | ------------------------------------------------------------- |
| `isSub`            | boolean  | Marks the entry a guest. Absent/false on every roster player. |
| `subTournamentIds` | string[] | Ids of the `tournaments` entries this sub was brought in for. |

One array rather than two, because the alternative means teaching the lineup engine, the lineup grid, the in-game swap model, the pitch-count math and every PDF generator about a second player source. Instead the rule is inverted, and lives in `src/utils/subPlayers.ts`:

- **Game-day surfaces ask `playsGame(player, gameId, tournaments)`** — true for every roster player, and for a sub only when `gameId` is in one of their tournaments' `gameIds`. Applied in `UIProvider`'s attendance defaults, `useLineupActions` (both engine pools), the Game Day Attendance grid, the Starting Pitcher picker, the in-game relief pool, and the What-If sandbox. It is deliberately _not_ attendance-based: an attendance map carried over from another game must not let a sub drift onto the rest of the schedule.
- **Season-long surfaces ask `isRosterPlayer(player)`** — false for subs and for departed players alike. This replaced the bare `!isDepartedPlayer(p)` test at every season-long call site, so behavior for teams with no subs is unchanged. Roster tab and cap, roster integrity, stats, evaluations, development, practices, availability, Player Info, team fees, tryout projections, season report, awards, roster CSV/PDF exports.
- **A sub's stats are never discarded.** Their stats and pitching log live on the player record, so a returning guest is ADDED to the next tournament (`addSubToTournament`) rather than re-created — a second row for the same kid would show the rest rules a fresh arm and under-count a real weekend workload. `advanceSeason` carries subs forward too, archiving their season line to `pastSeasons` exactly like a roster player; the rollover wipes `tournaments`, which leaves the attachment stale and makes them inert for games (`playsGame` resolves nothing) while keeping the record. They stay findable under **Tournament Subs** on the Roster tab, outside the roster list, the Active count and the cap. The only path that deletes a sub is the explicit, confirmed, undoable "Remove sub" on their last tournament.

Subs are managed from their tournament's detail page (`TournamentSubsPanel`): "New sub" mints one at `/schedule/tournaments/:tournamentId/subs/new`, "Add past sub" reuses a guest the team has had before. The Roster tab lists them read-only under Tournament Subs and links through to their profiles. Removing a sub still attached elsewhere just detaches them; the last detachment runs the full `removePlayer` cascade so they leave the lineups, attendance and pitch plans they were written into — and the confirm says plainly that their record and stats go with it.

### `artifacts/{appId}/users/{uid}/settings/teams`

Per-user selector document: which teams this user belongs to and which one is active. Written when a team is created, joined, switched, or left.

```ts
{ teams: { id, name }[], activeTeamId: string }
```

### `artifacts/{appId}/public/data/teamPublic/{teamId}`

A **sanitized public mirror** of the team, maintained by the coach client. The
Tryouts Portal is an anonymous-auth surface, but Firestore rules grant read
access per _document_, not per field — so letting the portal read the full team
doc would expose evaluations, other families' contact info, and member UIDs.
Instead the portal reads this mirror, which carries only branding +
tryout config. The projection (the allowlist) is `buildPublicMirror` in
`src/utils/helpers.ts`: `name`, the color triplet, `logoUrl`, `currentSeason`,
`teamAge`, `tryoutsOpen`, `tryoutsPhase`, `tryoutShareId`, `tryoutDateSlug`,
`tryoutDates`. It **never** contains roster, schedule, evaluations, signups,
members, or ownerId.

Parent-form links resolve through `artifacts/{appId}/public/data/portalLinks/{slug}`
(`{ teamId }`) — a create-once, get-only doc owned by the team's coach — and
then this mirror **by id**, so another team can't hijack a link by publishing a
mirror with the same share id (`resolvePortalTeam` in `src/utils/portalLinks.ts`;
rollout phases in `docs/firebase-rules-rollout.md` §10). The mirror itself is
**get-only**: it can be fetched by id but never listed or queried.

When the coach turns on **Show game and practice days on the form**
(Availability tab, `team.availabilityShowsSchedule`), the coach client also
publishes `artifacts/{appId}/public/data/portalSchedules/{slug}`:
`{ teamId, gameDays, practiceDays, updatedAt }`, bare `yyyy-mm-dd` dates for the
next ~6 months and nothing else (`buildPortalSchedule` in
`src/utils/portalSchedule.ts`). It is deliberately **not** in the mirror: the
mirror is fetched by team id, which isn't a secret the way the form link is
(and the mirror was listable when this shipped). This doc is get-only by its link, writable only by the
coach under the team's current share id **and** its owned `portalLinks` doc
(so a team that copies another's share id can't squat it), and is deleted when
the coach turns the option off, turns Availability off, or rotates the link.

#### Calendar subscription feed

When the coach creates a **calendar link** (Schedule tab), the team doc
gets a `calendarFeedToken` (24 random bytes) and
the coach client publishes
`artifacts/{appId}/public/data/calendarFeeds/{teamId}.{token}`:
`{ teamId, ics, updatedAt }`, where `ics` is the finished calendar text for the
whole season — opponents, dates, times and fields, nothing about players
(`buildCalendarFeedIcs` in `src/utils/calendarFeed.ts`). `useCalendarFeed`
republishes it from the coach's open app when the schedule changes, and only
once the games on screen are server-confirmed, so a stale local cache can't
roll subscribers back.

Calendar apps subscribe to `/api/calendar?feed={teamId}.{token}`
(`api/calendar.js`, a Vercel function), which fetches that one doc over
Firestore's REST API and returns the text as `text/calendar`, cached at the
edge for five minutes. It holds no credentials: this doc is the **one read in
the rules that needs no sign-in**, because a calendar app polling a link can't
sign in. The token stands in for it — `get` only (ids can't be listed), visible
only to the team's coach, and the team id in the doc id means no other team
can publish under it. A token is only ever retired together with its feed:
turning the link off deletes the doc and clears the token in **one commit**,
deleting the team deletes the doc and the team doc in one commit, and the
rules refuse either write while the feed still stands (`retiredFeedGone`). As
two writes, the app open on another device could republish in between and strand a
public doc under a token nobody remembers. A link created later is a
different one. Rollout notes in
`docs/firebase-rules-rollout.md` §11.

The mirror is upserted by an effect in `TeamProvider`
(`src/providers/TeamProvider.tsx`) whenever the
coach's active team changes a mirrored field; a JSON guard skips no-op writes,
and the first snapshot backfills the doc for teams created before the mirror
existed. Signups still write to the real team doc by id — those updates don't
require client read access, so they work without exposing the doc.

### Images

The team doc (settings + the team-wide state above) has a 1 MB cap, which is the
binding storage constraint and inline images are the main thing that can blow
it. The app does **not** initialize Cloud Storage — that keeps the project on
the Firebase Spark plan and avoids a separate rules rollout — so the strategy is
to keep inline bytes small rather than offload them.

- **Team logo** — the only image the app stores. On upload (`uploadLogo` in
  `src/hooks/useTeamLifecycle.ts`) it runs through `downscaleImageToDataURL` in
  `src/components/shared.tsx`: an image already within `maxDim` (512) and under
  `targetBytes` (~200 KB) passes through untouched, otherwise it's scaled down
  and re-encoded — preferring WebP (transparency + good compression; PNG
  fallback), stepping quality then dimensions down until it fits. So an
  oversized logo is auto-shrunk instead of rejected. A final headroom check
  (`HARD_LIMIT`) warns rather than letting a near-cap doc fail its write.
- **Player photos** — **not stored.** Earlier releases kept inline base64
  `photoUrl` per player, which was the single biggest contributor to doc size;
  the field was removed. The persistence gate (`persistTeam` in
  `src/providers/TeamProvider.tsx`) strips `photoUrl`
  from every players write, and a one-time per-team reclaim pass drops any
  legacy bytes still on a roster so the next save frees the space. Rosters now
  render initials via `PlayerAvatar` (`getPlayerInitials`).
- **Legacy Cloud Storage URLs** — logos uploaded to Cloud Storage during older
  releases keep rendering from their existing URLs; nothing new is written there.

## Client layout

The top level is deliberately concentrated rather than scattered: `src/App.tsx` (~1,300 lines) owns routing, the shell, and feature gating, while `src/providers/TeamProvider.tsx` (~3,500 lines) owns top-level state, every team mutation, and the auth/Firestore subscriptions. Three patterns make them readable:

1. **Context providers wrap the shell.**
   - `ToastProvider` — at the very top so tryouts portal can post toasts without a team
   - `TeamProvider` — owns team state, Firebase subscriptions, every mutation action
   - `UIProvider` — local UI state (selected game, in-game session, attendance toggles), bridged to `TeamProvider` via a `uiBridge` ref so generate/save actions can read selections without putting them in Firestore
   - All three live in `src/providers/` (`TeamProvider.tsx`, `UIProvider.tsx`, `ToastProvider.tsx`) and are composed in `App.tsx`; consumer hooks (`useTeam`, `useUI`, `useToast`) live in `src/contexts.ts` so screens import only the hook.

2. **Screen components live in `src/screens/`** and consume `useTeam()` / `useUI()`. Each tab is a single file:
   - `HomeTab.tsx`, `RosterTab.tsx`, `ScheduleTab.tsx`, `LineupGrid.tsx`, `EvaluationTab.tsx`, `SettingsTab.tsx`, `TryoutsTab.tsx`
   - `InGameView.tsx` is a full-bleed overlay (not a route) — opened when the user enters game-day mode
   - Routed schedule sub-pages live in `src/screens/schedule/` — among them `GameLineupViewPage.tsx` (`/schedule/game/:gameId/lineup`), the read-only companion to the Game Command Center: same defense grid and batting order, no control that can rewrite them. `LineupGrid` renders itself inert whenever `onCellClick` is omitted
   - `TryoutsPortal.tsx` is mounted on a separate route that bypasses `TeamProvider` entirely (anonymous-auth public surface)

3. **Hooks under `src/hooks/`** carry extracted concern sets that don't need to live in `App.tsx`:
   - `useTeamLifecycle.ts` — create / switch / advance-season / delete team
   - `useImportExportFlows.ts` — CSV import/export, backup JSON
   - `useMainShellRouting.ts` — keeps the active tab, the game editor and the live game in sync with the URL. The URL wins on mount (a refresh or deep link stays where it is); after that a state change navigates, and a value adopted from the URL is never pushed back to it

4. **Reusable components under `src/components/`:**
   - `Chrome.tsx` — `LoginScreen`, `AppHeader`, `NavDrawer` (the hamburger drawer; its rows are `<Link>`s, see the URL-state rule below)
   - `shared.tsx` — `Button`, `Chip`, `Eyebrow`, `MetaRow` (a wrapping row of facts whose dividers never dangle at a line end), `PlayerAvatar`, `RecordBadge`, `Modal`, `A11yDialog`, plus the image helpers (`downscaleImageToDataURL`, `extractLogoPalette`)
   - `PlayerProfilePage.tsx` — the routed player profile (`/roster/:playerId`); every former modal is a routed page under `src/screens/` per the app-wide modals→pages rule
   - `OnboardingTutorial.tsx` — 7-step CTA tour, gated by `lineuptool.onboardingComplete.v2` in localStorage
   - `EvalGradeCard.tsx` — eval grading card
   - `ScrollRestoration.tsx` — per-history-entry scroll offsets: a new route starts at the top, Back returns to where you were
   - (first-run Join-vs-Create lives at `src/screens/WelcomePage.tsx`, the routed `/welcome` page)

## The URL is the state

The app should read as a website, not a stack of overlays. Concretely:

- **If it's a place, it has an address.** Anything a coach would link, bookmark,
  reload, or back out of belongs in the URL — not in `useState`. That covers
  whole screens, the sub-views inside them (`/stats/trends`), and the panels a
  settings-style sidebar switches between (`/settings/staff`). This is the same
  rule as the modals→pages conversion, applied one level down.
- **If it navigates, it's an anchor.** Destinations render as `<Link>`, never a
  `<button>` calling `navigate()`. Only a real anchor gives you the browser's
  URL preview on hover, Cmd/Ctrl/middle-click into a new tab, and right-click →
  copy link address. The nav drawer's rows (`Chrome.tsx`) and the Settings and
  Stats sub-navs follow this; `onClick`-only rows are reserved for commands
  (Sign Out), not for going somewhere.
- **Validate the segment, don't trust it.** A hand-typed or stale segment
  (`/settings/<junk>`, `/stats/<junk>`) resolves to the section default or
  `<Navigate>`s back to the index — never a blank panel.
- **Back means back.** An in-page "back" control that only flips local state
  (the old mobile Settings drill-in) is the thing that makes a routed screen
  still feel like a modal. Link it to the parent URL so the browser and Android
  back buttons do the same job.
- **Exception: ephemeral payloads.** A page whose input is extraction output
  rather than addressable data (`/settings/logo-colors`,
  `/settings/import/past-season`) travels by navigation state and bounces back
  to its parent on a cold load. Don't link to those from nav surfaces.

## Desktop layout (control-panel spec)

Screens are authored mobile-first (the vast majority of responsive classes are
`sm:`). On wide desktops that left every tab as one stretched, edge-to-edge
column. The desktop direction is a **control panel**: each tab composes its
sections into side-by-side panels so a coach sees more at a glance. The rollout
is **one tab per PR**; this spec is the shared contract that keeps them
consistent. (A previous attempt — a single content-agnostic
`auto-fit`/`grid-auto-flow: dense` `.dashboard-shell` with opt-in span classes —
produced ragged, inconsistent layouts and was reverted in PR #384. Don't bring it
back.)

Rules:

- **Desktop-only, behind `lg:` (≥1024px).** Phone/tablet keep today's single
  column; a layout PR's `<lg` rendering must stay byte-identical. Every layout
  class is `lg:`-prefixed.
- **Shared canvas.** The content column is capped and centered once, at the
  `<main>` in `src/App.tsx` (`lg:max-w-[1440px] lg:mx-auto`) — not per tab — so
  every screen shares the same width and gutters.
- **Designed compositions, not algorithms.** Hand-place each panel
  (`lg:flex`/`lg:grid` with explicit `lg:col-span-*` or independent flex
  columns). Never `auto-fit` or `grid-auto-flow: dense`. Prefer **independent
  flex columns** (`lg:flex lg:items-start`) for a main + rail split — a shared
  CSS-grid row makes a tall column stretch its neighbor's rows and leave gaps,
  which is what looked broken before.
- **Panels reuse the existing primitives.** `GlassCard` / `.glass` and the
  semantic type classes (`.t-h1`, `.t-eyebrow`, `.t-body`) in
  `src/components/shared.tsx` / `src/styles.css`. Apply panel chrome with `lg:`
  utilities (`lg:border lg:border-line lg:rounded-2xl lg:bg-surface lg:p-5`) so
  the mobile markup is untouched. Don't invent a new card system.
- **Put content where its width wants to be.** Data-dense, already-gridded
  sections (insight-tile rows, leaderboards, the `This Week` strip) stay
  full-width; compact summaries (record, coaches) go in a `lg:w-[22rem]` rail.

**Reference implementation — `HomeTab` (`src/screens/HomeTab.tsx`):** the
next-game hero is the main column (`lg:flex-1`) beside a rail
(`lg:w-[22rem]`) holding the season record and coaches as `lg:` panels; the
`This Week` strip, insight tiles, and leaderboards remain full-width. Copy this
pattern for the next tab.

## State flow

```
Firestore                      TeamProvider           Context           Screens
─────────                      ────────────           ───────           ───────
teams collection  ─onSnapshot→ teamData state ─────→  TeamContext ────→ useTeam().team
users/.../teams   ─onSnapshot→ teams state ──────────→ TeamContext ────→ useTeam().teams

Screen action     ←useTeam()── action callback ─────→ persistTeam() ──→ setDoc(..., merge:true)
                                                                      └→ teamData state (optimistic)
```

- **Reads** stream in via two `onSnapshot` subscriptions in `TeamProvider`: one for the user's team list, one for the active team document.
- **Writes** go through `persistTeam(updates)` (or `updateTeam` for optimistic UI). It slims `games` first, scrubs `undefined`, sets `syncStatus: "Saving"`, and commits with `{ merge: true }`.
- **Array writes are concurrency-safe.** Mutations to the team arrays — `players`, `practices`, `tournaments`, `tryoutSessions`, and (as ops) `games` — go through `updateTeamArrays` (op-based: append / removeById / mapEntries resolved from the latest committed state; see `src/utils/teamArrayUpdates.ts`), and finance mutations through the analogous `updateFinances` (`src/utils/financeUpdates.ts`). Two devices editing near-simultaneously can no longer erase each other's changes. `games` ops are additionally TRANSLATED at the provider (Phase 3a of `docs/firestore-data-migration.md`): the computed next-array is diffed against the assembled union (`src/utils/teamEntityDocs.ts`) into full-entry per-doc `set()`s / `delete()`s on the games subcollection, riding ONE `writeBatch` with the rest of the op list's team-doc payload — cascades like remove-player → strip-from-games stay atomic. Both paths preserve `persistTeam`'s gates (game slimming, `photoUrl` strip, roster-wipe guard) and its optimistic apply + guarded revert. The portal-written families are likewise no longer team arrays — tryout signups, interest leads, player-info and availability submissions each live as per-entry docs in their own subcollection (`src/utils/tryoutSignupDocs.ts`, Phases 1 + 1b), and eval rounds persist per-doc to the `evalRounds` subcollection via `saveEvalRound` / `deleteEvalRound` (`src/utils/evalRounds.ts`, used by `src/hooks/useEvaluationCrud.ts`) — inherently concurrency-safe.
- **The active-team subscription retries once** on `permission-denied` — that catches the race where a fresh sign-in or a just-created team hasn't reached the rules engine yet. A second refusal is checked against the server; if the server confirms the account is not on the team, the team comes off the account's list instead of raising an error.
- **Nothing is written from a team that hasn't loaded.** In the commits between "the team id is known" and "its doc has arrived", `teamData` is still the default placeholder or the previous team's data. `loading` is derived (not set in an effect) so it is already true on that first render, and every write path — `persistTeam`, `updateTeamArrays`, the `teamPublic` mirror, the owner claim and the single-coach cleanup — refuses until the snapshot for THIS team id has been applied (`loadedTeamIdRef`). The claim and the cleanup additionally wait for a server-confirmed doc (see **One coach per team** below). `gamesReady` / `playersReady` on the context say whether those per-doc lists have been delivered, so a screen can tell "not loaded yet" from "doesn't exist" on a deep link.
- **Undo puts back the one thing that was removed.** Removing a player, game, practice or tournament offers Undo, and Undo is itself an op against the latest state: it re-adds the removed entry if it is still absent, and restores a field the cascade stripped (a lineup slot, a tournament link, a pitch plan) only where that field is still exactly as the cascade left it. It never writes a pre-delete copy of a whole list back, so anything done on another device — or this one — in the Undo window stays. Deleting a game that counted toward stats re-derives the season totals of the players with a line in it, in the same write.
- **Deleting a team is one small batch.** `deleteTeamCmd` (owner only) first sweeps the subcollections in chunks, then commits the team doc together with its public siblings (`teamPublic`, the portal link + schedule, the calendar feed) and a `deletedTeams/{teamId}` marker that stops the id being re-created. The marker is write-only for clients. Rules that predate it refuse the batch whole, so the command retries once with the old shape (team doc + calendar feed).
- **GameChanger games get an id derived from the feed UID** (`gcGameIdForUid` in `src/utils/gcSync.ts`), so two devices auto-syncing the same new event write the same doc instead of creating the game twice. Games already on the schedule keep their ids — matching is by `gcUid`.

## Firestore rules → flows

`firestore.rules` gives a team's private data to exactly one account, its coach:

1. **The coach**: the only account that can read or write a team's private data — the team doc's fields, and every subcollection under it. "The coach" is the owner (`ownerId`), with two carve-outs for teams that predate this rule: an account still listed in `members` that an older version recorded as a head coach, and the only account listed on a team with no `ownerId` yet. `isCoachOf` in `src/utils/teamAccess.ts` is the client's copy of the same three cases.
2. **Reading the team doc itself** stays membership-based (`uid in members`, or the owner), because the team list is found with a `members array-contains uid` query and Firestore has to be able to prove that query against the rule. An account that is only listed gets the doc and nothing else — and the client never loads such a team (below).
3. **Create**: `allow create` when `ownerId` is the caller, `members` is absent or exactly `[caller]`, the doc carries none of the retired sharing fields, and the caller is a coach account (not an anonymous parent-form session) — used by `createTeam`.
4. **`members` can never grow** beyond the owner, and only the owner can shrink it. The retired fields (`coachRoles`, `joinCode`, `lastJoin`) can be removed but never set.

Anonymous sessions belong to parents: the portals sign in anonymously and that session persists in the browser. The coach app treats one as signed out (`TeamProvider`'s auth listener), and the rules' `isCoachAccount()` keeps it out of team creation — it can read the `teamPublic` mirror and submit the forms, nothing else. There is deliberately **no** public write to, or read of, the team doc: the parent forms write per-entry docs in their own subcollections and read branding/config from the `teamPublic` mirror. The mirror has its own match block: `allow get` (never `list`) for any signed-in caller, `allow write` only for the coach of the underlying team (verified via a `get()` on the real team doc).

### One coach per team

A team used to be shareable with other coaches. It is not any more, and `TeamProvider` handles what older data can still hold:

- **A team the account is only listed on is never loaded.** When the active team's doc arrives and `isCoachOf` says it is not this account's, none of it is published and it never counts as the loaded team. On the server's word (not a cached copy) it also comes off `teams` and the account's stored list, and the next team becomes active. With more than one team on the list, the others are checked against the server once per session so one that is not the coach's never sits in the switcher. The lost-list recovery only restores teams the account coaches.
- **Claim.** A team with no `ownerId` whose coach is the signed-in account is claimed with `updateDoc({ ownerId })` and nothing else.
- **Cleanup (owner only).** If `members` lists anyone else, or the doc still has `coachRoles` / `joinCode` / `lastJoin`, ONE `updateDoc` sets `members: [owner]` and deletes the three fields; the old join code's lookup doc (`teamInvites/{CODE}`) is then deleted, best-effort.
- **Assistant evaluations.** Evaluations filed by assistant coaches — an eval round marked `coachRole: "Assistant"`, and a tryout grade entry that is someone else's and not marked `"Head"` (`src/utils/coachEvaluations.ts`) — are left out where data enters the app: the eval-rounds subscription, the team-doc snapshot (`tryoutGradeEntries` and the grades inside `tryoutSessions`) and a backup import. Scoring only ever sees the coach's own. The owner's app then deletes them from storage: the rounds in batches of at most 400, the tryout entries with one field-path write that names each key.

The claim, the cleanup and the deletion all wait for the team doc to be delivered **from the server** for the **current** team; the deletion also waits for the eval-rounds subscription to be server-confirmed for that team, and for a claim (if one was needed) to be acknowledged. Each is tried once per team per session and nothing about the attempt is stored: a refusal — for instance from rules that have not caught up with the client yet — is logged, never shown, and tried again on the next load.

User settings docs are uid-scoped: `allow read, write: if request.auth.uid == uid`.

## EVAL schema migration ladder

The evaluation system has migrated repeatedly (currently through v11). The migration runs on read in the active-team subscription (`src/providers/TeamProvider.tsx`, the `handleSnap` schema-migration block). Representative steps:

| From                             | To                                                     | Behavior                                                                                                                                                           |
| -------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| v1 (6-category)                  | v3                                                     | Rounds are wiped — no clean mapping                                                                                                                                |
| v2 (1–10, 11 categories)         | v3 (1–5, 11 categories)                                | Halve every numeric grade, preserve notes                                                                                                                          |
| v3 (position via `restrictions`) | v4 (position via `comfortablePositions` + `isCatcher`) | Flip negative → positive model; engine still consults `restrictions` as a one-release fallback                                                                     |
| v10 (tryout grades on two docs)  | v11 (tryout grades only in `tryoutSessions`)           | Fold legacy `evaluationEvents` tryout grades into `tryoutSessions` once, drop them from `evaluationEvents` (`migrateLegacyTryoutGrades`; EVALUATIONS-AUDIT.md 3.2) |

`EVAL_SCHEMA_VERSION` lives in `src/constants/ui.ts`. After migration the new shape is written back to Firestore so subsequent reads skip the upgrade.

## First-run UX

A brand-new signed-in user has no team yet. `TeamProvider` exposes `needsWelcomeChooser` (signed in, team list delivered without error, and empty) and `MainShell` redirects every path to the full-screen `/welcome` page (`WelcomePage`), where they create their team. The page is inescapable until that succeeds; once `teams.length > 0` the wildcard route bounces `/welcome` home. An account whose only listed team turns out not to be its own (see **One coach per team**) lands here too.

## Where things are NOT

- **Eval rounds are one doc each** at `teams/{teamId}/evalRounds/{roundId}`, assembled client-side into `teamData.evaluationEvents` by a subscription in `TeamProvider` (see `docs/eval-authz-design.md`). A new round must carry the writer's own uid as `evaluatorId`.
- **Service worker / PWA.** One worker, one registration. `vite-plugin-pwa` runs in `injectManifest` mode: it builds `src/service-worker.js` into `dist/service-worker.js` and bakes in the precache manifest (every hashed JS/CSS/HTML/PNG/SVG/woff2 the build emitted), but `injectRegister: null` stops it from also injecting a `registerSW.js` — registration happens only in `src/utils/serviceWorker.ts`, called from `src/index.tsx`. The worker serves navigations **network first** (a coach with signal always gets the newest deploy; the precached `index.html` is the offline fallback), precached assets cache-first, and other same-origin GETs stale-while-revalidate; cross-origin, `/api/*` and `/__/*` bypass it. It also owns the `notificationclick` handler behind game-day reminders. Firestore still needs network for live data — the SW covers the app shell only, not data offline. `manifest.json` also enables Add to Home Screen.
- **No Cloud Functions.** Everything is client + rules. The two files under `api/` are Vercel functions, and neither holds a credential: `gc-schedule.js` proxies GameChanger's calendar feed past CORS, and `calendar.js` serves the team's published calendar feed (see Calendar subscription feed above).
- **No state management library.** Two React contexts and `useReducer`-free `useState`/`useCallback` patterns carry it.
- **No CSS-in-JS.** Tokens in `src/styles.css`, components style with Tailwind + the `t-*` semantic classes.
