# Design: where evaluation rounds live, and who can touch them

_Status: **COMPLETE.** The `evalRounds` subcollection is the sole home for
evaluation rounds, and it is the coach's alone. The legacy `evaluationEvents`
array is dropped from the team doc and the rules RATCHET it (a straggler doc
may rewrite/remove the field, but no update may recreate it once gone and no
new doc may be created with it). Deliberately retained as the self-limiting
migration long tail: the lazy backfill (`backfillOwnEvalRounds`) and the
coverage-gated drop (`allLegacyRoundsMigrated` + `dropEvalEventsArray`) still
run for any team not opened since the cutover, and the ratchet explicitly
permits both._

## Layout

One document per round at `teams/{teamId}/evalRounds/{roundId}`, each stamped
with `evaluatorId` (the uid whose scores it holds). The coach app subscribes to
the whole collection and assembles the docs into the `evaluationEvents`-shaped
array the rest of the app consumes (`buildEvalRoundsQuery` +
`assembleEvalRounds` in `src/utils/evalRounds.ts`). Saves and deletes are
per-document (`saveEvalRound` / `deleteEvalRound`), so they are inherently
concurrency-safe and a failed one surfaces an error instead of silently
dropping grades.

(Code comments that cite "Option A" of this doc mean this layout.)

## Why rounds are not on the team doc

1. **Reads can't be field-scoped on a document.** Firestore rules allow or deny
   a whole document. The team doc's read rule has to stay plain membership —
   the owner, or any uid in `members` — because the app finds a coach's teams
   with `where("members", "array-contains", uid)` and Firestore only runs a
   query it can prove the rule from (section 2 of
   `docs/firebase-rules-rollout.md`). So anything on the team doc is readable
   by a uid that is still listed there without being the coach. Evaluations
   are the most private thing a team holds; they must not live on a document
   with a read rule that wide.
2. **Rules can't iterate arrays.** A rule can diff two values and test set
   membership, but it cannot loop an array to check each element. Nothing
   useful can be enforced about the _contents_ of a rounds array; a document
   per round can be checked field by field.
3. **Size.** The team doc is capped at 1 MiB and holds everything else. Rounds
   in their own documents stop competing for it.

## The rules

```
match /teams/{teamId}/evalRounds/{roundId} {
  allow read, delete: if isTeamCoach();
  allow create: if isTeamCoach()
                && request.resource.data.evaluatorId == request.auth.uid;
  allow update: if isTeamCoach()
                && request.resource.data.evaluatorId == resource.data.evaluatorId;
}
```

`isTeamCoach()` is `isCoachOf` applied to the parent team doc, fetched with a
`get()` — the one definition of a team's coach that every rule uses: the
owner; or a uid in `members` whose stored `coachRoles` entry is `head`; or the
only member of a team that has no owner yet (section 1 of
`docs/firebase-rules-rollout.md`).

- **Reading and listing** every round on the team is the coach's, and nobody
  else's. A uid that is merely listed in `members` reads none — not even a
  round stamped with its own uid — and a query filtered to its own uid is
  denied too.
- **Deleting** any round is the coach's. That is what lets the owner's app
  remove rounds left on a team from when it was shared, and what season
  advance relies on.
- **`evaluatorId`** is how the app tells the coach's rounds apart. A new round
  is always stamped with the writer's own uid, and a round is never re-stamped
  (delete and recreate instead).

Pinned by the `evalRounds subcollection (the coach's alone)` suite in
`firestore-tests/rules.test.ts`, and by `a 'head' role only counts for someone
still in members` for the stale-role case.

## The legacy array and its ratchet

Rounds used to be the `evaluationEvents` array on the team doc. The update rule
for the team doc ratchets that field: an update may carry `evaluationEvents`
only if the doc already has it (schema-ladder rewrites and the `deleteField()`
drop keep working on a straggler), and a create may never include it — so the
field can only ever disappear from the fleet. `createTeam` writes
`NEW_TEAM_DOC` (`DEFAULT_TEAM_DATA` minus the legacy keys) accordingly. Pinned
by the `evaluationEvents legacy-field ratchet` suite.

The long tail for a team not opened since the cutover, all in
`src/utils/evalRounds.ts` and driven from `TeamProvider`:

- **Backfill** — `backfillOwnEvalRounds` mirrors the coach's own rounds from
  the array into the subcollection (the create rule only admits rounds stamped
  with the writer's uid). Idempotent.
- **Drop** — once `allLegacyRoundsMigrated` proves every legacy round id is
  present in the subcollection, `dropEvalEventsArray` deletes the field. This
  is the one irreversible step, so it is conservative: an empty or failed
  subcollection read can never trigger it.

Both no-op once the doc no longer carries the array.
