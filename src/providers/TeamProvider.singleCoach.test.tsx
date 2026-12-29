import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, act, cleanup, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// A team has ONE coach. This file covers what the provider does about team
// data from when a team could be shared:
//
//  - a team the signed-in account is only LISTED on is never loaded, and
//    comes off the team list;
//  - a team nobody owns yet is claimed by its coach;
//  - the owner's app cleans the doc up once (member list, old sharing
//    fields, the join code's lookup doc);
//  - evaluations filed by assistant coaches are never published, and the
//    owner's app deletes them.
//
// The last one destroys data and the two before it rewrite who is on a team,
// so most of what is pinned here is when they must NOT run: before the
// server has spoken, for anyone but the owner, on anything that is the
// coach's own, and more than once a session.
//
// Provider-level on purpose: each is an ordering between effects, refs and
// subscriptions that only the real provider has.

vi.mock("../firebase", () => ({ auth: {}, db: {}, appId: "test-app" }));

vi.mock("firebase/auth", () => ({
  onAuthStateChanged: (_auth: unknown, cb: (u: unknown) => void) => {
    cb({ uid: "u1" });
    return () => {};
  },
  getRedirectResult: () => Promise.resolve(null),
  isSignInWithEmailLink: () => false,
  signInWithEmailLink: vi.fn(),
  signInWithCustomToken: vi.fn(),
  signInWithPopup: vi.fn(),
  signInWithRedirect: vi.fn(),
  sendSignInLinkToEmail: vi.fn(),
  GoogleAuthProvider: class {},
  setPersistence: () => Promise.resolve(),
  browserLocalPersistence: {},
  getAuth: () => ({}),
}));

vi.mock("firebase/firestore", () => {
  const listeners: Array<{
    path: string;
    next: (snap: unknown) => void;
    error?: (err: unknown) => void;
  }> = [];
  // What a one-shot getDoc finds, by path.
  const stored = new Map<string, Record<string, unknown>>();
  // What a getDocs on a collection path answers. Absent: an empty answer
  // with no metadata, i.e. NOT confirmed by the server.
  const queryAnswers = new Map<
    string,
    {
      docs: Array<{ id: string; data: Record<string, unknown> }>;
      fromCache: boolean;
    }
  >();
  const ref = (...args: unknown[]) =>
    args.length === 1
      ? {
          __path: `${(args[0] as { __path: string }).__path}/auto-id`,
          id: "auto-id",
        }
      : { __path: args.slice(1).map(String).join("/") };
  return {
    __listeners: listeners,
    __stored: stored,
    __queryAnswers: queryAnswers,
    doc: (...args: unknown[]) => ref(...args),
    collection: (...args: unknown[]) => ref(...args),
    query: (target: unknown) => target,
    where: () => ({}),
    onSnapshot: (target: unknown, ...rest: unknown[]) => {
      const hasOptions = typeof rest[0] !== "function";
      const next = (hasOptions ? rest[1] : rest[0]) as (s: unknown) => void;
      const error = (hasOptions ? rest[2] : rest[1]) as
        | ((err: unknown) => void)
        | undefined;
      listeners.push({
        path: (target as { __path: string }).__path,
        next,
        error,
      });
      return () => {
        const i = listeners.findIndex((l) => l.next === next);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
    getDoc: vi.fn((target: { __path: string }) => {
      const data = stored.get(target.__path);
      return Promise.resolve({
        exists: () => data !== undefined,
        data: () => data,
      });
    }),
    getDocs: vi.fn((target: { __path: string }) => {
      const answer = queryAnswers.get(target.__path);
      if (!answer) return Promise.resolve({ empty: true, docs: [] });
      return Promise.resolve({
        empty: answer.docs.length === 0,
        docs: answer.docs.map((d) => ({ id: d.id, data: () => d.data })),
        metadata: { fromCache: answer.fromCache },
      });
    }),
    setDoc: vi.fn(() => Promise.resolve()),
    updateDoc: vi.fn(() => Promise.resolve()),
    deleteDoc: vi.fn(() => Promise.resolve()),
    writeBatch: vi.fn(() => ({
      set: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      commit: vi.fn(() => Promise.resolve()),
    })),
    arrayRemove: vi.fn((v: unknown) => ({ __arrayRemove: v })),
    arrayUnion: vi.fn((v: unknown) => ({ __arrayUnion: v })),
    deleteField: vi.fn(() => ({ __deleteField: true })),
    FieldPath: class {
      segments: string[];
      constructor(...segments: string[]) {
        this.segments = segments;
      }
    },
    DocumentSnapshot: class {},
    FirestoreError: class {},
  };
});

import * as firestore from "firebase/firestore";
import { ToastProvider } from "./ToastProvider";
import { TeamProvider } from "./TeamProvider";
import { ConfirmProvider } from "../components/ConfirmDialog";
import { useTeam } from "../contexts";

const fs = firestore as unknown as {
  __listeners: Array<{
    path: string;
    next: (snap: unknown) => void;
    error?: (err: unknown) => void;
  }>;
  __stored: Map<string, Record<string, unknown>>;
  __queryAnswers: Map<
    string,
    {
      docs: Array<{ id: string; data: Record<string, unknown> }>;
      fromCache: boolean;
    }
  >;
};
const listeners = fs.__listeners;
const stored = fs.__stored;
const queryAnswers = fs.__queryAnswers;
const mock = (fn: unknown) => fn as ReturnType<typeof vi.fn>;
const setDocMock = mock(firestore.setDoc);
const updateDocMock = mock(firestore.updateDoc);
const deleteDocMock = mock(firestore.deleteDoc);
const writeBatchMock = mock(firestore.writeBatch);

const SETTINGS = "artifacts/test-app/users/u1/settings/teams";
const PUBLIC = "artifacts/test-app/public/data";
const TEAMS = `${PUBLIC}/teams`;
const teamPath = (id: string) => `${TEAMS}/${id}`;
const roundsPath = (id: string) => `${teamPath(id)}/evalRounds`;
const invitePath = (code: string) => `${PUBLIC}/teamInvites/${code}`;
const DELETE = { __deleteField: true };

const emitDoc = (
  path: string,
  data: Record<string, unknown> | null,
  fromCache = false,
) =>
  act(async () => {
    const snap = {
      exists: () => data !== null,
      data: () => data,
      metadata: { fromCache, hasPendingWrites: false },
    };
    listeners.filter((l) => l.path === path).forEach((l) => l.next(snap));
  });

const emitCollection = (
  path: string,
  docs: Array<{ id: string; data: Record<string, unknown> }>,
  fromCache = false,
) =>
  act(async () => {
    const snap = {
      docs: docs.map((d) => ({ id: d.id, data: () => d.data })),
      empty: docs.length === 0,
      metadata: { fromCache, hasPendingWrites: false },
    };
    listeners.filter((l) => l.path === path).forEach((l) => l.next(snap));
  });

const denied = () =>
  Object.assign(new Error("Missing or insufficient permissions."), {
    code: "permission-denied",
  });

const emitError = (path: string, err: unknown) =>
  act(async () => {
    // A copy: an error handler may unsubscribe and re-subscribe.
    [...listeners]
      .filter((l) => l.path === path)
      .forEach((l) => l.error?.(err));
  });

// Let promise chains started by an effect (a write's then/catch, a query's
// answer) run to completion.
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });

