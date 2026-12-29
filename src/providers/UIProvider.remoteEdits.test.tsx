import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, act, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// What the open editor does when a change made ELSEWHERE arrives underneath it.
//
// Two forms held a private copy of shared data and treated every snapshot as
// all-or-nothing:
//
//  - Game-day attendance. A remote attendance change was ignored outright
//    (only the lineup was compared), and the next save wrote this device's
//    whole stale map back. Three kids marked absent on a phone at the gate
//    never showed on the tablet in the dugout, whose next tap un-marked them.
//  - The evaluation form. Every eval-rounds snapshot re-seeded it from the
//    stored round — including a snapshot caused by a round saved on another
//    device — wiping whatever had been typed here and not saved.
//
// Mounts the REAL provider tree, as UIProvider.remoteConflict.test.tsx does:
// both bugs live in the seam between a TeamProvider snapshot and UIProvider's
// local state.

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
  const ref = (...args: unknown[]) =>
    args.length === 1
      ? {
          __path: `${(args[0] as { __path: string }).__path}/auto-id`,
          id: "auto-id",
        }
      : { __path: args.slice(1).map(String).join("/") };
  return {
    __listeners: listeners,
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
    getDoc: vi.fn(() =>
      Promise.resolve({ exists: () => false, data: () => ({}) }),
    ),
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
    DocumentSnapshot: class {},
    FirestoreError: class {},
  };
});

import * as firestore from "firebase/firestore";
import { ToastProvider } from "./ToastProvider";
import { TeamProvider } from "./TeamProvider";
import { UIProvider } from "./UIProvider";
import { ConfirmProvider } from "../components/ConfirmDialog";
import { useTeam, useUI } from "../contexts";

const listeners = (
  firestore as unknown as {
    __listeners: Array<{ path: string; next: (snap: unknown) => void }>;
  }
).__listeners;

const SETTINGS = "artifacts/test-app/users/u1/settings/teams";
const teamPath = (id: string) => `artifacts/test-app/public/data/teams/${id}`;

const emitDoc = (path: string, data: Record<string, unknown> | null) =>
  act(() => {
    const snap = {
      exists: () => data !== null,
      data: () => data,
      metadata: { fromCache: false, hasPendingWrites: false },
    };
    listeners.filter((l) => l.path === path).forEach((l) => l.next(snap));
  });

// Games and players are per-doc subcollections (the Phase 3a/3b migration).
// updateTeamArrays refuses a mapEntries op on a lane that has not landed, so
// a lineup save is a no-op until these deliver — which is exactly what
// saveCurrentGame needs here.
const emitCollection = (path: string, docs: Array<{ id: string; data: any }>) =>
  act(() => {
    const snap = {
      docs: docs.map((d) => ({ id: d.id, data: () => d.data })),
      empty: docs.length === 0,
      metadata: { fromCache: false, hasPendingWrites: false },
    };
    listeners.filter((l) => l.path === path).forEach((l) => l.next(snap));
  });

const POSITIONS = ["P", "C", "1B", "2B", "3B", "SS", "LF", "CF", "RF"];

const roster = Array.from({ length: 9 }, (_, i) => ({
  id: `p${i + 1}`,
  name: `Kid ${i + 1}`,
  number: String(i + 1),
  // Season data the editor's copies carry and the persisted lineup drops.
  stats: { ab: i, h: i },
}));

// What the editor holds: whole player objects, straight off the engine.
const fatLineup = (order: typeof roster) => [
  Object.fromEntries(
    POSITIONS.map((pos, i) => [
      pos,
      { ...order[i], profile: { arm: i, contact: i } },
    ]),
  ),
];
// What Firestore holds: the same lineup after slimGame.
const slimLineup = (order: typeof roster) => [
  Object.fromEntries(
    POSITIONS.map((pos, i) => [
      pos,
      { id: order[i].id, name: order[i].name, number: order[i].number },
    ]),
  ),
];
const slimBatting = (order: typeof roster) =>
  order.map((p) => ({ id: p.id, name: p.name, number: p.number }));

const ALL_PRESENT = Object.fromEntries(roster.map((p) => [p.id, true]));

const game = (over: Record<string, unknown> = {}) => ({
  id: "ta-g1",
  opponent: "Rivals",
  date: "2026-05-01",
  lineup: slimLineup(roster),
  battingLineup: slimBatting(roster),
  attendance: ALL_PRESENT,
  ...over,
});

