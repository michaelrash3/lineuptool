# User flows

End-to-end sequence walk-throughs for the major flows. Use this alongside `ARCHITECTURE.md` to understand how a click in the UI lands in Firestore.

---

## First sign-in (the common case)

```
User                    LoginScreen           App.tsx              Firestore
────                    ───────────           ───────              ─────────
click Sign In ─────────→ Google popup
                         ├─ success ─→ onAuthStateChanged ──→ setUser(u)
                         │                      │
                         │                      └→ users/{uid}/settings/teams onSnapshot
                         │                          │ (empty)
                         │                          ↓
                         │                       teams=[], needsWelcomeChooser=true
                         │                          ↓
                         │                       /welcome (WelcomePage)
click Create Team ─────────────────────────→ createTeam(name) ─→ setDoc teams/{id}
                                                              ─→ setDoc users/{uid}/settings/teams
                         │                          ↓
                         │                       snapshot fires, teams=[{id,name}]
                         │                          ↓
                         │                       wildcard route bounces /welcome home
                         │                          ↓
                         │                       OnboardingTutorial opens (first time only)
```

Failure modes:

- Popup blocked / closed: handler counts consecutive dismissals; on the 2nd one a tip about third-party cookies / in-app browsers surfaces in the bottom-left error toast.
- `createTeam` Firestore error: toast pushed, chooser shows inline error, stays open for retry.
- `joinTeamByCode` invalid code: chooser shows "Code not recognized." stays open.

---

## Join an existing team (head coach already set it up)

Two entrypoints lead to the same effect:

1. **Via the /welcome page** (the brand-new user case above): code field + Join Team button.
2. **Via the header** (a user who already has a team): `AppHeader` → "Join Team" → 6-char input.

Both routes call `joinTeamByCode(rawCode)` in `src/hooks/useInviteFlows.js`:

```
joinTeamByCode(code)
  ├─ validate /^[A-HJ-NP-Z2-9]{6}$/
  ├─ check teams the user already belongs to (fast path: switch instead of join)
  ├─ get teamInvites/{code} → { teamId, teamName } (a lookup, never a query)
  │   └─ append uid to members + coachRoles[uid]="assistant" (head stays head),
  │      with lastJoin { uid, code } — the rules check the code is the team's
  │      current joinCode, and refuse anonymous (parent-form) sessions
  ├─ update users/{uid}/settings/teams to include the new team + make it active
  └─ switchTeam(teamId)
```

The active-team subscription has a one-shot retry on `permission-denied` because membership changes haven't always propagated to the rules engine by the time the snapshot fires.

---

## Join via emailed link (`?join=<code>`)