// A team doc at the current eval schema with a legal league/age/size/format
// tuple, owned by the signed-in user and already clean, so neither the
// migration ladder, the defenseSize auto-correct nor the cleanup has anything
// to write: any write a test sees is one of the writes under test.
const teamDoc = (id: string, over: Record<string, unknown> = {}) => ({
  name: `Team ${id}`,
  ownerId: "u1",
  members: ["u1"],
  evalSchemaVersion: 11,
  leagueRuleSet: "USSSA",
  teamAge: "8U",
  defenseSize: "9",
  pitchingFormat: "Kid Pitch",
  ...over,
});
const without = (doc: Record<string, unknown>, key: string) => {
  const { [key]: _dropped, ...rest } = doc;
  return rest;
};

let teamApi: any = null;
const Probe = () => {
  teamApi = useTeam();
  return null;
};

const mount = () =>
  act(async () => {
    render(
      <MemoryRouter>
        <ToastProvider>
          <ConfirmProvider>
            <TeamProvider>
              <Probe />
            </TeamProvider>
          </ConfirmProvider>
        </ToastProvider>
      </MemoryRouter>,
    );
  });

// The list's names match the team docs' (teamDoc above), so the name-sync
// effect has nothing to write.
const listOf = (...ids: string[]) => ({
  teams: ids.map((id) => ({ id, name: `Team ${id}` })),
  activeTeamId: ids[0],
});
const mountWithTeams = async (...ids: string[]) => {
  await mount();
  await emitDoc(SETTINGS, listOf(...(ids.length ? ids : ["ta"])));
};

// Every updateDoc aimed at a team doc, as [...args after the ref].
const teamUpdates = (id: string) =>
  updateDocMock.mock.calls
    .filter((c: any[]) => c[0]?.__path === teamPath(id))
    .map((c: any[]) => c.slice(1));
const teamSets = (id: string) =>
  setDocMock.mock.calls.filter((c: any[]) => c[0]?.__path === teamPath(id));
// The path of every doc deleted through a batch, per batch.
const batchDeletes = () =>
  writeBatchMock.mock.results.map((r: any) =>
    r.value.delete.mock.calls.map((c: any[]) => c[0]?.__path as string),
  );
const settingsWrites = () =>
  setDocMock.mock.calls
    .filter((c: any[]) => c[0]?.__path === SETTINGS)
    .map((c: any[]) => c[1]);
const toastShown = (text: string | RegExp) => screen.queryByText(text) !== null;

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  setDocMock.mockReset().mockImplementation(() => Promise.resolve());
  updateDocMock.mockReset().mockImplementation(() => Promise.resolve());
  deleteDocMock.mockReset().mockImplementation(() => Promise.resolve());
  writeBatchMock.mockClear();
  listeners.length = 0;
  stored.clear();
  queryAnswers.clear();
  teamApi = null;
  window.sessionStorage.clear();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
});

// A new session: a brand-new provider against the same server.
const reload = () => {
  cleanup();
  listeners.length = 0;
  setDocMock.mockClear();
  updateDocMock.mockClear();
  deleteDocMock.mockClear();
  writeBatchMock.mockClear();
  warn.mockClear();
};

