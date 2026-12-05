import { readFileSync } from "fs";
import { resolve } from "path";
import { createRequire } from "module";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  deleteField,
  doc,
  FieldPath,
  getDoc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  writeBatch,
  where,
} from "firebase/firestore";
// The REAL payload createTeam writes (minus name/owner/members) — imported so
// the "a fresh team can be created" ratchet test proves the actual client
// shape, not a hand-maintained copy of it.
import { NEW_TEAM_DOC } from "../src/constants/ui";

// Firestore security-rule tests. Run with `npm run test:rules`, which wraps
// these in `firebase emulators:exec --only firestore` so the emulator is up
// (FIRESTORE_EMULATOR_HOST set) for the duration. Requires firebase-tools and
// a Java runtime (the Firestore emulator dependency).

const APP_ID = "baseball_lineup_v1";
const PROJECT_ID = "coachs-card-rules-test";

const OWNER = "owner-uid";
const ASSISTANT = "assistant-uid";
// A non-owner member the owner promoted to 'head' via setCoachRole — has full
// head privileges (incl. finances) without being ownerId.
const COHEAD = "cohead-uid";
const OUTSIDER = "outsider-uid";
const JOINER = "joiner-uid";
// Sole member of a legacy unclaimed team (no ownerId) — the auto-claim path.
const SOLO = "solo-uid";

let testEnv: RulesTestEnvironment;

const teamPath = (teamId: string) =>
  ["artifacts", APP_ID, "public", "data", "teams", teamId] as const;
const evalRoundPath = (teamId: string, roundId: string) =>
  [
    "artifacts",
    APP_ID,
    "public",
    "data",
    "teams",
    teamId,
    "evalRounds",
    roundId,
  ] as const;
// Firestore auto-ids are exactly 20 chars; the public create lane requires
// that length so a portal writer can never plant a doc at a short legacy
// genId ("ts-xxxxxxxx") and shadow a real family's not-yet-migrated entry.
const AUTO_ID = "aAbBcCdDeEfFgGhHiIjJ";
const AUTO_ID_2 = "kKlLmMnNoOpPqQrRsStT";

const tryoutSignupPath = (teamId: string, signupId: string) =>
  [
    "artifacts",
    APP_ID,
    "public",
    "data",
    "teams",
    teamId,
    "tryoutSignups",
    signupId,
  ] as const;
const interestSignupPath = (teamId: string, leadId: string) =>
  [
    "artifacts",
    APP_ID,
    "public",
    "data",
    "teams",
    teamId,
    "interestSignups",
    leadId,
  ] as const;
const playerInfoSubPath = (teamId: string, subId: string) =>
  [
    "artifacts",
    APP_ID,
    "public",
    "data",
    "teams",
    teamId,
    "playerInfoSubmissions",
    subId,
  ] as const;
const availabilitySubPath = (teamId: string, subId: string) =>
  [
    "artifacts",
    APP_ID,
    "public",
    "data",
    "teams",
    teamId,
    "availabilitySubmissions",
    subId,
  ] as const;
const gameDocPath = (teamId: string, gameId: string) =>
  [
    "artifacts",
    APP_ID,
    "public",
    "data",
    "teams",
    teamId,
    "games",
    gameId,
  ] as const;
const playerDocPath = (teamId: string, playerId: string) =>
  [
    "artifacts",
    APP_ID,
    "public",
    "data",
    "teams",
    teamId,
    "players",
    playerId,
  ] as const;
const mirrorPath = (teamId: string) =>
  ["artifacts", APP_ID, "public", "data", "teamPublic", teamId] as const;
const portalLinkPath = (slug: string) =>
  ["artifacts", APP_ID, "public", "data", "portalLinks", slug] as const;
const portalSchedulePath = (slug: string) =>
  ["artifacts", APP_ID, "public", "data", "portalSchedules", slug] as const;
const calendarFeedPath = (feedId: string) =>
  ["artifacts", APP_ID, "public", "data", "calendarFeeds", feedId] as const;
const invitePath = (code: string) =>
  ["artifacts", APP_ID, "public", "data", "teamInvites", code] as const;
const settingsPath = (uid: string, docId = "teams") =>
  ["artifacts", APP_ID, "users", uid, "settings", docId] as const;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync(resolve(__dirname, "../firestore.rules"), "utf8"),
    },
  });
});

afterAll(async () => {
  await testEnv?.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  // Seed a team with an owner + one assistant, a sanitized mirror, and an
  // invite-lookup doc, all with security rules disabled.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, ...teamPath("team-1")), {
      name: "Hawks",
      ownerId: OWNER,
      members: [OWNER, ASSISTANT, COHEAD],
      coachRoles: {
        [OWNER]: "head",
        [ASSISTANT]: "assistant",
        [COHEAD]: "head",
      },
      joinCode: "ABC234",
      tryoutsOpen: true,
      tryoutShareId: "share-1",
      tryoutSignups: [{ id: "s1", firstName: "Existing" }],
      interestSignups: [{ id: "i1", firstName: "Lead" }],
      // Legacy Phase 1b arrays, still on the doc: the member cleanup shapes
      // are exercised against these, and the ratchet tests drop them.
      playerInfoSubmissions: [{ id: "pi0", firstName: "Old" }],
      availabilitySubmissions: [{ id: "av0", firstName: "Old" }],
      // Legacy Phase 3a array — the games ratchet only admits writes carrying
      // the key while the doc still has it, so the pre-drop member shapes
      // below need it seeded.
      games: [{ id: "g1", date: "2026-06-01", opponent: "Sharks" }],
      // Legacy Phase 3b array, same story: the players ratchet only admits a
      // write carrying the key while the doc still has it.
      players: [{ id: "p1", name: "Ada", number: "7" }],
      // A head-coach eval round, so finding-3.1 tests can target the head's
      // private grades from an assistant context.
      evaluationEvents: [
        {
          id: "ev-head",
          date: "2026-06-01",
          coachRole: "Head",
          evaluatorId: OWNER,
          grades: { p1: { contact: 5 } },
        },
      ],
      finances: {
        clubFee: 500,
        payments: [
          { id: "pay-1", playerId: "p1", date: "2026-03-01", amount: 250 },
        ],
      },
    });
    // Per-author eval rounds in the evalRounds subcollection (finding 3.1,
    // Option A). One authored by the head/owner, one by the assistant, so the
    // scoping tests can target each from the other's context.
    await setDoc(doc(db, ...evalRoundPath("team-1", "round-head")), {
      evaluatorId: OWNER,
      coachRole: "Head",
      date: "2026-06-01",
      grades: { p1: { contact: 5 } },
    });
    await setDoc(doc(db, ...evalRoundPath("team-1", "round-asst")), {
      evaluatorId: ASSISTANT,
      coachRole: "Assistant",
      date: "2026-06-02",
      grades: { p1: { contact: 3 } },
    });
    // Per-entry signup docs (Phase 1 of docs/firestore-data-migration.md) —
    // one in each subcollection so the member/anonymous read + update/delete
    // scoping tests have an existing doc to target.
    await setDoc(doc(db, ...tryoutSignupPath("team-1", "ts-doc-1")), {
      id: "ts-doc-1",
      submittedAt: "2026-07-01T00:00:00.000Z",
      firstName: "Sub",
      lastName: "Collection",
      status: "tryout",
    });
    await setDoc(doc(db, ...interestSignupPath("team-1", "il-doc-1")), {
      id: "il-doc-1",
      submittedAt: "2026-07-02T00:00:00.000Z",
      firstName: "Lead",
      lastName: "Doc",
    });
    // Per-entry portal submissions (Phase 1b) — one in each subcollection so
    // the member/anonymous read + update/delete scoping tests have an
    // existing doc to target.
    await setDoc(doc(db, ...playerInfoSubPath("team-1", "pi-doc-1")), {
      id: "pi-doc-1",
      submittedAt: "2026-07-03T00:00:00.000Z",
      firstName: "Sizing",
      lastName: "Doc",
      shirtSize: "YM",
    });
    await setDoc(doc(db, ...availabilitySubPath("team-1", "av-doc-1")), {
      id: "av-doc-1",
      submittedAt: "2026-07-04T00:00:00.000Z",
      firstName: "Away",
      lastName: "Doc",
      dates: ["2026-07-10"],
    });
    // Legacy unclaimed team (no ownerId, no coachRoles): the sole member's
    // auto-claim write must keep working under the new guards.
    await setDoc(doc(db, ...teamPath("team-legacy")), {
      name: "Legacy",
      members: [SOLO],
    });
    await setDoc(doc(db, ...mirrorPath("team-1")), {
      name: "Hawks",
      tryoutsOpen: true,
      tryoutShareId: "share-1",
      tryoutDateSlugs: [],
    });
    await setDoc(doc(db, ...invitePath("ABC234")), {
      teamId: "team-1",
      teamName: "Hawks",
      updatedAt: 1,
    });
  });
});

const dbFor = (uid?: string) =>
  uid
    ? testEnv.authenticatedContext(uid).firestore()
    : testEnv.unauthenticatedContext().firestore();

// A REAL anonymous session — what a parent's browser holds after using a
// public form (the portals call signInAnonymously). dbFor(uid) above models
// a coach account; the token's sign_in_provider is what tells them apart.
const anonFor = (uid: string) =>
  testEnv
    .authenticatedContext(uid, { firebase: { sign_in_provider: "anonymous" } })
    .firestore();

describe("private team doc reads", () => {
  it("denies a non-member reading the full team doc", async () => {
    await assertFails(getDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1"))));
  });

  it("allows a member to read the team doc", async () => {
    await assertSucceeds(getDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1"))));
  });

  it("does NOT expose the full team doc via a join code (no code-read rule)", async () => {
    // Regression: the old `allow read if joinCode != null` leaked the whole doc.
    await assertFails(getDoc(doc(dbFor(JOINER), ...teamPath("team-1"))));
  });

  // The orphaned-team recovery in App.tsx (restores a settings doc whose
  // teams list was clobbered) depends on this query being provable under the
  // member-read rule.
  it("allows a member to query teams by their own membership", async () => {
    const db = dbFor(ASSISTANT);
    await assertSucceeds(
      getDocs(
        query(
          collection(db, "artifacts", APP_ID, "public", "data", "teams"),
          where("members", "array-contains", ASSISTANT),
        ),
      ),
    );
  });

  it("denies querying teams by someone ELSE's membership", async () => {
    const db = dbFor(OUTSIDER);
    await assertFails(
      getDocs(
        query(
          collection(db, "artifacts", APP_ID, "public", "data", "teams"),
          where("members", "array-contains", ASSISTANT),
        ),
      ),
    );
  });
});

describe("owner / assistant constraints", () => {
  it("denies an assistant changing ownerId", async () => {
    await assertFails(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        ownerId: ASSISTANT,
      }),
    );
  });

  it("denies an assistant removing another member", async () => {
    await assertFails(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        members: [ASSISTANT], // dropped the owner
      }),
    );
  });

  it("lets an assistant remove only themselves (leave team)", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        members: arrayRemove(ASSISTANT),
      }),
    );
  });

  it("lets the owner delete the team", async () => {
    await assertSucceeds(deleteDoc(doc(dbFor(OWNER), ...teamPath("team-1"))));
  });

  it("denies a non-owner deleting the team", async () => {
    await assertFails(deleteDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1"))));
  });

  it("lets the sole member of a legacy unclaimed team auto-claim it", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(SOLO), ...teamPath("team-legacy")), {
        ownerId: SOLO,
      }),
    );
  });
});

// docs/FINANCES-AUDIT.md finding 3.1: writes touching `finances` are
// head-coach-only (owner or a coachRoles-promoted 'head'). Reads cannot be
// field-gated on a single doc, so assistant READ access remains — accepted.
describe("finances head-gate", () => {
  const financesPatch = {
    finances: { clubFee: 750, payments: [] },
  };

  it("lets the owner rewrite finances", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), financesPatch),
    );
  });

  it("lets the owner write finances via setDoc merge (persistTeam shape)", async () => {
    await assertSucceeds(
      setDoc(doc(dbFor(OWNER), ...teamPath("team-1")), financesPatch, {
        merge: true,
      }),
    );
  });

  it("lets a promoted co-head rewrite finances", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), financesPatch),
    );
  });

  it("lets a co-head append a payment via dotted-path arrayUnion", async () => {
    // The concurrency-safe write shape (updateFinances): only `finances`
    // lands in affectedKeys, exactly what the gate expects.
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        "finances.payments": arrayUnion({
          id: "pay-2",
          playerId: "p2",
          date: "2026-03-02",
          amount: 100,
        }),
      }),
    );
  });

  it("denies an assistant rewriting finances", async () => {
    await assertFails(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), financesPatch),
    );
  });

  it("denies an assistant dotted-path finances append", async () => {
    await assertFails(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        "finances.expenses": arrayUnion({
          id: "exp-1",
          date: "2026-03-02",
          label: "Sneaky",
          amount: 1,
        }),
      }),
    );
  });

  it("denies an assistant bundling finances with an allowed field", async () => {
    // The whole write is denied — matching the client's optimistic-revert UX.
    await assertFails(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        name: "Hawks Renamed",
        ...financesPatch,
      }),
    );
  });

  it("still lets an assistant write non-finance fields", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        name: "Hawks Renamed",
      }),
    );
  });
});

// The concurrency-safe team-array writes (updateTeamArrays) use bare-key
// dotted updateDoc paths — players/games/practices are deliberately
// member-writable, so these payload shapes must pass the base member-update
// rule for any member and stay closed to outsiders. (Eval rounds are NOT in
// this facade — they live per-doc in the evalRounds subcollection.)
describe("team-array granular writes (updateTeamArrays shapes)", () => {
  it("lets an assistant append a player via arrayUnion", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        players: arrayUnion({ id: "p-new", name: "Cai" }),
      }),
    );
  });

  it("lets an assistant remove a game via arrayRemove and rewrite games", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        games: arrayRemove({ id: "g-gone" }),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        practices: [{ id: "pr-1", date: "2026-07-02" }],
      }),
    );
  });

  it("lets a member merge a multi-array cascade in one updateDoc (remove-player shape)", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        players: arrayRemove({ id: "p1" }),
        games: [],
      }),
    );
  });

  it("denies an outsider the same append", async () => {
    await assertFails(
      updateDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), {
        players: arrayUnion({ id: "p-evil", name: "Nope" }),
      }),
    );
  });

  it("still denies an assistant smuggling finances into an array write", async () => {
    await assertFails(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        players: arrayUnion({ id: "p-new", name: "Cai" }),
        "finances.payments": arrayUnion({ id: "pay-x", amount: 1 }),
      }),
    );
  });

  // Tryout-season arrays: the anonymous portal append lanes are REMOVED (see
  // "public signup append constraints"), while members keep the full granular
  // shapes — append, exact-entry arrayRemove, and whole-array rewrite —
  // until each team's array is dropped.
  it("lets a member use the granular shapes on tryoutSignups", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        tryoutSignups: arrayUnion({ id: "ts-new", firstName: "Coach-added" }),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        tryoutSignups: arrayRemove({ id: "s1", firstName: "Existing" }),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        availabilitySubmissions: [],
      }),
    );
  });

  it("lets a member convert an interest lead in one updateDoc (append + arrayRemove)", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        tryoutSignups: arrayUnion({ id: "ts-conv", firstName: "Lead" }),
        interestSignups: arrayRemove({ id: "i1", firstName: "Lead" }),
      }),
    );
  });

  it("denies a non-member the coach-side tryout shapes (arrayRemove)", async () => {
    // With the public array lanes removed, NO non-member array shape gets
    // through — this pins the removal/rewrite case specifically.
    await assertFails(
      updateDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), {
        tryoutSignups: arrayRemove({ id: "s1", firstName: "Existing" }),
      }),
    );
  });
});