The legacy `?invite=` token flow was retired (PR #117); only the durable 6-char codes work now. When a coach taps an emailed link before signing in:

```
?join=ABC234 in URL
  └─ App.tsx puts ABC234 into sessionStorage("pendingJoin")
     and bypasses the /welcome page (needsWelcomeChooser=false)
  ↓
sign in
  ↓
auth ready effect at App.tsx ~2576:
  ├─ joinTeamByCode(pendingJoin)
  ├─ if join fails (unknown code, denied lookup): bootstrapDefaultTeam()
  │    so the user lands somewhere useful instead of staring at an empty shell
  └─ clear pendingJoin
```

---

## Public Tryouts Portal (anonymous parents)

The Tryouts Portal is mounted on `/tryouts-portal/:slug` and renders **outside** `TeamProvider` (see `App.tsx` near the `App` component). It uses anonymous Firebase auth to satisfy the rule that the caller be signed in. The team rules permit a single field append:

```
parent opens /tryouts-portal/<slug>
  ├─ signInAnonymously (if not already signed in)
  ├─ read sanitized teamPublic mirror by tryoutShareId → render themed signup form
  ├─ submit:
  │    setDoc teams/{id} { tryoutSignups: [...existing, newRow] } merge=true
  │    └─ Firestore rule allows the update only because:
  │         - signed in (anonymous counts)
  │         - tryoutsOpen == true
  │         - diff.affectedKeys.hasOnly(['tryoutSignups'])
  └─ success toast; portal continues to accept further signups
```

When the head coach toggles `tryoutsOpen` off, the same submit returns a permission-denied error.

---

## Eval round (head coach grades after a game)

```
EvaluationTab → New Round
  ├─ pick category set (hitting / fielding / pitching)
  ├─ for each player, set 1–5 grade per dimension + optional notes
  └─ Save Round
       ├─ saveTeamEvaluation in src/hooks/useEvaluationCrud.ts
       │    ├─ build the round (id, date, grades, evaluator stamp)
       │    └─ saveEvalRound → setDoc teams/{id}/evalRounds/{roundId}
       └─ the role-scoped evalRounds subscription in TeamProvider streams
          the new doc into teamData.evaluationEvents, and the EvaluationTab
          leaderboards + sparklines recompute from it
```

Assistant coaches use `AssistantEvalTab.tsx` instead — same shape, but each assistant's round lands in their own `evalRounds` doc (readable only by its author and the head), and the head sees assistant submissions inline on the dashboard.

---

## In-game lineup (game day)

```
Home → Live Game card
  └─ <InGameView> renders as a full-bleed overlay. It is routable — the
     `/in-game/:gameId` route (App.tsx ~1135) exists so the URL survives a
     reload/share, but the route element only hides the tab content; the
     overlay itself mounts standalone above the tabs.
     ├─ Tap any defensive cell → swap player (yellow ring indicates pending swap target)
     │    The edit is a fact: the current inning becomes exactly what was tapped
     │    (rule conflicts are a heads-up, never a refusal), then every LATER
     │    inning is re-planned from the facts so far — generateLineup with
     │    fromInning = current + 1 (competitive for Tournament games). The
     │    bench scheduler counts sits already taken and innings already caught,
     │    and a catcher mid-block finishes the block (benchSchedule `replayed`).
     ├─ Alert button: handle a mid-game injury, prorate fairness, mark player removed
     │    The removed kid's spot goes to the bench kid who has sat the most;
     │    nobody else in the inning moves; later innings re-plan. (Pitcher
     │    removed, or no bench kid can play the spot → re-solve the inning.)
     ├─ Undo: whole-game snapshot (the edited inning + the innings it re-planned)
     └─ Save & Finalize:
          ├─ finalizeGame(gameId, score) ─→ persistTeam({ games: [...updated] })
          ├─ archive lineup snapshots
          └─ unlock the Evaluation prompt on Home
```

Game day also drives `record` (W/L/RS/RA) which feeds the AppHeader badge.

**Tournament playing time.** Rec games always rotate fairly. For Tournament-style (USSSA) games the head coach picks how much the bench fields — Settings → "Tournament playing time", stored as `team.tournamentPlayingTime`: `balanced` (default — nobody sits more than a third of the game), `min2` / `min1` (starters stay in; each bench player gets at least 2 / 1 innings in the field) or `starters` (the starting lineup plays every inning; the coach subs by hand). A single game can override it from the game editor's Game details → "Playing time" (`game.playingTime`; "Team default" stores nothing, which clears the field). Generate, the What-If sandbox and the Optimal Lineup panel all resolve the mode the same way — `game.playingTime || team.tournamentPlayingTime || "balanced"` — and the labels live in one table, `PLAYING_TIME_MODES` in `src/constants/ui.ts`. The mode also holds for the rest of a game already under way: removing a player or editing the inning in play (a move, a pitching change) re-plans the innings left with the tournament planner on `min2` / `min1` / `starters`, with the lineup on the field as the starting lineup. Balanced Tournament games and Rec games re-plan as before.

**Playing Time Tracking** (Settings → Features, id `playingTime`, on by default) is a separate, reporting-only switch. Off, the Bench Equity tile leaves Home, `/playing-time` bounces to `/` like any other feature-off route, and the playing-time Help article is hidden; lineup generation is not affected in any way. The Stats switch likewise takes `/season-report`, `/awards` and `/roster/:id/trend/:stat` with it.

---

## Switch teams

A coach belonging to multiple teams uses the team dropdown in `AppHeader`. `switchTeam(teamId)`:

1. Updates `users/{uid}/settings/teams.activeTeamId`
2. Triggers the active-team subscription to unsubscribe + re-subscribe on the new id
3. CSS variables `--team-primary` / `--team-secondary` / `--team-tertiary` snap to the new team's stored colors via the effect at `App.tsx:~576`

Every surface that consumes those variables (header accent strip, primary buttons, badges, modals, ChatBubbles) updates without rerender plumbing.
