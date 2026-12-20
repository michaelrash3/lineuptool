import { describe, it, expect, vi } from "vitest";

// Stub the firestore query primitives so we can assert what is read and
// written without a real Firestore. Type-only imports (Firestore, Query,
// DocumentData) are erased at compile time, so the mock needn't provide them.
vi.mock("firebase/firestore", () => ({
  collection: vi.fn((_db, ...path: string[]) => ({ __col: path.join("/") })),
  query: vi.fn((col, ...constraints) => ({ __query: col, constraints })),
  doc: vi.fn((_db, ...path: string[]) => ({ __doc: path.join("/") })),
  setDoc: vi.fn(() => Promise.resolve()),
  deleteDoc: vi.fn(() => Promise.resolve()),
  updateDoc: vi.fn(() => Promise.resolve()),
  deleteField: vi.fn(() => ({ __deleteField: true })),
  writeBatch: vi.fn(() => ({
    delete: vi.fn(),
    commit: vi.fn(() => Promise.resolve()),
  })),
}));

import {
  buildEvalRoundsQuery,
  assembleEvalRounds,
  backfillOwnEvalRounds,
  allLegacyRoundsMigrated,
  dropEvalEventsArray,
  deleteEvalRoundsById,
} from "./evalRounds";
import {
  collection,
  doc,
  setDoc,
  updateDoc,
  writeBatch,
} from "firebase/firestore";
import type { EvaluationEvent } from "../types";

const db = {} as never;
const mkRound = (over: Partial<EvaluationEvent> = {}): EvaluationEvent =>
  ({
    id: "r1",
    date: "2026-06-01",
    evaluatorId: "u1",
    coachRole: "Head",
    grades: {},
    ...over,
  }) as EvaluationEvent;

describe("buildEvalRoundsQuery", () => {
  it("reads every round in the team's evalRounds subcollection", () => {
    const q = buildEvalRoundsQuery(db, "app1", "team1");
    expect(collection).toHaveBeenCalledWith(
      db,
      "artifacts",
      "app1",
      "public",
      "data",
      "teams",
      "team1",
      "evalRounds",
    );
    // No filter: the query is the whole collection.
    expect(q).toEqual({
      __query: {
        __col: "artifacts/app1/public/data/teams/team1/evalRounds",
      },
      constraints: [],
    });
  });
});

describe("assembleEvalRounds", () => {
  it("maps docs to id + data, newest round first", () => {
    const out = assembleEvalRounds([
      {
        id: "r-old",
        data: { date: "2026-01-01", coachRole: "Head", grades: {} },
      },
      {
        id: "r-new",
        data: { date: "2026-06-01", coachRole: "Head", grades: {} },
      },
    ]);
    expect(out.map((r) => r.id)).toEqual(["r-new", "r-old"]);
    expect(out[0]).toMatchObject({ coachRole: "Head", date: "2026-06-01" });
  });

  it("uses the doc id as the round id, overriding any stale id in the data", () => {
    const [round] = assembleEvalRounds([
      { id: "real-id", data: { id: "stale-id", date: "2026-06-01" } },
    ]);
    expect(round.id).toBe("real-id");
  });

  it("returns [] for empty or missing input", () => {
    expect(assembleEvalRounds([])).toEqual([]);
    expect(assembleEvalRounds(null)).toEqual([]);
    expect(assembleEvalRounds(undefined)).toEqual([]);
  });
});

describe("backfillOwnEvalRounds", () => {
  it("mirrors ONLY the caller's own rounds and returns the count", async () => {
    (setDoc as unknown as { mockClear: () => void }).mockClear();
    const n = await backfillOwnEvalRounds(
      db,
      "app1",
      "team1",
      [
        mkRound({ id: "mine-1", evaluatorId: "u1" }),
        mkRound({ id: "theirs", evaluatorId: "other" }),
        mkRound({ id: "mine-2", evaluatorId: "u1" }),
      ],
      "u1",
    );
    expect(n).toBe(2);
    expect(setDoc).toHaveBeenCalledTimes(2);
  });

  it("writes each round to its OWN subcollection doc (doc id = round id)", async () => {
    (setDoc as unknown as { mockClear: () => void }).mockClear();
    await backfillOwnEvalRounds(
      db,
      "app1",
      "team1",
      [mkRound({ id: "r7", evaluatorId: "u1" })],
      "u1",
    );
    expect(doc).toHaveBeenCalledWith(
      db,
      "artifacts",
      "app1",
      "public",
      "data",
      "teams",
      "team1",
      "evalRounds",
      "r7",
    );
    expect((setDoc as any).mock.calls[0][1]).toMatchObject({
      id: "r7",
      evaluatorId: "u1",
    });
  });

  it("swallows a per-round write failure (best-effort — retried next session)", async () => {
    (
      setDoc as unknown as { mockRejectedValueOnce: (e: unknown) => void }
    ).mockRejectedValueOnce(new Error("denied"));
    await expect(
      backfillOwnEvalRounds(db, "app1", "team1", [mkRound()], "u1"),
    ).resolves.toBe(1);
  });

  it("returns 0 for an empty or missing array", async () => {
    expect(await backfillOwnEvalRounds(db, "app1", "team1", [], "u1")).toBe(0);
    expect(await backfillOwnEvalRounds(db, "app1", "team1", null, "u1")).toBe(
      0,
    );
  });
});