// docs/eval-authz-design.md step 5 — the finding-3.1 close-out. Eval rounds
// live in the per-author evalRounds subcollection (next describe); the legacy
// `evaluationEvents` array is DROPPED from the team doc. The base rules now
// RATCHET the field: a straggler doc that still carries it may rewrite or
// remove it (schema-ladder migration, the head's deleteField drop), but once
// gone — or on a brand-new doc — no write may (re)create it, so scoped eval
// data can never land back on the shared, member-readable doc. This block
// replaces the old "pinned, not endorsed" exposure tests.
describe("evaluationEvents legacy-field ratchet (finding 3.1 close-out)", () => {
  it("a member may still rewrite the array while the doc carries it (schema-ladder migration)", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        evaluationEvents: [
          {
            id: "ev-head",
            date: "2026-06-01",
            coachRole: "Head",
            evaluatorId: OWNER,
            grades: { p1: { power: 5 } },
          },
        ],
      }),
    );
  });

  it("the head can drop the leftover field, and NOBODY can recreate it after", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        evaluationEvents: deleteField(),
      }),
    );
    // Once gone, recreation is denied for every member — assistant AND head.
    await assertFails(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        evaluationEvents: [{ id: "ev-sneak", coachRole: "Assistant" }],
      }),
    );
    await assertFails(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        evaluationEvents: arrayUnion({ id: "ev-head-cannot-either" }),
      }),
    );
  });

  it("ordinary writes keep working on a doc without the legacy field", async () => {
    // The ratchet must not collaterally block post-drop team-doc writes.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        evaluationEvents: deleteField(),
      });
    });
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        players: arrayUnion({ id: "p-post-drop", name: "Cai" }),
      }),
    );
  });

  it("a new team doc cannot be born with the legacy field", async () => {
    await assertFails(
      setDoc(doc(dbFor(OWNER), ...teamPath("team-fresh")), {
        name: "Fresh",
        ownerId: OWNER,
        members: [OWNER],
        evaluationEvents: [],
      }),
    );
    await assertSucceeds(
      setDoc(doc(dbFor(OWNER), ...teamPath("team-fresh")), {
        name: "Fresh",
        ownerId: OWNER,
        members: [OWNER],
      }),
    );
  });

  it("an outsider still cannot touch the team doc at all", async () => {
    await assertFails(
      updateDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), {
        evaluationEvents: arrayUnion({ id: "ev-evil" }),
      }),
    );
    await assertFails(getDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1"))));
  });
});

// Phase 1 close-out (docs/firestore-data-migration.md): the legacy
// `tryoutSignups` / `interestSignups` arrays get the same ratchet as
// evaluationEvents. While a team doc still carries an array, every MEMBER
// write keeps working — coach-side arrayRemove cleanup, a stale pre-#587
// client's `tryoutSignups: []` season overwrite, and the deleteField drop
// itself. (The deprecated PUBLIC append lanes are now REMOVED outright —
// see "public signup append constraints".) Once a team's array is dropped
// (the irreversible migration step), NO write may recreate the key: not the
// base member rule, not team creation.
describe("signup-array legacy-field ratchet (Phase 1 drop irreversibility)", () => {
  it("a member may still overwrite / clean the arrays while the doc carries them", async () => {
    // The stale pre-#587 advanceSeason shape: a merge patch carrying
    // `tryoutSignups: []` alongside the season fields. Allowed while the
    // array exists — a cached coach client keeps working until THIS team's
    // drop lands (and the drop is issued by the head's own up-to-date app).
    await assertSucceeds(
      setDoc(
        doc(dbFor(OWNER), ...teamPath("team-1")),
        { currentSeason: "Fall 2026", tryoutsOpen: false, tryoutSignups: [] },
        { merge: true },
      ),
    );
    // Exact-entry arrayRemove cleanup (removeLegacySignupEntries shape).
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        interestSignups: arrayRemove({ id: "i1", firstName: "Lead" }),
      }),
    );
  });

  it("the head can drop both arrays in one write, and NOBODY can recreate them after", async () => {
    // dropLegacySignupArrays shape — the one irreversible step.
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        tryoutSignups: deleteField(),
        interestSignups: deleteField(),
      }),
    );
    // The stale-client `[]` resurrection (merge and update shapes) is denied
    // for every member — assistant AND head.
    await assertFails(
      setDoc(
        doc(dbFor(OWNER), ...teamPath("team-1")),
        { tryoutSignups: [] },
        { merge: true },
      ),
    );
    await assertFails(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        interestSignups: [],
      }),
    );
    // A member arrayUnion append can't recreate it either (the base-rule
    // ratchet).
    await assertFails(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        tryoutSignups: arrayUnion({ id: "ts-sneak", firstName: "Nope" }),
      }),
    );
    await assertFails(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        interestSignups: arrayUnion({ id: "il-sneak", firstName: "Nope" }),
      }),
    );
    // Nor can a cached anonymous portal client (whose lane no longer exists).
    await assertFails(
      updateDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), {
        tryoutSignups: arrayUnion({ id: "s2", firstName: "New" }),
      }),
    );
    await assertFails(
      updateDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), {
        interestSignups: arrayUnion({ id: "i2", firstName: "New" }),
      }),
    );
  });

  it("the single-key season-advance drop works and leaves the interest ARRAY alone", async () => {
    // dropLegacySignupArray("tryoutSignups") — season advance clears the
    // tryout array only; standing interest leads survive the rollover.
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        tryoutSignups: deleteField(),
      }),
    );
    // Interest array still exists → MEMBER cleanup shapes still work on it.
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        interestSignups: arrayRemove({ id: "i1", firstName: "Lead" }),
      }),
    );
    // But the public append lane is REMOVED — denied whether the array
    // survives (interest) or was dropped (tryout, even while tryoutsOpen).
    await assertFails(
      updateDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), {
        interestSignups: arrayUnion({ id: "i2", firstName: "New" }),
      }),
    );
    await assertFails(
      updateDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), {
        tryoutSignups: arrayUnion({ id: "s2", firstName: "New" }),
      }),
    );
  });

  it("ordinary writes keep working on a doc without the arrays", async () => {
    // The ratchet must not collaterally block post-drop team-doc writes —
    // request.resource.data is the POST-write doc, so a write that never
    // touches the dropped keys doesn't carry them either.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        tryoutSignups: deleteField(),
        interestSignups: deleteField(),
      });
    });
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        players: arrayUnion({ id: "p-post-drop", name: "Cai" }),
      }),
    );
    await assertSucceeds(
      setDoc(
        doc(dbFor(OWNER), ...teamPath("team-1")),
        { tryoutsOpen: false },
        { merge: true },
      ),
    );
  });

  it("a new team doc cannot be born with the arrays — and the REAL createTeam payload passes", async () => {
    await assertFails(
      setDoc(doc(dbFor(OWNER), ...teamPath("team-fresh")), {
        name: "Fresh",
        ownerId: OWNER,
        members: [OWNER],
        tryoutSignups: [],
      }),
    );
    await assertFails(
      setDoc(doc(dbFor(OWNER), ...teamPath("team-fresh")), {
        name: "Fresh",
        ownerId: OWNER,
        members: [OWNER],
        interestSignups: [],
      }),
    );
    // The exact shape createTeam writes (useTeamLifecycle): NEW_TEAM_DOC
    // (which seeds NONE of the ratcheted legacy fields) + league choice,
    // name, ownerId, members.
    await assertSucceeds(
      setDoc(doc(dbFor(OWNER), ...teamPath("team-fresh")), {
        ...NEW_TEAM_DOC,
        leagueRuleSet: "USSSA",
        name: "Fresh",
        ownerId: OWNER,
        members: [OWNER],
      }),
    );
  });

  it("the evaluationEvents ratchet is untouched by the new clauses", async () => {
    // Belt-and-braces regression for the neighbouring ratchet: rewrite while
    // present still works, recreation after a drop is still denied.
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        evaluationEvents: [],
      }),
    );
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        evaluationEvents: deleteField(),
      }),
    );
    await assertFails(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        evaluationEvents: [],
      }),
    );
  });
});

// Phase 1b: the same ratchet, extended to the last two portal-written arrays.
// With the deprecated PUBLIC append lanes now REMOVED (the Phase 1b exit,
// after their one compatibility release), the ratchet is total: member
// cleanup shapes still work while a doc carries an array, and once dropped
// NOBODY — member, head, or cached portal client — can recreate it.
describe("submission-array legacy-field ratchet (Phase 1b)", () => {
  it("member cleanup shapes still work while the doc carries the arrays", async () => {
    // Exact-entry arrayRemove (removeLegacySignupEntries shape).
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        playerInfoSubmissions: arrayRemove({ id: "pi0", firstName: "Old" }),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        availabilitySubmissions: arrayRemove({ id: "av0", firstName: "Old" }),
      }),
    );
  });

  it("the head can drop ALL FOUR arrays in one write, and no member recreates the new pair", async () => {
    // dropLegacySignupArrays' Phase 1b shape.
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        tryoutSignups: deleteField(),
        interestSignups: deleteField(),
        playerInfoSubmissions: deleteField(),
        availabilitySubmissions: deleteField(),
      }),
    );
    // A stale coach bundle's whole-array rewrite (the old apply/dedupe
    // shapes) must fail LOUDLY rather than resurrect the field.
    await assertFails(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        playerInfoSubmissions: [],
      }),
    );
    await assertFails(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        availabilitySubmissions: [{ id: "av-sneak" }, { id: "av-sneak-2" }],
      }),
    );
    // Under the deprecated lane a single-entry append could still recreate a
    // dropped field (any one-entry array IS a first append on an absent key).
    // With the lane REMOVED, even that shape is denied — the drop is
    // genuinely irreversible from every caller.
    await assertFails(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        availabilitySubmissions: arrayUnion({ id: "av-lane" }),
      }),
    );
  });

  it("DENIES a cached portal client's append post-drop — the self-healing window is closed", async () => {
    // During the lanes' one compatibility release an anonymous arrayUnion
    // could recreate a dropped field (self-healing: union surfaces it,
    // backfill mirrors it, head re-drops). The lanes are now gone, so the
    // former allow expectations flip to DENIED — the straggler's submit
    // catch shows its retry-or-contact-the-coach error instead.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        playerInfoSubmissions: deleteField(),
        availabilitySubmissions: deleteField(),
      });
    });
    await assertFails(
      updateDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), {
        playerInfoSubmissions: arrayUnion({ id: "pi-cached", firstName: "N" }),
      }),
    );
    await assertFails(
      updateDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), {
        availabilitySubmissions: arrayUnion({ id: "av-cached", dates: [] }),
      }),
    );
  });

  it("a new team doc cannot be born with the submission arrays", async () => {
    await assertFails(
      setDoc(doc(dbFor(OWNER), ...teamPath("team-fresh")), {
        name: "Fresh",
        ownerId: OWNER,
        members: [OWNER],
        playerInfoSubmissions: [],
      }),
    );
    await assertFails(
      setDoc(doc(dbFor(OWNER), ...teamPath("team-fresh")), {
        name: "Fresh",
        ownerId: OWNER,
        members: [OWNER],
        availabilitySubmissions: [],
      }),
    );
  });
});

// Phase 3a: the games array joins the ladder — the first COACH-written lane,
// with no public append lane, so its ratchet is total from day one.
describe("games legacy-field ratchet + subcollection (Phase 3a)", () => {
  it("member shapes still work while the doc carries the games array", async () => {
    // Exact-entry arrayRemove (the deleted-game legacy-twin cleanup).
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        games: arrayRemove({
          id: "g1",
          date: "2026-06-01",
          opponent: "Sharks",
        }),
      }),
    );
    // A whole-array rewrite (a stale pre-migration coach bundle's mapEntries).
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        games: [{ id: "g1", date: "2026-06-01", opponent: "Sharks" }],
      }),
    );
  });

  it("the head can drop the games array, and NOBODY can recreate it after", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        games: deleteField(),
      }),
    );
    await assertFails(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), { games: [] }),
    );
    await assertFails(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        games: arrayUnion({ id: "g-sneak", opponent: "Nope" }),
      }),
    );
  });

  it("a new team doc cannot be born with the games array — and the REAL createTeam payload passes", async () => {
    await assertFails(
      setDoc(doc(dbFor(OWNER), ...teamPath("team-fresh")), {
        name: "Fresh",
        ownerId: OWNER,
        members: [OWNER],
        games: [],
      }),
    );
    // NEW_TEAM_DOC stopped seeding games in the same change that added the
    // create ratchet — the real payload must keep passing.
    await assertSucceeds(
      setDoc(doc(dbFor(OWNER), ...teamPath("team-fresh")), {
        ...NEW_TEAM_DOC,
        name: "Fresh",
        ownerId: OWNER,
        members: [OWNER],
      }),
    );
  });

  it("scopes the games subcollection to members (read + write)", async () => {
    await assertSucceeds(
      setDoc(doc(dbFor(ASSISTANT), ...gameDocPath("team-1", "g-doc-1")), {
        id: "g-doc-1",
        date: "2026-06-08",
        opponent: "Comets",
        status: "scheduled",
      }),
    );
    await assertSucceeds(
      getDoc(doc(dbFor(OWNER), ...gameDocPath("team-1", "g-doc-1"))),
    );
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...gameDocPath("team-1", "g-doc-1")), {
        status: "final",
        teamScore: 5,
        opponentScore: 3,
      }),
    );
    await assertSucceeds(
      deleteDoc(doc(dbFor(ASSISTANT), ...gameDocPath("team-1", "g-doc-1"))),
    );
    // The lazy backfill copies legacy entries VERBATIM at their short genId
    // ids — a member create at "g-xxxxxxxx" must work (no id-length floor on
    // this member-only lane).
    await assertSucceeds(
      setDoc(doc(dbFor(OWNER), ...gameDocPath("team-1", "g-legacy1")), {
        id: "g-legacy1",
        date: "2026-05-01",
        opponent: "Legacy",
        someLegacyKey: "kept-verbatim",
      }),
    );
  });

  it("denies outsiders and anonymous callers everything on the games subcollection", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ...gameDocPath("team-1", "g-priv")), {
        id: "g-priv",
        date: "2026-06-15",
        opponent: "Private",
      });
    });
    await assertFails(
      getDoc(doc(dbFor(OUTSIDER), ...gameDocPath("team-1", "g-priv"))),
    );
    await assertFails(getDoc(doc(dbFor(), ...gameDocPath("team-1", "g-priv"))));
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...gameDocPath("team-1", "g-evil")), {
        id: "g-evil",
        opponent: "Planted",
      }),
    );
    await assertFails(
      deleteDoc(doc(dbFor(OUTSIDER), ...gameDocPath("team-1", "g-priv"))),
    );
  });
});