const teamDoc = () => ({
  name: "Team ta",
  ownerId: "u1",
  members: ["u1"],
  evalSchemaVersion: 11,
  leagueRuleSet: "USSSA",
  teamAge: "8U",
  defenseSize: "9",
  pitchingFormat: "Kid Pitch",
});

let uiApi: any = null;
const Probe = () => {
  useTeam();
  uiApi = useUI();
  return null;
};

const emitGame = (g: Record<string, unknown>) =>
  emitCollection(`${teamPath("ta")}/games`, [{ id: g.id as string, data: g }]);

const emitRounds = (rounds: Array<Record<string, unknown>>) =>
  emitCollection(
    `${teamPath("ta")}/evalRounds`,
    rounds.map((r) => ({ id: r.id as string, data: r })),
  );

const mount = async () => {
  await act(async () => {
    render(
      <MemoryRouter>
        <ToastProvider>
          <ConfirmProvider>
            <TeamProvider>
              <UIProvider>
                <Probe />
              </UIProvider>
            </TeamProvider>
          </ConfirmProvider>
        </ToastProvider>
      </MemoryRouter>,
    );
  });
  await emitDoc(SETTINGS, {
    teams: [{ id: "ta", name: "Team ta" }],
    activeTeamId: "ta",
  });
  await emitDoc(teamPath("ta"), teamDoc());
  await emitGame(game());
  await emitCollection(
    `${teamPath("ta")}/players`,
    roster.map((p) => ({ id: p.id, data: p })),
  );
};

// Every write the app sent to a game doc, from any batch or direct write.
const gameWrites = () => {
  const out: Array<{ path: string; data: any }> = [];
  const batches = (firestore.writeBatch as unknown as ReturnType<typeof vi.fn>)
    .mock.results;
  for (const r of batches) {
    const b = r.value as Record<string, ReturnType<typeof vi.fn>>;
    for (const m of ["set", "update"])
      for (const call of b[m].mock.calls)
        out.push({ path: call[0]?.__path || "", data: call[1] });
  }
  for (const fn of [firestore.setDoc, firestore.updateDoc] as any[])
    for (const call of fn.mock.calls)
      out.push({ path: call[0]?.__path || "", data: call[1] });
  return out.filter((w) => w.path.endsWith("/games/ta-g1"));
};

const tap = (id: string, present: boolean) =>
  act(() =>
    uiApi.updateCurrentGameAttendance({
      ...uiApi.currentGameAttendance,
      [id]: present,
    }),
  );

beforeEach(() => {
  listeners.length = 0;
  uiApi = null;
  vi.clearAllMocks();
});

describe("game attendance — a player is marked on another device while the editor is open", () => {
  const openGame = async () => {
    await mount();
    act(() => uiApi.setSelectedGameId("ta-g1"));
    expect(uiApi.currentGameAttendance.p3).toBe(true);
  };

  it("shows their mark when this coach has no unsaved tap on that player", async () => {
    await openGame();
    await emitGame(game({ attendance: { ...ALL_PRESENT, p3: false } }));
    expect(uiApi.currentGameAttendance.p3).toBe(false);
    // Adopting someone else's change is not an edit: nothing is written back.
    await new Promise((r) => setTimeout(r, 900));
    expect(gameWrites()).toEqual([]);
  });

  it("the next tap here writes ONLY the player tapped — it cannot un-mark the other device's", async () => {
    await openGame();
    await emitGame(game({ attendance: { ...ALL_PRESENT, p3: false } }));
    await tap("p5", false);
    await waitFor(() => expect(gameWrites().length).toBeGreaterThan(0), {
      timeout: 2000,
    });
    const writes = gameWrites();
    expect(writes).toHaveLength(1);
    // One player's path. Not the lineup, not the batting order, and not a
    // whole attendance map carrying this device's copy of everyone else.
    expect(writes[0].data).toEqual({ "attendance.p5": false });
    expect(uiApi.currentGameAttendance.p3).toBe(false);
    expect(uiApi.currentGameAttendance.p5).toBe(false);
  });

  it("two devices marking different kids at the same moment both land", async () => {
    await openGame();
    // This device taps p5; before the autosave fires, the other device's p3
    // arrives.
    await tap("p5", false);
    await emitGame(game({ attendance: { ...ALL_PRESENT, p3: false } }));
    expect(uiApi.currentGameAttendance.p3).toBe(false); // theirs, adopted
    expect(uiApi.currentGameAttendance.p5).toBe(false); // ours, kept
    await waitFor(() => expect(gameWrites().length).toBeGreaterThan(0), {
      timeout: 2000,
    });
    expect(gameWrites().map((w) => w.data)).toEqual([
      { "attendance.p5": false },
    ]);
  });

  it("a lineup change arriving from elsewhere does not throw away unsaved attendance taps", async () => {
    await openGame();
    await tap("p5", false);
    // Another device saves a different lineup; attendance on the server is
    // unchanged. This coach has no unsaved LINEUP edit, so it is adopted —
    // and it used to take the whole attendance map with it.
    const theirs = [roster[2], roster[1], roster[0], ...roster.slice(3)];
    await emitGame(
      game({
        lineup: slimLineup(theirs),
        battingLineup: slimBatting(theirs),
      }),
    );
    expect(uiApi.lineup[0].P.id).toBe(roster[2].id);
    expect(uiApi.currentGameAttendance.p5).toBe(false);
  });

  it("an attendance tap never re-saves a lineup the coach did not edit", async () => {
    await openGame();
    await tap("p5", false);
    await waitFor(() => expect(gameWrites().length).toBeGreaterThan(0), {
      timeout: 2000,
    });
    for (const w of gameWrites()) {
      expect(w.data).not.toHaveProperty("lineup");
      expect(w.data).not.toHaveProperty("battingLineup");
    }
  });
});