describe("allLegacyRoundsMigrated (phase 3b drop gate)", () => {
  it("true only when EVERY legacy round id is in the subcollection", () => {
    const legacy = [mkRound({ id: "a" }), mkRound({ id: "b" })];
    expect(allLegacyRoundsMigrated(legacy, ["a", "b", "extra"])).toBe(true);
    // One round not yet mirrored → the drop must wait.
    expect(allLegacyRoundsMigrated(legacy, ["a"])).toBe(false);
  });

  it("false for an empty/missing legacy array — an empty or failed read can never trigger a drop", () => {
    expect(allLegacyRoundsMigrated([], ["a", "b"])).toBe(false);
    expect(allLegacyRoundsMigrated(null, ["a"])).toBe(false);
    expect(allLegacyRoundsMigrated(undefined, [])).toBe(false);
  });

  it("ignores malformed legacy entries without an id", () => {
    const legacy = [mkRound({ id: "a" }), { grades: {} } as never];
    expect(allLegacyRoundsMigrated(legacy, ["a"])).toBe(true);
  });
});

describe("dropEvalEventsArray", () => {
  it("deletes the evaluationEvents field on the TEAM doc (not a subcollection doc)", async () => {
    (doc as any).mockClear();
    (updateDoc as any).mockClear();
    await dropEvalEventsArray(db, "app1", "team1");
    expect(doc).toHaveBeenCalledWith(
      db,
      "artifacts",
      "app1",
      "public",
      "data",
      "teams",
      "team1",
    );
    expect(updateDoc).toHaveBeenCalledTimes(1);
    // The payload must be the delete sentinel — never a value write.
    expect((updateDoc as any).mock.calls[0][1]).toEqual({
      evaluationEvents: { __deleteField: true },
    });
  });

  it("REJECTS on failure so the caller can retry next session", async () => {
    (updateDoc as any).mockRejectedValueOnce(new Error("offline"));
    await expect(dropEvalEventsArray(db, "app1", "team1")).rejects.toThrow(
      "offline",
    );
  });
});

describe("deleteEvalRoundsById", () => {
  const batches = () =>
    (writeBatch as any).mock.results.map((r: any) => r.value) as Array<{
      delete: { mock: { calls: any[][] } };
      commit: { mock: { calls: any[][] } };
    }>;

  it("writes nothing for an empty list", () => {
    (writeBatch as any).mockClear();
    expect(deleteEvalRoundsById(db, "app1", "team1", [])).toEqual([]);
    expect(writeBatch).not.toHaveBeenCalled();
  });

  it("deletes each round's own doc in ONE batch when they fit", async () => {
    (writeBatch as any).mockClear();
    const commits = deleteEvalRoundsById(db, "app1", "team1", ["a", "b"]);
    expect(commits).toHaveLength(1);
    await Promise.all(commits);
    const [batch] = batches();
    expect(batch.delete.mock.calls.map((c) => c[0])).toEqual([
      { __doc: "artifacts/app1/public/data/teams/team1/evalRounds/a" },
      { __doc: "artifacts/app1/public/data/teams/team1/evalRounds/b" },
    ]);
    expect(batch.commit.mock.calls).toHaveLength(1);
  });

  it("never puts more than 400 deletes in a batch", () => {
    (writeBatch as any).mockClear();
    const ids = Array.from({ length: 901 }, (_, i) => `r${i}`);
    const commits = deleteEvalRoundsById(db, "app1", "team1", ids);
    expect(commits).toHaveLength(3);
    const sizes = batches().map((b) => b.delete.mock.calls.length);
    expect(sizes).toEqual([400, 400, 101]);
    // Every id exactly once, in order.
    expect(
      batches().flatMap((b) =>
        b.delete.mock.calls.map((c) => c[0].__doc.split("/").pop()),
      ),
    ).toEqual(ids);
  });

  it("rejects the batch that was refused and still reports the others", async () => {
    (writeBatch as any).mockClear();
    (writeBatch as any)
      .mockImplementationOnce(() => ({
        delete: vi.fn(),
        commit: vi.fn(() => Promise.reject(new Error("denied"))),
      }))
      .mockImplementationOnce(() => ({
        delete: vi.fn(),
        commit: vi.fn(() => Promise.resolve()),
      }));
    const ids = Array.from({ length: 401 }, (_, i) => `r${i}`);
    const settled = await Promise.allSettled(
      deleteEvalRoundsById(db, "app1", "team1", ids),
    );
    expect(settled.map((r) => r.status)).toEqual(["rejected", "fulfilled"]);
  });
});
