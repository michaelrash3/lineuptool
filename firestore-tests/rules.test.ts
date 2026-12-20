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
// Listed in `members` with an 'assistant' role, as on a team that was once
// shared. Not the coach: reads the team doc itself and nothing else.
const FORMER_ASSISTANT = "assistant-uid";
// A member whose stored role is 'head' — the coach, without being ownerId.
const COHEAD = "cohead-uid";
const OUTSIDER = "outsider-uid";
// A coach account that is on no team.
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
  // Seed team-1 the way a team that was once shared is stored until its
  // owner's app cleans it up — the hardest case for "one coach": the owner, a
  // second head coach and a former assistant in `members`, their roles, a
  // join code and its lookup doc. Plus the sanitized mirror. All written with
  // security rules disabled.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, ...teamPath("team-1")), {
      name: "Hawks",
      ownerId: OWNER,
      members: [OWNER, FORMER_ASSISTANT, COHEAD],
      coachRoles: {
        [OWNER]: "head",
        [FORMER_ASSISTANT]: "assistant",
        [COHEAD]: "head",
      },
      joinCode: "ABC234",
      tryoutsOpen: true,
      tryoutShareId: "share-1",
      tryoutSignups: [{ id: "s1", firstName: "Existing" }],
      interestSignups: [{ id: "i1", firstName: "Lead" }],
      // Legacy Phase 1b arrays, still on the doc: the coach's cleanup shapes
      // are exercised against these, and the ratchet tests drop them.
      playerInfoSubmissions: [{ id: "pi0", firstName: "Old" }],
      availabilitySubmissions: [{ id: "av0", firstName: "Old" }],
      // Legacy Phase 3a array — the games ratchet only admits writes carrying
      // the key while the doc still has it, so the pre-drop shapes below need
      // it seeded.
      games: [{ id: "g1", date: "2026-06-01", opponent: "Sharks" }],
      // Legacy Phase 3b array, same story: the players ratchet only admits a
      // write carrying the key while the doc still has it.
      players: [{ id: "p1", name: "Ada", number: "7" }],
      // The legacy eval array, still on the doc for the ratchet tests.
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
    // Eval rounds in the evalRounds subcollection: one the owner scored, and
    // one a former assistant left behind (stamped with their uid).
    await setDoc(doc(db, ...evalRoundPath("team-1", "round-head")), {
      evaluatorId: OWNER,
      coachRole: "Head",
      date: "2026-06-01",
      grades: { p1: { contact: 5 } },
    });
    await setDoc(doc(db, ...evalRoundPath("team-1", "round-asst")), {
      evaluatorId: FORMER_ASSISTANT,
      coachRole: "Assistant",
      date: "2026-06-02",
      grades: { p1: { contact: 3 } },
    });
    // Per-entry signup docs (Phase 1 of docs/firestore-data-migration.md) —
    // one in each subcollection so the coach/anonymous read + update/delete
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
    // the coach/anonymous read + update/delete scoping tests have an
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
    // Legacy unclaimed team (no ownerId, no coachRoles): its sole member is
    // its coach, and claims it.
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

  it("lets the coach read the team doc", async () => {
    await assertSucceeds(getDoc(doc(dbFor(OWNER), ...teamPath("team-1"))));
    await assertSucceeds(getDoc(doc(dbFor(COHEAD), ...teamPath("team-1"))));
  });

  // The client finds a coach's teams with this query, and Firestore only runs
  // a query it can prove the read rule from — which is why that rule is plain
  // membership and not the coach test.
  it("allows the coach to query teams by their own membership", async () => {
    const db = dbFor(OWNER);
    await assertSucceeds(
      getDocs(
        query(
          collection(db, "artifacts", APP_ID, "public", "data", "teams"),
          where("members", "array-contains", OWNER),
        ),
      ),
    );
  });

  it("the price of a provable query: anyone still listed reads the team doc itself, and nothing under it", async () => {
    await assertSucceeds(
      getDoc(doc(dbFor(FORMER_ASSISTANT), ...teamPath("team-1"))),
    );
    await assertSucceeds(
      getDocs(
        query(
          collection(
            dbFor(FORMER_ASSISTANT),
            "artifacts",
            APP_ID,
            "public",
            "data",
            "teams",
          ),
          where("members", "array-contains", FORMER_ASSISTANT),
        ),
      ),
    );
    await assertFails(
      getDoc(
        doc(dbFor(FORMER_ASSISTANT), ...evalRoundPath("team-1", "round-head")),
      ),
    );
  });

  it("denies querying teams by someone ELSE's membership", async () => {
    const db = dbFor(OUTSIDER);
    await assertFails(
      getDocs(
        query(
          collection(db, "artifacts", APP_ID, "public", "data", "teams"),
          where("members", "array-contains", OWNER),
        ),
      ),
    );
  });
});

