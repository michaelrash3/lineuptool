# Lineup Tool

An all-in-one, season-long command center for the coaching staff of a youth-baseball team — lineups and game day, roster and player development, evaluations, practices, scheduling, stats, tournaments, tryouts, and team finances in one place. Real-time multi-coach via Firebase; installable to the home screen as a PWA.

The whole signed-in app is **coach-facing**, split into two roles — **head** and **assistant**. Parents are not accounts: they interact only through public, write-only intake portals (tryout signup, player info, availability) that can read nothing but sanitized team branding.

> The app is branded **The Bench Coach** in the UI. The repository name and the npm package both use `lineuptool` for historical reasons.

## What it does

**Roster & players**

- Roster management with positions, bats/throws, jersey numbers, and health/injury status
- Roster-integrity checks — duplicate-number and age-eligibility flags, roster cap with a finalize/lock control
- Player development plans (goals, focus areas, assigned drills, dated check-ins) plus printable development and season reports
- Past-season archives and a guided season rollover ("advance season")

**Lineups & game day**

- Fairness-aware lineup engine: inning-by-inning defense, bench rotation with a minimum-play floor, and a strategy-aware batting order; position locks and saved templates
- Optimal-lineup preview, a **What-If sandbox** (explore availability scenarios and A/B compare two variants, then apply one to the game — syncing attendance), and plain-English **lineup rationale**
- In-game mode: live position swaps, score tracking, and pitching changes; printable/shareable lineup cards (PDF/PNG)
- Pitch-count & arm-care management — age-based limits, rest rules, and cross-game tournament pitch plans. A calendar day is one cumulative budget, so a doubleheader's two games share one pitch count and an arm stays available for the nightcap with the opener already deducted

**Schedule & stats**

- Games and events with date/time/location/home-away; ICS and GameChanger schedule import, calendar-feed sync, games on the phone's own calendar (a one-time file, or a subscription link that follows reschedules), game-day weather, and reminder drafts
- Depth chart; season stats (GameChanger CSV import), leaders, trends, a season report, and auto-generated awards
- Tournaments: weekend grouping, format/tiebreaker tracking, cross-game pitching plans, and guest subs picked up for one weekend without joining the roster

**Evaluations & practices**

- Schema-versioned evaluation rounds with head + assistant workflows, compare/trend views, and roster decisions with offer/rejection letter drafts
- Practice planner with a reusable drill library, attendance tracking, and a weakness-weighted plan generator
- Practices ride the GameChanger calendar feed alongside games — on the manual import and on the Schedule tab's own on-open sync: the feed adds new practices, follows reschedules, and deletes any the coach removed in GameChanger, played or not. The feed's own span is the fence — a practice older or newer than anything it publishes is kept (that is what a feed rolling old events off looks like), as is any practice added by hand. The import preview names both sets before you commit

**Intake portals (parent-facing)**

- Public tryout signup with showcase-station measurements and a ranking board; year-round interest leads
- Player-info (sizing/logistics) intake and an availability/absence portal — all anonymous and write-only

**Finances (treasurer)**

- Budget planner, team-fee collection, an audit-stamped ledger, sponsorships, reimbursements, month-end reconciliation, and PDF fee sheets / year-end treasurer report

**Platform**

- Real-time multi-coach via Firestore; installable PWA (add-to-home-screen)
- Head/assistant roles enforced both client-side and in Firestore rules; per-team feature toggles hide unused modules
- Client-side JSON backup/restore, with an automatic snapshot taken before destructive actions (season rollover, restore, delete)

## Tech stack

