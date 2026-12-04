import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, act, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// Writes that used to send a WHOLE list or map from this device's copy, and
// so silently undid whatever another coach had changed in the seconds since
// that copy was read — plus the backup restore's second half, which writes
// the per-entry lanes a team-doc write cannot carry.
//
// Provider-level because the point is the exact Firestore call: which doc,
// which fields, and (just as much) which fields are NOT in it.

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
    getDocs: vi.fn((target: { __path?: string }) => {
      // A one-shot collection read answers from the same `stored` map, as a
      // SERVER-confirmed result: { "<collection path>": { <id>: data } }.
      const found = (target?.__path && stored.get(target.__path)) || {};
      const docs = Object.entries(found).map(([id, data]) => ({
        id,
        data: () => data,
      }));
      return Promise.resolve({
        empty: docs.length === 0,
        docs,
        metadata: { fromCache: false },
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
const TEAM = "artifacts/test-app/public/data/teams/ta";

const emitDoc = (path: string, data: Record<string, unknown> | null) =>
  act(async () => {
    const snap = {
      exists: () => data !== null,
      data: () => data,
      metadata: { fromCache: false, hasPendingWrites: false },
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

const teamDoc = (over: Record<string, unknown> = {}) => ({
  name: "Team ta",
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
const Probe = () => {
  teamApi = useTeam();
  return null;
};

const LANES = [
  "games",
  "players",
  "tryoutSignups",
  "interestSignups",
  "playerInfoSubmissions",
  "availabilitySubmissions",
];

// Mount with the team doc loaded and every lane delivered (server-confirmed)
// with the given contents.
const mountLoaded = async (
  doc: Record<string, unknown>,
  lanes: Record<
    string,
    Array<{ id: string; data: Record<string, unknown> }>
  > = {},
  // Lanes delivered from this device's cache only — landed, but not
  // something the server has vouched for.
  cacheOnly: string[] = [],
) => {
  await act(async () => {
    render(
      <MemoryRouter>
        <ToastProvider>
          <TeamProvider>
            <Probe />
          </TeamProvider>
        </ToastProvider>
      </MemoryRouter>,
    );
  });
  await emitDoc(SETTINGS, {
    teams: [{ id: "ta", name: "Team ta" }],
    activeTeamId: "ta",
  });
  await emitDoc(TEAM, doc);
  for (const lane of LANES) {
    await emitCollection(
      `${TEAM}/${lane}`,
      lanes[lane] || [],
      cacheOnly.includes(lane),
    );
  }
  setDocMock.mockClear();
  updateDocMock.mockClear();
  writeBatchMock.mockClear();
};

const teamDocWrites = () => [
  ...setDocMock.mock.calls.filter((c: any[]) => c[0]?.__path === TEAM),
  ...updateDocMock.mock.calls.filter((c: any[]) => c[0]?.__path === TEAM),
];

// Every op recorded on every batch the provider opened, flattened.
const batchOps = (kind: "set" | "update" | "delete") =>
  writeBatchMock.mock.results.flatMap((r: any) =>
    r.value[kind].mock.calls.map((c: any[]) => ({
      path: c[0]?.__path as string,
      data: c[1],
    })),
  );

beforeEach(() => {
  setDocMock.mockReset().mockImplementation(() => Promise.resolve());
  updateDocMock.mockReset().mockImplementation(() => Promise.resolve());
  writeBatchMock.mockClear();
  listeners.length = 0;
  stored.clear();
  teamApi = null;
  // No ConfirmProvider in this tree: confirm falls back to window.confirm.
  window.confirm = () => true;
});

describe("removing a coach — one uid, never the member list", () => {
  it("removes exactly that uid and exactly their role key", async () => {
    await mountLoaded(
      teamDoc({
        members: ["u1", "a1", "a2"],
        coachRoles: { a1: "assistant", a2: "head" },
      }),
    );
    let ok = false;
    await act(async () => {
      ok = teamApi.removeMember("a2");
    });
    expect(ok).toBe(true);
    const writes = teamDocWrites();
    expect(writes).toHaveLength(1);
    const [, field1, value1, field2, value2] = writes[0];
    // arrayRemove of the one uid: a coach who joined since this device last
    // heard from the server is not in this write, so cannot be dropped by it.
    expect(field1).toBe("members");
    expect(value1).toEqual({ __arrayRemove: "a2" });
    // A delete of the one role key (as a FieldPath — a uid is opaque).
    expect(field2.segments).toEqual(["coachRoles", "a2"]);
    expect(value2).toEqual({ __deleteField: true });
    // Optimistic state reflects it straight away.
    expect(teamApi.team.members).toEqual(["u1", "a1"]);
    expect(teamApi.team.coachRoles).toEqual({ a1: "assistant" });
  });

  it("leaves coachRoles out of the write entirely when the coach had no role", async () => {
    await mountLoaded(
      teamDoc({ members: ["u1", "a1"], coachRoles: { other: "assistant" } }),
    );
    await act(async () => {
      teamApi.removeMember("a1");
    });
    const writes = teamDocWrites();
    expect(writes).toHaveLength(1);
    expect(writes[0].slice(1)).toEqual(["members", { __arrayRemove: "a1" }]);
  });

  it("puts the coach back on screen, and says so, when the write is rejected", async () => {
    await mountLoaded(
      teamDoc({ members: ["u1", "a1"], coachRoles: { a1: "assistant" } }),
    );
    updateDocMock.mockImplementationOnce(() =>
      Promise.reject(
        Object.assign(new Error("nope"), { code: "permission-denied" }),
      ),
    );
    await act(async () => {
      teamApi.removeMember("a1");
    });
    expect(teamApi.team.members).toEqual(["u1", "a1"]);
    expect(teamApi.team.coachRoles).toEqual({ a1: "assistant" });
    expect(await screen.findByText("Couldn't remove that coach")).toBeTruthy();
  });
});

describe("game attendance — one player's entry per write", () => {
  const game = {
    id: "g1",
    opponent: "Rivals",
    date: "2026-05-01",
    teamScore: 3,
    attendance: { p1: true, p2: true, p3: true },
  };

  it("marking one kid writes only that kid's path", async () => {
    await mountLoaded(teamDoc(), { games: [{ id: "g1", data: game }] });
    await act(async () => {
      teamApi.updateGame("g1", {
        attendance: { p1: true, p2: false, p3: true },
      });
    });
    const updates = batchOps("update").filter(
      (o) => o.path === `${TEAM}/games/g1`,
    );
    expect(updates).toHaveLength(1);
    // Not `attendance: {...}` — that would carry this device's copy of p1
    // and p3 and revert another coach's tap on either.
    expect(updates[0].data).toEqual({ "attendance.p2": false });
    expect(batchOps("set")).toEqual([]);
  });

  it("clearing one kid's entry deletes only that kid's path", async () => {
    await mountLoaded(teamDoc(), { games: [{ id: "g1", data: game }] });
    await act(async () => {
      teamApi.updateGame("g1", { attendance: { p1: true, p3: true } });
    });
    const updates = batchOps("update").filter(
      (o) => o.path === `${TEAM}/games/g1`,
    );
    expect(updates[0].data).toEqual({
      "attendance.p2": { __deleteField: true },
    });
  });

  it("other game fields keep their whole-field patch alongside it", async () => {
    await mountLoaded(teamDoc(), { games: [{ id: "g1", data: game }] });
    await act(async () => {
      teamApi.updateGame("g1", {
        teamScore: 4,
        attendance: { p1: false, p2: true, p3: true },
      });
    });
    const updates = batchOps("update").filter(
      (o) => o.path === `${TEAM}/games/g1`,
    );
    expect(updates[0].data).toEqual({ teamScore: 4, "attendance.p1": false });
  });
});

describe("backup restore — the lanes outside the team doc", () => {
  const restore = async (backup: Record<string, unknown>) => {
    const file = new File([JSON.stringify(backup)], "backup.json", {
      type: "application/json",
    });
    await act(async () => {
      await teamApi.importBackup({ target: { files: [file], value: "" } });
    });
  };
  const laneWrites = (lane: string) =>
    setDocMock.mock.calls
      .filter((c: any[]) => String(c[0]?.__path).startsWith(`${TEAM}/${lane}/`))
      .map((c: any[]) => String(c[0].__path).split("/").pop());

  const BACKUP = {
    name: "Team ta",
    players: [{ id: "p1", name: "Ada", number: "1" }],
    games: [],
    tryoutSignups: [
      { id: "s-kept", playerName: "STALE COPY" },
      { id: "s-lost", playerName: "Bea" },
    ],
    availabilitySubmissions: [{ id: "av-lost", playerId: "p1" }],
    evaluationEvents: [
      { id: "r-mine-lost", evaluatorId: "u1", grades: {} },
      { id: "r-mine-kept", evaluatorId: "u1", grades: {} },
      { id: "r-theirs", evaluatorId: "a1", grades: {} },
    ],
  };

  it("brings back what the team no longer has — and only that", async () => {
    await mountLoaded(teamDoc(), {
      players: [{ id: "p1", data: { name: "Ada", number: "1" } }],
      tryoutSignups: [{ id: "s-kept", data: { playerName: "Current" } }],
    });
    stored.set(`${TEAM}/evalRounds`, { "r-mine-kept": { evaluatorId: "u1" } });
    await restore(BACKUP);

    await waitFor(() =>
      expect(laneWrites("tryoutSignups")).toEqual(["s-lost"]),
    );
    // Missing-only: the signup that still exists is NOT overwritten with the
    // file's stale copy.
    expect(laneWrites("tryoutSignups")).not.toContain("s-kept");
    expect(laneWrites("availabilitySubmissions")).toEqual(["av-lost"]);
    // Own round that is gone comes back; own round that exists is left
    // alone; another coach's round cannot be written from this account.
    expect(laneWrites("evalRounds")).toEqual(["r-mine-lost"]);
    // And the lanes never ride the team-doc write (the rules ratchet forbids
    // re-creating those keys there).
    for (const call of teamDocWrites()) {
      expect(call[1]).not.toHaveProperty("tryoutSignups");
      expect(call[1]).not.toHaveProperty("evaluationEvents");
    }
    // The coach is told what did not come back.
    expect(
      await screen.findByText("Part of the backup was not restored"),
    ).toBeTruthy();
    expect(
      await screen.findByText(
        /Not restored: 1 evaluation round entered by other coaches/,
      ),
    ).toBeTruthy();
  });

  it("writes no lane at all when the team write was rejected", async () => {
    await mountLoaded(teamDoc(), {
      players: [{ id: "p1", data: { name: "Ada", number: "1" } }],
    });
    setDocMock.mockImplementation((ref: { __path: string }) =>
      ref.__path === TEAM
        ? Promise.reject(
            Object.assign(new Error("nope"), { code: "permission-denied" }),
          )
        : Promise.resolve(),
    );
    await restore(BACKUP);
    await screen.findByText("Save failed — change reverted");
    expect(laneWrites("tryoutSignups")).toEqual([]);
    expect(laneWrites("availabilitySubmissions")).toEqual([]);
    expect(laneWrites("evalRounds")).toEqual([]);
  });

  it("skips a lane it cannot vouch for (cache-only), and says so", async () => {
    // The tryout lane has only painted from this device's cache: an empty
    // list there does not mean the team has no signups, and "restoring" on
    // that basis would overwrite live ones with the file's copies.
    await mountLoaded(
      teamDoc(),
      { players: [{ id: "p1", data: { name: "Ada", number: "1" } }] },
      ["tryoutSignups"],
    );
    await restore(BACKUP);
    await waitFor(() =>
      expect(laneWrites("availabilitySubmissions")).toEqual(["av-lost"]),
    );
    expect(laneWrites("tryoutSignups")).toEqual([]);
    expect(
      await screen.findByText(/Not restored: tryout signups\./),
    ).toBeTruthy();
  });
});