describe("evaluation form — another round is saved elsewhere mid-edit", () => {
  const myRound = (grades: Record<string, unknown>) => ({
    id: "r1",
    coachRole: "Head",
    evaluatorId: "u1",
    date: "2026-04-01",
    createdAt: "2026-04-01T10:00:00.000Z",
    grades,
  });
  // An earlier round, edited on another device: the rounds list changes, the
  // latest round does not.
  const otherRound = {
    id: "r2",
    coachRole: "Head",
    evaluatorId: "u1",
    date: "2026-03-01",
    createdAt: "2026-03-01T10:00:00.000Z",
    grades: { p1: { hitting: 1 } },
  };
  const STORED = { p1: { hitting: 3 }, p2: { hitting: 3 } };
  const TYPED = { p1: { hitting: 5 }, p2: { hitting: 4 }, p3: { hitting: 2 } };

  it("seeds the form from the coach's latest round", async () => {
    await mount();
    await emitRounds([myRound(STORED)]);
    expect(uiApi.teamEvalGrades).toEqual(STORED);
  });

  it("keeps unsaved grades when another round lands", async () => {
    await mount();
    await emitRounds([myRound(STORED)]);
    act(() => uiApi.setTeamEvalGrades(TYPED));
    // The rounds list is replaced; the round the form was seeded from is
    // unchanged in it.
    await emitRounds([myRound(STORED), otherRound]);
    expect(uiApi.teamEvalGrades).toEqual(TYPED);
  });

  it("keeps a form the coach cleared on purpose", async () => {
    await mount();
    await emitRounds([myRound(STORED)]);
    act(() => uiApi.setTeamEvalGrades({}));
    await emitRounds([myRound(STORED), otherRound]);
    expect(uiApi.teamEvalGrades).toEqual({});
  });

  it("is clean again once the coach's own save echoes back — and then follows the stored round", async () => {
    await mount();
    await emitRounds([myRound(STORED)]);
    act(() => uiApi.setTeamEvalGrades(TYPED));
    await emitRounds([myRound(TYPED)]); // their save, echoed
    expect(uiApi.teamEvalGrades).toEqual(TYPED);
    // Nothing unsaved now, so a change to the stored round (the same coach
    // on another device) is picked up.
    const elsewhere = { p1: { hitting: 2 } };
    await emitRounds([myRound(elsewhere)]);
    expect(uiApi.teamEvalGrades).toEqual(elsewhere);
  });

  it("selecting a round still loads that round, unsaved edits or not", async () => {
    await mount();
    const older = {
      ...myRound({ p1: { hitting: 1 } }),
      id: "r0",
      date: "2026-03-01",
      createdAt: "2026-03-01T10:00:00.000Z",
    };
    await emitRounds([older, myRound(STORED)]);
    expect(uiApi.teamEvalGrades).toEqual(STORED);
    act(() => uiApi.setTeamEvalGrades(TYPED));
    act(() => uiApi.setSelectedRoundId("r0"));
    expect(uiApi.teamEvalGrades).toEqual({ p1: { hitting: 1 } });
  });

  it("grades typed before the rounds have loaded are the coach's, not a stale seed", async () => {
    await mount();
    act(() => uiApi.setTeamEvalGrades(TYPED));
    await emitRounds([myRound(STORED)]);
    expect(uiApi.teamEvalGrades).toEqual(TYPED);
  });
});