describe("a team this account is only listed on", () => {
  const someoneElses = (id: string) =>
    teamDoc(id, {
      ownerId: "the-coach",
      members: ["the-coach", "u1"],
      coachRoles: { u1: "assistant" },
      players: [{ id: "p1", name: "Their Kid" }],
    });

  it("is never loaded, comes off the list, and the next team becomes active", async () => {
    await mountWithTeams("ta", "tb");
    stored.set(SETTINGS, listOf("ta", "tb"));
    await emitDoc(teamPath("ta"), someoneElses("ta"));
    await settle();

    expect(teamApi.teams).toEqual([{ id: "tb", name: "Team tb" }]);
    expect(teamApi.activeTeamId).toBe("tb");
    // Nothing of that team was ever published.
    expect(teamApi.team.name).not.toBe("Team ta");
    expect(teamApi.team.players).toEqual([]);
    // Nor written to.
    expect(teamUpdates("ta")).toEqual([]);
    expect(teamSets("ta")).toEqual([]);
    // The account's stored list is rewritten from the SERVER's, minus it.
    expect(settingsWrites()).toEqual([
      { teams: [{ id: "tb", name: "Team tb" }], activeTeamId: "tb" },
    ]);

    // The coach's own team then loads normally.
    await emitDoc(teamPath("tb"), teamDoc("tb"));
    expect(teamApi.loading).toBe(false);
    expect(teamApi.team.name).toBe("Team tb");
    // And a later settings snapshot that still names the team (the stored
    // list not yet pruned) does not bring it back.
    await emitDoc(SETTINGS, listOf("ta", "tb"));
    expect(teamApi.teams).toEqual([{ id: "tb", name: "Team tb" }]);
    expect(teamApi.activeTeamId).toBe("tb");
  });

  it("is not acted on from this device's cache alone — the load keeps waiting for the server", async () => {
    await mountWithTeams("ta", "tb");
    await emitDoc(teamPath("ta"), someoneElses("ta"), true);
    await settle();
    expect(teamApi.teams.map((t: any) => t.id)).toEqual(["ta", "tb"]);
    expect(teamApi.activeTeamId).toBe("ta");
    expect(teamApi.loading).toBe(true);
    expect(teamApi.team.name).not.toBe("Team ta");
    expect(settingsWrites()).toEqual([]);

    // The server then says it IS this coach's (the cached copy was stale).
    await emitDoc(teamPath("ta"), teamDoc("ta"));
    expect(teamApi.loading).toBe(false);
    expect(teamApi.team.name).toBe("Team ta");
    expect(teamApi.teams.map((t: any) => t.id)).toEqual(["ta", "tb"]);
  });

  it("leaves an account with no team of its own at the create-a-team page", async () => {
    await mountWithTeams("ta");
    expect(teamApi.needsWelcomeChooser).toBe(false);
    await emitDoc(teamPath("ta"), someoneElses("ta"));
    await settle();
    expect(teamApi.teams).toEqual([]);
    expect(teamApi.activeTeamId).toBeNull();
    expect(teamApi.loading).toBe(false);
    expect(teamApi.needsWelcomeChooser).toBe(true);
  });

  it("a listed team that is not the ACTIVE one is found out by asking the server", async () => {
    queryAnswers.set(TEAMS, {
      fromCache: false,
      docs: [
        { id: "ta", data: teamDoc("ta") },
        { id: "tb", data: someoneElses("tb") },
        // The coach's by an older record of them as a head coach.
        {
          id: "tc",
          data: teamDoc("tc", {
            ownerId: "the-coach",
            members: ["the-coach", "u1"],
            coachRoles: { u1: "head" },
          }),
        },
      ],
    });
    await mountWithTeams("ta", "tb", "tc");
    await settle();
    expect(teamApi.teams.map((t: any) => t.id)).toEqual(["ta", "tc"]);
    expect(teamApi.activeTeamId).toBe("ta");
  });

  it("a cached answer to that question is not believed", async () => {
    queryAnswers.set(TEAMS, {
      fromCache: true,
      docs: [
        { id: "ta", data: teamDoc("ta") },
        { id: "tb", data: someoneElses("tb") },
      ],
    });
    await mountWithTeams("ta", "tb");
    await settle();
    expect(teamApi.teams.map((t: any) => t.id)).toEqual(["ta", "tb"]);
  });

  it("is not restored by the lost-list recovery", async () => {
    queryAnswers.set(TEAMS, {
      fromCache: false,
      docs: [
        { id: "tx", data: someoneElses("tx") },
        { id: "ty", data: teamDoc("ty") },
      ],
    });
    await mount();
    // The account's list is gone; the recovery looks for teams listing it.
    await emitDoc(SETTINGS, null);
    await settle();
    expect(teamApi.teams).toEqual([{ id: "ty", name: "Team ty" }]);
    expect(teamApi.activeTeamId).toBe("ty");
    expect(settingsWrites()).toEqual([
      { teams: [{ id: "ty", name: "Team ty" }], activeTeamId: "ty" },
    ]);
  });

  describe("once the owner has taken the account off the team (the read is refused)", () => {
    const refuseTwice = async (id: string) => {
      vi.useFakeTimers();
      try {
        await emitError(teamPath(id), denied());
        // The first refusal is retried after a pause.
        await act(async () => {
          vi.advanceTimersByTime(1600);
        });
        await emitError(teamPath(id), denied());
      } finally {
        vi.useRealTimers();
      }
      await settle();
    };

    it("comes off the list quietly when the server confirms the account is not on it", async () => {
      queryAnswers.set(TEAMS, {
        fromCache: false,
        docs: [{ id: "tb", data: teamDoc("tb") }],
      });
      await mountWithTeams("ta", "tb");
      await refuseTwice("ta");
      expect(teamApi.teams.map((t: any) => t.id)).toEqual(["tb"]);
      expect(teamApi.activeTeamId).toBe("tb");
      expect(toastShown("Failed to load team")).toBe(false);
    });

    it("is an ordinary load failure when the server cannot confirm it", async () => {
      // Only the cache answers the question.
      queryAnswers.set(TEAMS, { fromCache: true, docs: [] });
      await mountWithTeams("ta", "tb");
      await refuseTwice("ta");
      expect(teamApi.teams.map((t: any) => t.id)).toEqual(["ta", "tb"]);
      expect(teamApi.activeTeamId).toBe("ta");
      expect(toastShown("Failed to load team")).toBe(true);
    });

    it("is an ordinary load failure when the server still lists the account on it", async () => {
      queryAnswers.set(TEAMS, {
        fromCache: false,
        docs: [{ id: "ta", data: teamDoc("ta") }],
      });
      await mountWithTeams("ta", "tb");
      await refuseTwice("ta");
      expect(teamApi.teams.map((t: any) => t.id)).toEqual(["ta", "tb"]);
      expect(toastShown("Failed to load team")).toBe(true);
    });
  });
});