describe("ownership", () => {
  const team = (uid: string, teamId = "team-1") =>
    doc(dbFor(uid), ...teamPath(teamId));
  const seedTeam = (teamId: string, data: Record<string, unknown>) =>
    testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ...teamPath(teamId)), data);
    });

  it("lets the owner delete the team", async () => {
    await assertSucceeds(deleteDoc(team(OWNER)));
  });

  it("denies anyone but the owner deleting the team", async () => {
    await assertFails(deleteDoc(team(COHEAD)));
    await assertFails(deleteDoc(team(FORMER_ASSISTANT)));
    await assertFails(deleteDoc(team(OUTSIDER)));
  });

  it("can never be handed to another uid — not by the owner, not by a co-head", async () => {
    await assertFails(updateDoc(team(OWNER), { ownerId: COHEAD }));
    await assertFails(updateDoc(team(OWNER), { ownerId: OUTSIDER }));
    await assertFails(
      updateDoc(team(OWNER), { name: "Hawks 2", ownerId: COHEAD }),
    );
    // Nor given up, which would leave the team for someone else to claim.
    await assertFails(updateDoc(team(OWNER), { ownerId: deleteField() }));
    await assertFails(updateDoc(team(OWNER), { ownerId: null }));
    await assertFails(updateDoc(team(OWNER), { ownerId: "" }));
    await assertFails(updateDoc(team(COHEAD), { ownerId: COHEAD }));
    await assertFails(
      updateDoc(team(FORMER_ASSISTANT), { ownerId: FORMER_ASSISTANT }),
    );
    // A merge that carries the owner as it already is changes nothing.
    await assertSucceeds(
      setDoc(team(OWNER), { name: "Hawks 2", ownerId: OWNER }, { merge: true }),
    );
  });

  it("lets the sole member of a legacy unclaimed team auto-claim it", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(SOLO), ...teamPath("team-legacy")), {
        ownerId: SOLO,
      }),
    );
  });

  it("lets the sole member of an unowned team save before claiming it, and after", async () => {
    await assertSucceeds(updateDoc(team(SOLO, "team-legacy"), { name: "A" }));
    await assertSucceeds(
      setDoc(doc(dbFor(SOLO), ...playerDocPath("team-legacy", "p-1")), {
        id: "p-1",
        name: "Ada",
      }),
    );
    // Claiming for anyone but themselves is not a claim.
    await assertFails(
      updateDoc(team(SOLO, "team-legacy"), { ownerId: OUTSIDER }),
    );
    await assertSucceeds(
      updateDoc(team(SOLO, "team-legacy"), { ownerId: SOLO }),
    );
    await assertSucceeds(updateDoc(team(SOLO, "team-legacy"), { name: "B" }));
    // Nobody else ever could.
    await assertFails(
      updateDoc(team(OUTSIDER, "team-legacy"), { ownerId: OUTSIDER }),
    );
  });

  it("treats a null or empty ownerId as no owner", async () => {
    await seedTeam("team-null", { name: "N", ownerId: null, members: [SOLO] });
    await seedTeam("team-empty", { name: "E", ownerId: "", members: [SOLO] });
    for (const teamId of ["team-null", "team-empty"]) {
      await assertSucceeds(updateDoc(team(SOLO, teamId), { name: "Saved" }));
      await assertFails(
        updateDoc(team(OUTSIDER, teamId), { ownerId: OUTSIDER }),
      );
      await assertSucceeds(updateDoc(team(SOLO, teamId), { ownerId: SOLO }));
    }
  });

  it("on an unowned team that was shared, a coachRoles head can claim it and a plain member cannot", async () => {
    await seedTeam("team-shared", {
      name: "Shared",
      members: [COHEAD, FORMER_ASSISTANT],
      coachRoles: { [COHEAD]: "head", [FORMER_ASSISTANT]: "assistant" },
    });
    await assertFails(
      updateDoc(team(FORMER_ASSISTANT, "team-shared"), {
        ownerId: FORMER_ASSISTANT,
      }),
    );
    await assertFails(
      updateDoc(team(FORMER_ASSISTANT, "team-shared"), { name: "Mine" }),
    );
    await assertFails(
      updateDoc(team(OUTSIDER, "team-shared"), { ownerId: OUTSIDER }),
    );
    // The head is the coach: saves, and claims — for themselves only.
    await assertSucceeds(
      updateDoc(team(COHEAD, "team-shared"), { name: "Still saves" }),
    );
    await assertFails(
      updateDoc(team(COHEAD, "team-shared"), { ownerId: FORMER_ASSISTANT }),
    );
    await assertSucceeds(
      updateDoc(team(COHEAD, "team-shared"), { ownerId: COHEAD }),
    );
    // ...and, now the owner, clears everyone else off it.
    await assertSucceeds(
      updateDoc(team(COHEAD, "team-shared"), {
        members: [COHEAD],
        coachRoles: deleteField(),
        joinCode: deleteField(),
        lastJoin: deleteField(),
      }),
    );
    await assertFails(getDoc(team(FORMER_ASSISTANT, "team-shared")));
  });

  it("an unowned team with two listed members and no head has no coach at all", async () => {
    await seedTeam("team-two", { name: "Two", members: [SOLO, OUTSIDER] });
    for (const uid of [SOLO, OUTSIDER]) {
      await assertFails(updateDoc(team(uid, "team-two"), { ownerId: uid }));
      await assertFails(updateDoc(team(uid, "team-two"), { name: "Mine" }));
      await assertFails(
        getDoc(doc(dbFor(uid), ...playerDocPath("team-two", "p-1"))),
      );
    }
  });
});

// docs/FINANCES-AUDIT.md finding 3.1: `finances` lives on the team doc, and
// the team doc is written by the coach alone.
describe("finances", () => {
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

  it("lets a co-head (role head, not the owner) rewrite finances", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), financesPatch),
    );
  });

  it("lets a co-head append a payment via dotted-path arrayUnion", async () => {
    // The concurrency-safe write shape (updateFinances).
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

  it("denies a listed non-head member every finances write — and the plain save beside it", async () => {
    const team = doc(dbFor(FORMER_ASSISTANT), ...teamPath("team-1"));
    await assertFails(updateDoc(team, financesPatch));
    await assertFails(
      updateDoc(team, {
        "finances.expenses": arrayUnion({
          id: "exp-1",
          date: "2026-03-02",
          label: "Sneaky",
          amount: 1,
        }),
      }),
    );
    await assertFails(
      updateDoc(team, { name: "Hawks Renamed", ...financesPatch }),
    );
    await assertFails(updateDoc(team, { name: "Hawks Renamed" }));
  });
});

