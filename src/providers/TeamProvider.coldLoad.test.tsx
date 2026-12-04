import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, act, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// What the provider does BEFORE a team's data has arrived — on a cold load and
// in the gap after a team switch. Every bug covered here had the same shape:
// something read the placeholder team (or the previous team's data) as if it
// were the active team's, and either navigated on it or wrote it to Firestore.
//
//  1. The team list read "loaded, empty" for one commit before it had been
//     asked for, so the shell redirected every cold deep link to /welcome.
//  2. The legacy-owner auto-claim judged the placeholder ("no owner, no other
//     members") and wrote `{ ownerId: me, members: [me] }` on every cold load
//     — wiping the assistants off a head coach's team.
//  3. The public tryout mirror and the invite lookup doc were written from the
//     placeholder / the previous team's data.
//  4. Each of those was also a write a coach paid for just by opening the app.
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
  const listeners: Array<{ path: string; next: (snap: unknown) => void }> = [];
  // What a one-shot getDoc finds, by path. Empty by default: nothing is
  // published yet.
  const stored = new Map<string, Record<string, unknown>>();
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
    doc: (...args: unknown[]) => ref(...args),
    collection: (...args: unknown[]) => ref(...args),
    query: (target: unknown) => target,
    where: () => ({}),
    onSnapshot: (target: unknown, ...rest: unknown[]) => {
      const hasOptions = typeof rest[0] !== "function";
      const next = (hasOptions ? rest[1] : rest[0]) as (s: unknown) => void;
      listeners.push({ path: (target as { __path: string }).__path, next });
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
    getDocs: vi.fn(() => Promise.resolve({ empty: true, docs: [] })),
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
  __listeners: Array<{ path: string; next: (snap: unknown) => void }>;
  __stored: Map<string, Record<string, unknown>>;
};
const listeners = fs.__listeners;
const stored = fs.__stored;
const setDocMock = firestore.setDoc as unknown as ReturnType<typeof vi.fn>;
const updateDocMock = firestore.updateDoc as unknown as ReturnType<
  typeof vi.fn
>;
const writeBatchMock = firestore.writeBatch as unknown as ReturnType<
  typeof vi.fn
>;

const SETTINGS = "artifacts/test-app/users/u1/settings/teams";
const PUBLIC = "artifacts/test-app/public/data";
const teamPath = (id: string) => `${PUBLIC}/teams/${id}`;
const mirrorPath = (id: string) => `${PUBLIC}/teamPublic/${id}`;
const invitePath = (code: string) => `${PUBLIC}/teamInvites/${code}`;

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
) =>
  act(async () => {
    const snap = {
      docs: docs.map((d) => ({ id: d.id, data: () => d.data })),
      empty: docs.length === 0,
      metadata: { fromCache: false, hasPendingWrites: false },
    };
    listeners.filter((l) => l.path === path).forEach((l) => l.next(snap));
  });

// A team doc at the current eval schema with a legal league/age/size/format
// tuple, so neither the migration ladder nor the defenseSize auto-correct has
// anything to write: any write these tests see is one of the writes under
// test.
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

let teamApi: any = null;
// Every value the shell would have seen, in render order — the welcome
// redirect fires on ONE true, so "false at the end" proves nothing.
const welcomeSeen: boolean[] = [];

// [team id, gamesReady, playersReady] for every render — a consumer acts on
// the first render that says "ready", so a one-render stale true is a bug.
const readySeen: Array<[string | null, boolean, boolean]> = [];