// Phase 3b: players — the LAST array on the ladder. Same total ratchet as
// games (no public lane has ever existed for the roster) and the same
// member-only subcollection.
describe("players legacy-field ratchet + subcollection (Phase 3b)", () => {
  it("member shapes still work while the doc carries the players array", async () => {
    // Exact-entry arrayRemove (the removed-player legacy-twin cleanup).
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        players: arrayRemove({ id: "p1", name: "Ada", number: "7" }),
      }),
    );
    // A whole-array rewrite (a stale pre-migration coach bundle's mapEntries).
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        players: [{ id: "p1", name: "Ada", number: "7" }],
      }),
    );
  });

  it("the head can drop the players array, and NOBODY can recreate it after", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        players: deleteField(),
      }),
    );
    // Post-drop a stale client's roster write fails LOUDLY rather than
    // landing in an array the union no longer reads — the property that makes
    // the drop safe against a mixed-version fleet.
    await assertFails(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), { players: [] }),
    );
    await assertFails(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        players: arrayUnion({ id: "p-sneak", name: "Nope" }),
      }),
    );
  });

  it("a new team doc cannot be born with the players array — and the REAL createTeam payload passes", async () => {
    await assertFails(
      setDoc(doc(dbFor(OWNER), ...teamPath("team-fresh")), {
        name: "Fresh",
        ownerId: OWNER,
        members: [OWNER],
        players: [],
      }),
    );
    // NEW_TEAM_DOC stopped seeding players in the same change that added this
    // create ratchet — the real payload must keep passing. (The games case
    // above asserts the same thing; both keys have to be absent at once for
    // createTeam to work at all, so this is the combined regression guard.)
    await assertSucceeds(
      setDoc(doc(dbFor(OWNER), ...teamPath("team-fresh")), {
        ...NEW_TEAM_DOC,
        name: "Fresh",
        ownerId: OWNER,
        members: [OWNER],
      }),
    );
  });

  it("scopes the players subcollection to members (read + write)", async () => {
    await assertSucceeds(
      setDoc(doc(dbFor(ASSISTANT), ...playerDocPath("team-1", "p-doc-1")), {
        id: "p-doc-1",
        name: "Grace",
        number: "12",
        comfortablePositions: ["SS", "2B"],
      }),
    );
    await assertSucceeds(
      getDoc(doc(dbFor(OWNER), ...playerDocPath("team-1", "p-doc-1"))),
    );
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...playerDocPath("team-1", "p-doc-1")), {
        number: "13",
      }),
    );
    await assertSucceeds(
      deleteDoc(doc(dbFor(ASSISTANT), ...playerDocPath("team-1", "p-doc-1"))),
    );
    // The lazy backfill copies legacy roster entries VERBATIM at their short
    // genId ids — a member create at "p-xxxxxxxx" must work (no id-length
    // floor on this member-only lane).
    await assertSucceeds(
      setDoc(doc(dbFor(OWNER), ...playerDocPath("team-1", "p-legacy1")), {
        id: "p-legacy1",
        name: "Legacy Kid",
        restrictions: ["P"],
        someLegacyKey: "kept-verbatim",
      }),
    );
  });

  it("denies outsiders and anonymous callers everything on the players subcollection", async () => {
    // The roster is minor-child PII (names, DOBs, health notes), so this is
    // the same closed door the signup lanes get — there is deliberately no
    // public read even though the team's PUBLIC MIRROR exists for the portal.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ...playerDocPath("team-1", "p-priv")), {
        id: "p-priv",
        name: "Private Kid",
        dob: "2015-04-02",
      });
    });
    await assertFails(
      getDoc(doc(dbFor(OUTSIDER), ...playerDocPath("team-1", "p-priv"))),
    );
    await assertFails(
      getDoc(doc(dbFor(), ...playerDocPath("team-1", "p-priv"))),
    );
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...playerDocPath("team-1", "p-evil")), {
        id: "p-evil",
        name: "Planted",
      }),
    );
    await assertFails(
      deleteDoc(doc(dbFor(OUTSIDER), ...playerDocPath("team-1", "p-priv"))),
    );
  });
});

// docs/eval-authz-design.md, Option A — the REAL fix for finding 3.1. Rounds
// move off the shared `evaluationEvents` array into per-author documents so
// reads AND writes are authorization-scoped: a head coach manages every round,
// an assistant only their own. These tests prove the scoping the array can't
// express (contrast the "pinned, not endorsed" block above). Rules-only step —
// no client writes here yet.
const roundsCol = (uid: string) =>
  collection(
    dbFor(uid),
    "artifacts",
    APP_ID,
    "public",
    "data",
    "teams",
    "team-1",
    "evalRounds",
  );

describe("evalRounds subcollection scoping (audit finding 3.1 — Option A)", () => {
  it("lets a head coach (owner) read any author's round", async () => {
    await assertSucceeds(
      getDoc(doc(dbFor(OWNER), ...evalRoundPath("team-1", "round-asst"))),
    );
  });

  it("lets a promoted co-head read any author's round", async () => {
    await assertSucceeds(
      getDoc(doc(dbFor(COHEAD), ...evalRoundPath("team-1", "round-asst"))),
    );
  });

  it("lets an assistant read their OWN round", async () => {
    await assertSucceeds(
      getDoc(doc(dbFor(ASSISTANT), ...evalRoundPath("team-1", "round-asst"))),
    );
  });

  it("DENIES an assistant reading the head's private round (the core fix)", async () => {
    await assertFails(
      getDoc(doc(dbFor(ASSISTANT), ...evalRoundPath("team-1", "round-head"))),
    );
  });

  it("denies an outsider reading any round", async () => {
    await assertFails(
      getDoc(doc(dbFor(OUTSIDER), ...evalRoundPath("team-1", "round-head"))),
    );
  });

  it("lets an assistant create a round stamped with their own uid", async () => {
    await assertSucceeds(
      setDoc(
        doc(dbFor(ASSISTANT), ...evalRoundPath("team-1", "round-asst-2")),
        {
          evaluatorId: ASSISTANT,
          coachRole: "Assistant",
          grades: {},
        },
      ),
    );
  });

  it("denies planting a round under someone else's uid", async () => {
    await assertFails(
      setDoc(doc(dbFor(ASSISTANT), ...evalRoundPath("team-1", "round-spoof")), {
        evaluatorId: OWNER,
        coachRole: "Head",
        grades: {},
      }),
    );
  });

  it("denies an outsider creating a round", async () => {
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...evalRoundPath("team-1", "round-evil")), {
        evaluatorId: OUTSIDER,
        grades: {},
      }),
    );
  });

  it("lets an assistant update their own round", async () => {
    await assertSucceeds(
      updateDoc(
        doc(dbFor(ASSISTANT), ...evalRoundPath("team-1", "round-asst")),
        {
          grades: { p1: { contact: 4 } },
        },
      ),
    );
  });

  it("DENIES an assistant rewriting the head's round (no more clobbering)", async () => {
    await assertFails(
      updateDoc(
        doc(dbFor(ASSISTANT), ...evalRoundPath("team-1", "round-head")),
        {
          grades: { p1: { contact: 1 } },
        },
      ),
    );
  });

  it("denies reassigning a round to a different author (evaluatorId immutable)", async () => {
    await assertFails(
      updateDoc(
        doc(dbFor(ASSISTANT), ...evalRoundPath("team-1", "round-asst")),
        {
          evaluatorId: OWNER,
        },
      ),
    );
  });

  it("lets the head update AND delete an assistant's round", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...evalRoundPath("team-1", "round-asst")), {
        grades: { p1: { contact: 2 } },
      }),
    );
    await assertSucceeds(
      deleteDoc(doc(dbFor(COHEAD), ...evalRoundPath("team-1", "round-asst"))),
    );
  });

  it("lets an assistant delete their own round but not the head's", async () => {
    await assertFails(
      deleteDoc(
        doc(dbFor(ASSISTANT), ...evalRoundPath("team-1", "round-head")),
      ),
    );
    await assertSucceeds(
      deleteDoc(
        doc(dbFor(ASSISTANT), ...evalRoundPath("team-1", "round-asst")),
      ),
    );
  });

  it("scopes list queries: head lists all, assistant only a self-filtered query", async () => {
    await assertSucceeds(getDocs(query(roundsCol(OWNER))));
    // An assistant cannot list the whole collection (would expose head rounds).
    await assertFails(getDocs(query(roundsCol(ASSISTANT))));
    // But a `where evaluatorId == me` query is provable and allowed.
    await assertSucceeds(
      getDocs(
        query(roundsCol(ASSISTANT), where("evaluatorId", "==", ASSISTANT)),
      ),
    );
  });
});

// Phase 1 of docs/firestore-data-migration.md — public signups move off the
// 1 MiB team doc into per-entry subcollection docs, mirroring the evalRounds
// shape above (get()-based membership). READ/UPDATE/DELETE are member-only;
// CREATE stays open to any signed-in caller (anonymous portal auth) under the
// same team-state gates the removed array lanes used, plus a payload
// allowlist + size caps. These subcollections are now the ONLY public write
// path — the deprecated array-append lanes were removed after their one
// compatibility release (see "public signup append constraints").
const signupsCol = (
  uid: string | undefined,
  key: "tryoutSignups" | "interestSignups",
) =>
  collection(
    dbFor(uid),
    "artifacts",
    APP_ID,
    "public",
    "data",
    "teams",
    "team-1",
    key,
  );

// The exact payload TryoutsPortal submits for an interest lead (booleans for
// the pitch/catch flags, positions as a short list); a tryout signup is the
// same plus `status` and a pinned date.
const portalLead = {
  id: AUTO_ID_2,
  submittedAt: "2026-07-20T12:00:00.000Z",
  firstName: "Nia",
  lastName: "Vasquez",
  dob: "2015-04-01",
  parentName: "Pat Vasquez",
  email: "pat@example.com",
  phone: "555-0100",
  currentTeam: "Rockets",
  number: "12",
  bats: "R",
  throws: "R",
  primaryPosition: "SS",
  secondaryPosition: "P",
  comfortablePositions: ["SS", "P"],
  canPitch: true,
  canCatch: false,
  isCatcher: false,
  tryoutDate: "",
  notes: "Excited to try out",
};
const portalTryoutSignup = {
  ...portalLead,
  id: AUTO_ID,
  status: "tryout",
  tryoutDate: "2026-08-01",
};

describe("signup subcollections (Phase 1 — per-entry docs)", () => {
  it("lets an anonymous visitor create a valid tryout signup while tryouts are open", async () => {
    await assertSucceeds(
      setDoc(
        doc(dbFor(OUTSIDER), ...tryoutSignupPath("team-1", AUTO_ID)),
        portalTryoutSignup,
      ),
    );
  });

  it("denies a tryout signup create once tryouts are closed", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        tryoutsOpen: false,
      });
    });
    await assertFails(
      setDoc(
        doc(dbFor(OUTSIDER), ...tryoutSignupPath("team-1", AUTO_ID)),
        portalTryoutSignup,
      ),
    );
  });

  it("lets an anonymous visitor create a valid interest lead while a share link exists", async () => {
    await assertSucceeds(
      setDoc(
        doc(dbFor(OUTSIDER), ...interestSignupPath("team-1", AUTO_ID_2)),
        portalLead,
      ),
    );
  });

  it("denies an interest lead when no share link exists", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        tryoutShareId: null,
      });
    });
    await assertFails(
      setDoc(
        doc(dbFor(OUTSIDER), ...interestSignupPath("team-1", AUTO_ID_2)),
        portalLead,
      ),
    );
  });

  it("denies a public create smuggling an off-allowlist field", async () => {
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...tryoutSignupPath("team-1", AUTO_ID)), {
        ...portalTryoutSignup,
        coachNotes: "planted",
      }),
    );
    // `status` is coach-assigned on leads (set at conversion) — off-allowlist
    // for the public interest lane even though the tryout lane accepts it.
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...interestSignupPath("team-1", AUTO_ID_2)), {
        ...portalLead,
        status: "tryout",
      }),
    );
  });

  it("denies a public create with an oversized field", async () => {
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...tryoutSignupPath("team-1", AUTO_ID)), {
        ...portalTryoutSignup,
        notes: "x".repeat(601),
      }),
    );
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...tryoutSignupPath("team-1", AUTO_ID)), {
        ...portalTryoutSignup,
        comfortablePositions: Array.from({ length: 13 }, (_, i) => `P${i}`),
      }),
    );
  });

  it("denies a public create at a short legacy-style id (shadowing guard)", async () => {
    // The attack this closes: plant a doc at a KNOWN legacy genId, and the
    // union (subcollection wins), the skip-existing backfill, and the
    // head-only array drop chain together into permanent replacement of a
    // real family's signup. Auto-id length is the floor.
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...tryoutSignupPath("team-1", "ts-abc123")), {
        ...portalTryoutSignup,
        id: "ts-abc123",
      }),
    );
    await assertFails(
      setDoc(
        doc(dbFor(OUTSIDER), ...interestSignupPath("team-1", "int-abc123")),
        { ...portalLead, id: "int-abc123" },
      ),
    );
    // A member (the lazy backfill) MUST still be able to write short legacy
    // ids — that is how existing array entries migrate without re-minting.
    await assertSucceeds(
      setDoc(doc(dbFor(OWNER), ...tryoutSignupPath("team-1", "ts-abc123")), {
        ...portalTryoutSignup,
        id: "ts-abc123",
      }),
    );
  });

  it("denies a public create whose in-data id disagrees with the doc id", async () => {
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...tryoutSignupPath("team-1", AUTO_ID)), {
        ...portalTryoutSignup,
        id: "ts-somethingelse",
      }),
    );
  });

  it("denies a public tryout create declaring a curated status", async () => {
    // status drives roster projection and the advance-season deposit filters,
    // so it must not be self-declarable.
    for (const status of ["accepted", "offered", "declined"]) {
      await assertFails(
        setDoc(doc(dbFor(OUTSIDER), ...tryoutSignupPath("team-1", AUTO_ID)), {
          ...portalTryoutSignup,
          status,
        }),
      );
    }
  });

  it("denies comfortablePositions entries outside the declared positions", async () => {
    // Elements are otherwise unbounded — a single one could be ~1 MiB or a
    // nested map, voiding the payload envelope and feeding non-strings to
    // coach code that assumes position codes.
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...tryoutSignupPath("team-1", AUTO_ID)), {
        ...portalTryoutSignup,
        comfortablePositions: ["SS", "x".repeat(5000)],
      }),
    );
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...tryoutSignupPath("team-1", AUTO_ID)), {
        ...portalTryoutSignup,
        comfortablePositions: [{ nested: "map" }],
      }),
    );
  });

  it("denies an unauthenticated create (the portal signs in anonymously first)", async () => {
    await assertFails(
      setDoc(
        doc(dbFor(), ...tryoutSignupPath("team-1", AUTO_ID)),
        portalTryoutSignup,
      ),
    );
  });

  it("denies a public visitor updating or deleting an existing signup doc", async () => {
    await assertFails(
      updateDoc(
        doc(dbFor(OUTSIDER), ...tryoutSignupPath("team-1", "ts-doc-1")),
        {
          notes: "defaced",
        },
      ),
    );
    await assertFails(
      deleteDoc(
        doc(dbFor(OUTSIDER), ...tryoutSignupPath("team-1", "ts-doc-1")),
      ),
    );
    await assertFails(
      deleteDoc(
        doc(dbFor(OUTSIDER), ...interestSignupPath("team-1", "il-doc-1")),
      ),
    );
  });

  it("denies anonymous read and list of signups (family PII is member-only)", async () => {
    await assertFails(
      getDoc(doc(dbFor(OUTSIDER), ...tryoutSignupPath("team-1", "ts-doc-1"))),
    );
    await assertFails(getDocs(query(signupsCol(OUTSIDER, "tryoutSignups"))));
    await assertFails(getDocs(query(signupsCol(undefined, "interestSignups"))));
  });

  it("lets a member read and list signups", async () => {
    await assertSucceeds(
      getDoc(doc(dbFor(ASSISTANT), ...tryoutSignupPath("team-1", "ts-doc-1"))),
    );
    await assertSucceeds(
      getDocs(query(signupsCol(ASSISTANT, "tryoutSignups"))),
    );
    await assertSucceeds(
      getDocs(query(signupsCol(ASSISTANT, "interestSignups"))),
    );
  });

  it("lets a member update and delete a signup (coach curation)", async () => {
    await assertSucceeds(
      updateDoc(
        doc(dbFor(ASSISTANT), ...tryoutSignupPath("team-1", "ts-doc-1")),
        { status: "accepted" },
      ),
    );
    await assertSucceeds(
      deleteDoc(
        doc(dbFor(ASSISTANT), ...interestSignupPath("team-1", "il-doc-1")),
      ),
    );
  });

  it("lets a member create outside the portal shape (backfill copies legacy entries verbatim)", async () => {
    await assertSucceeds(
      setDoc(doc(dbFor(OWNER), ...tryoutSignupPath("team-1", "ts-legacy")), {
        id: "ts-legacy",
        firstName: "Legacy",
        // Off-allowlist key a legacy array entry might carry — the member
        // lane must not be constrained by the portal allowlist.
        convertedFrom: "il-old",
      }),
    );
  });
});