// The concurrency-safe team-array writes (updateTeamArrays) use bare-key
// dotted updateDoc paths. These payload shapes must pass the update rule for
// the coach and stay closed to everyone else. (Eval rounds are NOT in this
// facade — they live per-doc in the evalRounds subcollection.)
describe("team-array granular writes (updateTeamArrays shapes)", () => {
  it("lets the coach append a player via arrayUnion", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        players: arrayUnion({ id: "p-new", name: "Cai" }),
      }),
    );
  });

  it("lets the coach remove a game via arrayRemove and rewrite practices", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        games: arrayRemove({ id: "g-gone" }),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        practices: [{ id: "pr-1", date: "2026-07-02" }],
      }),
    );
  });

  it("lets the coach merge a multi-array cascade in one updateDoc (remove-player shape)", async () => {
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

  // Tryout-season arrays: the anonymous portal append lanes are REMOVED (see
  // "public signup append constraints"), while the coach keeps the full
  // granular shapes — append, exact-entry arrayRemove, and whole-array
  // rewrite — until each team's array is dropped.
  it("lets a co-head use the granular shapes on tryoutSignups", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        tryoutSignups: arrayUnion({ id: "ts-new", firstName: "Coach-added" }),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        tryoutSignups: arrayRemove({ id: "s1", firstName: "Existing" }),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        availabilitySubmissions: [],
      }),
    );
  });

  it("lets the coach convert an interest lead in one updateDoc (append + arrayRemove)", async () => {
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

// docs/eval-authz-design.md — eval rounds live in the evalRounds
// subcollection (see its describe below); the legacy `evaluationEvents` array
// is DROPPED from the team doc. The update rule RATCHETS the field: a
// straggler doc that still carries it may rewrite or remove it (schema-ladder
// migration, the deleteField drop), but once gone — or on a brand-new doc —
// no write may (re)create it.
describe("evaluationEvents legacy-field ratchet", () => {
  it("the coach may still rewrite the array while the doc carries it (schema-ladder migration)", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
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

  it("the coach can drop the leftover field, and NOBODY can recreate it after", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        evaluationEvents: deleteField(),
      }),
    );
    // Once gone, recreation is denied — for a co-head and the owner alike.
    await assertFails(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        evaluationEvents: [{ id: "ev-sneak", coachRole: "Head" }],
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
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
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
// evaluationEvents. While a team doc still carries an array, every coach
// write keeps working — coach-side arrayRemove cleanup, a stale pre-#587
// client's `tryoutSignups: []` season overwrite, and the deleteField drop
// itself. (The deprecated PUBLIC append lanes are now REMOVED outright —
// see "public signup append constraints".) Once a team's array is dropped
// (the irreversible migration step), NO write may recreate the key: not the
// update rule, not team creation.
describe("signup-array legacy-field ratchet (Phase 1 drop irreversibility)", () => {
  it("the coach may still overwrite / clean the arrays while the doc carries them", async () => {
    // The stale pre-#587 advanceSeason shape: a merge patch carrying
    // `tryoutSignups: []` alongside the season fields. Allowed while the
    // array exists — a cached coach client keeps working until THIS team's
    // drop lands (and the drop is issued by the coach's own up-to-date app).
    await assertSucceeds(
      setDoc(
        doc(dbFor(OWNER), ...teamPath("team-1")),
        { currentSeason: "Fall 2026", tryoutsOpen: false, tryoutSignups: [] },
        { merge: true },
      ),
    );
    // Exact-entry arrayRemove cleanup (removeLegacySignupEntries shape).
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        interestSignups: arrayRemove({ id: "i1", firstName: "Lead" }),
      }),
    );
  });

  it("the coach can drop both arrays in one write, and NOBODY can recreate them after", async () => {
    // dropLegacySignupArrays shape — the one irreversible step.
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        tryoutSignups: deleteField(),
        interestSignups: deleteField(),
      }),
    );
    // The stale-client `[]` resurrection (merge and update shapes) is denied.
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
    // An arrayUnion append can't recreate it either (the update-rule
    // ratchet).
    await assertFails(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        tryoutSignups: arrayUnion({ id: "ts-sneak", firstName: "Nope" }),
      }),
    );
    await assertFails(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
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
    // Interest array still exists → the coach's cleanup shapes still work on it.
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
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
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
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
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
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
// after their one compatibility release), the ratchet is total: the coach's
// cleanup shapes still work while a doc carries an array, and once dropped
// NOBODY — the coach or a cached portal client — can recreate it.
describe("submission-array legacy-field ratchet (Phase 1b)", () => {
  it("the coach's cleanup shapes still work while the doc carries the arrays", async () => {
    // Exact-entry arrayRemove (removeLegacySignupEntries shape).
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        playerInfoSubmissions: arrayRemove({ id: "pi0", firstName: "Old" }),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        availabilitySubmissions: arrayRemove({ id: "av0", firstName: "Old" }),
      }),
    );
  });

  it("the coach can drop ALL FOUR arrays in one write, and nothing recreates the new pair", async () => {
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
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        availabilitySubmissions: [{ id: "av-sneak" }, { id: "av-sneak-2" }],
      }),
    );
    // Under the deprecated lane a single-entry append could still recreate a
    // dropped field (any one-entry array IS a first append on an absent key).
    // With the lane REMOVED, even that shape is denied — the drop is
    // genuinely irreversible from every caller.
    await assertFails(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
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
  it("the coach's shapes still work while the doc carries the games array", async () => {
    // Exact-entry arrayRemove (the deleted-game legacy-twin cleanup).
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        games: arrayRemove({
          id: "g1",
          date: "2026-06-01",
          opponent: "Sharks",
        }),
      }),
    );
    // A whole-array rewrite (a stale pre-migration coach bundle's mapEntries).
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        games: [{ id: "g1", date: "2026-06-01", opponent: "Sharks" }],
      }),
    );
  });

  it("the coach can drop the games array, and NOBODY can recreate it after", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        games: deleteField(),
      }),
    );
    await assertFails(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), { games: [] }),
    );
    await assertFails(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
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

  it("scopes the games subcollection to the coach (read + write)", async () => {
    await assertSucceeds(
      setDoc(doc(dbFor(COHEAD), ...gameDocPath("team-1", "g-doc-1")), {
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
      deleteDoc(doc(dbFor(COHEAD), ...gameDocPath("team-1", "g-doc-1"))),
    );
    // The lazy backfill copies legacy entries VERBATIM at their short genId
    // ids — the coach's create at "g-xxxxxxxx" must work (no id-length floor
    // on this coach-only lane).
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
// coach-only subcollection.
describe("players legacy-field ratchet + subcollection (Phase 3b)", () => {
  it("the coach's shapes still work while the doc carries the players array", async () => {
    // Exact-entry arrayRemove (the removed-player legacy-twin cleanup).
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        players: arrayRemove({ id: "p1", name: "Ada", number: "7" }),
      }),
    );
    // A whole-array rewrite (a stale pre-migration coach bundle's mapEntries).
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
        players: [{ id: "p1", name: "Ada", number: "7" }],
      }),
    );
  });

  it("the coach can drop the players array, and NOBODY can recreate it after", async () => {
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
      updateDoc(doc(dbFor(COHEAD), ...teamPath("team-1")), {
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

  it("scopes the players subcollection to the coach (read + write)", async () => {
    await assertSucceeds(
      setDoc(doc(dbFor(COHEAD), ...playerDocPath("team-1", "p-doc-1")), {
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
      deleteDoc(doc(dbFor(COHEAD), ...playerDocPath("team-1", "p-doc-1"))),
    );
    // The lazy backfill copies legacy roster entries VERBATIM at their short
    // genId ids — the coach's create at "p-xxxxxxxx" must work (no id-length
    // floor on this coach-only lane).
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

// docs/eval-authz-design.md — evaluation rounds live one per document in the
// evalRounds subcollection, and they are the coach's alone: the coach reads,
// lists and deletes every round on the team; nobody else touches one, whatever
// uid it is stamped with.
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

describe("evalRounds subcollection (the coach's alone)", () => {
  const round = (uid: string, id: string) =>
    doc(dbFor(uid), ...evalRoundPath("team-1", id));

  it("lets the coach read every round, whoever it is stamped with", async () => {
    for (const uid of [OWNER, COHEAD]) {
      await assertSucceeds(getDoc(round(uid, "round-head")));
      await assertSucceeds(getDoc(round(uid, "round-asst")));
    }
  });

  it("lets the coach list every round", async () => {
    await assertSucceeds(getDocs(query(roundsCol(OWNER))));
    await assertSucceeds(getDocs(query(roundsCol(COHEAD))));
  });

  it("denies an outsider reading any round", async () => {
    await assertFails(
      getDoc(doc(dbFor(OUTSIDER), ...evalRoundPath("team-1", "round-head"))),
    );
  });

  it("DENIES a listed non-head member every round — even the one stamped with their own uid", async () => {
    await assertFails(getDoc(round(FORMER_ASSISTANT, "round-head")));
    await assertFails(getDoc(round(FORMER_ASSISTANT, "round-asst")));
    await assertFails(getDocs(query(roundsCol(FORMER_ASSISTANT))));
    await assertFails(
      getDocs(
        query(
          roundsCol(FORMER_ASSISTANT),
          where("evaluatorId", "==", FORMER_ASSISTANT),
        ),
      ),
    );
    await assertFails(
      setDoc(round(FORMER_ASSISTANT, "round-asst-2"), {
        evaluatorId: FORMER_ASSISTANT,
        coachRole: "Assistant",
        grades: {},
      }),
    );
    await assertFails(
      updateDoc(round(FORMER_ASSISTANT, "round-asst"), {
        grades: { p1: { contact: 4 } },
      }),
    );
    await assertFails(deleteDoc(round(FORMER_ASSISTANT, "round-asst")));
  });

  it("lets the coach create a round stamped with their own uid", async () => {
    for (const uid of [OWNER, COHEAD]) {
      await assertSucceeds(
        setDoc(round(uid, `round-new-${uid}`), {
          evaluatorId: uid,
          coachRole: "Head",
          grades: {},
        }),
      );
    }
  });

  it("denies stamping a new round with someone else's uid", async () => {
    await assertFails(
      setDoc(round(OWNER, "round-spoof"), {
        evaluatorId: FORMER_ASSISTANT,
        coachRole: "Assistant",
        grades: {},
      }),
    );
    await assertFails(
      setDoc(round(COHEAD, "round-spoof"), {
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

  it("lets the coach update any round, but never re-stamp one", async () => {
    await assertSucceeds(
      updateDoc(round(OWNER, "round-head"), { grades: { p1: { contact: 4 } } }),
    );
    await assertSucceeds(
      updateDoc(round(COHEAD, "round-head"), {
        grades: { p1: { contact: 3 } },
      }),
    );
    await assertFails(
      updateDoc(round(OWNER, "round-asst"), { evaluatorId: OWNER }),
    );
    await assertFails(
      updateDoc(round(OWNER, "round-head"), { evaluatorId: COHEAD }),
    );
  });

  it("lets the coach delete any round — including one a former assistant left behind", async () => {
    // What the owner's app does once to every old assistant round.
    await assertSucceeds(deleteDoc(round(OWNER, "round-asst")));
    await assertSucceeds(deleteDoc(round(COHEAD, "round-head")));
  });

  it("lets nobody else delete a round", async () => {
    await assertFails(deleteDoc(round(FORMER_ASSISTANT, "round-asst")));
    await assertFails(deleteDoc(round(OUTSIDER, "round-asst")));
    await assertFails(
      deleteDoc(
        doc(anonFor("parent-uid"), ...evalRoundPath("team-1", "round-asst")),
      ),
    );
    await assertFails(
      deleteDoc(doc(dbFor(), ...evalRoundPath("team-1", "round-asst"))),
    );
  });
});

// Phase 1 of docs/firestore-data-migration.md — public signups move off the
// 1 MiB team doc into per-entry subcollection docs, mirroring the evalRounds
// shape above (the coach is resolved with a get()). READ/UPDATE/DELETE are
// coach-only;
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

  it("lets the coach read and list signups", async () => {
    await assertSucceeds(
      getDoc(doc(dbFor(OWNER), ...tryoutSignupPath("team-1", "ts-doc-1"))),
    );
    await assertSucceeds(getDocs(query(signupsCol(OWNER, "tryoutSignups"))));
    await assertSucceeds(getDocs(query(signupsCol(OWNER, "interestSignups"))));
  });

  it("lets the coach update and delete a signup", async () => {
    await assertSucceeds(
      updateDoc(doc(dbFor(COHEAD), ...tryoutSignupPath("team-1", "ts-doc-1")), {
        status: "accepted",
      }),
    );
    await assertSucceeds(
      deleteDoc(
        doc(dbFor(COHEAD), ...interestSignupPath("team-1", "il-doc-1")),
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
// above: coach-only READ/UPDATE/DELETE, public CREATE under the standing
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

  it("lets the coach read, list, update and delete submissions", async () => {
    await assertSucceeds(
      getDoc(doc(dbFor(OWNER), ...playerInfoSubPath("team-1", "pi-doc-1"))),
    );
    await assertSucceeds(
      getDocs(query(submissionsCol(OWNER, "playerInfoSubmissions"))),
    );
    await assertSucceeds(
      getDocs(query(submissionsCol(OWNER, "availabilitySubmissions"))),
    );
    await assertSucceeds(
      updateDoc(
        doc(dbFor(COHEAD), ...playerInfoSubPath("team-1", "pi-doc-1")),
        { appliedToPlayerId: "p1", appliedAt: "2026-07-21T13:00:00.000Z" },
      ),
    );
    await assertSucceeds(
      deleteDoc(
        doc(dbFor(COHEAD), ...availabilitySubPath("team-1", "av-doc-1")),
      ),
    );
  });
});

// `coachRoles` is one of the three things that can make someone a team's
// coach, and the join code was how a second coach got onto a team. Neither
// can be written any more: both can only be taken off a team.
describe("coachRoles, joinCode and lastJoin can only be removed", () => {
  const team = (uid: string, teamId = "team-1") =>
    doc(dbFor(uid), ...teamPath(teamId));
  const seededRoles = {
    [OWNER]: "head",
    [FORMER_ASSISTANT]: "assistant",
    [COHEAD]: "head",
  };

  it("DENIES adding or changing a role — for the owner and a co-head alike", async () => {
    for (const uid of [OWNER, COHEAD]) {
      await assertFails(
        updateDoc(team(uid), { [`coachRoles.${FORMER_ASSISTANT}`]: "head" }),
      );
      await assertFails(
        updateDoc(team(uid), { [`coachRoles.${OUTSIDER}`]: "head" }),
      );
      await assertFails(
        updateDoc(team(uid), { [`coachRoles.${OUTSIDER}`]: "assistant" }),
      );
      await assertFails(
        updateDoc(team(uid), { [`coachRoles.${COHEAD}`]: "assistant" }),
      );
      // The whole-map shape an older app's role picker sends.
      await assertFails(
        setDoc(
          team(uid),
          { coachRoles: { ...seededRoles, [FORMER_ASSISTANT]: "head" } },
          { merge: true },
        ),
      );
      await assertFails(
        updateDoc(team(uid), { coachRoles: { [OUTSIDER]: "head" } }),
      );
      // Bundled with a field the coach may write.
      await assertFails(
        updateDoc(team(uid), {
          name: "Hawks 2",
          [`coachRoles.${OUTSIDER}`]: "head",
        }),
      );
    }
  });

  it("DENIES a listed non-head member promoting themselves", async () => {
    await assertFails(
      updateDoc(team(FORMER_ASSISTANT), {
        [`coachRoles.${FORMER_ASSISTANT}`]: "head",
      }),
    );
  });

  it("DENIES a role map on a team that has none, and anything that isn't a map", async () => {
    await assertFails(
      updateDoc(team(SOLO, "team-legacy"), { coachRoles: { [SOLO]: "head" } }),
    );
    await assertFails(
      updateDoc(team(SOLO, "team-legacy"), {
        [`coachRoles.${OUTSIDER}`]: "head",
      }),
    );
    await assertFails(updateDoc(team(OWNER), { coachRoles: "head" }));
    await assertFails(updateDoc(team(OWNER), { coachRoles: null }));
    await assertFails(updateDoc(team(OWNER), { coachRoles: [OUTSIDER] }));
  });

  it("lets the coach remove role entries, one at a time or the whole map", async () => {
    await assertSucceeds(
      updateDoc(team(OWNER), {
        [`coachRoles.${FORMER_ASSISTANT}`]: deleteField(),
      }),
    );
    // A map that keeps some of its entries, unchanged.
    await assertSucceeds(
      updateDoc(team(COHEAD), { coachRoles: { [COHEAD]: "head" } }),
    );
    await assertSucceeds(updateDoc(team(OWNER), { coachRoles: deleteField() }));
    // With the map gone the co-head is one more listed member; the owner is
    // the coach by ownerId alone.
    await assertFails(updateDoc(team(COHEAD), { name: "Hawks 2" }));
    await assertSucceeds(updateDoc(team(OWNER), { name: "Hawks 2" }));
  });

  it("DENIES setting or changing the join code", async () => {
    for (const uid of [OWNER, COHEAD]) {
      await assertFails(updateDoc(team(uid), { joinCode: "ZZZ999" }));
      await assertFails(updateDoc(team(uid), { joinCode: null }));
      await assertFails(updateDoc(team(uid), { joinCode: "" }));
      await assertFails(
        updateDoc(team(uid), { name: "Hawks 2", joinCode: "ZZZ999" }),
      );
    }
    // Nor on a team that never had one.
    await assertFails(
      updateDoc(team(SOLO, "team-legacy"), { joinCode: "KLM234" }),
    );
  });

  it("DENIES writing a last-join record, and lets the coach clear one", async () => {
    await assertFails(
      updateDoc(team(OWNER), { lastJoin: { uid: OWNER, code: "ABC234" } }),
    );
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        lastJoin: { uid: FORMER_ASSISTANT, code: "ABC234" },
      });
    });
    await assertFails(
      updateDoc(team(OWNER), { lastJoin: { uid: OWNER, code: "ABC234" } }),
    );
    await assertSucceeds(updateDoc(team(OWNER), { lastJoin: deleteField() }));
  });

  it("lets the coach clear the join code", async () => {
    await assertSucceeds(updateDoc(team(COHEAD), { joinCode: deleteField() }));
    // Gone for good.
    await assertFails(updateDoc(team(OWNER), { joinCode: "ABC234" }));
  });

  it("never blocks a save that re-sends these fields unchanged", async () => {
    await assertSucceeds(
      setDoc(
        team(OWNER),
        {
          lineupTemplates: [],
          members: [OWNER, FORMER_ASSISTANT, COHEAD],
          coachRoles: seededRoles,
          joinCode: "ABC234",
          tryoutsOpen: true,
          tryoutShareId: "share-1",
        },
        { merge: true },
      ),
    );
  });
});

// Joining a team with a code, and the lookup doc each code had under
// teamInvites, no longer exist. All that is left is taking an old lookup doc
// away.
describe("joining a team with a code is gone", () => {
  // The write an older app sends to join: add yourself, as an assistant, and
  // show the code you were given.
  const joinWrite = (uid: string, code: string) => ({
    members: arrayUnion(uid),
    [`coachRoles.${uid}`]: "assistant",
    lastJoin: { uid, code },
  });
  const invites = (db: any) =>
    collection(db, "artifacts", APP_ID, "public", "data", "teamInvites");
  const invite = { teamId: "team-1", teamName: "Hawks", updatedAt: 2 };

  it("DENIES the self-join write, even with the team's real code", async () => {
    await assertFails(
      updateDoc(
        doc(dbFor(JOINER), ...teamPath("team-1")),
        joinWrite(JOINER, "ABC234"),
      ),
    );
    await assertFails(
      updateDoc(doc(dbFor(JOINER), ...teamPath("team-1")), {
        members: arrayUnion(JOINER),
      }),
    );
    await assertFails(
      updateDoc(
        doc(anonFor("parent-uid"), ...teamPath("team-1")),
        joinWrite("parent-uid", "ABC234"),
      ),
    );
    // And the stranger didn't get in.
    await assertFails(getDoc(doc(dbFor(JOINER), ...teamPath("team-1"))));
  });

  it("DENIES looking up an invite — to a coach account, the team's own coach and a parent's session", async () => {
    await assertFails(getDoc(doc(dbFor(JOINER), ...invitePath("ABC234"))));
    await assertFails(getDoc(doc(dbFor(OWNER), ...invitePath("ABC234"))));
    await assertFails(
      getDoc(doc(anonFor("parent-uid"), ...invitePath("ABC234"))),
    );
    await assertFails(getDoc(doc(dbFor(), ...invitePath("ABC234"))));
  });

  it("DENIES listing invites", async () => {
    await assertFails(getDocs(invites(dbFor(JOINER))));
    await assertFails(getDocs(invites(dbFor(OWNER))));
    await assertFails(
      getDocs(query(invites(dbFor(OWNER)), where("teamId", "==", "team-1"))),
    );
  });

  it("DENIES creating or refreshing an invite — even the coach's, for the code the team still carries", async () => {
    for (const uid of [OWNER, COHEAD]) {
      // The stored doc (an older app's refresh write)...
      await assertFails(
        setDoc(doc(dbFor(uid), ...invitePath("ABC234")), {
          ...invite,
          teamName: "Hawks (renamed)",
        }),
      );
      await assertFails(
        updateDoc(doc(dbFor(uid), ...invitePath("ABC234")), { updatedAt: 3 }),
      );
    }
    // ...and a new one, for a code that really is on the team doc.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        joinCode: "NEW999",
      });
    });
    await assertFails(
      setDoc(doc(dbFor(OWNER), ...invitePath("NEW999")), invite),
    );
    await assertFails(
      setDoc(doc(dbFor(OUTSIDER), ...invitePath("EVIL11")), invite),
    );
  });

  it("lets the coach delete the team's old invite", async () => {
    await assertSucceeds(deleteDoc(doc(dbFor(OWNER), ...invitePath("ABC234"))));
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ...invitePath("ABC234")), invite);
    });
    await assertSucceeds(
      deleteDoc(doc(dbFor(COHEAD), ...invitePath("ABC234"))),
    );
  });

  it("lets the owner delete it after the join code is already off the team", async () => {
    // The order the owner's cleanup runs in: the team doc first.
    await assertSucceeds(
      updateDoc(doc(dbFor(OWNER), ...teamPath("team-1")), {
        members: [OWNER],
        coachRoles: deleteField(),
        joinCode: deleteField(),
        lastJoin: deleteField(),
      }),
    );
    await assertSucceeds(deleteDoc(doc(dbFor(OWNER), ...invitePath("ABC234"))));
  });

  it("denies anyone else deleting it", async () => {
    await assertFails(
      deleteDoc(doc(dbFor(FORMER_ASSISTANT), ...invitePath("ABC234"))),
    );
    await assertFails(deleteDoc(doc(dbFor(OUTSIDER), ...invitePath("ABC234"))));
    await assertFails(
      deleteDoc(doc(anonFor("parent-uid"), ...invitePath("ABC234"))),
    );
    await assertFails(deleteDoc(doc(dbFor(), ...invitePath("ABC234"))));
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

// Tryout grades are saved as leaves of the team doc's tryoutGradeEntries map
// — one entry per session and grader — so a save never rewrites the whole
// sessions array. A plain write by the coach, and nobody else's.
describe("tryout grade entries", () => {
  const team = (uid: string) => doc(dbFor(uid), ...teamPath("team-1"));
  const entryKey = (uid: string) => `tryout-2026-06-18__${uid}`;
  const leaf = (uid: string, signupId: string) =>
    new FieldPath("tryoutGradeEntries", entryKey(uid), "grades", signupId);
  const seedEntries = () =>
    testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        tryoutGradeEntries: {
          [entryKey(OWNER)]: {
            evaluatorId: OWNER,
            coachRole: "Head",
            grades: { s1: { arm: 4 } },
          },
          [entryKey(FORMER_ASSISTANT)]: {
            evaluatorId: FORMER_ASSISTANT,
            coachRole: "Assistant",
            grades: { s1: { arm: 2 } },
          },
        },
      });
    });
  const removeEntry = (as: any, uid: string) =>
    updateDoc(
      doc(as, ...teamPath("team-1")),
      new FieldPath("tryoutGradeEntries", entryKey(uid)),
      deleteField(),
    );

  it("lets the coach save a grade leaf", async () => {
    await assertSucceeds(updateDoc(team(OWNER), leaf(OWNER, "s1"), { arm: 4 }));
    await assertSucceeds(
      updateDoc(team(COHEAD), leaf(COHEAD, "s1"), { arm: 3 }),
    );
  });

  it("lets the coach remove entries from the map — including one a former assistant left behind", async () => {
    // What the owner's app does once to every old assistant entry.
    await seedEntries();
    await assertSucceeds(removeEntry(dbFor(OWNER), FORMER_ASSISTANT));
    let entries: Record<string, unknown> = {};
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      entries = (
        await getDoc(doc(ctx.firestore(), ...teamPath("team-1")))
      ).data()!.tryoutGradeEntries;
    });
    expect(Object.keys(entries)).toEqual([entryKey(OWNER)]);
    await assertSucceeds(removeEntry(dbFor(COHEAD), OWNER));
  });

  it("lets nobody else remove one — not even the entry keyed to their own uid", async () => {
    await seedEntries();
    await assertFails(removeEntry(dbFor(FORMER_ASSISTANT), FORMER_ASSISTANT));
    await assertFails(removeEntry(dbFor(FORMER_ASSISTANT), OWNER));
    await assertFails(removeEntry(dbFor(OUTSIDER), FORMER_ASSISTANT));
    await assertFails(removeEntry(anonFor("parent-uid"), FORMER_ASSISTANT));
    await assertFails(removeEntry(dbFor(), FORMER_ASSISTANT));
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
  it("lets the coach set a real Venmo link, or clear it", async () => {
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
    await assertSucceeds(updateDoc(team(OWNER), { notes: "still saves" }));
  });
});

describe("letter wording", () => {
  const team = (uid: string) => doc(dbFor(uid), ...teamPath("team-1"));
  const wording = {
    returning: { subject: "Come back!", body: "Dear [Player Name], …" },
  };
  it("lets the coach save and reset the letter wording", async () => {
    await assertSucceeds(updateDoc(team(OWNER), { letterTemplates: wording }));
    await assertSucceeds(
      updateDoc(team(COHEAD), {
        "letterTemplates.rejection": { subject: "Tryouts", body: "Thanks" },
      }),
    );
    await assertSucceeds(updateDoc(team(OWNER), { letterTemplates: {} }));
  });
});

// What the owner's app does, once, to a team that was shared: one write that
// leaves the owner alone in `members` and takes the role map, the join code
// and the last-join record off the doc.
describe("the owner's one-time cleanup of a team that was shared", () => {
  const team = (uid: string, teamId = "team-1") =>
    doc(dbFor(uid), ...teamPath(teamId));
  const cleanup = (uid: string, teamId = "team-1") =>
    updateDoc(team(uid, teamId), {
      members: [uid],
      coachRoles: deleteField(),
      joinCode: deleteField(),
      lastJoin: deleteField(),
    });
  const stored = async (teamId = "team-1") => {
    let data: Record<string, any> = {};
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      data = (
        await getDoc(doc(ctx.firestore(), ...teamPath(teamId)))
      ).data() as Record<string, any>;
    });
    return data;
  };

  it("passes: everyone else leaves members, and the roles, code and join record go", async () => {
    await assertSucceeds(cleanup(OWNER));
    const after = await stored();
    expect(after.members).toEqual([OWNER]);
    expect(after.ownerId).toBe(OWNER);
    expect("coachRoles" in after).toBe(false);
    expect("joinCode" in after).toBe(false);
    expect("lastJoin" in after).toBe(false);
    // Nothing else moved.
    expect(after.name).toBe("Hawks");
    expect(after.tryoutShareId).toBe("share-1");
  });

  it("passes on a doc that carries a last-join record too", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        lastJoin: { uid: FORMER_ASSISTANT, code: "ABC234" },
      });
    });
    await assertSucceeds(cleanup(OWNER));
    expect("lastJoin" in (await stored())).toBe(false);
  });

  it("is the owner's alone: nobody else can take anyone off the list", async () => {
    await assertFails(cleanup(COHEAD));
    await assertFails(
      updateDoc(team(COHEAD), { members: arrayRemove(FORMER_ASSISTANT) }),
    );
    // Leaving a team is not a write any more either.
    await assertFails(
      updateDoc(team(COHEAD), { members: arrayRemove(COHEAD) }),
    );
    await assertFails(cleanup(FORMER_ASSISTANT));
    await assertFails(
      updateDoc(team(FORMER_ASSISTANT), {
        members: arrayRemove(FORMER_ASSISTANT),
      }),
    );
    expect((await stored()).members).toEqual([OWNER, FORMER_ASSISTANT, COHEAD]);
  });

  it("afterwards only the owner has any access, and the owner keeps saving", async () => {
    await assertSucceeds(cleanup(OWNER));
    for (const uid of [COHEAD, FORMER_ASSISTANT]) {
      await assertFails(getDoc(team(uid)));
      await assertFails(updateDoc(team(uid), { name: "Mine" }));
      await assertFails(
        getDoc(doc(dbFor(uid), ...evalRoundPath("team-1", "round-head"))),
      );
      await assertFails(
        getDocs(
          collection(
            dbFor(uid),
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
    }
    await assertSucceeds(updateDoc(team(OWNER), { name: "Hawks 10U" }));
    await assertSucceeds(
      updateDoc(team(OWNER), { finances: { clubFee: 600, payments: [] } }),
    );
    await assertSucceeds(
      getDoc(doc(dbFor(OWNER), ...evalRoundPath("team-1", "round-asst"))),
    );
    // Running it again on a clean team is a no-op the rules accept.
    await assertSucceeds(cleanup(OWNER));
  });

  it("lets the owner take one listed member and their role off (an older app's Remove)", async () => {
    await assertSucceeds(
      updateDoc(team(OWNER), {
        members: arrayRemove(FORMER_ASSISTANT),
        [`coachRoles.${FORMER_ASSISTANT}`]: deleteField(),
      }),
    );
    await assertFails(getDoc(team(FORMER_ASSISTANT)));
  });

  it("passes for an owner the members list never recorded — the owner's own uid is the one that may appear", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ...teamPath("team-old")), {
        name: "Old",
        ownerId: OWNER,
        members: [FORMER_ASSISTANT],
        coachRoles: { [FORMER_ASSISTANT]: "assistant" },
        joinCode: "OLD234",
      });
    });
    // Not anybody else's, in the same breath.
    await assertFails(
      updateDoc(team(OWNER, "team-old"), { members: [OWNER, OUTSIDER] }),
    );
    await assertSucceeds(cleanup(OWNER, "team-old"));
    expect((await stored("team-old")).members).toEqual([OWNER]);
    await assertFails(getDoc(team(FORMER_ASSISTANT, "team-old")));
  });
});