const Probe = () => {
  teamApi = useTeam();
  if (teamApi.user) welcomeSeen.push(teamApi.needsWelcomeChooser);
  readySeen.push([
    teamApi.activeTeamId,
    teamApi.gamesReady,
    teamApi.playersReady,
  ]);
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

// The list's names match the team docs' (teamDoc below), so the name-sync
// effect has nothing to write either.
const mountWithTeams = async (active = "ta") => {
  await mount();
  await emitDoc(SETTINGS, {
    teams: [
      { id: "ta", name: "Team ta" },
      { id: "tb", name: "Team tb" },
    ],
    activeTeamId: active,
  });
};

const LANES = [
  "games",
  "players",
  "tryoutSignups",
  "interestSignups",
  "playerInfoSubmissions",
  "availabilitySubmissions",
  "evalRounds",
];
const landEveryLane = async (id: string) => {
  for (const lane of LANES) {
    await emitCollection(`${teamPath(id)}/${lane}`, []);
  }
};

// Every write aimed at a path, across the three write shapes the provider
// uses on a doc.
const writesTo = (path: string) => [
  ...setDocMock.mock.calls.filter((c: any[]) => c[0]?.__path === path),
  ...updateDocMock.mock.calls.filter((c: any[]) => c[0]?.__path === path),
];
const batchCount = () => writeBatchMock.mock.calls.length;

beforeEach(() => {
  setDocMock.mockClear();
  updateDocMock.mockClear();
  writeBatchMock.mockClear();
  listeners.length = 0;
  stored.clear();
  welcomeSeen.length = 0;
  readySeen.length = 0;
  teamApi = null;
  window.sessionStorage.clear();
});

describe("team list — not 'loaded' until it has been delivered", () => {
  it("never reports needsWelcomeChooser while the list is still on its way", async () => {
    await mount();
    // Signed in, list subscribed, nothing delivered yet.
    expect(teamApi.user).toBeTruthy();
    expect(listeners.some((l) => l.path === SETTINGS)).toBe(true);
    expect(teamApi.loading).toBe(true);
    expect(teamApi.needsWelcomeChooser).toBe(false);

    await emitDoc(SETTINGS, {
      teams: [{ id: "ta", name: "TA" }],
      activeTeamId: "ta",
    });
    expect(teamApi.needsWelcomeChooser).toBe(false);
    // Not for a single render: one true is one <Navigate to="/welcome">, and
    // the deep link the coach opened is gone.
    expect(welcomeSeen.length).toBeGreaterThan(0);
    expect(welcomeSeen).not.toContain(true);
  });

  it("still sends a coach with genuinely no teams to the chooser — after the list says so", async () => {
    await mount();
    expect(teamApi.needsWelcomeChooser).toBe(false);
    await emitDoc(SETTINGS, null);
    expect(teamApi.loading).toBe(false);
    expect(teamApi.needsWelcomeChooser).toBe(true);
  });
});

describe("legacy-owner auto-claim — only ever from the real, server-confirmed doc", () => {
  it("a cold load of an owned, multi-coach team writes NOTHING to the team doc", async () => {
    await mountWithTeams();
    // The team id is known, the doc is not: teamData is the placeholder,
    // which looks exactly like an unowned team with nobody else on it.
    expect(teamApi.loading).toBe(true);
    expect(writesTo(teamPath("ta"))).toEqual([]);
    expect(batchCount()).toBe(0);

    await emitDoc(
      teamPath("ta"),
      teamDoc("ta", {
        ownerId: "u1",
        members: ["u1", "assistant-1", "assistant-2"],
        coachRoles: { "assistant-1": "assistant" },
      }),
    );
    expect(teamApi.team.members).toEqual(["u1", "assistant-1", "assistant-2"]);
    expect(writesTo(teamPath("ta"))).toEqual([]);
    expect(batchCount()).toBe(0);
  });

  it("an assistant's cold load writes nothing either (it used to surface as 'Save failed')", async () => {
    await mountWithTeams();
    await emitDoc(
      teamPath("ta"),
      teamDoc("ta", { ownerId: "the-head", members: ["the-head", "u1"] }),
    );
    expect(writesTo(teamPath("ta"))).toEqual([]);
  });

  it("does not re-create a team whose doc is gone", async () => {
    await mountWithTeams();
    await emitDoc(teamPath("ta"), null);
    expect(teamApi.loading).toBe(false);
    expect(writesTo(teamPath("ta"))).toEqual([]);
    expect(writesTo(mirrorPath("ta"))).toEqual([]);
  });

  it("still claims a genuinely unowned sole-member team — once the SERVER confirms it, with a narrow update", async () => {
    await mountWithTeams();
    const legacy = teamDoc("ta", { ownerId: undefined, members: ["u1"] });
    delete (legacy as Record<string, unknown>).ownerId;
    // From this device's cache: it may predate the real owner's claim.
    await emitDoc(teamPath("ta"), legacy, true);
    expect(writesTo(teamPath("ta"))).toEqual([]);

    await emitDoc(teamPath("ta"), legacy, false);
    const writes = updateDocMock.mock.calls.filter(
      (c: any[]) => c[0]?.__path === teamPath("ta"),
    );
    expect(writes).toHaveLength(1);
    // updateDoc (cannot create a doc), and `members` is NOT sent as a list.
    expect(writes[0][1]).toEqual({ ownerId: "u1" });
    expect(
      setDocMock.mock.calls.filter(
        (c: any[]) => c[0]?.__path === teamPath("ta"),
      ),
    ).toEqual([]);
  });

  it("adds the claimant to a legacy team's empty member list with arrayUnion, never a list", async () => {
    await mountWithTeams();
    const legacy = teamDoc("ta", { members: [] });
    delete (legacy as Record<string, unknown>).ownerId;
    await emitDoc(teamPath("ta"), legacy);
    const writes = updateDocMock.mock.calls.filter(
      (c: any[]) => c[0]?.__path === teamPath("ta"),
    );
    expect(writes).toHaveLength(1);
    expect(writes[0][1]).toEqual({
      ownerId: "u1",
      members: { __arrayUnion: "u1" },
    });
  });
});

describe("derived sibling docs — written from the loaded team only", () => {
  it("publishes no mirror and no invite before the team doc lands", async () => {
    await mountWithTeams();
    expect(writesTo(mirrorPath("ta"))).toEqual([]);
    expect(
      setDocMock.mock.calls.filter((c: any[]) =>
        String(c[0]?.__path).includes("/teamInvites/"),
      ),
    ).toEqual([]);

    await emitDoc(teamPath("ta"), teamDoc("ta", { joinCode: "AAA111" }));
    const mirror = writesTo(mirrorPath("ta"));
    expect(mirror).toHaveLength(1);
    // The REAL team's name — not the placeholder's.
    expect(mirror[0][1].name).toBe("Team ta");
    const invite = writesTo(invitePath("AAA111"));
    expect(invite).toHaveLength(1);
    expect(invite[0][1]).toMatchObject({ teamId: "ta", teamName: "Team ta" });
  });

  it("a team switch never publishes the previous team's data under the new team's id", async () => {
    await mountWithTeams();
    await emitDoc(teamPath("ta"), teamDoc("ta", { joinCode: "AAA111" }));
    setDocMock.mockClear();

    // Switch. Team B's doc has not arrived: teamData is still team A's.
    await act(async () => {
      await teamApi.switchTeam("tb");
    });
    expect(teamApi.loading).toBe(true);
    // Before the fix: team A's name/colors on B's public tryout page, and
    // A's join code re-pointed at B.
    expect(writesTo(mirrorPath("tb"))).toEqual([]);
    expect(
      setDocMock.mock.calls.filter((c: any[]) =>
        String(c[0]?.__path).includes("/teamInvites/"),
      ),
    ).toEqual([]);

    await emitDoc(teamPath("tb"), teamDoc("tb", { joinCode: "BBB222" }));
    const mirror = writesTo(mirrorPath("tb"));
    expect(mirror).toHaveLength(1);
    expect(mirror[0][1].name).toBe("Team tb");
    expect(writesTo(invitePath("AAA111"))).toEqual([]);
    expect(writesTo(invitePath("BBB222"))[0][1]).toMatchObject({
      teamId: "tb",
      teamName: "Team tb",
    });
  });

  it("a RELOAD of an unchanged team costs no writes at all", async () => {
    // The no-op guards are in memory, so they reset on every reload: each
    // cold load used to re-write an identical mirror and invite. First
    // session: publish, and keep what was published.
    const doc = teamDoc("ta", { joinCode: "AAA111" });
    await mountWithTeams();
    await emitDoc(teamPath("ta"), doc);
    await landEveryLane("ta");
    const mirror = writesTo(mirrorPath("ta"));
    const invite = writesTo(invitePath("AAA111"));
    expect(mirror).toHaveLength(1);
    expect(invite).toHaveLength(1);
    stored.set(mirrorPath("ta"), mirror[0][1]);
    stored.set(invitePath("AAA111"), invite[0][1]);

    // Reload: a brand-new provider, the same server state.
    cleanup();
    listeners.length = 0;
    setDocMock.mockClear();
    updateDocMock.mockClear();
    writeBatchMock.mockClear();
    await mountWithTeams();
    await emitDoc(teamPath("ta"), doc);
    await landEveryLane("ta");
    expect(setDocMock.mock.calls.map((c: any[]) => c[0]?.__path)).toEqual([]);
    expect(updateDocMock.mock.calls.map((c: any[]) => c[0]?.__path)).toEqual(
      [],
    );
    expect(batchCount()).toBe(0);
  });

  it("still republishes when what is published is out of date — and on a later change", async () => {
    const doc = teamDoc("ta");
    await mountWithTeams();
    await emitDoc(teamPath("ta"), doc);
    const first = writesTo(mirrorPath("ta"));
    expect(first).toHaveLength(1);
    // What is published says "Old Name"; the team says "Team ta".
    stored.set(mirrorPath("ta"), { ...first[0][1], name: "Old Name" });
    cleanup();
    listeners.length = 0;
    setDocMock.mockClear();
    await mountWithTeams();
    await emitDoc(teamPath("ta"), doc);
    expect(writesTo(mirrorPath("ta"))).toHaveLength(1);
    expect(writesTo(mirrorPath("ta"))[0][1].name).toBe("Team ta");

    // A rename by another coach arrives: the startup read must not be
    // trusted a second time.
    await emitDoc(teamPath("ta"), { ...doc, name: "Old Name" });
    expect(writesTo(mirrorPath("ta"))).toHaveLength(2);
    expect(writesTo(mirrorPath("ta"))[1][1].name).toBe("Old Name");
  });
});

describe("persistTeam — refuses to write before the team has loaded", () => {
  it("a write attempted on the placeholder is rejected, not merged onto the doc", async () => {
    await mountWithTeams();
    let ok: boolean | undefined;
    await act(async () => {
      ok = await teamApi.updateTeam({ name: "Placeholder leak" });
    });
    expect(ok).toBe(false);
    expect(writesTo(teamPath("ta"))).toEqual([]);

    await emitDoc(teamPath("ta"), teamDoc("ta"));
    await act(async () => {
      ok = await teamApi.updateTeam({ name: "Real rename" });
    });
    expect(ok).toBe(true);
    const writes = writesTo(teamPath("ta"));
    expect(writes).toHaveLength(1);
    expect(writes[0][1]).toMatchObject({ name: "Real rename" });
  });
});

describe("gamesReady / playersReady — has this team's list been delivered?", () => {
  it("is false until the lane AND the team doc have landed, per lane", async () => {
    await mountWithTeams();
    expect(teamApi.gamesReady).toBe(false);
    expect(teamApi.playersReady).toBe(false);

    // The lane can land before the doc; the union still lacks the doc's
    // legacy entries, so a by-id lookup is not yet trustworthy.
    await emitCollection(`${teamPath("ta")}/games`, [
      { id: "g1", data: { opponent: "Rivals", date: "2026-05-01" } },
    ]);
    expect(teamApi.gamesReady).toBe(false);

    await emitDoc(teamPath("ta"), teamDoc("ta"));
    expect(teamApi.gamesReady).toBe(true);
    expect(teamApi.playersReady).toBe(false);

    await emitCollection(`${teamPath("ta")}/players`, [
      { id: "p1", data: { name: "Ada", number: "1" } },
    ]);
    expect(teamApi.playersReady).toBe(true);
  });

  it("resets on a team switch — in the very first render that sees the new team", async () => {
    await mountWithTeams();
    await emitDoc(teamPath("ta"), teamDoc("ta"));
    await emitCollection(`${teamPath("ta")}/games`, []);
    await emitCollection(`${teamPath("ta")}/players`, []);
    expect(teamApi.gamesReady).toBe(true);
    expect(teamApi.playersReady).toBe(true);

    readySeen.length = 0;
    await act(async () => {
      await teamApi.switchTeam("tb");
    });
    // Team A's "ready" must not be published under team B's id for even one
    // render (the lanes' own flags are only reset in an effect cleanup).
    const forB = readySeen.filter(([id]) => id === "tb");
    expect(forB.length).toBeGreaterThan(0);
    expect(forB.every(([, g, p]) => g === false && p === false)).toBe(true);

    await emitDoc(teamPath("tb"), teamDoc("tb"));
    await emitCollection(`${teamPath("tb")}/games`, []);
    expect(teamApi.gamesReady).toBe(true);
    expect(teamApi.playersReady).toBe(false);
  });
});