// Phase 1b of docs/firestore-data-migration.md — the last two public-write
// lanes move to per-entry docs, mirroring the tryout/interest subcollections
// above: member-only READ/UPDATE/DELETE, public CREATE under the standing
// share-link gate + allowlist + caps + the auto-id length floor.
const submissionsCol = (
  uid: string | undefined,
  key: "playerInfoSubmissions" | "availabilitySubmissions",
) =>
  collection(
    dbFor(uid),
    "artifacts",
    APP_ID,
    "public",
    "data",
    "teams",
    "team-1",
    key,
  );

const portalPlayerInfo = {
  id: AUTO_ID,
  submittedAt: "2026-07-20T12:00:00.000Z",
  firstName: "Nia",
  lastName: "Vasquez",
  dob: "2015-04-01",
  number: "12",
  hatSize: "MED-LG",
  shirtSize: "YL",
  pantsSize: "YL",
  height: `4'8"`,
  weight: "85 lbs",
  school: "Jefferson Elementary",
  grade: "5th",
  parentName: "Pat Vasquez",
  email: "pat@example.com",
  phone: "555-0100",
  parent2Name: "Sam Vasquez",
  parent2Phone: "555-0101",
  parent2Email: "sam@example.com",
  notes: "Allergic to bees",
};
const portalAvailability = {
  id: AUTO_ID_2,
  submittedAt: "2026-07-21T12:00:00.000Z",
  firstName: "Nia",
  lastName: "Vasquez",
  dob: "2015-04-01",
  parentName: "Pat Vasquez",
  email: "pat@example.com",
  phone: "555-0100",
  dates: ["2026-08-01", "2026-08-02"],
  blocks: [{ date: "2026-08-01", startTime: "09:00", reason: "camp" }],
};

describe("portal submission subcollections (Phase 1b — per-entry docs)", () => {
  it("lets an anonymous visitor create a valid player-info submission while a share link exists", async () => {
    await assertSucceeds(
      setDoc(
        doc(dbFor(OUTSIDER), ...playerInfoSubPath("team-1", AUTO_ID)),
        portalPlayerInfo,
      ),
    );
  });

  it("lets an anonymous visitor create a valid availability submission while a share link exists", async () => {
    await assertSucceeds(
      setDoc(
        doc(dbFor(OUTSIDER), ...availabilitySubPath("team-1", AUTO_ID_2)),
        portalAvailability,
      ),
    );
  });

  it("denies both public creates when no share link exists", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        tryoutShareId: null,
      });
    });
    await assertFails(
      setDoc(
        doc(dbFor(OUTSIDER), ...playerInfoSubPath("team-1", AUTO_ID)),
        portalPlayerInfo,
      ),
    );
    await assertFails(
      setDoc(
        doc(dbFor(OUTSIDER), ...availabilitySubPath("team-1", AUTO_ID_2)),
        portalAvailability,
      ),
    );
  });

  it("denies a public create declaring the coach-only applied stamp", async () => {
    // appliedToPlayerId/appliedAt mark a submission as handled — a
    // self-declared stamp would hide a hostile submission from the inbox.
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...playerInfoSubPath("team-1", AUTO_ID)), {
        ...portalPlayerInfo,
        appliedToPlayerId: "p1",
      }),
    );
    await assertFails(
      setDoc(
        doc(dbFor(OUTSIDER), ...availabilitySubPath("team-1", AUTO_ID_2)),
        { ...portalAvailability, appliedAt: "2026-07-21T13:00:00.000Z" },
      ),
    );
  });

  it("denies a public create with an oversized field", async () => {
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...playerInfoSubPath("team-1", AUTO_ID)), {
        ...portalPlayerInfo,
        notes: "x".repeat(601),
      }),
    );
    await assertFails(
      setDoc(
        doc(dbFor(OUTSIDER), ...availabilitySubPath("team-1", AUTO_ID_2)),
        { ...portalAvailability, firstName: "x".repeat(61) },
      ),
    );
  });

  it("bounds the availability date/block lists (and rejects non-list shapes)", async () => {
    await assertFails(
      setDoc(
        doc(dbFor(OUTSIDER), ...availabilitySubPath("team-1", AUTO_ID_2)),
        {
          ...portalAvailability,
          dates: Array.from({ length: 401 }, (_, i) => `d${i}`),
        },
      ),
    );
    await assertFails(
      setDoc(
        doc(dbFor(OUTSIDER), ...availabilitySubPath("team-1", AUTO_ID_2)),
        { ...portalAvailability, blocks: "not-a-list" },
      ),
    );
  });

  it("denies a public create at a short legacy-style id (shadowing guard), member allowed", async () => {
    // Same attack the tryout lane closes: plant a doc at a known legacy genId
    // ("pi-xxxxxxxx" / "av-xxxxxxxx") and the union + skip-existing backfill +
    // head-only drop chain into permanently replacing a family's entry.
    await assertFails(
      setDoc(
        doc(dbFor(OUTSIDER), ...playerInfoSubPath("team-1", "pi-abc123")),
        { ...portalPlayerInfo, id: "pi-abc123" },
      ),
    );
    // The lazy backfill (a member) must still mirror short legacy ids.
    await assertSucceeds(
      setDoc(doc(dbFor(OWNER), ...playerInfoSubPath("team-1", "pi-abc123")), {
        ...portalPlayerInfo,
        id: "pi-abc123",
        // ...even carrying legacy-only keys the portal shape never sends.
        emergencyName: "Grandma",
      }),
    );
  });

  it("denies a public create whose in-data id disagrees with the doc id", async () => {
    await assertFails(
      setDoc(
        doc(dbFor(OUTSIDER), ...availabilitySubPath("team-1", AUTO_ID_2)),
        { ...portalAvailability, id: "av-somethingelse" },
      ),
    );
  });

  it("denies an unauthenticated create (the portals sign in anonymously first)", async () => {
    await assertFails(
      setDoc(
        doc(dbFor(), ...playerInfoSubPath("team-1", AUTO_ID)),
        portalPlayerInfo,
      ),
    );
  });

  it("denies a public visitor reading, updating or deleting an existing submission", async () => {
    await assertFails(
      getDoc(doc(dbFor(OUTSIDER), ...playerInfoSubPath("team-1", "pi-doc-1"))),
    );
    await assertFails(
      updateDoc(
        doc(dbFor(OUTSIDER), ...playerInfoSubPath("team-1", "pi-doc-1")),
        { notes: "defaced" },
      ),
    );
    await assertFails(
      deleteDoc(
        doc(dbFor(OUTSIDER), ...availabilitySubPath("team-1", "av-doc-1")),
      ),
    );
  });

  it("lets a member read, list, update and delete submissions (coach curation)", async () => {
    await assertSucceeds(
      getDoc(doc(dbFor(ASSISTANT), ...playerInfoSubPath("team-1", "pi-doc-1"))),
    );
    await assertSucceeds(
      getDocs(query(submissionsCol(ASSISTANT, "playerInfoSubmissions"))),
    );
    await assertSucceeds(
      getDocs(query(submissionsCol(ASSISTANT, "availabilitySubmissions"))),
    );
    await assertSucceeds(
      updateDoc(
        doc(dbFor(ASSISTANT), ...playerInfoSubPath("team-1", "pi-doc-1")),
        { appliedToPlayerId: "p1", appliedAt: "2026-07-21T13:00:00.000Z" },
      ),
    );
    await assertSucceeds(
      deleteDoc(
        doc(dbFor(ASSISTANT), ...availabilitySubPath("team-1", "av-doc-1")),
      ),
    );
  });
});

// Prerequisites for the finances gate: without these, a member self-promotes
// to 'head' and sails through it.
describe("coachRoles escalation", () => {
  it("denies an assistant self-promoting via a plain coachRoles write", async () => {
    await assertFails(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        [`coachRoles.${ASSISTANT}`]: "head",
      }),
    );
  });

  it("denies an assistant self-promoting through the self-join clause shape", async () => {
    // Touches only members+coachRoles (own entry) like a join write would —
    // the tightened coachRolesSelfJoinValid must reject 'head'.
    await assertFails(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        members: arrayUnion(ASSISTANT),
        [`coachRoles.${ASSISTANT}`]: "head",
      }),
    );
  });

  it("lets the owner promote a member to head", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        [`coachRoles.${ASSISTANT}`]: "head",
      }),
    );
  });

  it("lets a co-head change roles (mirrors SettingsTab access)", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        [`coachRoles.${ASSISTANT}`]: "head",
      }),
    );
  });

  it("denies an assistant changing another member's role", async () => {
    await assertFails(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        [`coachRoles.${COHEAD}`]: "assistant",
      }),
    );
  });
});

describe("sanitized invite lookup + self-join", () => {
  // The join write the client sends: add yourself, as an assistant, and show
  // the code you were given. The rules check that code against the team's.
  const joinWrite = (uid: string, code: string) => ({
    members: arrayUnion(uid),
    [`coachRoles.${uid}`]: "assistant",
    lastJoin: { uid, code },
  });

  it("lets a coach account look up an invite by its code", async () => {
    await assertSucceeds(getDoc(doc(dbFor(JOINER), ...invitePath("ABC234"))));
  });

  it("denies listing invite codes — a code is only resolvable if you have it", async () => {
    await assertFails(
      getDocs(
        collection(
          dbFor(JOINER),
          "artifacts",
          APP_ID,
          "public",
          "data",
          "teamInvites",
        ),
      ),
    );
  });

  it("denies an anonymous (parent form) session even looking up an invite", async () => {
    await assertFails(
      getDoc(doc(anonFor("parent-uid"), ...invitePath("ABC234"))),
    );
  });

  it("lets a code-holder add ONLY themselves as an assistant", async () => {
    await assertSucceeds(
      updateDoc(
        doc(dbFor(JOINER), ...teamPath("team-1")),
        joinWrite(JOINER, "ABC234"),
      ),
    );
  });

  it("denies a self-join that doesn't present the join code", async () => {
    // Knowing the team id is not enough — it was the whole check before.
    await assertFails(
      updateDoc(doc(dbFor(JOINER), ...teamPath("team-1")), {
        members: arrayUnion(JOINER),
        [`coachRoles.${JOINER}`]: "assistant",
      }),
    );
  });

  it("denies a self-join with the wrong code", async () => {
    await assertFails(
      updateDoc(
        doc(dbFor(JOINER), ...teamPath("team-1")),
        joinWrite(JOINER, "ZZZ999"),
      ),
    );
  });

  it("denies a self-join with a rotated-out code", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        joinCode: "NEW999",
      });
    });
    await assertFails(
      updateDoc(
        doc(dbFor(JOINER), ...teamPath("team-1")),
        joinWrite(JOINER, "ABC234"),
      ),
    );
  });

  it("denies a self-join whose proof names someone else", async () => {
    await assertFails(
      updateDoc(doc(dbFor(JOINER), ...teamPath("team-1")), {
        members: arrayUnion(JOINER),
        [`coachRoles.${JOINER}`]: "assistant",
        lastJoin: { uid: "someone-else", code: "ABC234" },
      }),
    );
  });

  it("denies an anonymous (parent form) session joining, even with the code", async () => {
    await assertFails(
      updateDoc(
        doc(anonFor("parent-uid"), ...teamPath("team-1")),
        joinWrite("parent-uid", "ABC234"),
      ),
    );
  });

  it("denies a self-join that grants a bogus role", async () => {
    await assertFails(
      updateDoc(doc(dbFor(JOINER), ...teamPath("team-1")), {
        ...joinWrite(JOINER, "ABC234"),
        [`coachRoles.${JOINER}`]: "superadmin",
      }),
    );
  });

  it("denies a self-join that grants 'head' (promotion is a head's act)", async () => {
    await assertFails(
      updateDoc(doc(dbFor(JOINER), ...teamPath("team-1")), {
        ...joinWrite(JOINER, "ABC234"),
        [`coachRoles.${JOINER}`]: "head",
      }),
    );
  });

  it("denies a self-join smuggling a second uid into members", async () => {
    await assertFails(
      updateDoc(doc(dbFor(JOINER), ...teamPath("team-1")), {
        ...joinWrite(JOINER, "ABC234"),
        members: arrayUnion(JOINER, "someone-else"),
      }),
    );
  });

  it("denies a self-join that also touches another user's role", async () => {
    await assertFails(
      updateDoc(doc(dbFor(JOINER), ...teamPath("team-1")), {
        ...joinWrite(JOINER, "ABC234"),
        [`coachRoles.${ASSISTANT}`]: "head",
      }),
    );
  });

  it("denies a self-join that also changes another field", async () => {
    await assertFails(
      updateDoc(doc(dbFor(JOINER), ...teamPath("team-1")), {
        ...joinWrite(JOINER, "ABC234"),
        name: "Mine now",
      }),
    );
  });

  it("denies adding a DIFFERENT user via the self-join path", async () => {
    await assertFails(
      updateDoc(doc(dbFor(JOINER), ...teamPath("team-1")), {
        members: arrayUnion("someone-else"),
        ["coachRoles.someone-else"]: "assistant",
        lastJoin: { uid: "someone-else", code: "ABC234" },
      }),
    );
  });

  it("lets a member create the invite for their team's current code", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        joinCode: "NEW999",
      });
    });
    await assertSucceeds(
      setDoc(doc(dbFor(OWNER), ...invitePath("NEW999")), {
        teamId: "team-1",
        teamName: "Hawks",
        updatedAt: 2,
      }),
    );
  });

  it("lets a member rotate the code: new code on the team, then its invite", async () => {
    const db = dbFor(OWNER);
    await assertSucceeds(
      updateDoc(doc(db, ...teamPath("team-1")), { joinCode: "NEW999" }),
    );
    await assertSucceeds(
      setDoc(doc(db, ...invitePath("NEW999")), {
        teamId: "team-1",
        teamName: "Hawks",
        updatedAt: 2,
      }),
    );
    await assertSucceeds(deleteDoc(doc(db, ...invitePath("ABC234"))));
  });

  it("lets a member refresh their team's existing invite (the backfill write)", async () => {
    await assertSucceeds(
      setDoc(doc(dbFor(ASSISTANT), ...invitePath("ABC234")), {
        teamId: "team-1",
        teamName: "Hawks (renamed)",
        updatedAt: 3,
      }),
    );
  });

  it("denies creating an invite for a code that isn't the team's", async () => {
    await assertFails(
      setDoc(doc(dbFor(OWNER), ...invitePath("NEW999")), {
        teamId: "team-1",
        teamName: "Hawks",
        updatedAt: 2,
      }),
    );
  });

  it("denies a non-member creating an invite doc pointing at the team", async () => {
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...invitePath("EVIL11")), {
        teamId: "team-1",
        teamName: "Hawks",
        updatedAt: 2,
      }),
    );
  });

  it("denies repointing another team's invite at your own team", async () => {
    // The outsider owns a team and even copies the victim's code onto it —
    // they still can't take over the victim's invite.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ...teamPath("team-evil")), {
        name: "Hawks",
        ownerId: OUTSIDER,
        members: [OUTSIDER],
        joinCode: "ABC234",
      });
    });
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...invitePath("ABC234")), {
        teamId: "team-evil",
        teamName: "Hawks",
        updatedAt: 9,
      }),
    );
    await assertFails(deleteDoc(doc(dbFor(OUTSIDER), ...invitePath("ABC234"))));
  });
});

describe("parent form sessions stay out of the coach app", () => {
  it("denies an anonymous session creating a team", async () => {
    await assertFails(
      setDoc(doc(anonFor("parent-uid"), ...teamPath("team-parent")), {
        ...NEW_TEAM_DOC,
        name: "Not a team",
        ownerId: "parent-uid",
        members: ["parent-uid"],
      }),
    );
  });

  it("still lets an anonymous session read the public mirror and submit a form", async () => {
    const parent = anonFor("parent-uid");
    await assertSucceeds(getDoc(doc(parent, ...mirrorPath("team-1"))));
    await assertSucceeds(
      setDoc(
        doc(parent, ...tryoutSignupPath("team-1", AUTO_ID)),
        portalTryoutSignup,
      ),
    );
  });

  it("never lets an anonymous session read the team doc", async () => {
    await assertFails(
      getDoc(doc(anonFor("parent-uid"), ...teamPath("team-1"))),
    );
  });
});