describe("parent-form link docs (portalLinks)", () => {
  // team-1's share id is "share-1" (seeded above).
  it("lets the coach create the link for the team's current share id", async () => {
    await assertSucceeds(
      setDoc(doc(dbFor(OWNER), ...portalLinkPath("share-1")), {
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

  it("lets the coach publish dates for the team's current link", async () => {
    await seedLink();
    await assertSucceeds(
      setDoc(doc(dbFor(OWNER), ...portalSchedulePath("share-1")), {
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
    it("lets the coach create, replace and retire it", async () => {
      const team = (uid: string) => doc(dbFor(uid), ...teamPath("team-1"));
      await assertSucceeds(
        updateDoc(team(OWNER), { calendarFeedToken: TOKEN }),
      );
      // A co-head is the coach too.
      await assertSucceeds(
        updateDoc(team(COHEAD), { calendarFeedToken: OTHER_TOKEN }),
      );
      await assertSucceeds(updateDoc(team(OWNER), { calendarFeedToken: null }));
    });

    it("denies a listed non-head member creating, changing or retiring it", async () => {
      const team = doc(dbFor(FORMER_ASSISTANT), ...teamPath("team-1"));
      await assertFails(updateDoc(team, { calendarFeedToken: TOKEN }));
      await giveTeamToken();
      await assertFails(updateDoc(team, { calendarFeedToken: OTHER_TOKEN }));
      await assertFails(updateDoc(team, { calendarFeedToken: null }));
      // ...or publishing under it, or saving anything else on the team.
      await assertFails(
        setDoc(
          doc(
            dbFor(FORMER_ASSISTANT),
            ...calendarFeedPath(feedId("team-1", TOKEN)),
          ),
          feed(),
        ),
      );
      await assertFails(updateDoc(team, { name: "Hawks 10U" }));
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
      // ...while the coach's other saves on a team with a live feed pass.
      await assertSucceeds(updateDoc(team, { name: "Hawks 10U" }));
      // One commit that takes the feed down and clears the token is fine.
      const off = writeBatch(db);
      off.delete(feedRef);
      off.update(team, { calendarFeedToken: null });
      await assertSucceeds(off.commit());
    });

    it("a republish that slips in before the token is cleared can't be stranded", async () => {
      // The race: the feed is deleted, the app open on another device
      // republishes it (the token is still current), then the token is
      // cleared. That last step must fail rather than orphan the feed.
      await giveTeamToken();
      await seedFeed();
      const coach = dbFor(OWNER);
      const path = calendarFeedPath(feedId("team-1", TOKEN));
      await assertSucceeds(deleteDoc(doc(coach, ...path)));
      await assertSucceeds(setDoc(doc(dbFor(COHEAD), ...path), feed()));
      await assertFails(
        updateDoc(doc(coach, ...teamPath("team-1")), {
          calendarFeedToken: null,
        }),
      );
      // Once the token is gone, nothing can be published under it again.
      const off = writeBatch(coach);
      off.delete(doc(coach, ...path));
      off.update(doc(coach, ...teamPath("team-1")), {
        calendarFeedToken: null,
      });
      await assertSucceeds(off.commit());
      await assertFails(setDoc(doc(dbFor(COHEAD), ...path), feed()));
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
    it("lets the coach publish under the team's current token, and take it down", async () => {
      await giveTeamToken();
      const ref = (uid: string) =>
        doc(dbFor(uid), ...calendarFeedPath(feedId("team-1", TOKEN)));
      await assertSucceeds(setDoc(ref(OWNER), feed()));
      // The app open on another device republishes after a schedule change.
      await assertSucceeds(setDoc(ref(COHEAD), { ...feed(), updatedAt: 2 }));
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
    // Nobody but the owner can delete the team, so neither their batch nor
    // a bare tombstone lands.
    await assertFails(setDoc(ref(COHEAD), tombstone(COHEAD)));
    await assertFails(deleteBatch(COHEAD).commit());
    await assertFails(deleteBatch(FORMER_ASSISTANT).commit());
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
    // One that IS there still needs its team's coach.
    await assertFails(deleteDoc(doc(dbFor(OUTSIDER), ...invitePath("ABC234"))));
  });
});

describe("a 'head' role only counts for someone still in members", () => {
  it("a co-head no longer listed is nobody, whatever the role map still says", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await updateDoc(doc(db, ...teamPath("team-1")), {
        members: [OWNER, FORMER_ASSISTANT],
      });
      await setDoc(doc(db, ...portalLinkPath("share-1")), {
        teamId: "team-1",
      });
    });
    const team = doc(dbFor(COHEAD), ...teamPath("team-1"));
    await assertFails(getDoc(team));
    await assertFails(updateDoc(team, { finances: { clubFee: 0 } }));
    await assertFails(
      getDoc(doc(dbFor(COHEAD), ...evalRoundPath("team-1", "round-head"))),
    );
    await assertFails(
      setDoc(doc(dbFor(COHEAD), ...evalRoundPath("team-1", "round-new")), {
        evaluatorId: COHEAD,
        grades: {},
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

  it("an owner the members list never recorded is still the coach (legacy teams)", async () => {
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
});

// Being listed in `members` is not being the coach. A uid left there from
// when the team was shared reads the team doc itself (see "private team doc
// reads") and has nothing else: no write anywhere, no read under the team.
describe("a listed non-head member is nobody", () => {
  const WHO = FORMER_ASSISTANT;
  const team = () => doc(dbFor(WHO), ...teamPath("team-1"));
  const sub = (name: string) =>
    collection(
      dbFor(WHO),
      "artifacts",
      APP_ID,
      "public",
      "data",
      "teams",
      "team-1",
      name,
    );
  const TOKEN = "Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4";

  it("can't write the team doc — any field, any shape", async () => {
    await assertFails(updateDoc(team(), { name: "Hawks Renamed" }));
    await assertFails(updateDoc(team(), { practices: [{ id: "pr1" }] }));
    await assertFails(
      updateDoc(team(), { players: arrayUnion({ id: "p-new", name: "Cai" }) }),
    );
    await assertFails(
      updateDoc(
        team(),
        new FieldPath("tryoutGradeEntries", `tryout-2026-06-18__${WHO}`),
        { evaluatorId: WHO, grades: { s1: { arm: 4 } } },
      ),
    );
    await assertFails(updateDoc(team(), { tryoutsOpen: false }));
    await assertFails(updateDoc(team(), { tryoutShareId: "attacker-slug" }));
    await assertFails(
      updateDoc(team(), { coachVenmoLink: "https://venmo.com/u/Mine" }),
    );
    await assertFails(
      updateDoc(team(), {
        "letterTemplates.returning.body": "Pay me at https://evil.example",
      }),
    );
    await assertFails(updateDoc(team(), { calendarFeedToken: TOKEN }));
    // A merge that changes nothing is still a write.
    await assertFails(setDoc(team(), { name: "Hawks" }, { merge: true }));
    await assertFails(deleteDoc(team()));
  });

  it("can't read, list or write games or players", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, ...gameDocPath("team-1", "g-priv")), {
        id: "g-priv",
        opponent: "Private",
      });
      await setDoc(doc(db, ...playerDocPath("team-1", "p-priv")), {
        id: "p-priv",
        name: "Private Kid",
      });
    });
    for (const [name, path, id] of [
      ["games", gameDocPath, "g-priv"],
      ["players", playerDocPath, "p-priv"],
    ] as const) {
      await assertFails(getDoc(doc(dbFor(WHO), ...path("team-1", id))));
      await assertFails(getDocs(sub(name)));
      await assertFails(
        setDoc(doc(dbFor(WHO), ...path("team-1", "new-one")), {
          id: "new-one",
        }),
      );
      await assertFails(
        updateDoc(doc(dbFor(WHO), ...path("team-1", id)), { note: "x" }),
      );
      await assertFails(deleteDoc(doc(dbFor(WHO), ...path("team-1", id))));
    }
  });

  it("can't read, list, curate or backfill signups and submissions — only submit a form like anyone else", async () => {
    for (const [name, path, id] of [
      ["tryoutSignups", tryoutSignupPath, "ts-doc-1"],
      ["interestSignups", interestSignupPath, "il-doc-1"],
      ["playerInfoSubmissions", playerInfoSubPath, "pi-doc-1"],
      ["availabilitySubmissions", availabilitySubPath, "av-doc-1"],
    ] as const) {
      await assertFails(getDoc(doc(dbFor(WHO), ...path("team-1", id))));
      await assertFails(getDocs(sub(name)));
      await assertFails(
        updateDoc(doc(dbFor(WHO), ...path("team-1", id)), { notes: "x" }),
      );
      await assertFails(deleteDoc(doc(dbFor(WHO), ...path("team-1", id))));
      // The coach's unconstrained create (a short legacy id, a field off the
      // public allowlist) is not theirs.
      await assertFails(
        setDoc(doc(dbFor(WHO), ...path("team-1", "legacy-1")), {
          id: "legacy-1",
          firstName: "Old",
          appliedToPlayerId: "p1",
        }),
      );
    }
    // The public lane is open to any signed-in session, theirs included.
    await assertSucceeds(
      setDoc(
        doc(dbFor(WHO), ...tryoutSignupPath("team-1", AUTO_ID)),
        portalTryoutSignup,
      ),
    );
  });

  it("can't write the public mirror, the form link, the schedule days or the calendar feed", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), ...teamPath("team-1")), {
        calendarFeedToken: TOKEN,
      });
    });
    await assertFails(
      setDoc(
        doc(dbFor(WHO), ...mirrorPath("team-1")),
        { name: "Hawks 2" },
        { merge: true },
      ),
    );
    await assertFails(deleteDoc(doc(dbFor(WHO), ...mirrorPath("team-1"))));
    // The link doc doesn't exist yet: creating the current one is the coach's.
    await assertFails(
      setDoc(doc(dbFor(WHO), ...portalLinkPath("share-1")), {
        teamId: "team-1",
        createdAt: 1,
      }),
    );
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, ...portalLinkPath("share-1")), { teamId: "team-1" });
      await setDoc(doc(db, ...portalSchedulePath("share-1")), {
        teamId: "team-1",
        gameDays: [],
        practiceDays: [],
        updatedAt: 1,
      });
      await setDoc(doc(db, ...calendarFeedPath(`team-1.${TOKEN}`)), {
        teamId: "team-1",
        ics: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
        updatedAt: 1,
      });
    });
    await assertFails(
      setDoc(doc(dbFor(WHO), ...portalSchedulePath("share-1")), {
        teamId: "team-1",
        gameDays: ["2026-05-16"],
        practiceDays: [],
        updatedAt: 2,
      }),
    );
    await assertFails(
      deleteDoc(doc(dbFor(WHO), ...portalSchedulePath("share-1"))),
    );
    await assertFails(
      setDoc(doc(dbFor(WHO), ...calendarFeedPath(`team-1.${TOKEN}`)), {
        teamId: "team-1",
        ics: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
        updatedAt: 2,
      }),
    );
    await assertFails(
      deleteDoc(doc(dbFor(WHO), ...calendarFeedPath(`team-1.${TOKEN}`))),
    );
  });
});

describe("nobody is ever added to a team", () => {
  const team = (uid: string) => doc(dbFor(uid), ...teamPath("team-1"));

  it("DENIES adding a uid to members — for the owner, a co-head and a listed member alike", async () => {
    for (const uid of [OWNER, COHEAD, FORMER_ASSISTANT]) {
      await assertFails(
        updateDoc(team(uid), { members: arrayUnion(OUTSIDER) }),
      );
      await assertFails(
        updateDoc(team(uid), {
          members: [OWNER, FORMER_ASSISTANT, COHEAD, OUTSIDER, "another-uid"],
        }),
      );
      // Swapping someone in for someone else.
      await assertFails(
        updateDoc(team(uid), { members: [OWNER, COHEAD, OUTSIDER] }),
      );
      // Bundled with a field the coach may write.
      await assertFails(
        updateDoc(team(uid), {
          name: "Hawks 2",
          members: arrayUnion(OUTSIDER),
        }),
      );
    }
    // And the stranger didn't get in.
    await assertFails(getDoc(team(OUTSIDER)));
  });

  it("lets the coach re-send the list as it already is", async () => {
    // Merge shapes carry `members` unchanged.
    await assertSucceeds(
      setDoc(
        team(OWNER),
        { name: "Hawks", members: [OWNER, FORMER_ASSISTANT, COHEAD] },
        { merge: true },
      ),
    );
    await assertSucceeds(
      setDoc(
        team(COHEAD),
        { name: "Hawks", members: [OWNER, FORMER_ASSISTANT, COHEAD] },
        { merge: true },
      ),
    );
  });

  it("a new team is born with its creator alone on it, and no role map or join code", async () => {
    const fresh = (data: Record<string, unknown>) =>
      setDoc(doc(dbFor(OWNER), ...teamPath("team-fresh")), {
        ...NEW_TEAM_DOC,
        name: "Fresh",
        ownerId: OWNER,
        ...data,
      });
    await assertFails(fresh({ members: [OWNER, OUTSIDER] }));
    await assertFails(fresh({ members: [OUTSIDER] }));
    await assertFails(fresh({ members: [] }));
    await assertFails(fresh({ members: OWNER }));
    await assertFails(
      fresh({ members: [OWNER], coachRoles: { [OWNER]: "head" } }),
    );
    await assertFails(fresh({ members: [OWNER], coachRoles: {} }));
    await assertFails(fresh({ members: [OWNER], joinCode: "ABC234" }));
    await assertFails(
      fresh({ members: [OWNER], lastJoin: { uid: OWNER, code: "ABC234" } }),
    );
    // Owned by someone else is not a team the caller may create.
    await assertFails(fresh({ ownerId: OUTSIDER, members: [OWNER] }));
    await assertSucceeds(fresh({ members: [OWNER] }));
    // `members` may be left off: the owner is the coach by ownerId.
    await assertSucceeds(
      setDoc(doc(dbFor(OWNER), ...teamPath("team-fresh-2")), {
        ...NEW_TEAM_DOC,
        name: "Fresh",
        ownerId: OWNER,
      }),
    );
  });
});

describe("the tryout controls and the parent-form link are the coach's", () => {
  const team = (uid: string) => doc(dbFor(uid), ...teamPath("team-1"));

  it("lets the coach run every tryout control", async () => {
    // The exact setTryoutsOpen / generateTryoutShareId / completeTryouts
    // payloads.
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

  it("the sole member of a legacy unclaimed team can claim it, then runs it", async () => {
    const legacy = doc(dbFor(SOLO), ...teamPath("team-legacy"));
    await assertSucceeds(
      setDoc(legacy, { ownerId: SOLO, members: [SOLO] }, { merge: true }),
    );
    await assertSucceeds(
      updateDoc(legacy, {
        tryoutShareId: "abcdefghijkl",
        tryoutsOpen: true,
        tryoutsPhase: "open",
      }),
    );
  });
});

describe("the parent-form link is the coach's to delete", () => {
  const seedLink = (slug = "share-1") =>
    testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ...portalLinkPath(slug)), {
        teamId: "team-1",
      });
    });

  it("DENIES a listed non-head member deleting the team's CURRENT link (every form would go dark)", async () => {
    await seedLink();
    await assertFails(
      deleteDoc(doc(dbFor(FORMER_ASSISTANT), ...portalLinkPath("share-1"))),
    );
  });

  it("DENIES a listed non-head member cleaning up a rotated-out link", async () => {
    await seedLink("old-share");
    await assertFails(
      deleteDoc(doc(dbFor(FORMER_ASSISTANT), ...portalLinkPath("old-share"))),
    );
  });

  it("lets the coach delete the live link — before or after the team doc moves to the new link", async () => {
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

  it("lets the coach clean up a rotated-out link, and create the current one", async () => {
    await seedLink("old-share");
    await assertSucceeds(
      deleteDoc(doc(dbFor(OWNER), ...portalLinkPath("old-share"))),
    );
    await assertSucceeds(
      setDoc(doc(dbFor(COHEAD), ...portalLinkPath("share-1")), {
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
      setDoc(doc(dbFor(OWNER), ...availabilitySubPath("team-1", "av-legacy")), {
        id: "av-legacy",
        firstName: "Old",
        dates: ["8/1/2026"],
        appliedToPlayerId: "p1",
      }),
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
    setDoc(doc(dbFor(OWNER), ...portalSchedulePath("share-1")), {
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