- **React 18** + **TypeScript**, built with **Vite**
- **Firebase 12** — Auth + Firestore (Spark plan; no Cloud Storage). The team logo is the only image and is auto-downscaled/compressed to a small inline data URL on upload; player photos are not stored (see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#images))
- **react-router-dom 6** for routing (coach tabs + the public intake portals)
- **Tailwind CSS 3** for styling, with the design tokens centralized in `src/styles.css`
- **lucide-react** for iconography (see `src/icons.tsx`)
- **jspdf** for PDF export (lineup cards, fee sheets, treasurer/roster/eval reports); **recharts** + custom SVG charts for analytics; **qrcode** for portal share links
- **Vercel functions** (`api/`) — two small credential-free endpoints: a proxy for GameChanger's calendar feed, and the team's own calendar subscription feed
- **vite-plugin-pwa** (`injectManifest`) — builds `src/service-worker.js` with a generated precache manifest; installable app shell that opens offline. Firestore's local cache (see `src/firebase.ts`) keeps the last-loaded team readable with no signal and queues edits until the connection returns; first sign-in and anything not yet loaded on the device still need the network
- **Vitest** (jsdom) test runner; **@firebase/rules-unit-testing** for the Firestore rules suite (`firestore-tests/`)

## Quickstart

```bash
npm install
npm start          # Vite dev server on http://localhost:3000 (alias: npm run dev)
npm run test:watch # Vitest watch mode
npm test           # one-shot test run (vitest run)
npm run build      # production Vite build into ./dist
npm run preview    # serve the production build locally
npm run test:browser # open every screen in a real browser (see docs/CONTRIBUTING.md)
```

Firebase configuration is read at runtime from `src/firebase.ts`. For local development against a real project you need a populated `.env` (see `docs/firebase-webapp-configuration.md`); for emulator-driven testing follow `docs/firebase-rules-rollout.md`.

Error monitoring is optional: set `VITE_SENTRY_DSN` in the build environment to forward reported errors (ErrorBoundary catches + global handlers) to Sentry. When unset, no Sentry SDK is loaded and reporting just logs to the console.

## Documentation

- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** — data model, client layout, state flow, EVAL schema migrations
- **[docs/USER-FLOWS.md](docs/USER-FLOWS.md)** — sequence walk-throughs for first sign-in, join-by-code, tryouts, eval rounds, in-game lineup
- **[docs/CONTRIBUTING.md](docs/CONTRIBUTING.md)** — branch conventions, test expectations, rules-rollout dance
- **[docs/firebase-rules-rollout.md](docs/firebase-rules-rollout.md)** — Firestore + Storage rules deploy and emulator matrix
- **[docs/firebase-webapp-configuration.md](docs/firebase-webapp-configuration.md)** — Firebase Auth and OAuth redirect setup

## Repository layout

```
src/
  App.tsx                  # MainShell + top-level routing and role/feature gating
  providers/               # TeamProvider (team state, Firestore subscriptions, mutations), UIProvider, ToastProvider
  contexts.ts              # useTeam / useUI / useToast hooks
  firebase.ts              # Firebase init (auth, db)
  types.ts                 # Central TypeScript data model
  constants/               # DEFAULT_TEAM_DATA, EVAL_SCHEMA_VERSION, feature catalog, finance categories
  lineupEngine.ts +        # Pure-function lineup generator (barrel + lineupEngine/ internals; heavily tested)
    lineupEngine/
  hooks/                   # Extracted CRUD + orchestration (players, games, evals, tryouts, membership, import/export)
  screens/                 # One file per tab, plus sub-page folders (home, roster, schedule, evaluation,
                           #   practices, settings, tryouts, finances) and the three public portals
  components/              # Chrome (login/header/nav), shared primitives, panels (pitching, arm-care,
                           #   development, tournament, analytics), OnboardingTutorial, PlayerProfilePage
  finances/ roster/        # jsPDF generators (treasurer report, fee sheet, roster directory, eval round)
    evaluation/ lineup/
  utils/                   # Pure helpers (dates, stats, availability, finances, backup, rosterIntegrity, …)
  styles.css               # Design tokens (team triplet, slate scale, type, shadows)
  icons.tsx                # Lucide re-exports + a few sport SVGs
  service-worker.js        # Offline shell worker (built by vite-plugin-pwa)
firestore.rules            # Firestore security rules (deploy from repo)
public/manifest.json       # PWA manifest
docs/                      # See list above
```

## License

Private project. No license is granted for redistribution.