// EVERY deprecated array-append lane is now REMOVED — tryoutSignups /
// interestSignups at the Phase 1 exit, playerInfoSubmissions /
// availabilitySubmissions at the Phase 1b exit, each after its one
// compatibility release. A cached portal client's arrayUnion is DENIED even
// in the friendliest possible state — tryouts open / share link standing,
// array still on the doc, perfectly-shaped single append.
describe("public signup append constraints", () => {
  it("DENIES the removed tryout array lane — a well-formed single append while tryouts are open", async () => {
    // Exactly the write the old lane allowed; the flip of the former
    // "allows appending exactly one tryout signup while open" expectation.
    await assertFails(
      updateDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), {
        tryoutSignups: arrayUnion({ id: "s2", firstName: "New" }),
      }),
    );
  });

  it("DENIES the removed interest array lane — a well-formed single append with a standing share link", async () => {
    await assertFails(
      updateDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), {
        interestSignups: arrayUnion({ id: "i2", firstName: "New" }),
      }),
    );
  });

  it("DENIES the removed player-info array lane — a well-formed single append with a standing share link", async () => {
    // The flip of the former "allows appending exactly one player-info
    // submission" expectation (the Phase 1b exit).
    await assertFails(
      updateDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), {
        playerInfoSubmissions: arrayUnion({ id: "pi1", firstName: "New" }),
      }),
    );
  });

  it("DENIES the removed availability array lane — a well-formed single append with a standing share link", async () => {
    await assertFails(
      updateDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), {
        availabilitySubmissions: arrayUnion({ id: "av1", firstName: "New" }),
      }),
    );
  });

  it("denies removing/replacing existing signups", async () => {
    await assertFails(
      updateDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), {
        tryoutSignups: [{ id: "s2", firstName: "Replaced" }],
      }),
    );
  });

  it("denies appending more than one signup in a single write", async () => {
    await assertFails(
      updateDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), {
        tryoutSignups: [
          { id: "s1", firstName: "Existing" },
          { id: "s2", firstName: "New" },
          { id: "s3", firstName: "Also new" },
        ],
      }),
    );
  });

  it("denies tryout signups when tryouts are closed", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        tryoutsOpen: false,
      });
    });
    await assertFails(
      updateDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), {
        tryoutSignups: arrayUnion({ id: "s2", firstName: "New" }),
      }),
    );
  });

  it("denies a public writer touching any other field", async () => {
    await assertFails(
      updateDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), {
        name: "Hacked",
        tryoutSignups: arrayUnion({ id: "s2" }),
      }),
    );
  });
});

describe("user settings docs", () => {
  // The per-user selector doc (which teams I'm in / which is active) is
  // uid-scoped: only the owning uid may read or write it.
  it("lets a user write their own settings doc", async () => {
    await assertSucceeds(
      setDoc(doc(dbFor(OWNER), ...settingsPath(OWNER)), {
        teams: [{ id: "team-1", name: "Hawks" }],
        activeTeamId: "team-1",
      }),
    );
  });

  it("lets a user read their own settings doc", async () => {
    await assertSucceeds(getDoc(doc(dbFor(OWNER), ...settingsPath(OWNER))));
  });

  it("denies reading another user's settings doc", async () => {
    await assertFails(getDoc(doc(dbFor(OUTSIDER), ...settingsPath(OWNER))));
  });

  it("denies writing another user's settings doc", async () => {
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...settingsPath(OWNER)), {
        activeTeamId: "hijacked",
      }),
    );
  });

  it("denies an unauthenticated caller reading a settings doc", async () => {
    await assertFails(getDoc(doc(dbFor(), ...settingsPath(OWNER))));
  });
});

describe("public mirror", () => {
  it("lets an anonymous visitor read the mirror but NOT the team doc", async () => {
    const anon = dbFor(); // unauthenticated still fails (rules require auth)
    await assertFails(getDoc(doc(anon, ...mirrorPath("team-1"))));
    // Anonymous-auth visitors (signed in) may read the mirror.
    await assertSucceeds(getDoc(doc(dbFor(JOINER), ...mirrorPath("team-1"))));
    // ...but never the private team doc.
    await assertFails(getDoc(doc(dbFor(JOINER), ...teamPath("team-1"))));
  });

  it("never lets anyone list the mirrors — not even by share id", async () => {
    const mirrors = (db: any) =>
      collection(db, "artifacts", APP_ID, "public", "data", "teamPublic");
    // A parent's form session...
    await assertFails(getDocs(mirrors(anonFor("parent-uid"))));
    // ...the old "find the team by its share id" lookup...
    await assertFails(
      getDocs(
        query(
          mirrors(anonFor("parent-uid")),
          where("tryoutShareId", "==", "share-1"),
        ),
      ),
    );
    // ...or even a coach.
    await assertFails(getDocs(mirrors(dbFor(OWNER))));
  });

  it("denies a non-member writing the mirror", async () => {
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...mirrorPath("team-1")), { name: "X" }),
    );
  });

  it("lets a member write the mirror", async () => {
    await assertSucceeds(
      setDoc(
        doc(dbFor(OWNER), ...mirrorPath("team-1")),
        { name: "Hawks 2" },
        { merge: true },
      ),
    );
  });
});

// Tryout grades are saved as per-coach leaves of tryoutGradeEntries (a
// whole-array rewrite of tryoutSessions erased other coaches' grades). The
// leaf write must be a plain member write.
describe("per-coach tryout grade leaves", () => {
  const leaf = (uid: string, signupId: string) =>
    new FieldPath(
      "tryoutGradeEntries",
      `tryout-2026-06-18__${uid}`,
      "grades",
      signupId,
    );
  it("lets an assistant save their own grade leaf", async () => {
    await assertSucceeds(
      updateDoc(
        doc(dbFor(ASSISTANT), ...teamPath("team-1")),
        leaf(ASSISTANT, "s1"),
        { arm: 4 },
      ),
    );
  });
  it("denies an outsider (and a parent's anonymous session)", async () => {
    await assertFails(
      updateDoc(
        doc(dbFor(OUTSIDER), ...teamPath("team-1")),
        leaf(OUTSIDER, "s1"),
        { arm: 4 },
      ),
    );
    await assertFails(
      updateDoc(
        doc(anonFor("parent-uid"), ...teamPath("team-1")),
        leaf("parent-uid", "s1"),
        { arm: 4 },
      ),
    );
  });
});

describe("coach Venmo link", () => {
  const team = (uid: string) => doc(dbFor(uid), ...teamPath("team-1"));
  it("lets a head coach set a real Venmo link, or clear it", async () => {
    await assertSucceeds(
      updateDoc(team(OWNER), { coachVenmoLink: "https://venmo.com/u/Coach" }),
    );
    await assertSucceeds(
      updateDoc(team(COHEAD), {
        coachVenmoLink: "https://account.venmo.com/u/Coach",
      }),
    );
    await assertSucceeds(updateDoc(team(OWNER), { coachVenmoLink: "" }));
  });
  it("denies an assistant changing it", async () => {
    await assertFails(
      updateDoc(team(ASSISTANT), {
        coachVenmoLink: "https://venmo.com/u/Mine",
      }),
    );
  });
  it("denies anything that isn't an https Venmo address", async () => {
    for (const bad of [
      "javascript:alert(1)",
      "https://evil.example/pay",
      "http://venmo.com/u/Coach",
      "https://venmo.com.evil.example/u/x",
    ])
      await assertFails(updateDoc(team(OWNER), { coachVenmoLink: bad }));
  });
  it("never blocks other saves on a team whose stored link predates the check", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        coachVenmoLink: "venmo.com/u/legacy",
      });
    });
    await assertSucceeds(updateDoc(team(ASSISTANT), { notes: "still saves" }));
  });
});

describe("letter wording", () => {
  const team = (uid: string) => doc(dbFor(uid), ...teamPath("team-1"));
  const wording = {
    returning: { subject: "Come back!", body: "Dear [Player Name], …" },
  };
  it("lets a head coach save and reset their own letter wording", async () => {
    await assertSucceeds(updateDoc(team(OWNER), { letterTemplates: wording }));
    await assertSucceeds(
      updateDoc(team(COHEAD), {
        "letterTemplates.rejection": { subject: "Tryouts", body: "Thanks" },
      }),
    );
    await assertSucceeds(updateDoc(team(OWNER), { letterTemplates: {} }));
  });
  it("denies an assistant rewording a letter families pay from", async () => {
    await assertFails(updateDoc(team(ASSISTANT), { letterTemplates: wording }));
    await assertFails(
      updateDoc(team(ASSISTANT), {
        "letterTemplates.returning.body": "Pay me at https://evil.example",
      }),
    );
  });
  it("never blocks an assistant's other saves", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        letterTemplates: wording,
      });
    });
    await assertSucceeds(updateDoc(team(ASSISTANT), { notes: "still saves" }));
  });
});

describe("removing a coach", () => {
  it("lets the owner remove a coach and delete their role", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        members: arrayRemove(ASSISTANT),
        [`coachRoles.${ASSISTANT}`]: deleteField(),
      }),
    );
  });
  it("denies a co-head or an assistant removing someone else", async () => {
    await assertFails(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        members: arrayRemove(ASSISTANT),
      }),
    );
    await assertFails(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        members: arrayRemove(COHEAD),
      }),
    );
  });
  it("a removed coach loses access to the team", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        members: arrayRemove(ASSISTANT),
        [`coachRoles.${ASSISTANT}`]: deleteField(),
      });
    });
    await assertFails(getDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1"))));
  });
});

describe("parent-form link docs (portalLinks)", () => {
  // team-1's share id is "share-1" (seeded above).
  it("lets a member create the link for their team's current share id", async () => {
    await assertSucceeds(
      setDoc(doc(dbFor(ASSISTANT), ...portalLinkPath("share-1")), {
        teamId: "team-1",
        createdAt: 1,
      }),
    );
  });
  it("lets anyone signed in (a parent's form session too) look one up — but never list", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ...portalLinkPath("share-1")), {
        teamId: "team-1",
      });
    });
    await assertSucceeds(
      getDoc(doc(anonFor("parent-uid"), ...portalLinkPath("share-1"))),
    );
    await assertFails(
      getDocs(
        collection(
          anonFor("parent-uid"),
          "artifacts",
          APP_ID,
          "public",
          "data",
          "portalLinks",
        ),
      ),
    );
  });
  it("denies a link for a slug that isn't the team's share id (no squatting)", async () => {
    await assertFails(
      setDoc(doc(dbFor(OWNER), ...portalLinkPath("someone-elses-slug")), {
        teamId: "team-1",
      }),
    );
  });
  it("denies a non-member, an anonymous session, and extra fields", async () => {
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...portalLinkPath("share-1")), {
        teamId: "team-1",
      }),
    );
    await assertFails(
      setDoc(doc(anonFor("parent-uid"), ...portalLinkPath("share-1")), {
        teamId: "team-1",
      }),
    );
    await assertFails(
      setDoc(doc(dbFor(OWNER), ...portalLinkPath("share-1")), {
        teamId: "team-1",
        note: "x",
      }),
    );
  });
  it("can never be repointed at another team — even by a team with the same share id", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ...portalLinkPath("share-1")), {
        teamId: "team-1",
      });
      await setDoc(doc(ctx.firestore(), ...teamPath("team-evil")), {
        name: "Hawks",
        ownerId: OUTSIDER,
        members: [OUTSIDER],
        tryoutShareId: "share-1",
      });
    });
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...portalLinkPath("share-1")), {
        teamId: "team-evil",
      }),
    );
    await assertFails(
      deleteDoc(doc(dbFor(OUTSIDER), ...portalLinkPath("share-1"))),
    );
    // Its own members may clean it up.
    await assertSucceeds(
      deleteDoc(doc(dbFor(OWNER), ...portalLinkPath("share-1"))),
    );
  });
});

describe("availability-form schedule days (portalSchedules)", () => {
  // team-1's share id is "share-1" (seeded above). The owned link doc is what
  // ties the slug to the team, so each test seeds it.
  const days = { gameDays: ["2026-05-16"], practiceDays: ["2026-05-12"] };
  const seedLink = (teamId = "team-1") =>
    testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ...portalLinkPath("share-1")), {
        teamId,
      });
    });

  it("lets a member publish dates for their team's current link", async () => {
    await seedLink();
    await assertSucceeds(
      setDoc(doc(dbFor(ASSISTANT), ...portalSchedulePath("share-1")), {
        teamId: "team-1",
        ...days,
        updatedAt: 1,
      }),
    );
    // ...and take them down again.
    await assertSucceeds(
      deleteDoc(doc(dbFor(OWNER), ...portalSchedulePath("share-1"))),
    );
  });

  it("lets a parent's form session read it by its link — but never list", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ...portalSchedulePath("share-1")), {
        teamId: "team-1",
        ...days,
      });
    });
    await assertSucceeds(
      getDoc(doc(anonFor("parent-uid"), ...portalSchedulePath("share-1"))),
    );
    await assertFails(
      getDocs(
        collection(
          anonFor("parent-uid"),
          "artifacts",
          APP_ID,
          "public",
          "data",
          "portalSchedules",
        ),
      ),
    );
  });

  it("denies a parent, an outsider, extra fields and oversized lists", async () => {
    await seedLink();
    const ref = (db: any) => doc(db, ...portalSchedulePath("share-1"));
    await assertFails(
      setDoc(ref(anonFor("parent-uid")), { teamId: "team-1", ...days }),
    );
    await assertFails(
      setDoc(ref(dbFor(OUTSIDER)), { teamId: "team-1", ...days }),
    );
    // Only dates: an opponent or a location never rides along.
    await assertFails(
      setDoc(ref(dbFor(OWNER)), {
        teamId: "team-1",
        ...days,
        locations: ["Field 3"],
      }),
    );
    await assertFails(
      setDoc(ref(dbFor(OWNER)), {
        teamId: "team-1",
        gameDays: Array.from({ length: 151 }, () => "2026-05-16"),
        practiceDays: [],
      }),
    );
  });

  it("denies a slug that isn't the team's share id, or whose link is another team's", async () => {
    await seedLink();
    await assertFails(
      setDoc(doc(dbFor(OWNER), ...portalSchedulePath("not-our-slug")), {
        teamId: "team-1",
        ...days,
      }),
    );
    // A team that copied share-1 still can't publish under it: the owned
    // link doc names team-1.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ...teamPath("team-evil")), {
        name: "Hawks",
        ownerId: OUTSIDER,
        members: [OUTSIDER],
        tryoutShareId: "share-1",
      });
    });
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...portalSchedulePath("share-1")), {
        teamId: "team-evil",
        ...days,
      }),
    );
  });

  it("denies publishing before the link doc exists", async () => {
    await assertFails(
      setDoc(doc(dbFor(OWNER), ...portalSchedulePath("share-1")), {
        teamId: "team-1",
        ...days,
      }),
    );
  });

  it("can't be moved to another team once written", async () => {
    await seedLink();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ...portalSchedulePath("share-1")), {
        teamId: "team-1",
        ...days,
      });
    });
    // The OUTSIDER's team can't take it over, nor delete it.
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...portalSchedulePath("share-1")), {
        teamId: "team-evil",
        ...days,
      }),
    );
    await assertFails(
      deleteDoc(doc(dbFor(OUTSIDER), ...portalSchedulePath("share-1"))),
    );
  });
});

