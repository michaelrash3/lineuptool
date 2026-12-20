# Firestore Rules Rollout

This guide makes `firestore.rules` reproducible from the repo and safe to roll out.

> **No Cloud Storage.** The app runs on the Firebase Spark plan and does not use Cloud Storage. The team logo is the only image the app stores — persisted inline on the team document as a downscaled/compressed data URL (see `downscaleImageToDataURL` in `src/components/shared.tsx`). Player photos are not stored at all: `photoUrl` is stripped from every players write (see the sanitizer in `src/utils/teamArrayUpdates.ts` and the Images section of `docs/ARCHITECTURE.md`).

## What this covers

- Auto-deploying `firestore.rules` via GitHub Actions on every push to `main`
- One-time service-account setup that powers that workflow
- Manual fallback for when the CLI/Console is the only available option
- Testing the key auth paths for this app
- Rolling back safely if a rule blocks coaches in the field

## Auto-deploy via GitHub Actions (default path)

`.github/workflows/deploy-firestore-rules.yml` runs on every push to `main` whose diff touches `firestore.rules`, `firebase.json`, or the workflow itself, and after every run of the auto-merge workflow (auto-merged PRs don't produce a push event other workflows can see). The job:

1. Boots the Firestore emulator with a fake project id and parses `firestore.rules` — fails fast if the rules don't compile.
2. Authenticates to Google Cloud using the `FIREBASE_SERVICE_ACCOUNT_JSON` repo secret.
3. Runs `firebase deploy --only firestore:rules --project lineupgenerator-79159`.

**How it decides whether to deploy.** A push or a manual run always deploys. A run triggered by auto-merge finds the commit on `main` that last changed `firestore.rules` or `firebase.json` and deploys unless that commit already has a _deployed-marker_ — an Actions cache entry (`firestore-rules-deployed-<commit>`) that a successful deploy saves as its last step. It does **not** look at whether main's newest commit touched the rules: one auto-merge sweep can squash-merge several PRs, and the old "last commit only" check silently skipped a rules change that wasn't on top. Two things follow:

- A deploy that fails is retried by itself: the marker is only saved after a successful deploy, and auto-merge runs at least every 15 minutes. (A red **Deploy Firestore Rules** run still means the rules on `main` are not live yet — look at it.)
- A marker can go missing (GitHub drops cache entries unused for a week). That costs one repeat deploy of the same file, nothing else. A revert is a new commit, so going back to an earlier rules file deploys too.

Deploys are serialized (one at a time, never cancelled mid-deploy), so two runs can't publish in the wrong order. The decision and its wiring are tested by `workflow-tests/deployFirestoreRules.test.ts`, which runs the workflow's real shell steps against a throwaway git repository (`npm run test:workflows`).

GitHub Actions is free for this kind of usage (the public-repo allowance covers it many times over) and `firestore:rules` deploys are free on the Firebase Spark plan, so the workflow has no marginal cost.

### One-time setup: service-account secret

You do this once. It takes about five minutes.

1. **Create a service account** for the deploy.
   - Open the GCP console for the project: `https://console.cloud.google.com/iam-admin/serviceaccounts?project=lineupgenerator-79159`.
   - Click **Create service account**. Name it `github-actions-rules-deploy` (or similar). Skip the optional access steps.
2. **Grant it two roles.**
   - On the IAM page (`https://console.cloud.google.com/iam-admin/iam?project=lineupgenerator-79159`), find the new service account row, click **Edit principal**, then:
     - **Add another role** → **Firebase Rules Admin** — lets it publish `firestore.rules`.
     - **Add another role** → **Service Usage Consumer** — lets it pass the API-enablement precheck that `firebase deploy` does on every run (without this, the deploy fails with `serviceusage.googleapis.com ... 403, Permission denied to get service [firestore.googleapis.com]`).
   - Save.
   - If you'd rather avoid juggling two roles, **Firebase Admin** alone is a single-role superset that also works (broader privileges; pick whichever you prefer).
3. **Create a JSON key.**
   - Back on the service-accounts list, open the new account → **Keys** tab → **Add key** → **Create new key** → JSON. Download the file.
4. **Add it to GitHub repo secrets.**
   - In GitHub: `https://github.com/michaelrash3/lineuptool/settings/secrets/actions` → **New repository secret**.
   - Name: `FIREBASE_SERVICE_ACCOUNT_JSON`. Value: paste the **entire JSON file contents**. Save.
5. **(Recommended) delete the local copy of the JSON file** so it doesn't sit on your machine. You can always download a new key later from the same Keys tab.

After that the workflow runs automatically on the next push to `main` that changes `firestore.rules`.

### Triggering the workflow manually

Open `https://github.com/michaelrash3/lineuptool/actions/workflows/deploy-firestore-rules.yml` → **Run workflow** → pick `main` → **Run workflow**. Useful for one-off republishes after editing rules in the Firebase Console by mistake. A manual run always deploys, marker or not. (If it shows as _cancelled_ because another run was queued behind it, run it again.)

### Watching a deploy

`https://github.com/michaelrash3/lineuptool/actions` lists every run. Click the latest **Deploy Firestore Rules** entry to see the validate + deploy logs.

## Manual fallback (Firebase Console paste)

If the Action is failing and you need to publish rules right now:

1. Open `https://console.firebase.google.com/project/lineupgenerator-79159/firestore/rules`.
2. Paste the **full contents of `firestore.rules`** from the repo.
3. Click **Publish**.

After the manual edit, open a follow-up commit/PR with anything you changed in the Console so the repo stays the source of truth — the next auto-deploy will otherwise overwrite the Console state.

## Manual fallback (Firebase CLI)

If you have the CLI installed and authenticated:

```bash
firebase deploy --only firestore:rules --project lineupgenerator-79159
```

## Automated rule tests (`npm run test:rules`)

`firestore-tests/rules.test.ts` exercises the security rules against the
emulator with `@firebase/rules-unit-testing`. Run them with:

```bash
npm run test:rules
```

This wraps Vitest in `firebase emulators:exec --only firestore`, so it needs:

- **`firebase-tools`** on the PATH (e.g. `npm i -g firebase-tools`, or run the
  script via `npx firebase ...`). It is intentionally **not** a project
  dependency to keep `npm install` lean.
- A **Java runtime** (the Firestore emulator is a Java process).

The suite is excluded from the default `npm test` (a pure jsdom unit run) so the
unit suite stays emulator-free. Coverage includes: who reads the team doc (the
owner and anyone listed in `members`, with the team list query still
provable), who the coach is and that nobody else reads or writes anything
under or beside a team, ownership (first claim only, no hand-over, owner-only
delete), `members` never growing, `coachRoles` / `joinCode` / `lastJoin` being
removable only, the owner's one-time cleanup write, the removed join-by-code
write and invite lookup, finances (owner/co-head allowed incl. dotted-path
appends), the coach-only `evalRounds` / `games` / `players` subcollections,
the legacy-field ratchets, the REMOVED array-append lanes — all four of them, tryout/interest (Phase 1
exit) and player-info/availability (Phase 1b exit) — where a cached portal
client's `arrayUnion` append is denied even while tryouts are open / a share
link stands, public mirror read/write access, and the Phase 1 + 1b portal
subcollections (coach-only read/list/update/delete; public create gated on
the parent team's tryout state with a payload allowlist + size caps), and the
security-review follow-ups in sections 12–16 below: the optional `viaSlug`
link proof, element-checked date lists, deleted-team tombstones (including the
exact delete batch), stale roles and `members` entries, and the coach-only
settings doc. Each of those pairs the exploit (denied) with what a cached
client from before the change still sends (allowed).

## Local emulator test loop

Start emulators against `firestore.rules`:

```bash
firebase emulators:start --only firestore
```

Then verify each flow in the validation matrix below against the emulator before merging rule changes.

## Validation matrix

### 1) The coach

A team has one coach. `isCoachOf` in `firestore.rules` is the only place the
rules decide who that is (`isCoachOf` in `src/utils/teamAccess.ts` is the
client's copy), always against the team doc as it stands before the write:

- the owner (`ownerId`); or
- a uid in `members` whose stored `coachRoles` entry is `head` — no rule lets a
  role be granted, so this only recognises one an older version of the app
  recorded, and only while its holder is still in `members`; or
- the only member of a team that has no owner yet (a team from before
  `ownerId`, until its coach's app claims it — section 6).

Expected: full team read/write works for the coach, and every private read and
every write anywhere under or beside the team is the coach's alone.

- Open app as team owner.
- Update roster, schedule, evaluation, and settings fields.
- Confirm writes succeed.

### 2) Listed in `members`, but not the coach

Expected: can read the team doc itself, and nothing else. Cannot write
anything.

The team doc's `read` rule is plain membership (`ownerId == uid || uid in
members`) on purpose. The app finds a coach's teams with
`where("members", "array-contains", uid)`, and Firestore only runs a query it
can prove the rule from; a rule that also looked at `coachRoles` could not be
proven from that query and would reject the whole list. So a uid left in
`members` from when a team could be shared keeps reading that one document
until the owner's app empties the list (section 3). Nobody can be added to the
list again.

- As a uid listed in `members` with no `head` role: `get` the team doc, and run
  the `members array-contains <self>` query — both succeed.
- Read or list `games`, `players`, `evalRounds` (including a round stamped with
  your own uid), `tryoutSignups`, `interestSignups`, `playerInfoSubmissions`,
  `availabilitySubmissions` — each denied.
- Write any field of the team doc, in any shape (`updateDoc`, a merge that
  changes nothing, a delete) — denied. Create, update or delete a doc in any
  of those subcollections — denied, except the public create lanes of the four
  parent forms, which are open to any signed-in session (sections 4 and 9).

### 3) Nothing shares a team any more

Expected: there is no way for a second person to become a coach of a team.

- **`members` never grows.** After any write the list holds no uid it didn't
  hold before. The one uid that may appear is the owner's own (some old teams
  never listed their owner). Only the owner may take anyone off it.
- **`coachRoles` only shrinks.** The map can be removed whole, or keep some of
  its entries unchanged; no entry can be added or altered, by anyone.
- **`joinCode` and `lastJoin` can only be removed.**
- **A new team** is created with `ownerId` = the caller, `members` absent or
  exactly `[caller]`, and none of `coachRoles` / `joinCode` / `lastJoin`.
- **`teamInvites/{code}`** — the lookup docs join codes used — has no `get`, no
  `list`, no `create` and no `update`. The coach of the team a stored doc names
  may delete it; deleting one that isn't there is a no-op for a coach account
  (section 14).

Validate:

- As the owner, a co-head, and a uid merely listed: add a uid to `members`
  (`arrayUnion`, a whole-list write, a swap, bundled with another field) — each
  denied. Re-send the list unchanged in a merge — succeeds for the coach.
- As the owner and as a co-head: add a `coachRoles` entry, change one, write a
  map on a team that has none, or replace the map with a non-map — each denied.
  Remove one entry, or the whole map — succeeds.
- Set, change or null `joinCode`; write `lastJoin` — denied. Delete either —
  succeeds.
- As a coach account that is not on the team, send the write an older app used
  to join (`members: arrayUnion(self)`, own `coachRoles` entry, `lastJoin` with
  the team's real code) — denied.
- `get` or list `teamInvites` as anyone; create or refresh an invite as the
  team's coach — each denied. Delete the team's old invite as its coach —
  succeeds; as anyone else — denied.

**The owner's one-time cleanup.** A team that was shared is stored with other
uids in `members`, a `coachRoles` map, a `joinCode`, perhaps a `lastJoin`. The
owner's app clears it with one write, once the team has loaded from the server:

```
{ members: [ownerUid], coachRoles: <delete>, joinCode: <delete>, lastJoin: <delete> }
```

and then deletes `teamInvites/<the old code>`. After it, nobody but the owner
has any access to the team — a co-head included, since the role map is gone. A
co-head can't run it (only the owner shrinks `members`), and an unowned team is
claimed first (section 6). The cleanup also deletes old assistant evaluation
rounds and tryout grade entries from the team; the rules need nothing special
for that — the coach may delete any `evalRounds` doc and remove any key of
`tryoutGradeEntries`, and nobody else can.

**Deploy order.** Either order is safe; the two orders differ only in what
waits.

- _Rules first, cached older app._ The owner's ordinary saves are narrow
  patches and pass unchanged (a merge that re-sends `members`, `coachRoles` or
  `joinCode` as stored passes too). The older auto-claim sends `{ ownerId }`
  for a sole member and passes. Creating and deleting a team pass, the delete
  batch's blind invite delete included. What is refused is exactly what was
  removed: rotating the join code, the background refresh of the invite lookup
  (refused silently — it is best-effort), changing a role, joining with a code,
  leaving a team, and every write and private read by a former assistant.
- _App first, older rules._ The cleanup write is **refused** by the older
  rules whenever the team has a `coachRoles` map: they read
  `request.resource.data.coachRoles` directly, which no longer exists once the
  map is deleted, and an evaluation error denies the write. Nothing is lost —
  the app must simply try again on a later load, by which time these rules are
  live. The invite delete and the claim by a sole member pass under either
  rule set; the claim by a `head` on an unowned team with other members waits
  for these rules too.

### 4) Public Tryouts Portal

Expected: anonymous/signed-in parent can read the sanitized `teamPublic` mirror and submit a tryout signup only while tryouts are open — but can NOT read the full team doc. Portal submissions land as per-entry subcollection docs (Section 9); the legacy `tryoutSignups` / `interestSignups` array-append lanes are REMOVED, so ANY public write to the team doc's signup arrays is denied.

- Open `/tryouts-portal/:slug`.
- Confirm the page loads branding (name/colors/logo) from the `teamPublic` mirror.
- Submit valid signup — confirm a new `tryoutSignups/{signupId}` subcollection doc is created (no team-doc array growth).
- Confirm the per-date link pins the signup to ITS slug's date (not the first
  configured date) via the `tryoutDateBySlug` map in the mirror.
- Confirm a public team-doc write touching `tryoutSignups` or
  `interestSignups` is DENIED in every shape — including a perfectly-formed
  single `arrayUnion` append (the removed lane). A stale cached portal client
  hits this and shows its inline "Submission failed — please retry, or
  contact the team's head coach directly." error.
- As an anonymous user, attempt a direct read of `artifacts/{appId}/public/data/teams/{teamId}` — confirm it is DENIED (no full-doc leak of evals/PII).
- Confirm unrelated field edits are denied.

### 5) Tryouts closed

Expected: portal submission blocked once `tryoutsOpen` is false.

- Toggle tryouts closed in Settings.
- Retry signup submit.
- Confirm denial/error path is shown.

### 7) Public mirror isolation (added with the tryout-portal privacy fix)

Expected: the `teamPublic` mirror can be fetched by id (`get`) by any signed-in (incl. anonymous) caller but never listed, and is writable only by the coach of the underlying team.

- As an anonymous portal user, read `artifacts/{appId}/public/data/teamPublic/{teamId}` — confirm success.
- As an anonymous user, attempt to write that mirror doc — confirm denial (`isCoachOfTeam` reads the real team and the caller is not its coach).
- As the coach, change a branding field in the app and confirm the mirror updates (the client effect upserts it).
- Confirm the mirror never contains `players`, `games`, `evaluationEvents`, `tryoutSignups`, `interestSignups`, `members`, or `ownerId`.

### 6) Ownership

Expected: a team's owner never changes. `ownerId` is set when the team is
created and is written exactly once more on a team that has none: the first
claim, by that team's coach, for themselves. There is no hand-over — not by the
owner, not by a co-head. Only the owner deletes the team, and only the owner
takes anyone off `members`.

- As the owner, set `ownerId` to another uid, to `null`, to `""`, or delete the
  field — each denied. A merge that re-sends `ownerId` unchanged — succeeds.
- As a co-head, or a uid merely listed in `members`, set `ownerId` to yourself
  — denied.
- On a team with no `ownerId` and only the caller in `members`, write
  `{ownerId: caller.uid}` — succeeds (the legacy auto-claim). Writing anyone
  else's uid there — denied. A `null` or empty `ownerId` counts as none.
- On a team with no `ownerId` that lists several members: the one whose stored
  role is `head` claims it — succeeds; a member without that role — denied.
  With no `head` among them, nobody is the coach and nobody can claim.
- As a non-owner, delete the team — denied. As the owner — succeeds.

### 8) Finances (finances-audit finding 3.1)

Expected: `finances` is a field of the team doc, and the team doc is written by
its coach alone — so nobody else can change a fee, a payment or the ledger, in
any write shape.

- As the owner, record a payment / edit the ledger in Finances — confirm success.
- As a co-head (non-owner with a stored `coachRoles: head`, still in `members`),
  do the same — confirm success.
- As a uid merely listed in `members`, attempt a direct Firestore write to
  `finances` (whole-object or dotted-path `finances.payments` append) — confirm
  denial. So is the same write bundled with any other field, and any other
  field on its own.
- As the sole member of a legacy unclaimed team (no `ownerId`), write
  `finances` — confirm success: that member is the coach before the claim
  lands, so nothing races it.
- **Accepted residual:** a uid still listed in `members` can **read**
  `finances` along with the rest of the team doc until the owner's app empties
  the list (section 3). Firestore cannot field-gate reads on a single
  document, and the team doc's read rule has to stay provable from the team
  list query (section 2).

### 9) Signup subcollections (Phase 1 of docs/firestore-data-migration.md)

Expected: portal submissions land as per-entry docs under
`teams/{teamId}/tryoutSignups` and `teams/{teamId}/interestSignups`. Reads
are coach-only (signups are family PII). The legacy array-append lanes have
been REMOVED (they were retained exactly one release for cached portal
clients — Phase 1 exit). The coach client's union read + lazy backfill stays
until every team's per-team array drop has drained; it absorbs any array
entries that landed before the lanes closed.

- As an anonymous portal user, submit a tryout signup while tryouts are open —
  confirm a new `tryoutSignups/{signupId}` doc is created.
- Toggle tryouts closed — confirm the subcollection create is DENIED (same
  gate as the legacy array lane, via `get()` on the parent team doc).
- Submit an interest lead via the standing share link — confirm the
  `interestSignups/{leadId}` create succeeds; with `tryoutShareId` cleared,
  confirm denial.
- As an anonymous user, attempt a create carrying a field outside the portal
  allowlist (e.g. `status` on an interest lead) or an oversized `notes` —
  confirm denial.
- As an anonymous user, attempt to read or list either subcollection, or to
  update/delete an existing signup doc — confirm denial (a visitor can add a
  signup but never see or touch anyone else's).
- As the coach, read/list both subcollections and update/delete an entry —
  confirm success. The coach's create is NOT payload-constrained (the lazy
  backfill copies legacy array entries verbatim) — confirm an off-allowlist
  write by the coach succeeds.
- Confirm the removed array-append lane rejects an `arrayUnion` append
  (Section 4) — and that legacy array entries appended BEFORE the removal
  still appear in the coach UI via the union read and are backfilled into the
  subcollection.
- As an anonymous user, attempt a create at a short legacy-style id
  (`ts-abc123`) — confirm denial. Public creates are pinned to Firestore
  auto-id length (20) so a portal writer can never plant a doc that shadows a
  real family's not-yet-migrated legacy entry; the coach's create at that id
  must still succeed (that is how the backfill preserves legacy ids).
- As an anonymous user, attempt a tryout create declaring
  `status: "accepted"` — confirm denial (curation drives roster projection and
  the advance-season deposit filters, so it is not self-declarable).

**Accepted residuals (Phase 1).**

- **No collection-size ceiling.** The removed array lanes capped growth at
  `MAX_SIGNUPS()` = 2000 because the whole array was in `request.resource`;
  rules cannot cheaply count a collection, so the subcollection create lanes
  have no equivalent. The bound is now per-document (the payload allowlist +
  per-field caps, with `comfortablePositions` constrained to the two declared
  positions so its elements can't smuggle bulk). The interest gate is
  effectively always open, so a determined anonymous writer can create many
  small docs; App Check is the real answer if that ever becomes a problem.
- **(Resolved) the array lanes no longer bypass the allowlist.** For the one
  compatibility release, an anonymous caller could still append an array
  entry of arbitrary shape through the deprecated lanes, which the backfill
  copies verbatim into a subcollection doc. Those lanes are now removed and
  the arrays are ratcheted (never recreatable after a team's drop), so the
  subcollection allowlist + caps are the only public write surface.

### 10) Parent-form links (`portalLinks`) and the two-phase mirror lockdown

Expected: a form link (the team's `tryoutShareId`) resolves through the owned
link doc `portalLinks/{slug}` → `{ teamId }`, then that team's mirror by id.
The link doc can be **fetched** by any signed-in session (a parent's anonymous
one included) but never **listed**; it can only be **created** by the team's
coach, only for the team's CURRENT share id, holding only `teamId` /
`createdAt`; it can never be updated (so never repointed), and only the team's
coach may delete it. The coach app creates it on open and deletes the old one
when the link is rotated; the form also checks the mirror's current share id,
so a rotated-out link stays dead.

- As the coach, create `portalLinks/<team share id>` — succeeds; for any other
  slug — denied (no squatting).
- As a parent's anonymous session, `get` a link doc — succeeds; list the
  collection — denied.
- As another team's owner (even with the same share id on their own team),
  overwrite or delete the link doc — denied.

**Phase 1 (shipped):** the forms used the link doc when it existed and fell
back to the legacy `teamPublic where tryoutShareId == slug` query when it
didn't, so no team's links broke while their link docs were created.

**Phase 2 (shipped, after the backfill created every team's link doc):**

1. Backfill every team. Easiest: GitHub → **Actions** → **Backfill
   parent-form links** → **Run workflow**, first with mode `dry-run` (reads
   only, lists what it would create), then with `write`. The results are on
   the run's summary page. It uses the `FIREBASE_SERVICE_ACCOUNT_JSON` secret,
   whose service account also needs the **Cloud Datastore User** role (or
   **Firebase Admin**) for this; without it the run fails with
   `PERMISSION_DENIED` and changes nothing. (Or run the script locally:
   `node scripts/backfill-portal-links.mjs`, then `--write`, with
   `firebase-admin` and a service-account key; see the script header. It is
   emulator-tested by `scripts/test-backfill-portal-links.mjs`.) Review any
   `CONFLICT` / `SKIPPED duplicate` lines by hand.
2. The fallback query is gone from `resolvePortalTeam`
   (`src/utils/portalLinks.ts`): no link doc means no such link.
3. `teamPublic` is `allow get` (was `allow read`) in `firestore.rules`, so
   nobody can list every team's mirror (team ids, branding, the public coach
   email).

New teams need nothing extra: the coach app creates a team's link doc as soon
as it has a share id (`TeamProvider`'s portal-link effect) and deletes the old
one when the link is rotated. If a parent ever reports a working link that
suddenly says "Link not found", have that team's coach open the team in the
app (that creates the missing doc), or run the backfill workflow again.

- As a parent's anonymous session, `get` a team's mirror — succeeds; list the
  mirrors, or query them by `tryoutShareId` — denied.

### 11) Calendar subscription feed (`calendarFeeds`)

Expected: the coach's calendar link is `/api/calendar?feed=<teamId>.<token>`.
The token lives on the team doc as `calendarFeedToken`, written by the coach
like the rest of the team doc and held to 32–64 URL-safe characters (or null).
The feed doc `calendarFeeds/<teamId>.<token>` holds `{ teamId, ics, updatedAt }`
and nothing else; the team's coach writes it, only under the team's own id and
CURRENT token, and deletes it.

**This is the one read in the rules with no sign-in requirement** (`allow get:
if true`). A calendar app polling a link cannot sign in, even anonymously. It
is `get` only, so feed ids cannot be listed, and nothing else in the rules is
opened to an unauthenticated session — the automated suite asserts both.

- As the owner, set `calendarFeedToken` to a 32-character token — succeeds; as
  a co-head — succeeds; as a uid merely listed in `members` — denied. A short
  or non-URL-safe value — denied even for the owner.
- As the coach, write `calendarFeeds/<teamId>.<current token>` — succeeds.
  With a retired or invented token, with extra fields, or with a body over
  200,000 characters — denied.
- As a coach on ANOTHER team that has set the same token as its own, write or
  delete this team's feed doc — denied.
- As the owner, with a feed doc published: clear the token, replace it, or
  delete the team — each denied on its own; each succeeds in ONE batch that
  also deletes the feed doc. (A token is never retired while its feed stands:
  the feed is public and can only be found through its token.)
- Delete the feed, republish it from the app open on another device, then
  clear the token — the clear is denied. That is the race the one-batch rule
  exists for.
- With no sign-in at all, `get` the feed doc by id — succeeds; `list` the
  collection — denied; read the team doc, the mirror or a game — denied.
- `api/calendar.js` against the emulator returns the stored text for the right
  id, and 404 for a wrong token or after the doc is deleted (this runs as part
  of `npm run test:rules`).

**Deploy order does not matter.** Client ahead of rules: the coach can
create the link (the old rules allow the extra team field), the feed write is
denied, and the client retries every 30 seconds until the rules land; the link
answers 404 until then. Rules ahead of client: nothing publishes, nothing is
readable.

**Rollback.** Re-publishing the previous rules removes the unauthenticated
read, so every calendar link answers 404 within the endpoint's five-minute edge
cache. Stored feed docs and tokens are left in place and start working again
when these rules are re-deployed. To take one team's link down without a
rollback, the coach uses **Turn off link** on the Schedule tab.

**A stale client.** A tab still running a build that deletes the team doc on
its own will be refused when the team has a published feed ("Delete failed");
reloading picks up the build that deletes both together.

### 12) The form link as a secret (`viaSlug`) — two-phase

**The problem.** A parent-form link is `/…-portal/<tryoutShareId>`, and the
rules gate public submissions on the team _having_ a link
(`tryoutShareId != null`) or on `tryoutsOpen` — never on the caller _knowing_
it. Meanwhile `buildPublicMirror` publishes `tryoutShareId` in
`teamPublic/{teamId}`, which anyone holding the team id can fetch. So the link
is not a secret, and rotating it revokes nothing: a holder of the old link
still knows the team id, reads the new share id off the mirror, and can submit
either way.

A real fix needs the forms to **send** the link they were opened with and the
mirror to **stop publishing** it. Both are client changes that have to be live
before the rules can insist, so this is two phases.

**Shipped now (rules, backward compatible).** All four public create lanes
(`tryoutSignups`, `interestSignups`, `playerInfoSubmissions`,
`availabilitySubmissions`) accept one more optional field, `viaSlug`. When it
is present it must be a string equal to the team's CURRENT `tryoutShareId`;
when it is absent the write is judged exactly as before. No portal build
sends it yet, so nothing changes for families today.

- As a parent's anonymous session, submit each form with
  `viaSlug: <the team's share id>` — succeeds; with any other value, an empty
  string, `null` or a non-string — denied.
- Rotate the link as the coach, then submit with the OLD value — denied;
  with the new one — succeeds.
- Submit without `viaSlug` — still succeeds (phase 1 has not shipped).

**Phase 1 (client; ship any time AFTER these rules are live).** Sending
`viaSlug` against rules that predate it is denied by the field allowlist, so
it must not ride in the same deploy as the rules above.

1. Every portal adds `viaSlug: <the slug from its URL>` to the document it
   creates (`TryoutsPortal`, the interest form, `PlayerInfoPortal`,
   `AvailabilityPortal`). The coach app must tolerate the extra field on the
   entries it reads (it can also show which link a submission came through).
2. `resolvePortalTeam` (`src/utils/portalLinks.ts`) stops comparing the
   mirror's `tryoutShareId` with the slug. The owned link doc
   `portalLinks/{slug}` is already the lookup; what the comparison adds is
   "a rotated-out link stays dead", and that moves to the link doc itself:
   `generateTryoutShareId` deletes the old link doc in the **same batch** as
   the team-doc write that changes the share id, instead of a best-effort
   delete afterwards. (Only the team's coach can delete a link — section 15.)
   A rotated link whose doc somehow survives fails at submit instead: the
   rules reject its `viaSlug`.
3. Let it soak. The portals are served network-first, so a parent gets the
   new build on their next visit; a form left open in a tab is the long tail.
   One release is the precedent (the array lanes in section 9).

**Phase 2 (rules + client, after the soak).**

1. `viaSlugOk()` in `firestore.rules` drops its "absent is fine" branch: every
   public create must carry `viaSlug == teamDoc().tryoutShareId`. That also
   subsumes the `tryoutShareId != null` gates. A stale portal tab then fails
   loudly with its retry-or-contact-the-coach message.
2. `buildPublicMirror` (`src/utils/tryouts.ts`) stops publishing
   `tryoutShareId`. The mirror is written with `merge: true`, so dropping the
   key from the projection is not enough: write `tryoutShareId: deleteField()`
   once, or stale mirrors keep the value forever.
3. Optionally require the old link doc to be gone when the share id changes
   (the `retiredFeedGone` pattern: `!existsAfter(portalLinks/<old id>)`), so no
   client can rotate without revoking.

After phase 2 a team id alone lets nobody submit, and rotating the link
actually cuts off whoever held the old one. Until then, treat the link as an
address, not a password.

### 13) Availability form: every date is a date

Expected: a public availability submission's `dates` is a list of bare
`yyyy-mm-dd` strings (at most 400), and `blocks` is a list no longer than
`dates`. Before, both were bounded only in length: `dates: [{ x: 1 }]` crashed
the coach's Availability tab, and one element could be a 900 KB string.

Rules cannot loop over a list, so `isoDateListOk()` checks the elements through
`join(',')`: the joined string must match `date(,date)*` **and** be exactly
`11 × n − 1` characters long, which rules out one element hiding many. A map
inside the list makes `join()` fail, which denies the write. The same check now
covers `portalSchedules` (`gameDays` / `practiceDays`), the coach-published doc
a parent's browser reads.

- As a parent's anonymous session, submit `dates: [{ x: 1 }]`, a 900 KB
  string, `"2026-8-1"`, a number, or many dates joined into one element —
  each denied.
- Submit more `blocks` than `dates`, or `blocks` with no `dates` — denied.
- Submit what the form really sends — one day; 366 days, each with a time
  window and a 140-character reason — succeeds. Absent or empty lists succeed.
- As the coach, create a submission in any shape (the backfill
  copies legacy entries verbatim) — succeeds.
- The other three forms take no list a parent controls except
  `comfortablePositions`, which is pinned to the two declared positions; a map
  or an oversized string there, or a list/map in any text field, is denied.

**Accepted residual: the contents of `blocks`.** Each block is a map
(`{ date, startTime?, endTime?, reason? }`), and rules can neither loop over a
list of maps nor `join()` one. What is enforced is the count. A hostile block
can still be the wrong shape or oversized (bounded by Firestore's 1 MiB
document limit), so **the coach app must read `blocks` defensively** — treat
anything that isn't a string where a string is expected as absent, never
render a block field straight into the page.

**Phase 2 (rules, then client, then rules again).** Send the details in a form rules _can_
check: a list of strings, one per date that has details, e.g.
`blockNotes: ["2026-08-01|09:00|17:30|camp"]`, with the reason stripped of
newlines. Joined with `\n` that is one regex
(`date\|HH:MM?\|HH:MM?\|[^\n]{0,140}` per line), which bounds every line; the
list length is capped as today. Unlike `dates` the lines vary in length, so an
element can smuggle a newline — but all that buys is two well-formed notes in
one element, and the reader splits each element on newlines. Order: (1) these rules add `blockNotes`
to the allowlist with that check, (2) the portal sends `blockNotes` alongside
`blocks` and the coach app prefers it, (3) one release later the rules drop
`blocks` from the public allowlist.

### 14) A deleted team's id can't be claimed (`deletedTeams`)

Expected: once a team is deleted, nobody can create a team at its id again.
Every rule decides who a team's coach is by reading `teams/{teamId}`, and Firestore
does not cascade deletes — so whoever re-created a deleted team's id became
"owner" of whatever outlived it (eval rounds, any signup the sweep missed, its
form link and mirror). A parent who learned the team id from a form link only
needed a Google sign-in.

Two markers close it, both checked by the team **create** rule:

- **`deletedTeams/{teamId}`** — a tombstone `{ deletedAt, deletedBy }` that
  `deleteTeamCmd` writes in the same batch that deletes the team doc. It can
  only be created by the team's owner, only in a commit that also deletes the
  team doc, and only with exactly those two fields. It is never updated,
  deleted, listed or read.
- **`teamPublic/{teamId}`** — the public mirror. Only a team's coach can write one,
  so a mirror with no team doc behind it marks a deleted team. This covers
  every team deleted before tombstones existed, and any team deleted by a
  cached client that doesn't write one.

The team **delete** rule deliberately does not require the tombstone: a cached
client must still be able to delete.

- As the owner, commit the delete batch — the team doc, the tombstone, and
  deletes of the mirror, invite, form link, form schedule and calendar feed —
  succeeds, whether or not the link, schedule and feed docs exist. (Deleting a
  missing doc in those four collections is an allowed no-op for a coach
  account; without that one never-created doc sank the whole batch. That was
  already a live bug: a team with a calendar link but no published feed could
  not be deleted.)
- As anyone — a stranger, or the old owner — create a team at the deleted id
  — denied. Read or list the eval rounds left under it — denied.
- Delete the team doc alone, the way a cached client does, then try to
  re-create the id — denied (its mirror still stands, and nobody can delete
  an orphaned mirror).
- Create a team at a brand-new id — succeeds.
- Write a tombstone without deleting the team, as anyone but the owner, for an
  id that was never a team, with extra fields, or naming someone else — each
  denied.

**Deploy order.** Rules first. The new delete batch against rules that predate
`deletedTeams` is refused whole ("Delete failed") — it fails closed, and works
as soon as the rules land. A cached client against the new rules is unaffected.

**What this does not do.** It does not delete anything. Documents a past
delete left behind are still there, unreachable by any client; purging them
needs the Admin SDK (a one-off script, like the portal-link backfill). And a
team deleted by a cached client whose mirror was also removed by hand has no
marker at all.

### 15) A stale role or a stale `members` entry opens nothing

**A stored `head` role only counts while its holder is in `members`.** The
owner is the coach regardless (legacy teams don't always list their owner). A
uid that is in `coachRoles` as `head` but no longer in `members` is nobody: no
read of the team doc, no evaluation round, no sibling doc.

**Everything a team publishes is its coach's to write.** Each of these resolves
the coach with a `get()` of the team doc (`isCoachOfTeam`):

| Doc                            | Coach may                                              |
| ------------------------------ | ------------------------------------------------------ |
| `teamPublic/{teamId}`          | create, update, delete                                 |
| `portalLinks/{slug}`           | create (current share id only), delete — live or stale |
| `portalSchedules/{slug}`       | create, update, delete                                 |
| `calendarFeeds/{teamId.token}` | create, update (current token only), delete            |
| `teamInvites/{code}`           | delete only (section 3)                                |

- As a `head` in `coachRoles` who is not in `members` — read the team doc, read
  or write an eval round, list players, delete the team's link doc — each
  denied.
- As a uid listed in `members` without a `head` role — write the mirror, create
  or delete a link doc (the live one or a rotated-out one), publish schedule
  days or the calendar feed — each denied.
- As the owner, or a co-head still in `members` — each succeeds.
- As the sole member of a legacy unclaimed team — claim it (succeeds), and use
  the tryout controls before or after the claim (succeeds).

### 16) User settings docs, and what still needs configuration

Expected: `users/{uid}/settings/{docId}` is readable by its uid, and writable
only by a **coach account** and only at the one doc the app uses, `teams`.
Before, any session — a parent's anonymous form session included — could write
unlimited documents of any id and size under its own uid.

- As a parent's anonymous session, write under your own uid (any doc id) —
  denied. Read your own doc — allowed.
- As a coach account, write `settings/anything-else` — denied; create, merge
  into, read and delete `settings/teams` — succeeds.

**Recommended follow-ups (not rules changes — they need console or product
decisions).**

- **App Check.** The public forms are open by design, so a determined script
  can still create many small, valid submissions, sign in anonymously without
  limit, or write `settings/teams` under many `{appId}` namespaces. Rules
  bound each document; only App Check (reCAPTCHA Enterprise / Play Integrity,
  enabled in the Firebase Console and enforced for Firestore) bounds _who is
  calling_. Roll it out in monitor mode first: a cached client without the
  App Check SDK is rejected once enforcement is on.
- **Enforcing the CSP.** `vercel.json` now sends the full policy as
  `Content-Security-Policy-Report-Only`. It has no `report-uri`, so violations
  only show in the browser console (as `[Report Only]` lines). Before moving
  it to the enforcing header: open the live app with the console open, sign in
  with Google and with an email link, load a team with a legacy logo, check
  the weather and a PDF export, and fix whatever is reported. A report
  collector (Sentry's CSP endpoint, or a small `/api` route) would turn that
  into data from real devices.
- **Workflow actions are pinned by tag, not by commit SHA** (`actions/checkout@v5`
  and friends). Pin each to a full SHA and let Dependabot bump them.

## Sequencing the tryout-portal privacy fix

The portal now reads a sanitized `teamPublic` mirror instead of the full team
doc, and the rules drop the old broad public read. Because the rules
auto-deploy on merge to `main`, **the mirror-writing client must reach
production before (or with) the rules tightening**, or existing share links
will 404 until each team's mirror exists.

The coach client writes/backfills a team's mirror automatically the moment the
coach loads that team (the `buildPublicMirror` effect in `App.tsx`). To roll
out safely:

1. Ship the client (mirror write + portal read switch) and let coaches open the
   app so mirrors backfill. The old rules still allow the portal to work in the
   meantime.
2. Once mirrors are populated, allow the `firestore.rules` change to deploy
   (the removal of the broad public read + the new `teamPublic` block).
3. Smoke-test an existing share link end-to-end after the rules land.

If you must land both at once, expect a short window where a share link for a
team whose mirror hasn't been written yet shows "Link not found" until a coach
opens the app.

## Rollback

If deployed rules break access:

1. In Firebase Console → Firestore Rules, open previous published version.
2. Re-publish previous known-good rules.
3. Create a follow-up commit in repo to match the rollback version.

## Operational tips

- Keep this file and `firestore.rules` updated in the same PR.
- Deploy rules in low-risk windows (not immediately before games).
- After deploy, smoke-test the coach app and the tryout portal immediately.