describe("claiming a team nobody owns yet", () => {
  const unowned = (over: Record<string, unknown> = {}) =>
    without(teamDoc("ta", over), "ownerId");

  it("a recorded head coach claims it even with others listed — ownerId and nothing else", async () => {
    await mountWithTeams();
    const doc = unowned({
      members: ["u1", "a1"],
      coachRoles: { u1: "head", a1: "assistant" },
    });
    // From this device's cache: it may predate someone else's claim.
    await emitDoc(teamPath("ta"), doc, true);
    expect(teamUpdates("ta")).toEqual([]);

    await emitDoc(teamPath("ta"), doc);
    expect(teamUpdates("ta")).toEqual([[{ ownerId: "u1" }]]);
    expect(teamSets("ta")).toEqual([]);
  });

  it("someone merely listed on it claims nothing", async () => {
    await mountWithTeams();
    await emitDoc(
      teamPath("ta"),
      unowned({ members: ["u1", "a1"], coachRoles: { a1: "head" } }),
    );
    await settle();
    expect(teamUpdates("ta")).toEqual([]);
    expect(teamApi.teams).toEqual([]);
  });

  it("claims once — a snapshot that still shows no owner does not send it again", async () => {
    await mountWithTeams();
    const doc = unowned();
    await emitDoc(teamPath("ta"), doc);
    await emitDoc(teamPath("ta"), { ...doc, name: "Team ta" });
    await emitDoc(teamPath("ta"), { ...doc, primaryColor: "#000000" });
    expect(teamUpdates("ta")).toEqual([[{ ownerId: "u1" }]]);
  });

  it("a refused claim is logged, shown to nobody, and not sent again this session — and no cleanup follows it", async () => {
    updateDocMock.mockImplementation(() => Promise.reject(denied()));
    await mountWithTeams();
    const doc = unowned({
      members: ["u1", "a1"],
      coachRoles: { u1: "head" },
      joinCode: "ABC234",
    });
    await emitDoc(teamPath("ta"), doc);
    await settle();
    expect(teamUpdates("ta")).toEqual([[{ ownerId: "u1" }]]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "Team owner claim rejected",
      "permission-denied",
    );
    expect(toastShown(/save failed|couldn't|could not/i)).toBe(false);
    expect(teamApi.loading).toBe(false);

    // More snapshots, including one that shows this user as the owner (the
    // optimistic echo of the refused write): still nothing more is sent.
    await emitDoc(teamPath("ta"), { ...doc, ownerId: "u1" });
    await emitDoc(teamPath("ta"), doc);
    await settle();
    expect(teamUpdates("ta")).toHaveLength(1);
    expect(deleteDocMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("a refused claim is tried again in the next session", async () => {
    updateDocMock.mockImplementation(() => Promise.reject(denied()));
    await mountWithTeams();
    await emitDoc(teamPath("ta"), unowned());
    await settle();
    expect(teamUpdates("ta")).toHaveLength(1);

    reload();
    updateDocMock.mockImplementation(() => Promise.resolve());
    await mountWithTeams();
    await emitDoc(teamPath("ta"), unowned());
    await settle();
    expect(teamUpdates("ta")).toEqual([[{ ownerId: "u1" }]]);
  });

  it("the cleanup waits for the claim to be acknowledged", async () => {
    let acknowledge: () => void = () => {};
    updateDocMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          acknowledge = resolve;
        }),
    );
    await mountWithTeams();
    const doc = unowned({ members: ["u1", "a1"], coachRoles: { u1: "head" } });
    await emitDoc(teamPath("ta"), doc);
    expect(teamUpdates("ta")).toEqual([[{ ownerId: "u1" }]]);

    // The write's optimistic echo: this user looks like the owner already.
    await emitDoc(teamPath("ta"), { ...doc, ownerId: "u1" });
    await settle();
    expect(teamUpdates("ta")).toHaveLength(1);

    await act(async () => {
      acknowledge();
    });
    await settle();
    expect(teamUpdates("ta")).toHaveLength(2);
    expect(teamUpdates("ta")[1]).toEqual([
      {
        members: ["u1"],
        coachRoles: DELETE,
        joinCode: DELETE,
        lastJoin: DELETE,
      },
    ]);
  });
});

describe("the owner's one-time cleanup of the team doc", () => {
  const shared = (over: Record<string, unknown> = {}) =>
    teamDoc("ta", {
      members: ["u1", "a1", "a2"],
      coachRoles: { a1: "assistant", a2: "head" },
      joinCode: " abc234 ",
      lastJoin: { uid: "a2", code: "ABC234" },
      ...over,
    });
  const CLEANUP = [
    {
      members: ["u1"],
      coachRoles: DELETE,
      joinCode: DELETE,
      lastJoin: DELETE,
    },
  ];

  it("writes nothing before the doc lands, nor from this device's cache", async () => {
    await mountWithTeams();
    expect(teamUpdates("ta")).toEqual([]);
    await emitDoc(teamPath("ta"), shared(), true);
    await settle();
    expect(teamUpdates("ta")).toEqual([]);
    expect(deleteDocMock).not.toHaveBeenCalled();
  });

  it("then ONE write: the owner alone on the list, the three sharing fields deleted — and the join code's lookup doc after it", async () => {
    await mountWithTeams();
    await emitDoc(teamPath("ta"), shared());
    expect(teamUpdates("ta")).toEqual([CLEANUP]);
    expect(teamSets("ta")).toEqual([]);
    await settle();
    // The code as it was published: trimmed and upper-cased.
    expect(deleteDocMock.mock.calls.map((c: any[]) => c[0].__path)).toEqual([
      invitePath("ABC234"),
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ["someone else on the member list", { members: ["u1", "a1"] }],
    ["a coachRoles map, even an empty one", { coachRoles: {} }],
    ["a join code", { joinCode: "ABC234" }],
    ["a lastJoin record", { lastJoin: { uid: "a1", code: "ABC234" } }],
  ])("runs for %s alone, with the same full write", async (_what, over) => {
    await mountWithTeams();
    await emitDoc(teamPath("ta"), teamDoc("ta", over));
    expect(teamUpdates("ta")).toEqual([CLEANUP]);
  });

  it("an already-clean team writes nothing at all", async () => {
    await mountWithTeams();
    await emitDoc(teamPath("ta"), teamDoc("ta"));
    await emitCollection(roundsPath("ta"), []);
    await settle();
    expect(teamUpdates("ta")).toEqual([]);
    expect(deleteDocMock).not.toHaveBeenCalled();
    expect(writeBatchMock).not.toHaveBeenCalled();
  });

  it("runs once a session, however many snapshots still show the old fields", async () => {
    await mountWithTeams();
    await emitDoc(teamPath("ta"), shared());
    await settle();
    await emitDoc(teamPath("ta"), shared({ name: "Team ta" }));
    await emitDoc(teamPath("ta"), shared({ primaryColor: "#000000" }));
    await settle();
    expect(teamUpdates("ta")).toEqual([CLEANUP]);
    expect(deleteDocMock).toHaveBeenCalledTimes(1);
  });

  it("NEVER runs for a coach who is not the owner", async () => {
    await mountWithTeams();
    await emitDoc(
      teamPath("ta"),
      shared({
        ownerId: "the-owner",
        members: ["the-owner", "u1", "a1"],
        coachRoles: { u1: "head", a1: "assistant" },
      }),
    );
    await emitCollection(roundsPath("ta"), []);
    await settle();
    // The team is theirs to open...
    expect(teamApi.loading).toBe(false);
    expect(teamApi.team.name).toBe("Team ta");
    // ...but they change nothing about who is on it.
    expect(teamUpdates("ta")).toEqual([]);
    expect(deleteDocMock).not.toHaveBeenCalled();
  });

  it("a refusal is logged once, shown to nobody, leaves the team loaded, and is not retried this session", async () => {
    updateDocMock.mockImplementation(() => Promise.reject(denied()));
    await mountWithTeams();
    await emitDoc(teamPath("ta"), shared());
    await settle();
    expect(teamUpdates("ta")).toEqual([CLEANUP]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "Single-coach team cleanup rejected",
      "permission-denied",
    );
    expect(toastShown(/save failed|couldn't|could not/i)).toBe(false);
    expect(teamApi.loading).toBe(false);
    expect(teamApi.team.name).toBe("Team ta");
    // The lookup doc is only deleted once the team doc write has landed.
    expect(deleteDocMock).not.toHaveBeenCalled();

    // The refused write's optimistic copy is reverted: more snapshots.
    await emitDoc(teamPath("ta"), shared({ name: "Team ta" }));
    await emitDoc(teamPath("ta"), shared());
    await settle();
    expect(teamUpdates("ta")).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("a refusal is not remembered: the next session tries again", async () => {
    // Rules that have not caught up with this version refuse the write. It
    // must not count as done.
    updateDocMock.mockImplementation(() => Promise.reject(denied()));
    await mountWithTeams();
    await emitDoc(teamPath("ta"), shared());
    await settle();
    expect(teamUpdates("ta")).toHaveLength(1);
    expect(window.sessionStorage.length).toBe(0);
    expect(window.localStorage.length).toBe(0);
    expect(settingsWrites()).toEqual([]);

    reload();
    updateDocMock.mockImplementation(() => Promise.resolve());
    await mountWithTeams();
    await emitDoc(teamPath("ta"), shared());
    await settle();
    expect(teamUpdates("ta")).toEqual([CLEANUP]);
    expect(deleteDocMock.mock.calls.map((c: any[]) => c[0].__path)).toEqual([
      invitePath("ABC234"),
    ]);
  });

  it("a lookup doc that cannot be deleted is logged and nothing else", async () => {
    deleteDocMock.mockImplementation(() => Promise.reject(denied()));
    await mountWithTeams();
    await emitDoc(teamPath("ta"), shared());
    await settle();
    expect(deleteDocMock).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "Old join code lookup not deleted",
      "permission-denied",
    );
    expect(toastShown(/save failed|couldn't|could not/i)).toBe(false);
    expect(teamApi.loading).toBe(false);
  });

  it.each([[""], ["   "], ["a/b"], ["../x"], [42]])(
    "asks for no lookup doc when the stored code (%j) could not have been one",
    async (joinCode) => {
      await mountWithTeams();
      await emitDoc(teamPath("ta"), shared({ joinCode }));
      await settle();
      expect(teamUpdates("ta")).toEqual([CLEANUP]);
      const deleted = deleteDocMock.mock.calls.map((c: any[]) => c[0].__path);
      expect(deleted).toEqual(joinCode === 42 ? [invitePath("42")] : []);
    },
  );

  it("is never aimed at the team being switched TO from the previous team's data", async () => {
    await mountWithTeams("ta", "tb");
    updateDocMock.mockImplementation(() => new Promise(() => {}));
    await emitDoc(teamPath("ta"), shared());
    expect(teamUpdates("ta")).toHaveLength(1);

    // Switch. Team B's doc has not arrived: teamData is still team A's, with
    // every field the cleanup looks for.
    await act(async () => {
      await teamApi.switchTeam("tb");
    });
    expect(teamApi.loading).toBe(true);
    expect(teamUpdates("tb")).toEqual([]);
    // B is clean: nothing is written when it lands either.
    await emitDoc(teamPath("tb"), teamDoc("tb"));
    await settle();
    expect(teamUpdates("tb")).toEqual([]);
  });
});

describe("evaluations filed by assistant coaches", () => {
  const ROUNDS = [
    {
      id: "r-mine",
      data: {
        coachRole: "Head",
        evaluatorId: "u1",
        date: "2026-03-01",
        grades: { p1: { approach: 4 } },
      },
    },
    {
      id: "r-asst-1",
      data: {
        coachRole: "Assistant",
        evaluatorId: "a1",
        date: "2026-03-02",
        grades: { p1: { approach: 1 } },
      },
    },
    {
      id: "r-second-head",
      data: {
        coachRole: "Head",
        evaluatorId: "a2",
        date: "2026-02-01",
        grades: {},
      },
    },
    {
      id: "r-unmarked",
      data: { evaluatorId: "a1", date: "2026-01-01", grades: {} },
    },
    {
      id: "r-asst-2",
      data: {
        coachRole: "Assistant",
        evaluatorId: "a2",
        date: "2026-03-03",
        grades: {},
      },
    },
  ];
  const ASSISTANT_ROUND_PATHS = [
    `${roundsPath("ta")}/r-asst-1`,
    `${roundsPath("ta")}/r-asst-2`,
  ];
  const ENTRIES = {
    "tryout-2026-06-18__u1": {
      sessionId: "tryout-2026-06-18",
      date: "2026-06-18",
      evaluatorId: "u1",
      coachRole: "Head",
      grades: { s1: { arm: 4 } },
    },
    // The coach's own entry, saved with an assistant mark: still the coach's.
    "tryout-2026-06-25__u1": {
      sessionId: "tryout-2026-06-25",
      date: "2026-06-25",
      evaluatorId: "u1",
      coachRole: "Assistant",
      grades: { s1: { arm: 5 } },
    },
    "tryout-2026-06-18__a1": {
      sessionId: "tryout-2026-06-18",
      date: "2026-06-18",
      evaluatorId: "a1",
      coachRole: "Assistant",
      grades: { s1: { arm: 1 } },
    },
    // Someone else's entry with no mark: an assistant's.
    "tryout-2026-06-18__a3": {
      sessionId: "tryout-2026-06-18",
      date: "2026-06-18",
      evaluatorId: "a3",
      grades: { s2: { arm: 2 } },
    },
    // Someone else's entry marked Head: kept.
    "tryout-2026-06-18__a2": {
      sessionId: "tryout-2026-06-18",
      date: "2026-06-18",
      evaluatorId: "a2",
      coachRole: "Head",
      grades: { s1: { arm: 3 } },
    },
  };
  // The one field-path write that removes assistant tryout entries, as the
  // keys it names. Every value in it must be a delete.
  const entryKeysDeleted = (id: string) =>
    teamUpdates(id)
      .filter((args: any[]) => args[0]?.segments?.[0] === "tryoutGradeEntries")
      .map((args: any[]) => {
        const keys: string[] = [];
        for (let i = 0; i < args.length; i += 2) {
          expect(args[i].segments).toHaveLength(2);
          expect(args[i].segments[0]).toBe("tryoutGradeEntries");
          expect(args[i + 1]).toEqual(DELETE);
          keys.push(args[i].segments[1]);
        }
        return keys;
      });

  describe("are never published", () => {
    it("rounds: only the coach's reach teamData, from the first snapshot on", async () => {
      await mountWithTeams();
      await emitDoc(teamPath("ta"), teamDoc("ta"), true);
      // Cache-only, so no cleanup can have run.
      await emitCollection(roundsPath("ta"), ROUNDS, true);
      expect(
        teamApi.team.evaluationEvents.map((e: any) => e.id).sort(),
      ).toEqual(["r-mine", "r-second-head", "r-unmarked"]);
      expect(writeBatchMock).not.toHaveBeenCalled();
    });

    it("rounds: for a coach who is not the owner too", async () => {
      await mountWithTeams();
      await emitDoc(
        teamPath("ta"),
        teamDoc("ta", {
          ownerId: "the-owner",
          members: ["the-owner", "u1"],
          coachRoles: { u1: "head" },
        }),
      );
      await emitCollection(roundsPath("ta"), ROUNDS);
      expect(
        teamApi.team.evaluationEvents.some(
          (e: any) => e.coachRole === "Assistant",
        ),
      ).toBe(false);
    });

    it("tryout grades: neither the entry map nor the folded sessions carry one", async () => {
      await mountWithTeams();
      await emitDoc(
        teamPath("ta"),
        teamDoc("ta", {
          tryoutGradeEntries: ENTRIES,
          // An assistant's grades stored inside a session, the older shape.
          tryoutSessions: [
            {
              id: "tryout-2026-05-01",
              date: "2026-05-01",
              gradesByEvaluator: {
                u1: {
                  coachRole: "Head",
                  evaluatorId: "u1",
                  grades: { s1: { arm: 2 } },
                },
                a1: {
                  coachRole: "Assistant",
                  evaluatorId: "a1",
                  grades: { s1: { arm: 5 } },
                },
              },
            },
          ],
        }),
        true,
      );
      expect(Object.keys(teamApi.team.tryoutGradeEntries).sort()).toEqual([
        "tryout-2026-06-18__a2",
        "tryout-2026-06-18__u1",
        "tryout-2026-06-25__u1",
      ]);
      const graders = Object.fromEntries(
        teamApi.team.tryoutSessions.map((s: any) => [
          s.id,
          Object.keys(s.gradesByEvaluator).sort(),
        ]),
      );
      expect(graders).toEqual({
        "tryout-2026-05-01": ["u1"],
        "tryout-2026-06-18": ["a2", "u1"],
        "tryout-2026-06-25": ["u1"],
      });
      // s2 was graded only by an assistant: it is not listed as graded.
      const june18 = teamApi.team.tryoutSessions.find(
        (s: any) => s.id === "tryout-2026-06-18",
      );
      expect(june18.signupIds).toEqual(["s1"]);
    });

    it("a team without any is published exactly as stored", async () => {
      const mine = {
        "tryout-2026-06-18__u1": ENTRIES["tryout-2026-06-18__u1"],
      };
      await mountWithTeams();
      await emitDoc(
        teamPath("ta"),
        teamDoc("ta", { tryoutGradeEntries: mine }),
      );
      expect(teamApi.team.tryoutGradeEntries).toBe(mine);
      expect(teamApi.team.tryoutSessions).toEqual([
        expect.objectContaining({
          id: "tryout-2026-06-18",
          signupIds: ["s1"],
          gradesByEvaluator: {
            u1: expect.objectContaining({ grades: { s1: { arm: 4 } } }),
          },
        }),
      ]);
    });
  });

  describe("are deleted by the owner's app", () => {
    const load = async (
      over: Record<string, unknown> = {},
      { docFromCache = false, roundsFromCache = false } = {},
    ) => {
      await mountWithTeams();
      await emitDoc(teamPath("ta"), teamDoc("ta", over), docFromCache);
      await emitCollection(roundsPath("ta"), ROUNDS, roundsFromCache);
      await settle();
    };

    it("deletes every Assistant round and nothing else — never a round of the coach's", async () => {
      await load();
      expect(batchDeletes()).toEqual([ASSISTANT_ROUND_PATHS]);
      const deleted = batchDeletes().flat();
      expect(deleted).not.toContain(`${roundsPath("ta")}/r-mine`);
      expect(deleted).not.toContain(`${roundsPath("ta")}/r-second-head`);
      expect(deleted).not.toContain(`${roundsPath("ta")}/r-unmarked`);
      // Committed, and no other kind of op rode along.
      const [batch] = writeBatchMock.mock.results.map((r: any) => r.value);
      expect(batch.commit).toHaveBeenCalledTimes(1);
      expect(batch.set).not.toHaveBeenCalled();
      expect(batch.update).not.toHaveBeenCalled();
      // No tryout entries to remove: the team doc is not written.
      expect(teamUpdates("ta")).toEqual([]);
    });

    it("removes exactly the assistant tryout entries, each by its own field path — never one of the coach's", async () => {
      await load({ tryoutGradeEntries: ENTRIES });
      const removed = entryKeysDeleted("ta");
      expect(removed).toHaveLength(1);
      expect(removed[0].sort()).toEqual([
        "tryout-2026-06-18__a1",
        "tryout-2026-06-18__a3",
      ]);
      expect(removed[0]).not.toContain("tryout-2026-06-18__u1");
      // The coach's own entry that carries an assistant mark.
      expect(removed[0]).not.toContain("tryout-2026-06-25__u1");
      // Someone else's entry that is marked Head.
      expect(removed[0]).not.toContain("tryout-2026-06-18__a2");
      // It was the only write to the team doc: the map is never sent whole.
      expect(teamUpdates("ta")).toHaveLength(1);
      expect(teamSets("ta")).toEqual([]);
    });

    it("waits for the TEAM DOC from the server", async () => {
      await load({ tryoutGradeEntries: ENTRIES }, { docFromCache: true });
      expect(writeBatchMock).not.toHaveBeenCalled();
      expect(teamUpdates("ta")).toEqual([]);

      await emitDoc(
        teamPath("ta"),
        teamDoc("ta", { tryoutGradeEntries: ENTRIES }),
      );
      await settle();
      expect(batchDeletes()).toEqual([ASSISTANT_ROUND_PATHS]);
      expect(entryKeysDeleted("ta")).toHaveLength(1);
    });

    it("waits for the EVAL ROUNDS from the server — for the tryout entries as well", async () => {
      await load({ tryoutGradeEntries: ENTRIES }, { roundsFromCache: true });
      expect(writeBatchMock).not.toHaveBeenCalled();
      expect(teamUpdates("ta")).toEqual([]);

      // The server's list differs from the cached one: one of the cached
      // "assistant" rounds is already gone. Only what the SERVER lists goes.
      await emitCollection(
        roundsPath("ta"),
        ROUNDS.filter((r) => r.id !== "r-asst-2"),
      );
      await settle();
      expect(batchDeletes()).toEqual([[`${roundsPath("ta")}/r-asst-1`]]);
      expect(entryKeysDeleted("ta")).toHaveLength(1);
    });

    it("does nothing before the rounds have been delivered at all", async () => {
      await mountWithTeams();
      await emitDoc(
        teamPath("ta"),
        teamDoc("ta", { tryoutGradeEntries: ENTRIES }),
      );
      await settle();
      expect(writeBatchMock).not.toHaveBeenCalled();
      expect(teamUpdates("ta")).toEqual([]);
    });

    it("NEVER runs for anyone but the owner", async () => {
      await load({
        ownerId: "the-owner",
        members: ["the-owner", "u1"],
        coachRoles: { u1: "head" },
        tryoutGradeEntries: ENTRIES,
      });
      expect(teamApi.loading).toBe(false);
      expect(writeBatchMock).not.toHaveBeenCalled();
      expect(teamUpdates("ta")).toEqual([]);
    });

    it("never runs on a team nobody owns until the claim has been acknowledged", async () => {
      let acknowledge: () => void = () => {};
      updateDocMock.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            acknowledge = resolve;
          }),
      );
      await mountWithTeams();
      const doc = without(teamDoc("ta"), "ownerId");
      await emitDoc(teamPath("ta"), doc);
      await emitCollection(roundsPath("ta"), ROUNDS);
      // The claim's optimistic echo.
      await emitDoc(teamPath("ta"), { ...doc, ownerId: "u1" });
      await settle();
      expect(teamUpdates("ta")).toEqual([[{ ownerId: "u1" }]]);
      expect(writeBatchMock).not.toHaveBeenCalled();

      await act(async () => {
        acknowledge();
      });
      await settle();
      expect(batchDeletes()).toEqual([ASSISTANT_ROUND_PATHS]);
    });

    it("never follows a claim that was refused", async () => {
      updateDocMock.mockImplementation(() => Promise.reject(denied()));
      await mountWithTeams();
      const doc = without(teamDoc("ta"), "ownerId");
      await emitDoc(teamPath("ta"), doc);
      await emitCollection(roundsPath("ta"), ROUNDS);
      await emitDoc(teamPath("ta"), { ...doc, ownerId: "u1" });
      await settle();
      expect(writeBatchMock).not.toHaveBeenCalled();
    });

    it("a team with nothing to delete writes nothing — and is still cleaned if something turns up", async () => {
      await mountWithTeams();
      await emitDoc(teamPath("ta"), teamDoc("ta"));
      await emitCollection(
        roundsPath("ta"),
        ROUNDS.filter((r) => r.data.coachRole !== "Assistant"),
      );
      await settle();
      expect(writeBatchMock).not.toHaveBeenCalled();
      expect(teamUpdates("ta")).toEqual([]);

      // Its one try was not spent on the no-op.
      await emitCollection(roundsPath("ta"), ROUNDS);
      await settle();
      expect(batchDeletes()).toEqual([ASSISTANT_ROUND_PATHS]);
    });

    it("runs once a session, however many snapshots still show them", async () => {
      await load({ tryoutGradeEntries: ENTRIES });
      await emitCollection(roundsPath("ta"), [
        ...ROUNDS,
        { id: "r-asst-3", data: { coachRole: "Assistant", evaluatorId: "a1" } },
      ]);
      await emitDoc(
        teamPath("ta"),
        teamDoc("ta", { tryoutGradeEntries: ENTRIES, name: "Team ta" }),
      );
      await settle();
      expect(writeBatchMock).toHaveBeenCalledTimes(1);
      expect(entryKeysDeleted("ta")).toHaveLength(1);
    });

    it("a refusal is logged, shown to nobody, and tried again only in the next session", async () => {
      writeBatchMock.mockImplementationOnce(() => ({
        set: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
        commit: vi.fn(() => Promise.reject(denied())),
      }));
      await load();
      expect(writeBatchMock).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        "Assistant evaluation cleanup incomplete",
        "permission-denied",
      );
      expect(toastShown(/save failed|couldn't|could not/i)).toBe(false);
      expect(teamApi.loading).toBe(false);
      await emitCollection(roundsPath("ta"), [...ROUNDS].reverse());
      await settle();
      expect(writeBatchMock).toHaveBeenCalledTimes(1);

      reload();
      await load();
      expect(batchDeletes()).toEqual([ASSISTANT_ROUND_PATHS]);
    });

    it("splits a large cleanup into batches of at most 400", async () => {
      const many = Array.from({ length: 401 }, (_, i) => ({
        id: `asst-${i}`,
        data: { coachRole: "Assistant", evaluatorId: "a1" },
      }));
      await mountWithTeams();
      await emitDoc(teamPath("ta"), teamDoc("ta"));
      await emitCollection(roundsPath("ta"), [...many, ROUNDS[0]]);
      await settle();
      expect(batchDeletes().map((b: string[]) => b.length)).toEqual([400, 1]);
      expect(batchDeletes().flat()).not.toContain(`${roundsPath("ta")}/r-mine`);
    });

    it("never deletes under the team being switched TO what was listed for the previous one", async () => {
      await mountWithTeams("ta", "tb");
      // Team A's owner is someone else: its assistant rounds are listed (and
      // left alone), then the coach switches to a team they own.
      await emitDoc(
        teamPath("ta"),
        teamDoc("ta", {
          ownerId: "the-owner",
          members: ["the-owner", "u1"],
          coachRoles: { u1: "head" },
        }),
      );
      await emitCollection(roundsPath("ta"), ROUNDS);
      await settle();
      expect(writeBatchMock).not.toHaveBeenCalled();

      await act(async () => {
        await teamApi.switchTeam("tb");
      });
      await emitDoc(teamPath("tb"), teamDoc("tb"));
      await settle();
      // B's own rounds have not been delivered: nothing may be deleted on
      // the strength of A's list.
      expect(writeBatchMock).not.toHaveBeenCalled();

      await emitCollection(roundsPath("tb"), [
        { id: "b-mine", data: { coachRole: "Head", evaluatorId: "u1" } },
        { id: "b-asst", data: { coachRole: "Assistant", evaluatorId: "a9" } },
      ]);
      await settle();
      expect(batchDeletes()).toEqual([[`${roundsPath("tb")}/b-asst`]]);
    });
  });
});