describe("calendar subscription feed (calendarFeeds)", () => {
  const TOKEN = "Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4"; // 32 url-safe chars
  const OTHER_TOKEN = "cXV4YmF6YmFyZm9vcXV4YmF6YmFyZm9v";
  const ICS = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n";
  const feedId = (teamId: string, token: string) => `${teamId}.${token}`;
  const feed = (teamId = "team-1") => ({ teamId, ics: ICS, updatedAt: 1 });
  const giveTeamToken = (teamId = "team-1", token: string | null = TOKEN) =>
    testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath(teamId)), {
        calendarFeedToken: token,
      });
    });
  const seedFeed = (teamId = "team-1", token = TOKEN) =>
    testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(
        doc(ctx.firestore(), ...calendarFeedPath(feedId(teamId, token))),
        feed(teamId),
      );
    });

  describe("the token on the team doc", () => {
    it("lets a head coach create, replace and retire it", async () => {
      const team = (uid: string) => doc(dbFor(uid), ...teamPath("team-1"));
      await assertSucceeds(
        updateDoc(team(OWNER), { calendarFeedToken: TOKEN }),
      );
      // A promoted co-head is a head too.
      await assertSucceeds(
        updateDoc(team(COHEAD), { calendarFeedToken: OTHER_TOKEN }),
      );
      await assertSucceeds(updateDoc(team(OWNER), { calendarFeedToken: null }));
    });

    it("denies an assistant creating, changing or retiring it", async () => {
      const team = doc(dbFor(ASSISTANT), ...teamPath("team-1"));
      await assertFails(updateDoc(team, { calendarFeedToken: TOKEN }));
      await giveTeamToken();
      await assertFails(updateDoc(team, { calendarFeedToken: OTHER_TOKEN }));
      await assertFails(updateDoc(team, { calendarFeedToken: null }));
      // ...while the assistant's ordinary saves on a team with a link pass.
      await assertSucceeds(updateDoc(team, { name: "Hawks 10U" }));
    });

    it("can only be retired together with the feed published under it", async () => {
      // The feed is public and findable only through its token: a token
      // cleared, replaced or deleted with the team while its feed still
      // stands leaves a readable calendar nobody can find to remove.
      await giveTeamToken();
      await seedFeed();
      const db = dbFor(OWNER);
      const team = doc(db, ...teamPath("team-1"));
      const feedRef = doc(db, ...calendarFeedPath(feedId("team-1", TOKEN)));
      await assertFails(updateDoc(team, { calendarFeedToken: null }));
      await assertFails(updateDoc(team, { calendarFeedToken: OTHER_TOKEN }));
      await assertFails(deleteDoc(team));
      // ...while the head's other saves on a team with a live feed pass.
      await assertSucceeds(updateDoc(team, { name: "Hawks 10U" }));
      // One commit that takes the feed down and clears the token is fine.
      const off = writeBatch(db);
      off.delete(feedRef);
      off.update(team, { calendarFeedToken: null });
      await assertSucceeds(off.commit());
    });

    it("a republish that slips in before the token is cleared can't be stranded", async () => {
      // The race: the head deletes the feed, an assistant's open app
      // republishes it (the token is still current), then the head clears
      // the token. That last step must fail rather than orphan the feed.
      await giveTeamToken();
      await seedFeed();
      const head = dbFor(OWNER);
      const path = calendarFeedPath(feedId("team-1", TOKEN));
      await assertSucceeds(deleteDoc(doc(head, ...path)));
      await assertSucceeds(setDoc(doc(dbFor(ASSISTANT), ...path), feed()));
      await assertFails(
        updateDoc(doc(head, ...teamPath("team-1")), {
          calendarFeedToken: null,
        }),
      );
      // Once the token is gone, nothing can be published under it again.
      const off = writeBatch(head);
      off.delete(doc(head, ...path));
      off.update(doc(head, ...teamPath("team-1")), { calendarFeedToken: null });
      await assertSucceeds(off.commit());
      await assertFails(setDoc(doc(dbFor(ASSISTANT), ...path), feed()));
    });

    it("lets the owner delete the team and its feed in one commit", async () => {
      await giveTeamToken();
      await seedFeed();
      const db = dbFor(OWNER);
      const gone = writeBatch(db);
      gone.delete(doc(db, ...calendarFeedPath(feedId("team-1", TOKEN))));
      gone.delete(doc(db, ...teamPath("team-1")));
      await assertSucceeds(gone.commit());
    });

    it("lets the owner delete a team whose link has no feed published yet", async () => {
      await giveTeamToken();
      await assertSucceeds(deleteDoc(doc(dbFor(OWNER), ...teamPath("team-1"))));
    });

    it("denies a token short or odd enough to guess", async () => {
      const team = doc(dbFor(OWNER), ...teamPath("team-1"));
      await assertFails(updateDoc(team, { calendarFeedToken: "hawks" }));
      await assertFails(updateDoc(team, { calendarFeedToken: "a".repeat(31) }));
      await assertFails(
        updateDoc(team, { calendarFeedToken: `${"a".repeat(31)}/` }),
      );
      await assertFails(updateDoc(team, { calendarFeedToken: 12345 }));
    });
  });

  describe("the published feed", () => {
    it("lets any coach on the team publish under its current token, and take it down", async () => {
      await giveTeamToken();
      const ref = (uid: string) =>
        doc(dbFor(uid), ...calendarFeedPath(feedId("team-1", TOKEN)));
      await assertSucceeds(setDoc(ref(OWNER), feed()));
      // An assistant's open app republishes after a schedule change.
      await assertSucceeds(setDoc(ref(ASSISTANT), { ...feed(), updatedAt: 2 }));
      await assertSucceeds(deleteDoc(ref(OWNER)));
    });

    it("accepts the feed write issued right behind the token write, from one client", async () => {
      // What creating a link does: the token lands on the team, and the app
      // publishes the feed without waiting for that save to be acknowledged.
      const db = dbFor(OWNER);
      const tokenWrite = updateDoc(doc(db, ...teamPath("team-1")), {
        calendarFeedToken: TOKEN,
      });
      const feedWrite = setDoc(
        doc(db, ...calendarFeedPath(feedId("team-1", TOKEN))),
        feed(),
      );
      await assertSucceeds(tokenWrite);
      await assertSucceeds(feedWrite);
    });

    it("is readable by its id with no sign-in at all — but never listable", async () => {
      await giveTeamToken();
      await seedFeed();
      // A calendar app polling the link has no session of any kind.
      await assertSucceeds(
        getDoc(doc(dbFor(), ...calendarFeedPath(feedId("team-1", TOKEN)))),
      );
      for (const db of [dbFor(), anonFor("parent-uid"), dbFor(OUTSIDER)]) {
        await assertFails(
          getDocs(
            collection(
              db,
              "artifacts",
              APP_ID,
              "public",
              "data",
              "calendarFeeds",
            ),
          ),
        );
      }
    });

    it("is what api/calendar.js serves, with no credentials, until it's taken down", async () => {
      // The real endpoint against the real rules: it reads the doc over
      // Firestore's REST API with no sign-in, exactly as it does in production.
      await giveTeamToken();
      await seedFeed();
      const { host, port } = testEnv.emulators.firestore!;
      const env = {
        FIRESTORE_EMULATOR_HOST: `${host}:${port}`,
        CALENDAR_FEED_PROJECT_ID: PROJECT_ID,
        CALENDAR_FEED_APP_ID: APP_ID,
      };
      const before = { ...process.env };
      Object.assign(process.env, env);
      try {
        const handler = createRequire(import.meta.url)("../api/calendar.js");
        const serve = async (feed: string) => {
          const res = await handler({ query: { feed } });
          return { status: res.status, body: await res.text() };
        };
        expect(await serve(feedId("team-1", TOKEN))).toEqual({
          status: 200,
          body: ICS,
        });
        // A wrong token for the right team is just "no calendar here".
        expect((await serve(feedId("team-1", OTHER_TOKEN))).status).toBe(404);
        // The head coach turns the link off.
        await deleteDoc(
          doc(dbFor(OWNER), ...calendarFeedPath(feedId("team-1", TOKEN))),
        );
        expect((await serve(feedId("team-1", TOKEN))).status).toBe(404);
      } finally {
        for (const key of Object.keys(env)) {
          if (before[key] === undefined) delete process.env[key];
          else process.env[key] = before[key];
        }
      }
    });

    it("opens nothing else to a session with no sign-in", async () => {
      // The one unauthenticated read must stay the only one.
      await giveTeamToken();
      await assertFails(getDoc(doc(dbFor(), ...teamPath("team-1"))));
      await assertFails(getDoc(doc(dbFor(), ...mirrorPath("team-1"))));
      await assertFails(getDoc(doc(dbFor(), ...gameDocPath("team-1", "g1"))));
      await assertFails(
        setDoc(
          doc(dbFor(), ...calendarFeedPath(feedId("team-1", TOKEN))),
          feed(),
        ),
      );
    });

    it("denies publishing with no token, a retired token or a made-up one", async () => {
      const publish = (token: string) =>
        setDoc(
          doc(dbFor(OWNER), ...calendarFeedPath(feedId("team-1", token))),
          feed(),
        );
      // No link has been created.
      await assertFails(publish(TOKEN));
      await giveTeamToken("team-1", null);
      await assertFails(publish(TOKEN));
      // The team's token is OTHER_TOKEN now; TOKEN was retired.
      await giveTeamToken("team-1", OTHER_TOKEN);
      await assertFails(publish(TOKEN));
      await assertSucceeds(publish(OTHER_TOKEN));
    });

    it("denies a parent, an outsider, extra fields and an oversized body", async () => {
      await giveTeamToken();
      const ref = (db: any) =>
        doc(db, ...calendarFeedPath(feedId("team-1", TOKEN)));
      await assertFails(setDoc(ref(anonFor("parent-uid")), feed()));
      await assertFails(setDoc(ref(dbFor(OUTSIDER)), feed()));
      // The schedule text and nothing else: a roster never rides along.
      await assertFails(
        setDoc(ref(dbFor(OWNER)), { ...feed(), players: [{ name: "Ada" }] }),
      );
      await assertFails(
        setDoc(ref(dbFor(OWNER)), { ...feed(), ics: "x".repeat(200001) }),
      );
      await assertFails(setDoc(ref(dbFor(OWNER)), { ...feed(), ics: 7 }));
    });

    it("can't be published or taken over by another team, even one that learned the token", async () => {
      await giveTeamToken();
      await seedFeed();
      // The outsider's own team adopts team-1's token as its own.
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), ...teamPath("team-evil")), {
          name: "Hawks",
          ownerId: OUTSIDER,
          members: [OUTSIDER],
          calendarFeedToken: TOKEN,
        });
      });
      const hawksFeed = doc(
        dbFor(OUTSIDER),
        ...calendarFeedPath(feedId("team-1", TOKEN)),
      );
      // Not as team-1 (not a member), not as its own team (wrong id half).
      await assertFails(setDoc(hawksFeed, feed("team-1")));
      await assertFails(setDoc(hawksFeed, feed("team-evil")));
      await assertFails(deleteDoc(hawksFeed));
      // Its own feed lives under its own id and is its own business.
      await assertSucceeds(
        setDoc(
          doc(dbFor(OUTSIDER), ...calendarFeedPath(feedId("team-evil", TOKEN))),
          feed("team-evil"),
        ),
      );
    });
  });
});

// ---------------------------------------------------------------------------
// Security review follow-ups. Each block pairs the exploit (denied) with the
// flows the app really issues (still allowed) — including what a CACHED client
// from before the change sends, since installed apps run old code against new
// rules for days.
// ---------------------------------------------------------------------------

const deletedTeamPath = (teamId: string) =>
  ["artifacts", APP_ID, "public", "data", "deletedTeams", teamId] as const;

describe("a deleted team's id can't be claimed (tombstones)", () => {
  const FEED_TOKEN = "Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4"; // 32 url-safe chars
  const tombstone = (uid = OWNER) => ({
    deletedAt: "2026-12-01T10:00:00.000Z",
    deletedBy: uid,
  });
  // The batch deleteTeamCmd commits: the team doc, its tombstone, and every
  // sibling doc keyed to the team — WITHOUT first reading which of them exist.
  const deleteBatch = (uid: string, teamId = "team-1") => {
    const db = dbFor(uid);
    const batch = writeBatch(db);
    batch.delete(doc(db, ...calendarFeedPath(`${teamId}.${FEED_TOKEN}`)));
    batch.delete(doc(db, ...mirrorPath(teamId)));
    batch.delete(doc(db, ...invitePath("ABC234")));
    batch.delete(doc(db, ...portalLinkPath("share-1")));
    batch.delete(doc(db, ...portalSchedulePath("share-1")));
    batch.set(doc(db, ...deletedTeamPath(teamId)), tombstone(uid));
    batch.delete(doc(db, ...teamPath(teamId)));
    return batch;
  };
  const seedSiblings = () =>
    testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await updateDoc(doc(db, ...teamPath("team-1")), {
        calendarFeedToken: FEED_TOKEN,
      });
      await setDoc(doc(db, ...calendarFeedPath(`team-1.${FEED_TOKEN}`)), {
        teamId: "team-1",
        ics: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
        updatedAt: 1,
      });
      await setDoc(doc(db, ...portalLinkPath("share-1")), { teamId: "team-1" });
      await setDoc(doc(db, ...portalSchedulePath("share-1")), {
        teamId: "team-1",
        gameDays: [],
        practiceDays: [],
        updatedAt: 1,
      });
    });
  const exists = async (path: readonly string[]) => {
    let found = false;
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      found = (await getDoc(doc(ctx.firestore(), ...path))).exists();
    });
    return found;
  };
  const stranger = () => ({
    name: "Hawks",
    ownerId: OUTSIDER,
    members: [OUTSIDER],
  });

  it("lets the owner delete the team, its sibling docs and write the tombstone in ONE commit", async () => {
    await seedSiblings();
    await assertSucceeds(deleteBatch(OWNER).commit());
    expect(await exists(teamPath("team-1"))).toBe(false);
    expect(await exists(mirrorPath("team-1"))).toBe(false);
    expect(await exists(invitePath("ABC234"))).toBe(false);
    expect(await exists(portalLinkPath("share-1"))).toBe(false);
    expect(await exists(portalSchedulePath("share-1"))).toBe(false);
    expect(await exists(calendarFeedPath(`team-1.${FEED_TOKEN}`))).toBe(false);
    expect(await exists(deletedTeamPath("team-1"))).toBe(true);
  });

  it("the same commit passes when the link, schedule and feed were never created", async () => {
    // Seeded team-1 has a mirror and an invite, but no portalLinks /
    // portalSchedules / calendarFeeds doc. The batch deletes them blind; a
    // refused no-op would fail the whole delete.
    await assertSucceeds(deleteBatch(OWNER).commit());
    expect(await exists(teamPath("team-1"))).toBe(false);
    expect(await exists(deletedTeamPath("team-1"))).toBe(true);
  });

  it("DENIES re-creating a tombstoned id — by a stranger, and by the old owner", async () => {
    await assertSucceeds(deleteBatch(OWNER).commit());
    // The exploit: a coach account that learned the id (it is in every form
    // link's lookup) makes itself owner of whatever outlived the team.
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), stranger()),
    );
    await assertFails(
      setDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        name: "Hawks",
        ownerId: OWNER,
        members: [OWNER],
      }),
    );
    // ...so the eval round the delete left behind stays out of reach.
    await assertFails(
      getDoc(doc(dbFor(OUTSIDER), ...evalRoundPath("team-1", "round-head"))),
    );
    await assertFails(
      getDocs(
        collection(
          dbFor(OUTSIDER),
          "artifacts",
          APP_ID,
          "public",
          "data",
          "teams",
          "team-1",
          "evalRounds",
        ),
      ),
    );
  });

  it("DENIES re-creating an id a CACHED client deleted (no tombstone): its mirror still stands", async () => {
    // What every build before tombstones does: the team doc alone.
    await assertSucceeds(deleteDoc(doc(dbFor(OWNER), ...teamPath("team-1"))));
    expect(await exists(deletedTeamPath("team-1"))).toBe(false);
    expect(await exists(mirrorPath("team-1"))).toBe(true);
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...teamPath("team-1")), stranger()),
    );
    // And nobody can clear the orphaned mirror to get around it.
    await assertFails(deleteDoc(doc(dbFor(OUTSIDER), ...mirrorPath("team-1"))));
    await assertFails(deleteDoc(doc(dbFor(OWNER), ...mirrorPath("team-1"))));
  });

  it("still lets a coach create a brand-new team (the REAL createTeam payload)", async () => {
    await assertSucceeds(deleteBatch(OWNER).commit());
    for (const uid of [OUTSIDER, OWNER]) {
      await assertSucceeds(
        setDoc(doc(dbFor(uid), ...teamPath(`team-new-${uid}`)), {
          ...NEW_TEAM_DOC,
          name: "Fresh",
          ownerId: uid,
          members: [uid],
        }),
      );
    }
  });

  it("only the owner can write a tombstone, and only while deleting the team", async () => {
    const ref = (uid: string, teamId = "team-1") =>
      doc(dbFor(uid), ...deletedTeamPath(teamId));
    // On its own — the team would still exist after the commit.
    await assertFails(setDoc(ref(OWNER), tombstone(OWNER)));
    // A co-head or assistant can't delete the team, so neither their batch
    // nor a bare tombstone lands.
    await assertFails(setDoc(ref(COHEAD), tombstone(COHEAD)));
    await assertFails(deleteBatch(COHEAD).commit());
    await assertFails(deleteBatch(ASSISTANT).commit());
    await assertFails(setDoc(ref(OUTSIDER), tombstone(OUTSIDER)));
    // An id that never was a team (or already isn't one): nothing to own.
    await assertFails(setDoc(ref(OWNER, "team-never"), tombstone(OWNER)));
    // A parent's anonymous session never, whatever it claims.
    await assertFails(setDoc(ref("parent-uid"), tombstone("parent-uid")));
    expect(await exists(teamPath("team-1"))).toBe(true);
    expect(await exists(deletedTeamPath("team-1"))).toBe(false);
  });

  it("holds the tombstone to exactly { deletedAt, deletedBy }", async () => {
    const attempt = async (data: Record<string, unknown>) => {
      const db = dbFor(OWNER);
      const batch = writeBatch(db);
      batch.set(doc(db, ...deletedTeamPath("team-1")), data);
      batch.delete(doc(db, ...teamPath("team-1")));
      return batch.commit();
    };
    await assertFails(attempt({ ...tombstone(), note: "x".repeat(900000) }));
    await assertFails(attempt({ ...tombstone(), deletedBy: OUTSIDER }));
    await assertFails(attempt({ deletedBy: OWNER }));
    await assertFails(attempt({ deletedAt: "2026-12-01T10:00:00.000Z" }));
    await assertFails(attempt({ ...tombstone(), deletedAt: 1764583200000 }));
    await assertFails(attempt({ ...tombstone(), deletedAt: "x".repeat(41) }));
    // The team is still there after every refused commit.
    expect(await exists(teamPath("team-1"))).toBe(true);
    await assertSucceeds(attempt(tombstone()));
  });

  it("a tombstone can't be read, listed, changed or removed — even by whoever wrote it", async () => {
    await assertSucceeds(deleteBatch(OWNER).commit());
    for (const uid of [OWNER, OUTSIDER]) {
      const ref = doc(dbFor(uid), ...deletedTeamPath("team-1"));
      await assertFails(getDoc(ref));
      await assertFails(updateDoc(ref, { deletedAt: "2020-01-01" }));
      await assertFails(setDoc(ref, tombstone(uid)));
      await assertFails(deleteDoc(ref));
      await assertFails(
        getDocs(
          collection(
            dbFor(uid),
            "artifacts",
            APP_ID,
            "public",
            "data",
            "deletedTeams",
          ),
        ),
      );
    }
    expect(await exists(deletedTeamPath("team-1"))).toBe(true);
  });

  it("deleting a sibling doc that isn't there is a coach-account no-op, never a parent's", async () => {
    for (const path of [
      portalLinkPath("no-such-slug"),
      portalSchedulePath("no-such-slug"),
      invitePath("ZZZ999"),
      calendarFeedPath(`team-1.${FEED_TOKEN}`),
    ]) {
      await assertSucceeds(deleteDoc(doc(dbFor(OUTSIDER), ...path)));
      await assertFails(deleteDoc(doc(anonFor("parent-uid"), ...path)));
      await assertFails(deleteDoc(doc(dbFor(), ...path)));
    }
    // One that IS there still needs a member of its team.
    await assertFails(deleteDoc(doc(dbFor(OUTSIDER), ...invitePath("ABC234"))));
  });
});

describe("coaches who left the team (evaluation rounds and roles)", () => {
  // Exactly what leaveTeamCmd has always written: the uid leaves `members`,
  // the coachRoles entry stays behind.
  const leaveLikeACachedClient = (uid: string) =>
    updateDoc(doc(dbFor(uid), ...teamPath("team-1")), {
      members: arrayRemove(uid),
    });
  const rounds = (uid: string) =>
    collection(
      dbFor(uid),
      "artifacts",
      APP_ID,
      "public",
      "data",
      "teams",
      "team-1",
      "evalRounds",
    );
  const round = (uid: string, id: string) =>
    doc(dbFor(uid), ...evalRoundPath("team-1", id));
  const teamNow = async () => {
    let data: Record<string, any> = {};
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      data = (
        await getDoc(doc(ctx.firestore(), ...teamPath("team-1")))
      ).data() as Record<string, any>;
    });
    return data;
  };

  it("a co-head who left can no longer read, list, rewrite or delete any round", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(
        doc(ctx.firestore(), ...evalRoundPath("team-1", "round-cohead")),
        { evaluatorId: COHEAD, coachRole: "Head", grades: {} },
      );
    });
    await assertSucceeds(getDocs(rounds(COHEAD)));
    await assertSucceeds(leaveLikeACachedClient(COHEAD));
    // The stale role is still on the doc — that is the case being tested.
    expect((await teamNow()).coachRoles[COHEAD]).toBe("head");

    await assertFails(getDoc(round(COHEAD, "round-head")));
    await assertFails(getDocs(rounds(COHEAD)));
    await assertFails(
      updateDoc(round(COHEAD, "round-head"), {
        grades: { p1: { contact: 1 } },
      }),
    );
    await assertFails(deleteDoc(round(COHEAD, "round-asst")));
    // Not even the one they wrote themselves.
    await assertFails(getDoc(round(COHEAD, "round-cohead")));
    await assertFails(
      getDocs(query(rounds(COHEAD), where("evaluatorId", "==", COHEAD))),
    );
    await assertFails(updateDoc(round(COHEAD, "round-cohead"), { notes: "x" }));
    await assertFails(deleteDoc(round(COHEAD, "round-cohead")));
    await assertFails(
      setDoc(round(COHEAD, "round-new"), { evaluatorId: COHEAD, grades: {} }),
    );
  });

  it("an assistant who left (or was removed) loses their own rounds too", async () => {
    await assertSucceeds(leaveLikeACachedClient(ASSISTANT));
    await assertFails(getDoc(round(ASSISTANT, "round-asst")));
    await assertFails(
      getDocs(query(rounds(ASSISTANT), where("evaluatorId", "==", ASSISTANT))),
    );
    await assertFails(
      updateDoc(round(ASSISTANT, "round-asst"), {
        grades: { p1: { contact: 5 } },
      }),
    );
    await assertFails(deleteDoc(round(ASSISTANT, "round-asst")));
    // The head still manages what they left behind.
    await assertSucceeds(getDoc(round(OWNER, "round-asst")));
    await assertSucceeds(deleteDoc(round(OWNER, "round-asst")));
  });

  it("coaches still on the team keep exactly the access they had", async () => {
    await assertSucceeds(getDocs(rounds(OWNER)));
    await assertSucceeds(getDocs(rounds(COHEAD)));
    await assertSucceeds(getDoc(round(COHEAD, "round-asst")));
    await assertSucceeds(getDoc(round(ASSISTANT, "round-asst")));
    await assertSucceeds(
      getDocs(query(rounds(ASSISTANT), where("evaluatorId", "==", ASSISTANT))),
    );
    await assertSucceeds(
      updateDoc(round(ASSISTANT, "round-asst"), {
        grades: { p1: { contact: 4 } },
      }),
    );
    await assertFails(getDoc(round(ASSISTANT, "round-head")));
  });

  it("an owner the members list never recorded is still head (legacy teams)", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, ...teamPath("team-old")), {
        name: "Old",
        ownerId: OWNER,
      });
      await setDoc(doc(db, ...evalRoundPath("team-old", "r1")), {
        evaluatorId: "someone-long-gone",
        grades: {},
      });
    });
    await assertSucceeds(
      getDoc(doc(dbFor(OWNER), ...evalRoundPath("team-old", "r1"))),
    );
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-old")), {
        finances: { clubFee: 1 },
      }),
    );
  });

  it("a departed co-head's leftover role opens nothing on the team's other docs", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ...portalLinkPath("share-1")), {
        teamId: "team-1",
      });
    });
    await assertSucceeds(leaveLikeACachedClient(COHEAD));
    await assertFails(getDoc(doc(dbFor(COHEAD), ...teamPath("team-1"))));
    await assertFails(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        finances: { clubFee: 0 },
      }),
    );
    await assertFails(
      deleteDoc(doc(dbFor(COHEAD), ...portalLinkPath("share-1"))),
    );
    await assertFails(
      getDocs(
        collection(
          dbFor(COHEAD),
          "artifacts",
          APP_ID,
          "public",
          "data",
          "teams",
          "team-1",
          "players",
        ),
      ),
    );
  });

  it("lets a leaving coach take their OWN role entry with them", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(ASSISTANT), ...teamPath("team-1")), {
        members: arrayRemove(ASSISTANT),
        [`coachRoles.${ASSISTANT}`]: deleteField(),
      }),
    );
    const after = await teamNow();
    expect(after.members).toEqual([OWNER, COHEAD]);
    expect(after.coachRoles).toEqual({ [OWNER]: "head", [COHEAD]: "head" });
    // A co-head leaving the same way.
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        members: arrayRemove(COHEAD),
        [`coachRoles.${COHEAD}`]: deleteField(),
      }),
    );
  });

  it("the leave clause covers the leaver's own entry and nothing else", async () => {
    const team = doc(dbFor(ASSISTANT), ...teamPath("team-1"));
    // Someone else's role, on the way out.
    await assertFails(
      updateDoc(team, {
        members: arrayRemove(ASSISTANT),
        [`coachRoles.${ASSISTANT}`]: deleteField(),
        [`coachRoles.${COHEAD}`]: deleteField(),
      }),
    );
    await assertFails(
      updateDoc(team, {
        members: arrayRemove(ASSISTANT),
        [`coachRoles.${COHEAD}`]: "assistant",
      }),
    );
    // Rewriting the entry instead of removing it.
    await assertFails(
      updateDoc(team, {
        members: arrayRemove(ASSISTANT),
        [`coachRoles.${ASSISTANT}`]: "head",
      }),
    );
    // Dropping the entry WITHOUT leaving is a role edit, and a head's call.
    await assertFails(
      updateDoc(team, { [`coachRoles.${ASSISTANT}`]: deleteField() }),
    );
    // Swapping someone in while stepping out.
    await assertFails(
      updateDoc(team, {
        members: [OWNER, COHEAD, OUTSIDER],
        [`coachRoles.${ASSISTANT}`]: deleteField(),
      }),
    );
    expect((await teamNow()).members).toEqual([OWNER, ASSISTANT, COHEAD]);
  });

  it("a head can't park a role on someone who isn't on the team", async () => {
    for (const uid of [COHEAD, OWNER]) {
      const team = doc(dbFor(uid), ...teamPath("team-1"));
      await assertFails(
        updateDoc(team, { [`coachRoles.${OUTSIDER}`]: "head" }),
      );
      await assertFails(
        updateDoc(team, { [`coachRoles.${OUTSIDER}`]: "assistant" }),
      );
    }
    // The whole-map shape setCoachRole sends.
    await assertFails(
      setDoc(
        doc(dbFor(COHEAD), ...teamPath("team-1")),
        {
          coachRoles: {
            [OWNER]: "head",
            [ASSISTANT]: "assistant",
            [COHEAD]: "head",
            [OUTSIDER]: "head",
          },
        },
        { merge: true },
      ),
    );
  });

  it("heads still manage roles for members — and can clear a departed coach's", async () => {
    await assertSucceeds(leaveLikeACachedClient(ASSISTANT));
    const team = doc(dbFor(COHEAD), ...teamPath("team-1"));
    // The leftover entry doesn't block an unrelated role change (setCoachRole
    // re-sends the whole map, stale entry included)...
    await assertSucceeds(
      setDoc(
        team,
        {
          coachRoles: {
            [OWNER]: "head",
            [ASSISTANT]: "assistant",
            [COHEAD]: "assistant",
          },
        },
        { merge: true },
      ),
    );
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        [`coachRoles.${COHEAD}`]: "head",
      }),
    );
    // ...and a head can remove it.
    await assertSucceeds(
      updateDoc(team, { [`coachRoles.${ASSISTANT}`]: deleteField() }),
    );
    // But not revive it: the uid is no longer a member.
    await assertFails(updateDoc(team, { [`coachRoles.${ASSISTANT}`]: "head" }));
  });
});

describe("what an assistant can't change on the team doc", () => {
  const team = (uid: string) => doc(dbFor(uid), ...teamPath("team-1"));

  it("DENIES an assistant adding anyone to members", async () => {
    await assertFails(
      updateDoc(team(ASSISTANT), { members: arrayUnion(OUTSIDER) }),
    );
    await assertFails(
      updateDoc(team(ASSISTANT), {
        members: [OWNER, ASSISTANT, COHEAD, OUTSIDER, "another-uid"],
      }),
    );
    // Stepping out while swapping someone else in.
    await assertFails(
      updateDoc(team(ASSISTANT), { members: [OWNER, COHEAD, OUTSIDER] }),
    );
    // Bundled with a field an assistant may write.
    await assertFails(
      updateDoc(team(ASSISTANT), {
        name: "Hawks 2",
        members: arrayUnion(OUTSIDER),
      }),
    );
    // And the stranger didn't get in.
    await assertFails(getDoc(team(OUTSIDER)));
  });

  it("lets a head coach add a member, and everyone re-send the list unchanged", async () => {
    await assertSucceeds(
      updateDoc(team(COHEAD), { members: arrayUnion("new-coach-1") }),
    );
    await assertSucceeds(
      updateDoc(team(OWNER), { members: arrayUnion("new-coach-2") }),
    );
    // The auto-claim / merge shapes carry `members` as it already is.
    await assertSucceeds(
      setDoc(
        team(ASSISTANT),
        {
          name: "Hawks",
          members: [OWNER, ASSISTANT, COHEAD, "new-coach-1", "new-coach-2"],
        },
        { merge: true },
      ),
    );
  });

  it("the join code still adds exactly the joiner (the one way in for a non-head)", async () => {
    await assertSucceeds(
      updateDoc(team(JOINER), {
        members: arrayUnion(JOINER),
        [`coachRoles.${JOINER}`]: "assistant",
        lastJoin: { uid: JOINER, code: "ABC234" },
      }),
    );
  });

  it("DENIES an assistant rotating, setting or clearing the join code", async () => {
    await assertFails(updateDoc(team(ASSISTANT), { joinCode: "ZZZ999" }));
    await assertFails(updateDoc(team(ASSISTANT), { joinCode: null }));
    await assertFails(updateDoc(team(ASSISTANT), { joinCode: deleteField() }));
    await assertFails(
      updateDoc(team(ASSISTANT), { name: "Hawks 2", joinCode: "ZZZ999" }),
    );
  });

  it("lets a head coach rotate the join code and publish its invite", async () => {
    for (const [uid, code] of [
      [COHEAD, "DEF567"],
      [OWNER, "GHJ789"],
    ] as const) {
      await assertSucceeds(updateDoc(team(uid), { joinCode: code }));
      await assertSucceeds(
        setDoc(doc(dbFor(uid), ...invitePath(code)), {
          teamId: "team-1",
          teamName: "Hawks",
          updatedAt: 2,
        }),
      );
    }
  });

  it("DENIES an assistant opening/closing tryouts or changing the form link", async () => {
    await assertFails(updateDoc(team(ASSISTANT), { tryoutsOpen: false }));
    await assertFails(
      updateDoc(team(ASSISTANT), { tryoutShareId: "attacker-slug" }),
    );
    await assertFails(updateDoc(team(ASSISTANT), { tryoutShareId: null }));
    // The exact generateTryoutShareId / setTryoutsOpen / completeTryouts
    // payloads, from an assistant.
    await assertFails(
      updateDoc(team(ASSISTANT), {
        tryoutShareId: "abcdefghijkl",
        tryoutsOpen: true,
        tryoutsPhase: "open",
      }),
    );
    await assertFails(
      updateDoc(team(ASSISTANT), {
        tryoutsOpen: false,
        tryoutsPhase: "intake_closed",
      }),
    );
  });

  it("lets a head coach run every tryout control", async () => {
    await assertSucceeds(
      updateDoc(team(COHEAD), {
        tryoutsOpen: false,
        tryoutsPhase: "intake_closed",
      }),
    );
    await assertSucceeds(
      updateDoc(team(OWNER), {
        tryoutShareId: "abcdefghijkl",
        tryoutsOpen: true,
        tryoutsPhase: "open",
      }),
    );
    await assertSucceeds(
      updateDoc(team(COHEAD), {
        tryoutsOpen: false,
        tryoutsPhase: "completed",
      }),
    );
  });

  it("never blocks an assistant's other saves — including ones that re-send these fields unchanged", async () => {
    await assertSucceeds(
      updateDoc(team(ASSISTANT), { practices: [{ id: "pr1" }] }),
    );
    await assertSucceeds(
      setDoc(
        team(ASSISTANT),
        {
          lineupTemplates: [],
          joinCode: "ABC234",
          tryoutsOpen: true,
          tryoutShareId: "share-1",
        },
        { merge: true },
      ),
    );
  });

  it("the sole member of a legacy unclaimed team can still claim it, then is head", async () => {
    const legacy = doc(dbFor(SOLO), ...teamPath("team-legacy"));
    await assertSucceeds(
      setDoc(legacy, { ownerId: SOLO, members: [SOLO] }, { merge: true }),
    );
    await assertSucceeds(updateDoc(legacy, { joinCode: "KLM234" }));
    await assertSucceeds(
      updateDoc(legacy, {
        tryoutShareId: "abcdefghijkl",
        tryoutsOpen: true,
        tryoutsPhase: "open",
      }),
    );
  });
});

describe("the live parent-form link is a head coach's to delete", () => {
  const seedLink = (slug = "share-1") =>
    testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ...portalLinkPath(slug)), {
        teamId: "team-1",
      });
    });

  it("DENIES an assistant deleting the team's CURRENT link (every form would go dark)", async () => {
    await seedLink();
    await assertFails(
      deleteDoc(doc(dbFor(ASSISTANT), ...portalLinkPath("share-1"))),
    );
  });

  it("lets a head coach delete it — before or after the team doc moves to the new link", async () => {
    await seedLink();
    await assertSucceeds(
      deleteDoc(doc(dbFor(COHEAD), ...portalLinkPath("share-1"))),
    );
    await seedLink();
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        tryoutShareId: "abcdefghijkl",
        tryoutsOpen: true,
        tryoutsPhase: "open",
      }),
    );
    await assertSucceeds(
      deleteDoc(doc(dbFor(OWNER), ...portalLinkPath("share-1"))),
    );
  });

  it("lets any coach on the team clean up a rotated-out link, and still create the current one", async () => {
    await seedLink("old-share");
    await assertSucceeds(
      deleteDoc(doc(dbFor(ASSISTANT), ...portalLinkPath("old-share"))),
    );
    await assertSucceeds(
      setDoc(doc(dbFor(ASSISTANT), ...portalLinkPath("share-1")), {
        teamId: "team-1",
        createdAt: 1,
      }),
    );
  });

  it("still denies everyone off the team", async () => {
    await seedLink();
    await seedLink("old-share");
    for (const slug of ["share-1", "old-share"]) {
      await assertFails(
        deleteDoc(doc(dbFor(OUTSIDER), ...portalLinkPath(slug))),
      );
      await assertFails(
        deleteDoc(doc(anonFor("parent-uid"), ...portalLinkPath(slug))),
      );
    }
  });
});

describe("availability form: every date is a date", () => {
  const submit = (data: Record<string, unknown>, id = AUTO_ID_2) =>
    setDoc(doc(anonFor("parent-uid"), ...availabilitySubPath("team-1", id)), {
      ...portalAvailability,
      id,
      ...data,
    });
  const isoDays = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10),
    );

  it("DENIES a map in dates (it crashed the coach's Availability tab)", async () => {
    await assertFails(submit({ dates: [{ x: 1 }], blocks: [] }));
    await assertFails(submit({ dates: ["2026-08-01", { x: 1 }], blocks: [] }));
    // (A list directly inside a list can't be sent at all — Firestore has no
    // nested arrays — so a map is the only container an element can be.)
  });

  it("DENIES an oversized element (one 900 KB string used to be accepted)", async () => {
    await assertFails(submit({ dates: ["x".repeat(900000)], blocks: [] }));
    await assertFails(
      submit({ dates: ["2026-08-01" + "x".repeat(900000)], blocks: [] }),
    );
    // Many real dates smuggled into ONE element: passes a pattern-only check.
    await assertFails(submit({ dates: [isoDays(300).join(",")], blocks: [] }));
    await assertFails(
      submit({ dates: ["2026-08-01,2026-08-02", ""], blocks: [] }),
    );
  });

  it("DENIES anything that isn't a bare yyyy-mm-dd string", async () => {
    for (const bad of [
      "2026-8-1",
      "08/01/2026",
      "2026-08-01T00:00:00.000Z",
      " 2026-08-01",
      "2026-08-01\n",
      "",
      20260801,
      true,
      null,
    ]) {
      await assertFails(submit({ dates: [bad], blocks: [] }));
      await assertFails(submit({ dates: ["2026-08-01", bad], blocks: [] }));
    }
    await assertFails(submit({ dates: "2026-08-01", blocks: [] }));
    await assertFails(submit({ dates: { 0: "2026-08-01" }, blocks: [] }));
  });

  it("DENIES more blocks than dates, or blocks with no dates at all", async () => {
    await assertFails(
      submit({
        dates: ["2026-08-01"],
        blocks: [{ date: "2026-08-01" }, { date: "2026-08-02" }],
      }),
    );
    const { dates: _dates, ...noDates } = portalAvailability;
    await assertFails(
      setDoc(
        doc(anonFor("parent-uid"), ...availabilitySubPath("team-1", AUTO_ID_2)),
        noDates,
      ),
    );
    await assertFails(submit({ dates: [], blocks: [{ date: "2026-08-01" }] }));
  });

  it("accepts everything the form can send, up to its 366-day ceiling", async () => {
    // One day, no details — the smallest submission.
    await assertSucceeds(
      submit({ dates: ["2026-08-01"], blocks: [{ date: "2026-08-01" }] }),
    );
    // The largest: 366 days, every one with a time window and a full reason.
    const days = isoDays(366);
    await assertSucceeds(
      submit(
        {
          dates: days,
          blocks: days.map((date) => ({
            date,
            startTime: "09:00",
            endTime: "17:30",
            reason: "r".repeat(140),
          })),
        },
        AUTO_ID,
      ),
    );
  });

  it("still accepts the lists being absent or empty, and 400 dates but not 401", async () => {
    const { dates: _d, blocks: _b, ...bare } = portalAvailability;
    await assertSucceeds(
      setDoc(
        doc(anonFor("parent-uid"), ...availabilitySubPath("team-1", AUTO_ID_2)),
        bare,
      ),
    );
    await assertSucceeds(submit({ dates: [], blocks: [] }, AUTO_ID));
    await assertSucceeds(
      submit({ dates: isoDays(400), blocks: [] }, "cCdDeEfFgGhHiIjJkKlL"),
    );
    await assertFails(
      submit({ dates: isoDays(401), blocks: [] }, "dDeEfFgGhHiIjJkKlLmM"),
    );
  });

  it("leaves a coach's own writes alone (the backfill copies legacy entries verbatim)", async () => {
    await assertSucceeds(
      setDoc(
        doc(dbFor(ASSISTANT), ...availabilitySubPath("team-1", "av-legacy")),
        {
          id: "av-legacy",
          firstName: "Old",
          dates: ["8/1/2026"],
          appliedToPlayerId: "p1",
        },
      ),
    );
  });

  it("the other public forms take no list or map a parent could stuff", async () => {
    const lead = (data: Record<string, unknown>) =>
      setDoc(
        doc(anonFor("parent-uid"), ...interestSignupPath("team-1", AUTO_ID)),
        {
          id: AUTO_ID,
          firstName: "Kid",
          lastName: "Name",
          primaryPosition: "SS",
          secondaryPosition: "2B",
          ...data,
        },
      );
    await assertFails(lead({ comfortablePositions: [{ x: 1 }] }));
    await assertFails(lead({ comfortablePositions: ["x".repeat(900000)] }));
    await assertFails(lead({ comfortablePositions: ["SS", { p: "2B" }] }));
    await assertFails(lead({ notes: ["a", "b"] }));
    await assertFails(lead({ firstName: { first: "Kid" } }));
    await assertSucceeds(lead({ comfortablePositions: ["SS", "2B"] }));
    await assertFails(
      setDoc(
        doc(anonFor("parent-uid"), ...playerInfoSubPath("team-1", AUTO_ID)),
        { ...portalPlayerInfo, notes: ["a".repeat(900000)] },
      ),
    );
    await assertFails(
      setDoc(
        doc(anonFor("parent-uid"), ...playerInfoSubPath("team-1", AUTO_ID)),
        { ...portalPlayerInfo, shirtSize: { size: "YL" } },
      ),
    );
  });
});

describe("published schedule days are bare dates (portalSchedules)", () => {
  const publish = (data: Record<string, unknown>) =>
    setDoc(doc(dbFor(ASSISTANT), ...portalSchedulePath("share-1")), {
      teamId: "team-1",
      gameDays: [],
      practiceDays: [],
      updatedAt: 1,
      ...data,
    });
  beforeEach(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ...portalLinkPath("share-1")), {
        teamId: "team-1",
      });
    });
  });

  it("accepts what buildPortalSchedule publishes, empty lists included", async () => {
    await assertSucceeds(publish({}));
    await assertSucceeds(
      publish({
        gameDays: ["2026-05-16", "2026-05-17"],
        practiceDays: ["2026-05-12"],
      }),
    );
    const full = Array.from({ length: 150 }, (_, i) =>
      new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10),
    );
    await assertSucceeds(publish({ gameDays: full, practiceDays: full }));
  });

  it("DENIES anything else in the lists a parent's browser will read", async () => {
    await assertFails(publish({ gameDays: [{ opponent: "Sharks" }] }));
    await assertFails(publish({ practiceDays: ["x".repeat(900000)] }));
    await assertFails(publish({ gameDays: ["2026-05-16 vs Sharks, 6pm"] }));
    await assertFails(publish({ practiceDays: ["2026-05-12,2026-05-13"] }));
    await assertFails(publish({ gameDays: [20260516] }));
  });
});

describe("the form link a submission came through (viaSlug)", () => {
  // No portal build sends viaSlug yet (phase 1 of section 12 in
  // docs/firebase-rules-rollout.md) — every existing public-create test above
  // is the "absent" case. These pin what happens once one does.
  const lanes = [
    ["tryout signup", tryoutSignupPath, { firstName: "Kid", status: "tryout" }],
    ["interest lead", interestSignupPath, { firstName: "Kid" }],
    ["player-info", playerInfoSubPath, { firstName: "Kid", shirtSize: "YL" }],
    ["availability", availabilitySubPath, { firstName: "Kid", dates: [] }],
  ] as const;

  for (const [name, path, body] of lanes) {
    it(`${name}: accepts the team's current link, denies any other`, async () => {
      const create = (id: string, viaSlug: unknown) =>
        setDoc(doc(anonFor("parent-uid"), ...path("team-1", id)), {
          ...body,
          id,
          viaSlug,
        });
      await assertSucceeds(create(AUTO_ID, "share-1"));
      await assertFails(create(AUTO_ID_2, "some-other-slug"));
      await assertFails(create(AUTO_ID_2, ""));
      await assertFails(create(AUTO_ID_2, null));
      await assertFails(create(AUTO_ID_2, ["share-1"]));
      await assertFails(create(AUTO_ID_2, "share-1" + "x".repeat(900000)));
      // The head rotates the link: the old one stops being accepted.
      await assertSucceeds(
        updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
          tryoutShareId: "abcdefghijkl",
        }),
      );
      await assertFails(create(AUTO_ID_2, "share-1"));
      await assertSucceeds(create(AUTO_ID_2, "abcdefghijkl"));
    });
  }

  it("can't be satisfied by a team that has no link at all", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ...teamPath("team-nolink")), {
        name: "No Link",
        ownerId: OWNER,
        members: [OWNER],
        tryoutsOpen: true,
      });
    });
    const create = (viaSlug: unknown) =>
      setDoc(
        doc(anonFor("parent-uid"), ...tryoutSignupPath("team-nolink", AUTO_ID)),
        { id: AUTO_ID, firstName: "Kid", viaSlug },
      );
    await assertFails(create(null));
    await assertFails(create(""));
    await assertFails(create("anything"));
  });
});

describe("user settings docs: coach accounts, one doc", () => {
  it("DENIES a parent's anonymous session writing under its own uid", async () => {
    const anon = anonFor("parent-uid");
    await assertFails(
      setDoc(doc(anon, ...settingsPath("parent-uid")), {
        teams: [],
        activeTeamId: null,
      }),
    );
    await assertFails(
      setDoc(doc(anon, ...settingsPath("parent-uid", "junk-1")), {
        blob: "x".repeat(900000),
      }),
    );
  });

  it("DENIES a coach account writing any doc but 'teams'", async () => {
    for (const docId of ["junk", "teams2", "prefs", "Teams"]) {
      await assertFails(
        setDoc(doc(dbFor(OWNER), ...settingsPath(OWNER, docId)), { a: 1 }),
      );
    }
  });

  it("still lets a coach create, merge into, read and delete their own 'teams' doc", async () => {
    const ref = doc(dbFor(JOINER), ...settingsPath(JOINER));
    await assertSucceeds(
      setDoc(ref, {
        teams: [{ id: "team-1", name: "Hawks" }],
        activeTeamId: "team-1",
      }),
    );
    // switchTeam / the name-sync effect: a merge of one key.
    await assertSucceeds(
      setDoc(ref, { activeTeamId: "team-2" }, { merge: true }),
    );
    await assertSucceeds(getDoc(ref));
    await assertSucceeds(deleteDoc(ref));
    // An anonymous session may still READ its own (empty) doc — the app's
    // listener attaches before it knows the session is a parent's.
    await assertSucceeds(
      getDoc(doc(anonFor("parent-uid"), ...settingsPath("parent-uid"))),
    );
  });
});

describe("calendar feed: the owner's delete batch with no feed published", () => {
  it("passes when the batch deletes a feed doc that was never written", async () => {
    // deleteTeamCmd adds the feed delete whenever the team has a token; with
    // nothing published yet that delete targets a missing doc, and it used
    // to sink the whole commit ("Delete failed").
    const TOKEN = "Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4";
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        calendarFeedToken: TOKEN,
      });
    });
    const db = dbFor(OWNER);
    const gone = writeBatch(db);
    gone.delete(doc(db, ...calendarFeedPath(`team-1.${TOKEN}`)));
    gone.delete(doc(db, ...teamPath("team-1")));
    await assertSucceeds(gone.commit());
  });
});
