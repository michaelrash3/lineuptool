import { vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import {
  setDoc,
  getDoc,
  getDocs,
  deleteDoc,
  updateDoc,
} from "firebase/firestore";
import { downloadTeamBackup } from "../utils/teamBackup";
import { saveEvalRound, deleteEvalRound } from "../utils/evalRounds";
import {
  deleteAllSignupDocs,
  dropLegacySignupArray,
  ALL_LEGACY_ARRAY_KEYS,
} from "../utils/tryoutSignupDocs";
import { downscaleImageToDataURL } from "../components/shared";
import { blankStats } from "../utils/helpers";
import { useTeamLifecycle } from "./useTeamLifecycle";
import { makeToast, makeConfirm } from "../test-utils";

// Team bootstrap commands (switch / create / advance-season / upload-logo /
// delete / leave). Firestore and the side-effecting utilities (backup
// download, evalRounds subcollection writes, image downscale) are mocked;
// the pure season-rollover helpers (computeNextSeason, isReturning,
// blankStats, opponent aggregates, preseason seeding, ...) run for real so
// the advance-season assertions exercise the actual archive math.

vi.mock("../firebase", () => ({ auth: {}, db: {}, appId: "test-app" }));
// Every writeBatch commit, as the list of doc paths it deleted — so a test can
// assert two deletes went out as ONE commit rather than two. A commit that
// was REFUSED (see commitRefusals) applies nothing and is not recorded here.
const batchCommits = vi.hoisted(() => [] as string[][]);
// The set() half of each APPLIED commit (the team-delete tombstone), in order.
const batchSets = vi.hoisted(
  () => [] as Array<{ path: string; data: unknown }>,
);
// Every commit ATTEMPT, applied or refused, as its delete paths.
const batchAttempts = vi.hoisted(() => [] as string[][]);
// Errors to throw from the next commits, first in first out — how a test
// plays "the deployed rules refuse this batch".
const commitRefusals = vi.hoisted(() => [] as unknown[]);
vi.mock("firebase/firestore", () => {
  const deleteDoc = vi.fn((_ref: { path: string }) => Promise.resolve());
  return {
    // Encode the path so assertions can tell the team doc from the settings doc.
    doc: vi.fn((_db: unknown, ...path: string[]) => ({ path: path.join("/") })),
    collection: vi.fn((_db: unknown, ...path: string[]) => ({
      path: path.join("/"),
    })),
    setDoc: vi.fn(() => Promise.resolve()),
    getDoc: vi.fn(() => Promise.resolve({ exists: () => false })),
    // The eval-rounds sweep lists the subcollection; empty unless a test
    // hands it docs.
    getDocs: vi.fn(() => Promise.resolve({ docs: [] })),
    updateDoc: vi.fn(() => Promise.resolve()),
    // The team doc is deleted through a batch now. Its deletes are replayed
    // through this mock at commit time, so the assertions below still read
    // "which docs were deleted, and when".
    deleteDoc,
    writeBatch: vi.fn(() => {
      const refs: { path: string }[] = [];
      const sets: Array<{ path: string; data: unknown }> = [];
      return {
        delete: (ref: { path: string }) => {
          refs.push(ref);
        },
        set: (ref: { path: string }, data: unknown) => {
          sets.push({ path: ref.path, data });
        },
        commit: async () => {
          batchAttempts.push(refs.map((r) => r.path));
          // A refused commit is atomic: none of its writes happen.
          if (commitRefusals.length) throw commitRefusals.shift();
          batchCommits.push(refs.map((r) => r.path));
          batchSets.push(...sets);
          for (const ref of refs) await deleteDoc(ref);
        },
      };
    }),
    arrayRemove: vi.fn((v) => ({ __arrayRemove: v })),
    deleteField: vi.fn(() => ({ __deleteField: true })),
    FieldPath: class {
      segments: string[];
      constructor(...segments: string[]) {
        this.segments = segments;
      }
    },
  };
});
vi.mock("../utils/teamBackup", () => ({ downloadTeamBackup: vi.fn() }));
vi.mock("../utils/evalRounds", () => ({
  saveEvalRound: vi.fn(() => Promise.resolve()),
  deleteEvalRound: vi.fn(() => Promise.resolve()),
}));
// Mock the two destructive WRITES, but keep the real lane constants — the
// sweep assertion below checks deleteTeamCmd covers every lane the migration
// actually defines, which a hand-maintained copy of that list couldn't do.
vi.mock("../utils/tryoutSignupDocs", async (importActual) => ({
  ...(await importActual<typeof import("../utils/tryoutSignupDocs")>()),
  deleteAllSignupDocs: vi.fn(() => Promise.resolve(0)),
  dropLegacySignupArray: vi.fn(() => Promise.resolve()),
}));
vi.mock("../components/shared", () => ({
  downscaleImageToDataURL: vi.fn(() =>
    Promise.resolve("data:image/webp;base64,tiny"),
  ),
}));

const mockSetDoc = setDoc as unknown as ReturnType<typeof vi.fn>;
const mockGetDoc = getDoc as unknown as ReturnType<typeof vi.fn>;
const mockGetDocs = getDocs as unknown as ReturnType<typeof vi.fn>;
const mockDeleteDoc = deleteDoc as unknown as ReturnType<typeof vi.fn>;
const mockUpdateDoc = updateDoc as unknown as ReturnType<typeof vi.fn>;
const mockBackup = downloadTeamBackup as unknown as ReturnType<typeof vi.fn>;
const mockSaveRound = saveEvalRound as unknown as ReturnType<typeof vi.fn>;
const mockDeleteRound = deleteEvalRound as unknown as ReturnType<typeof vi.fn>;
const mockSweepSignups = deleteAllSignupDocs as unknown as ReturnType<
  typeof vi.fn
>;
const mockDropLegacyArray = dropLegacySignupArray as unknown as ReturnType<
  typeof vi.fn
>;
const mockDownscale = downscaleImageToDataURL as unknown as ReturnType<
  typeof vi.fn
>;

const SETTINGS_PATH = "artifacts/test-app/users/u1/settings/teams";
const TEAM_PATH = "artifacts/test-app/public/data/teams/t1";
const MIRROR_PATH = "artifacts/test-app/public/data/teamPublic/t1";
const TOMBSTONE_PATH = "artifacts/test-app/public/data/deletedTeams/t1";
const denied = () =>
  Object.assign(new Error("Missing or insufficient permissions."), {
    code: "permission-denied",
  });

// A season mid-flight: one final game, one eval round, a returning and a
// non-returning player, and a running ledger. Fall → Spring keeps the age
// tier AND leaves the finances untouched (the season YEAR is Fall–Spring).
const makeFixture = () => ({
  name: "Hawks",
  // The signed-in coach (u1) created this team.
  ownerId: "u1",
  currentSeason: "Fall 2025",
  teamAge: "10U",
  pitchingFormat: "Kid Pitch",
  leagueRuleSet: "USSSA",
  players: [
    {
      id: "p1",
      name: "Returning Ray",
      playerStatus: "returning",
      health: { status: "out" },
      stats: { ...blankStats(), ab: 10, h: 5 },
      pastSeasons: [],
    },
    {
      id: "p2",
      name: "Leaving Lee",
      returning: false,
      stats: { ...blankStats() },
      pastSeasons: [],
    },
  ],
  games: [
    {
      id: "g1",
      opponent: "Cubs",
      status: "final",
      teamScore: 5,
      opponentScore: 3,
    },
  ],
  practices: [{ id: "pr1", date: "2025-10-01" }],
  tournaments: [{ id: "trn1", name: "Fall Classic" }],
  tryoutSessions: [],
  tryoutSignups: [],
  evaluationEvents: [
    {
      id: "ev1",
      date: "2025-09-15",
      createdAt: 1,
      coachRole: "Head",
      evaluatorId: "u1",
      grades: { p1: { approach: 4 } },
    },
  ],
  finances: {
    clubFee: 500,
    payments: [{ id: "pay1", playerId: "p1", date: "2025-08-01", amount: 100 }],
    incomes: [],
    expenses: [],
  },
  opponentArchive: [],
});

type Args = Parameters<typeof useTeamLifecycle>[0];

const setup = (over: Partial<Args> = {}) => {
  const toast = makeToast();
  const confirm = makeConfirm();
  const setActiveTeamId = jest.fn();
  const setSyncStatus = jest.fn();
  const updateTeam = jest.fn();
  const args: Args = {
    user: { uid: "u1" } as Args["user"],
    teams: [
      { id: "t1", name: "Hawks" },
      { id: "t2", name: "Owls" },
    ],
    activeTeamId: "t1",
    setActiveTeamId,
    setSyncStatus,
    teamDataRef: { current: makeFixture() },
    updateTeam,
    toast,
    confirm,
    ...over,
  };
  const view = renderHook((p: Args) => useTeamLifecycle(p), {
    initialProps: args,
  });
  return {
    ...view,
    args,
    toast,
    confirm,
    setActiveTeamId,
    setSyncStatus,
    updateTeam,
  };
};

beforeEach(() => {
  jest.clearAllMocks();
  batchCommits.length = 0;
  batchSets.length = 0;
  batchAttempts.length = 0;
  commitRefusals.length = 0;
});

describe("switchTeam", () => {
  it("selects the team locally and persists activeTeamId to the settings doc (merge)", async () => {
    const { result, setActiveTeamId } = setup();
    await act(async () => {
      await result.current.switchTeam("t2");
    });
    expect(setActiveTeamId).toHaveBeenCalledWith("t2");
    expect(mockSetDoc).toHaveBeenCalledTimes(1);
    const [ref, payload, opts] = mockSetDoc.mock.calls[0];
    expect(ref.path).toBe(SETTINGS_PATH);
    expect(payload).toEqual({ activeTeamId: "t2" });
    expect(opts).toEqual({ merge: true });
  });
});

describe("createTeam", () => {
  it("writes the new team doc and the merged settings list, then reports success", async () => {
    const { result, toast, setSyncStatus } = setup();
    let ok = false;
    await act(async () => {
      ok = await result.current.createTeam("  Sluggers  ", "NKB");
    });
    expect(ok).toBe(true);
    // First write: the team doc itself.
    const [teamRef, teamPayload] = mockSetDoc.mock.calls[0];
    expect(teamRef.path).toMatch(/^artifacts\/test-app\/public\/data\/teams\//);
    const newId = teamRef.path.split("/").pop();
    expect(teamPayload).toMatchObject({
      name: "Sluggers", // trimmed
      ownerId: "u1",
      members: ["u1"],
      leagueRuleSet: "NKB",
    });
    // NEW_TEAM_DOC deliberately omits the legacy evaluationEvents array —
    // the rules reject any team-doc write that would (re)create it.
    expect("evaluationEvents" in teamPayload).toBe(false);
    // Second write: the settings doc, merged with the current team list.
    const [settingsRef, settingsPayload, settingsOpts] =
      mockSetDoc.mock.calls[1];
    expect(settingsRef.path).toBe(SETTINGS_PATH);
    expect(settingsPayload.teams).toEqual([
      { id: "t1", name: "Hawks" },
      { id: "t2", name: "Owls" },
      { id: newId, name: "Sluggers" },
    ]);
    expect(settingsPayload.activeTeamId).toBe(newId);
    expect(settingsOpts).toEqual({ merge: true });
    expect(toast.push).toHaveBeenCalledWith({
      kind: "success",
      title: "Team created",
    });
    expect(setSyncStatus).toHaveBeenNthCalledWith(1, "Creating");
    expect(setSyncStatus).toHaveBeenLastCalledWith("");
  });

  it("preserves teams already on the SERVER settings doc when local state is empty", async () => {
    // Regression guard: a create reached through a wrongly-shown welcome page
    // (local teams transiently []) must merge with the server list, not
    // overwrite it and orphan the coach's existing team.
    mockGetDoc.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ teams: [{ id: "t-old", name: "Existing" }] }),
    });
    const { result } = setup({ teams: [] });
    await act(async () => {
      await result.current.createTeam("Sluggers");
    });
    const [, settingsPayload] = mockSetDoc.mock.calls[1];
    expect(settingsPayload.teams.map((t: { id: string }) => t.id)).toEqual([
      "t-old",
      settingsPayload.activeTeamId,
    ]);
  });

  it("returns false with an error toast when the write fails, and rejects blank names outright", async () => {
    mockSetDoc.mockRejectedValueOnce(new Error("boom"));
    const { result, toast, setSyncStatus } = setup();
    let ok = true;
    await act(async () => {
      ok = await result.current.createTeam("Sluggers");
    });
    expect(ok).toBe(false);
    expect(toast.push).toHaveBeenCalledWith({
      kind: "error",
      title: "Could not create team",
      message: "boom",
    });
    expect(setSyncStatus).toHaveBeenLastCalledWith("");
    // Blank name: refused before any Firestore traffic.
    mockSetDoc.mockClear();
    await act(async () => {
      ok = await result.current.createTeam("   ");
    });
    expect(ok).toBe(false);
    expect(mockSetDoc).not.toHaveBeenCalled();
  });
});

describe("deleteTeamCmd", () => {
  it("sweeps every portal subcollection BEFORE the team doc is deleted", async () => {
    // Firestore doesn't cascade: without this the families' signup PII (names,
    // emails, phones) outlives the team forever. And it has to run first —
    // the subcollection delete rule reads membership off the parent team doc,
    // so anything left after that doc is gone is unreachable for good.
    const { result } = setup();
    await act(async () => {
      await result.current.deleteTeamCmd();
    });
    // Asserted against ALL_LEGACY_ARRAY_KEYS rather than a hand-written list:
    // the property under test is "every subcollection this migration creates
    // gets swept", so a lane added to the migration and forgotten here must
    // fail. That omission is precisely the orphan bug — docs stranded under a
    // deleted parent, unreachable and undeletable by any client forever.
    expect(
      mockSweepSignups.mock.calls.map((c: unknown[]) => c.slice(1)),
    ).toEqual(ALL_LEGACY_ARRAY_KEYS.map((key) => ["test-app", "t1", key]));
    expect(Math.max(...mockSweepSignups.mock.invocationCallOrder)).toBeLessThan(
      mockDeleteDoc.mock.invocationCallOrder[0],
    );
  });

  it("deletes the published calendar feed in the SAME commit as the team doc", async () => {
    // The feed is readable by anyone holding the link, and its delete rule
    // reads membership off the team doc. Deleted in an earlier write, another
    // coach's open app could republish it before the team doc went; left for
    // later, it could never be removed. One commit closes both.
    const token = "Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4";
    const { result } = setup({
      teamDataRef: {
        current: { ...makeFixture(), calendarFeedToken: token },
      } as Args["teamDataRef"],
    });
    await act(async () => {
      await result.current.deleteTeamCmd();
    });
    expect(batchCommits).toEqual([
      [
        `artifacts/test-app/public/data/calendarFeeds/t1.${token}`,
        MIRROR_PATH,
        TEAM_PATH,
      ],
    ]);
  });

  it("a team with no links goes with its public mirror and a tombstone, in ONE commit", async () => {
    // (Was: "deletes just the team doc when the team has no calendar link" —
    // which is exactly what left teamPublic/{id} behind for good.)
    const { result } = setup();
    await act(async () => {
      await result.current.deleteTeamCmd();
    });
    expect(batchCommits).toEqual([[MIRROR_PATH, TEAM_PATH]]);
    // The tombstone the create rule checks: exactly these two fields, the
    // caller's uid, a short ISO instant — the rule refuses anything else.
    expect(batchSets).toHaveLength(1);
    expect(batchSets[0].path).toBe(TOMBSTONE_PATH);
    const stone = batchSets[0].data as Record<string, string>;
    expect(Object.keys(stone).sort()).toEqual(["deletedAt", "deletedBy"]);
    expect(stone.deletedBy).toBe("u1");
    expect(stone.deletedAt).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);
    expect(stone.deletedAt.length).toBeLessThanOrEqual(40);
    // Write-only: the tombstone is never read back.
    expect(
      mockGetDoc.mock.calls.some((c: unknown[]) =>
        (c[0] as { path: string }).path.includes("deletedTeams"),
      ),
    ).toBe(false);
  });

  it("takes the invite, the parent-form link and its schedule down in the same commit — seven writes", async () => {
    // Each of these is public (or resolves a secret to this team), and each
    // one's delete rule reads membership off the team doc: after the team is
    // gone nobody could ever remove them.
    const token = "Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4";
    const { result } = setup({
      teamDataRef: {
        current: {
          ...makeFixture(),
          calendarFeedToken: token,
          joinCode: " abc123 ",
          tryoutShareId: "hawks-forms",
        },
      } as Args["teamDataRef"],
    });
    await act(async () => {
      await result.current.deleteTeamCmd();
    });
    expect(batchCommits).toEqual([
      [
        `artifacts/test-app/public/data/calendarFeeds/t1.${token}`,
        MIRROR_PATH,
        // The spelling the provider publishes the invite under.
        "artifacts/test-app/public/data/teamInvites/ABC123",
        "artifacts/test-app/public/data/portalLinks/hawks-forms",
        "artifacts/test-app/public/data/portalSchedules/hawks-forms",
        TEAM_PATH,
      ],
    ]);
    expect(batchSets.map((s) => s.path)).toEqual([TOMBSTONE_PATH]);
    // Six deletes + the tombstone: the shape the rules were tested with.
    expect(batchCommits[0].length + batchSets.length).toBe(7);
  });

  it("leaves a link that belongs to ANOTHER team alone", async () => {
    // A team that came to hold another team's share id (an old backup of team
    // A restored into team B carried it) must not take A's live parent-form
    // link down with it. The same coach is on both teams, so the rules would
    // let it through — this check is the only thing in the way.
    mockGetDoc.mockImplementation((ref: { path: string }) =>
      Promise.resolve(
        ref.path.includes("/portalLinks/") ||
          ref.path.includes("/portalSchedules/")
          ? { exists: () => true, data: () => ({ teamId: "other-team" }) }
          : ref.path.includes("/teamInvites/")
            ? { exists: () => true, data: () => ({ teamId: "t1" }) }
            : { exists: () => false },
      ),
    );
    try {
      const { result } = setup({
        teamDataRef: {
          current: {
            ...makeFixture(),
            joinCode: "ABC123",
            tryoutShareId: "shared-slug",
          },
        } as Args["teamDataRef"],
      });
      await act(async () => {
        await result.current.deleteTeamCmd();
      });
      expect(batchCommits).toEqual([
        [
          MIRROR_PATH,
          "artifacts/test-app/public/data/teamInvites/ABC123",
          TEAM_PATH,
        ],
      ]);
    } finally {
      mockGetDoc.mockImplementation(() =>
        Promise.resolve({ exists: () => false }),
      );
    }
  });

  it("sweeps the evaluation rounds too, before the team doc goes", async () => {
    // Rounds are a subcollection like the signups: they don't go when the
    // team doc does, and they hold per-player grades and notes.
    mockGetDocs.mockResolvedValueOnce({
      docs: [
        { ref: { path: `${TEAM_PATH}/evalRounds/ev1` } },
        { ref: { path: `${TEAM_PATH}/evalRounds/ev2` } },
      ],
    });
    const { result } = setup();
    await act(async () => {
      await result.current.deleteTeamCmd();
    });
    expect(mockGetDocs.mock.calls[0][0].path).toBe(`${TEAM_PATH}/evalRounds`);
    // Their own batch, ahead of the final one — which stays small.
    expect(batchCommits).toEqual([
      [`${TEAM_PATH}/evalRounds/ev1`, `${TEAM_PATH}/evalRounds/ev2`],
      [MIRROR_PATH, TEAM_PATH],
    ]);
  });

  it("falls back to the old shape ONCE when the rules refuse the new one", async () => {
    // Rules that predate the tombstone refuse the whole commit. The coach
    // must still be able to delete: one retry, team doc + calendar feed only.
    const token = "Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4";
    commitRefusals.push(denied());
    const { result, toast } = setup({
      teamDataRef: {
        current: {
          ...makeFixture(),
          calendarFeedToken: token,
          joinCode: "ABC123",
        },
      } as Args["teamDataRef"],
    });
    await act(async () => {
      await result.current.deleteTeamCmd();
    });
    expect(batchAttempts).toHaveLength(2);
    // Nothing from the refused commit was applied...
    expect(batchSets).toEqual([]);
    // ...and the retry is exactly the shape every rules version accepts.
    expect(batchCommits).toEqual([
      [`artifacts/test-app/public/data/calendarFeeds/t1.${token}`, TEAM_PATH],
    ]);
    expect(toast.push).toHaveBeenCalledWith({
      kind: "success",
      title: "Team deleted",
    });
  });

  it("reports a failure it cannot retry around, and keeps the team in the list", async () => {
    // Refused twice: a real refusal, not a rules-version mismatch.
    commitRefusals.push(denied(), denied());
    const first = setup();
    await act(async () => {
      await first.result.current.deleteTeamCmd();
    });
    expect(batchAttempts).toHaveLength(2);
    expect(batchCommits).toEqual([]);
    expect(mockSetDoc).not.toHaveBeenCalled();
    expect(first.toast.push).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "error", title: "Delete failed" }),
    );

    // Anything that is NOT a rules refusal (offline, quota) is not retried in
    // a different shape — that would only drop the tombstone for no reason.
    batchAttempts.length = 0;
    commitRefusals.push(
      Object.assign(new Error("offline"), { code: "unavailable" }),
    );
    const second = setup();
    await act(async () => {
      await second.result.current.deleteTeamCmd();
    });
    expect(batchAttempts).toHaveLength(1);
    expect(second.toast.push).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "error", title: "Delete failed" }),
    );
  });

  it("refuses outright for anyone but the owner — BEFORE any sweep runs", async () => {
    // The sweeps are member-level deletes and they run first; only the last
    // step (the team doc) is owner-only in the rules. A co-head who pressed
    // Delete used to wipe the roster, the schedule and every signup and THEN
    // be told "Delete failed".
    const { result, confirm, toast } = setup({
      teamDataRef: {
        current: {
          ...makeFixture(),
          ownerId: "someone-else",
          members: ["someone-else", "u1"],
          coachRoles: { u1: "head" },
        },
      } as Args["teamDataRef"],
    });
    await act(async () => {
      await result.current.deleteTeamCmd();
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(mockSweepSignups).not.toHaveBeenCalled();
    expect(mockGetDocs).not.toHaveBeenCalled();
    expect(batchAttempts).toEqual([]);
    expect(mockSetDoc).not.toHaveBeenCalled();
    expect(mockBackup).not.toHaveBeenCalled();
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "error",
        title: "Only the team owner can delete this team",
      }),
    );
  });

  it("AWAITS every sweep to completion before deleting the parent doc", async () => {
    // The subcollection delete rules resolve membership with get() on the
    // team doc, so a delete that reaches the server AFTER the parent is gone
    // evaluates get() -> null and is denied permanently — the docs become
    // unreadable and undeletable by any client, with no Admin-SDK path in
    // this app. deleteAllSignupDocs opens with an await getDocs(), so under a
    // 4s report window a still-in-flight read meant ZERO deletes had been
    // enqueued when deleteDoc(team) went out. This must never race again:
    // the parent delete has to wait for all five sweeps.
    let resolveGamesSweep: (() => void) | null = null;
    const gamesSweep = new Promise<number>((res) => {
      resolveGamesSweep = () => res(0);
    });
    mockSweepSignups.mockImplementation(
      (_db: unknown, _a: string, _t: string, key: string) =>
        key === "games" ? gamesSweep : Promise.resolve(0),
    );
    const { result } = setup();
    let done = false;
    // Real macrotask yields, not a couple of microtask ticks: deleteTeamCmd
    // awaits the confirm dialog and the backup before it ever reaches the
    // sweeps, so a microtask-only flush would assert "not yet deleted"
    // trivially and pass even against the buggy version.
    const flush = async () => {
      for (let i = 0; i < 5; i += 1) {
        await new Promise((r) => setTimeout(r, 0));
      }
    };
    await act(async () => {
      const p = result.current.deleteTeamCmd().then(() => {
        done = true;
      });
      await flush();
      // The games sweep is still outstanding -> the team doc MUST NOT be gone.
      expect(mockDeleteDoc).not.toHaveBeenCalled();
      expect(done).toBe(false);
      resolveGamesSweep!();
      await p;
    });
    expect(done).toBe(true);
    // (One commit: the team doc and its public mirror.)
    expect(
      mockDeleteDoc.mock.calls.filter(
        (c: unknown[]) => (c[0] as { path: string }).path === TEAM_PATH,
      ),
    ).toHaveLength(1);
    // ...and the sweeps all landed before it.
    expect(Math.max(...mockSweepSignups.mock.invocationCallOrder)).toBeLessThan(
      mockDeleteDoc.mock.invocationCallOrder[0],
    );
  });

  it("still deletes the team when the sweep fails, and says the records were orphaned", async () => {
    // A client-side sweep is best-effort (no recursive delete without the
    // Admin SDK). Refusing to delete would leave the coach with both the team
    // AND the orphans, so we proceed and report honestly.
    mockSweepSignups.mockRejectedValueOnce(new Error("permission-denied"));
    const { result, toast } = setup();
    await act(async () => {
      await result.current.deleteTeamCmd();
    });
    expect(mockDeleteDoc).toHaveBeenCalled();
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "warn",
        title: "Some team records couldn't be deleted",
      }),
    );
    expect(toast.push).toHaveBeenCalledWith({
      kind: "success",
      title: "Team deleted",
    });
  });

  it("confirms, downloads a snapshot, deletes the team doc, and repoints settings", async () => {
    const { result, args, confirm, toast } = setup();
    await act(async () => {
      await result.current.deleteTeamCmd();
    });
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Permanently delete this team?",
        danger: true,
      }),
    );
    expect(mockBackup).toHaveBeenCalledWith(
      args.teamDataRef.current,
      "t1",
      "snapshot",
    );
    expect(mockDeleteDoc).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "artifacts/test-app/public/data/teams/t1",
      }),
    );
    const [ref, payload, opts] = mockSetDoc.mock.calls[0];
    expect(ref.path).toBe(SETTINGS_PATH);
    expect(payload).toEqual({
      teams: [{ id: "t2", name: "Owls" }],
      activeTeamId: "t2",
    });
    expect(opts).toEqual({ merge: true });
    expect(toast.push).toHaveBeenCalledWith({
      kind: "success",
      title: "Team deleted",
    });
  });

  it("rebuilds the settings list from the SERVER's list, not from local state", async () => {
    // createTeam's hazard in reverse: writing `teams.filter(...)` from a
    // transiently-short local list would drop every team this device hasn't
    // seen, not just the deleted one.
    mockGetDoc.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({
        teams: [
          { id: "t1", name: "Hawks" },
          { id: "t2", name: "Owls" },
          { id: "t3", name: "Jays" },
        ],
      }),
    });
    const { result } = setup(); // local state knows only t1 + t2
    await act(async () => {
      await result.current.deleteTeamCmd();
    });
    expect(mockGetDoc.mock.calls[0][0].path).toBe(SETTINGS_PATH);
    const [, payload] = mockSetDoc.mock.calls[0];
    expect(payload).toEqual({
      teams: [
        { id: "t2", name: "Owls" },
        { id: "t3", name: "Jays" },
      ],
      activeTeamId: "t2",
    });
  });

  it("does nothing when declined, and never even asks for the last team", async () => {
    const { result, confirm } = setup();
    confirm.mockResolvedValueOnce(false);
    await act(async () => {
      await result.current.deleteTeamCmd();
    });
    expect(mockBackup).not.toHaveBeenCalled();
    expect(mockDeleteDoc).not.toHaveBeenCalled();
    expect(mockSetDoc).not.toHaveBeenCalled();
    expect(mockSweepSignups).not.toHaveBeenCalled();
    // Only one team left: guarded before the confirm dialog.
    const single = setup({ teams: [{ id: "t1", name: "Hawks" }] });
    await act(async () => {
      await single.result.current.deleteTeamCmd();
    });
    expect(single.confirm).not.toHaveBeenCalled();
  });
});

describe("leaveTeamCmd", () => {
  it("confirms, removes only this uid via arrayRemove, and repoints settings", async () => {
    const { result, confirm, toast } = setup();
    await act(async () => {
      await result.current.leaveTeamCmd();
    });
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Leave this team?", danger: true }),
    );
    expect(mockUpdateDoc).toHaveBeenCalledTimes(1);
    const [teamRef, patch] = mockUpdateDoc.mock.calls[0];
    expect(teamRef.path).toBe("artifacts/test-app/public/data/teams/t1");
    expect(patch).toEqual({ members: { __arrayRemove: "u1" } });
    const [settingsRef, payload] = mockSetDoc.mock.calls[0];
    expect(settingsRef.path).toBe(SETTINGS_PATH);
    expect(payload).toEqual({
      teams: [{ id: "t2", name: "Owls" }],
      activeTeamId: "t2",
    });
    expect(toast.push).toHaveBeenCalledWith({
      kind: "success",
      title: "Left team",
    });
  });

  it("takes the leaver's own role entry with them — one key, never the roles map", async () => {
    // Left behind, a co-head who walked away still read as "head" in the
    // roles map. The write names exactly two things: this uid out of
    // `members`, and this uid's key out of coachRoles.
    const { result, toast } = setup({
      teamDataRef: {
        current: {
          ...makeFixture(),
          ownerId: "owner",
          members: ["owner", "u1", "u9"],
          coachRoles: { u1: "assistant", u9: "head" },
        },
      } as Args["teamDataRef"],
    });
    await act(async () => {
      await result.current.leaveTeamCmd();
    });
    expect(mockUpdateDoc).toHaveBeenCalledTimes(1);
    const [teamRef, ...fields] = mockUpdateDoc.mock.calls[0];
    expect(teamRef.path).toBe(TEAM_PATH);
    expect(fields).toHaveLength(4);
    expect(fields[0]).toBe("members");
    expect(fields[1]).toEqual({ __arrayRemove: "u1" });
    expect((fields[2] as { segments: string[] }).segments).toEqual([
      "coachRoles",
      "u1",
    ]);
    expect(fields[3]).toEqual({ __deleteField: true });
    expect(toast.push).toHaveBeenCalledWith({
      kind: "success",
      title: "Left team",
    });
  });

  it("falls back to the members-only write when the rules refuse the role cleanup", async () => {
    // Rules that predate the allowance let an assistant change nothing in
    // coachRoles. Leaving must still work: one retry, in the old shape.
    mockUpdateDoc.mockRejectedValueOnce(denied());
    const { result, toast } = setup({
      teamDataRef: {
        current: {
          ...makeFixture(),
          ownerId: "owner",
          members: ["owner", "u1"],
          coachRoles: { u1: "assistant" },
        },
      } as Args["teamDataRef"],
    });
    await act(async () => {
      await result.current.leaveTeamCmd();
    });
    expect(mockUpdateDoc).toHaveBeenCalledTimes(2);
    expect(mockUpdateDoc.mock.calls[1].slice(1)).toEqual([
      { members: { __arrayRemove: "u1" } },
    ]);
    expect(mockSetDoc).toHaveBeenCalledTimes(1);
    expect(toast.push).toHaveBeenCalledWith({
      kind: "success",
      title: "Left team",
    });
  });

  it("does not retry — or touch the team list — when leaving fails for any other reason", async () => {
    mockUpdateDoc.mockRejectedValueOnce(
      Object.assign(new Error("offline"), { code: "unavailable" }),
    );
    const { result, toast } = setup({
      teamDataRef: {
        current: { ...makeFixture(), coachRoles: { u1: "assistant" } },
      } as Args["teamDataRef"],
    });
    await act(async () => {
      await result.current.leaveTeamCmd();
    });
    expect(mockUpdateDoc).toHaveBeenCalledTimes(1);
    expect(mockSetDoc).not.toHaveBeenCalled();
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "error", title: "Could not leave" }),
    );
  });

  it("rebuilds the settings list from the SERVER's list, not from local state", async () => {
    mockGetDoc.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({
        teams: [
          { id: "t1", name: "Hawks" },
          { id: "t2", name: "Owls" },
          { id: "t3", name: "Jays" },
        ],
      }),
    });
    const { result } = setup();
    await act(async () => {
      await result.current.leaveTeamCmd();
    });
    expect(mockGetDoc.mock.calls[0][0].path).toBe(SETTINGS_PATH);
    const [, payload] = mockSetDoc.mock.calls[0];
    expect(payload).toEqual({
      teams: [
        { id: "t2", name: "Owls" },
        { id: "t3", name: "Jays" },
      ],
      activeTeamId: "t2",
    });
  });

  it("keeps the local list when the settings read fails", async () => {
    // A failed read must not wipe the selector — fall back to local state.
    mockGetDoc.mockRejectedValueOnce(new Error("offline"));
    const { result, toast } = setup();
    await act(async () => {
      await result.current.leaveTeamCmd();
    });
    const [, payload] = mockSetDoc.mock.calls[0];
    expect(payload).toEqual({
      teams: [{ id: "t2", name: "Owls" }],
      activeTeamId: "t2",
    });
    expect(toast.push).toHaveBeenCalledWith({
      kind: "success",
      title: "Left team",
    });
  });
});

describe("advanceSeason", () => {
  it("archives the season: wipes schedule state, blanks + archives stats, drops non-returners, reseeds evals", async () => {
    const { result, args, confirm, updateTeam, toast } = setup();
    const fixture = args.teamDataRef.current;
    await act(async () => {
      await result.current.advanceSeason();
    });

    // The duplicate-gate confirm for direct callers.
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Archive Fall 2025?", danger: true }),
    );

    // Safety snapshot downloads BEFORE the irreversible mutation.
    expect(mockBackup).toHaveBeenCalledWith(fixture, "t1", "snapshot");
    expect(mockBackup.mock.invocationCallOrder[0]).toBeLessThan(
      updateTeam.mock.invocationCallOrder[0],
    );

    // One big patch, with the empty-roster wipe guard explicitly waived.
    expect(updateTeam).toHaveBeenCalledTimes(1);
    const [patch, opts] = updateTeam.mock.calls[0];
    // quietFailure: the hook words a rejected advance itself ("Season not
    // advanced … nothing was deleted") instead of the generic revert toast.
    expect(opts).toEqual({ allowEmptyPlayers: true, quietFailure: true });
    expect(patch).toMatchObject({
      currentSeason: "Spring 2026", // Fall → Spring: same season YEAR
      teamAge: "10U", // no age bump on the mid-year advance
      tournaments: [],
      practices: [],
      tryoutSessions: [],
      tryoutsOpen: false,
      gcCalendarUrl: "",
    });
    expect(typeof patch.lastSeasonAdvanceAt).toBe("string");
    // Kid Pitch is still legal at 10U — no self-heal key in the patch.
    expect("pitchingFormat" in patch).toBe(false);
    // Fall → Spring leaves the ledger running (fees cover the Fall–Spring
    // year), so the patch carries no finances at all.
    expect("finances" in patch).toBe(false);
    // The legacy evaluationEvents array key must NEVER reappear in a write.
    expect("evaluationEvents" in patch).toBe(false);
    // games: [] STAYS in the patch (Phase 3a). persistTeam routes the key
    // into per-doc deletes rather than writing the array, so the ratchet is
    // safe — and the optimistic clear is what stops the pitching-format
    // auto-heal (which triggers on the teamAge bump) from finding the
    // outgoing season's games in teamDataRef and writing them all back as
    // subdocs, racing the sweep below.
    expect(patch.games).toEqual([]);
    expect(mockSweepSignups).toHaveBeenCalledWith(
      expect.anything(),
      "test-app",
      "t1",
      "games",
    );
    expect(mockDropLegacyArray).toHaveBeenCalledWith(
      expect.anything(),
      "test-app",
      "t1",
      "games",
    );

    // Roster: the non-returner is dropped; the returner survives with
    // blanked stats, reset status/pitching, and no stale injury status.
    expect(patch.players.map((p: { id: string }) => p.id)).toEqual(["p1"]);
    const ray = patch.players[0];
    expect(ray.playerStatus).toBe("returning");
    expect(ray.stats).toEqual(blankStats());
    expect(ray.pitching).toEqual({ recentPitches: 0, lastPitchDate: null });
    expect("health" in ray).toBe(false);
    // Old stat line archived into pastSeasons with the team context + record.
    expect(ray.pastSeasons).toHaveLength(1);
    expect(ray.pastSeasons[0]).toMatchObject({
      season: "Fall 2025",
      ageGroup: "10U",
      pitchingFormat: "Kid Pitch",
      record: { wins: 1, losses: 0, ties: 0, runsScored: 5, runsAllowed: 3 },
      stats: { ...blankStats(), ab: 10, h: 5 },
    });

    // Head-to-head survives the games wipe as a per-opponent aggregate.
    expect(patch.opponentArchive).toEqual([
      {
        season: "Fall 2025",
        opponent: "Cubs",
        wins: 1,
        losses: 0,
        ties: 0,
        runsFor: 5,
        runsAgainst: 3,
      },
    ]);

    // Eval rounds: the closing season's subcollection docs are deleted and a
    // Preseason seed (carrying Ray's latest grades) is written fresh.
    expect(mockDeleteRound).toHaveBeenCalledWith(
      expect.anything(),
      "test-app",
      "t1",
      "ev1",
    );
    expect(mockSaveRound).toHaveBeenCalledTimes(1);
    expect(mockSaveRound.mock.calls[0][2]).toBe("t1");
    expect(mockSaveRound.mock.calls[0][3]).toMatchObject({
      label: "Preseason",
      seededFromAdvance: true,
      grades: { p1: { approach: 4 } },
    });

    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "success",
        title: "Advanced to Spring 2026",
      }),
    );
  });

  it("destroys the old eval rounds only AFTER the season patch is issued", async () => {
    // The rounds live in a subcollection, so they can't ride the team-doc
    // write. Deleting them first meant a rejected season patch left the
    // coach with the evaluations already gone; the ordering is the only
    // client-side lever (see the comment at the call site).
    const { result, updateTeam } = setup();
    await act(async () => {
      await result.current.advanceSeason();
    });
    expect(updateTeam.mock.invocationCallOrder[0]).toBeLessThan(
      mockDeleteRound.mock.invocationCallOrder[0],
    );
    expect(updateTeam.mock.invocationCallOrder[0]).toBeLessThan(
      mockSaveRound.mock.invocationCallOrder[0],
    );
  });

  it("surfaces a failed round delete and a failed seed instead of swallowing them", async () => {
    mockDeleteRound.mockRejectedValueOnce(new Error("offline"));
    mockSaveRound.mockRejectedValueOnce(new Error("offline"));
    const { result, toast } = setup();
    await act(async () => {
      await result.current.advanceSeason();
    });
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "warn",
        title: "Some old eval rounds are still there",
      }),
    );
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "error",
        title: "Preseason eval seed didn't save",
      }),
    );
    // The season still advanced locally, and the summary toast says the save
    // is in flight rather than promising it landed — updateTeam persists
    // optimistically and can still revert itself.
    const success = (toast.push as jest.Mock).mock.calls
      .map((c) => c[0])
      .find((t) => t.kind === "success");
    expect(success.title).toBe("Advanced to Spring 2026");
    expect(success.message).toMatch(/still syncing/i);
  });

  it("clears tryout signups from BOTH homes AFTER the season patch; interest leads survive", async () => {
    const fixture = makeFixture();
    // The union the provider assembles — migrated subdocs and any legacy
    // stragglers alike. Neither home may be trusted to be the only one.
    (fixture as Record<string, unknown>).tryoutSignups = [
      { id: "ts1", firstName: "Ava" },
      { id: "ts2", firstName: "Mia" },
    ];
    (fixture as Record<string, unknown>).interestSignups = [{ id: "i1" }];
    const { result, updateTeam } = setup({
      teamDataRef: { current: fixture },
    });
    await act(async () => {
      await result.current.advanceSeason();
    });
    // Home 1: the subcollection, swept whole (deleteTeamCmd's precedent) —
    // NOT walked from teamData's ids, which only hold what this client's
    // subscription happened to deliver. Tryouts (and the season's games —
    // Phase 3a) only: interest leads survive.
    expect(
      mockSweepSignups.mock.calls.map((c: unknown[]) => c.slice(1)),
    ).toEqual([
      ["test-app", "t1", "tryoutSignups"],
      ["test-app", "t1", "games"],
    ]);
    // Home 2: the legacy team-doc arrays, removed with deleteField — same
    // two lanes.
    expect(
      mockDropLegacyArray.mock.calls.map((c: unknown[]) => c.slice(1)),
    ).toEqual([
      ["test-app", "t1", "tryoutSignups"],
      ["test-app", "t1", "games"],
    ]);
    // Same ordering contract as the eval-rounds reset: a rejected season
    // patch must not find the signups already destroyed.
    expect(updateTeam.mock.invocationCallOrder[0]).toBeLessThan(
      mockSweepSignups.mock.invocationCallOrder[0],
    );
    expect(updateTeam.mock.invocationCallOrder[0]).toBeLessThan(
      mockDropLegacyArray.mock.invocationCallOrder[0],
    );
  });

  it("never writes the deprecated tryoutSignups array back onto the team doc", async () => {
    // The whole point of clearing the legacy home with deleteField: a
    // `tryoutSignups: []` in this patch would leave the key PRESENT, which is
    // what Phase 1 exists to remove and what an evaluationEvents-shaped rules
    // ratchet rejects outright. The advance must not name the key at all.
    const fixture = makeFixture();
    (fixture as Record<string, unknown>).tryoutSignups = [{ id: "ts1" }];
    const { result, updateTeam } = setup({ teamDataRef: { current: fixture } });
    await act(async () => {
      await result.current.advanceSeason();
    });
    const patch = updateTeam.mock.calls[0][0] as Record<string, unknown>;
    expect(Object.keys(patch)).not.toContain("tryoutSignups");
    // Its sibling legacy array is likewise never named (it was already
    // dropped and IS ratcheted today), and neither is interestSignups, whose
    // standing leads carry into the new season untouched.
    expect(Object.keys(patch)).not.toContain("evaluationEvents");
    expect(Object.keys(patch)).not.toContain("interestSignups");
    // Closing the tryout window is still part of the same patch — that is the
    // rules gate the deprecated public array lane writes through, so the lane
    // shuts in the same write that ends the season.
    expect(patch.tryoutsOpen).toBe(false);
  });

  it("gives up on writes that are only QUEUED offline instead of hanging the page", async () => {
    // Firestore never REJECTS a write that's merely queued in the offline
    // buffer — it just doesn't settle until the device reconnects. Awaiting
    // these sweeps outright pinned AdvanceSeasonPage's busy spinner (it awaits
    // advanceSeason before navigating) for as long as the coach was off the
    // network, which on a ballfield is the normal case.
    vi.useFakeTimers();
    try {
      const fixture = makeFixture();
      (fixture as Record<string, unknown>).tryoutSignups = [{ id: "ts1" }];
      const queuedForever = () => new Promise<void>(() => {});
      mockDeleteRound.mockImplementationOnce(queuedForever);
      mockSaveRound.mockImplementationOnce(queuedForever);
      mockSweepSignups.mockImplementationOnce(queuedForever);
      mockDropLegacyArray.mockImplementationOnce(queuedForever);
      const { result, toast } = setup({ teamDataRef: { current: fixture } });
      let settled = false;
      await act(async () => {
        const advancing = result.current.advanceSeason().then(() => {
          settled = true;
        });
        // Well past the report window; the writes are still unsettled.
        await vi.advanceTimersByTimeAsync(30_000);
        await advancing;
      });
      expect(settled).toBe(true);
      // Nothing actually failed, so nothing is reported failed — the queued
      // writes still land on reconnect.
      const kinds = (toast.push as jest.Mock).mock.calls.map((c) => c[0].kind);
      expect(kinds).not.toContain("warn");
      expect(kinds).not.toContain("error");
      expect(kinds).toContain("success");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["subcollection sweep", () => mockSweepSignups],
    ["legacy array drop", () => mockDropLegacyArray],
  ])(
    "warns when the %s fails instead of swallowing it",
    async (_label, pick) => {
      const fixture = makeFixture();
      (fixture as Record<string, unknown>).tryoutSignups = [
        { id: "ts1" },
        { id: "ts2" },
      ];
      // Either half failing leaves signups behind — a surviving legacy array
      // resurrects them through the provider's union read just as surely as an
      // unswept subdoc does, so both have to be reported.
      pick().mockRejectedValueOnce(new Error("offline"));
      const { result, toast } = setup({ teamDataRef: { current: fixture } });
      await act(async () => {
        await result.current.advanceSeason();
      });
      expect(toast.push).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "warn",
          title: "Some old tryout signups are still there",
        }),
      );
      // The advance itself still completes with its usual summary toast.
      expect(toast.push).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "success",
          title: "Advanced to Spring 2026",
        }),
      );
    },
  );

  it("clears both signup homes even when this client's list looks empty", async () => {
    // teamData's signup array is the provider's UNION, and it reads empty
    // whenever the subcollection subscription hasn't landed (or was denied) on
    // a team whose legacy array is already dropped. Gating the reset on that
    // list would make exactly that client skip the reset and carry last
    // season's families into the new season, so both writes are unconditional.
    const fixture = makeFixture();
    (fixture as Record<string, unknown>).tryoutSignups = [];
    const { result, toast } = setup({ teamDataRef: { current: fixture } });
    await act(async () => {
      await result.current.advanceSeason();
    });
    // One unconditional sweep+drop per reset lane (tryoutSignups + games).
    expect(mockSweepSignups).toHaveBeenCalledTimes(2);
    expect(mockDropLegacyArray).toHaveBeenCalledTimes(2);
    expect(mockSweepSignups.mock.calls[0][3]).toBe("tryoutSignups");
    expect(mockSweepSignups.mock.calls[1][3]).toBe("games");
    // Nothing failed, so nothing is reported failed.
    const kinds = (toast.push as jest.Mock).mock.calls.map((c) => c[0].kind);
    expect(kinds).not.toContain("warn");
  });

  it("destroys NOTHING when the season patch is rejected", async () => {
    // The sweeps used to run straight after the patch was issued. A patch the
    // rules refused (a head whose role was removed on another device, an
    // oversized doc) rolled the season back on screen — with every eval round,
    // tryout signup and game already deleted, and no backup able to restore
    // the first two.
    const fixture = makeFixture();
    (fixture as Record<string, unknown>).tryoutSignups = [{ id: "ts1" }];
    const updateTeam = jest.fn(() => Promise.resolve(false));
    const { result, toast } = setup({
      teamDataRef: { current: fixture },
      updateTeam,
    });
    await act(async () => {
      await result.current.advanceSeason();
    });
    expect(updateTeam).toHaveBeenCalledTimes(1);
    expect(mockDeleteRound).not.toHaveBeenCalled();
    expect(mockSaveRound).not.toHaveBeenCalled();
    expect(mockSweepSignups).not.toHaveBeenCalled();
    expect(mockDropLegacyArray).not.toHaveBeenCalled();
    const pushed = (toast.push as jest.Mock).mock.calls.map((c) => c[0]);
    expect(pushed.map((t) => t.kind)).not.toContain("success");
    const failure = pushed.find((t) => t.kind === "error");
    expect(failure.title).toBe("Season not advanced");
    expect(failure.message).toMatch(/nothing was deleted/i);
    expect(failure.message).toContain("Fall 2025");
  });

  it("treats a persist that THROWS as rejected too", async () => {
    const updateTeam = jest.fn(() => Promise.reject(new Error("boom")));
    const { result, toast } = setup({ updateTeam });
    await act(async () => {
      await result.current.advanceSeason();
    });
    expect(mockDeleteRound).not.toHaveBeenCalled();
    expect(mockSweepSignups).not.toHaveBeenCalled();
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "error", title: "Season not advanced" }),
    );
  });

  it("waits for a slow (offline) season patch: sweeps only once it LANDS, and never on a guess", async () => {
    vi.useFakeTimers();
    try {
      // Queued offline: the persist settles only when the device reconnects.
      let land: (ok: boolean) => void = () => {};
      const updateTeam = jest.fn(
        () =>
          new Promise<boolean>((res) => {
            land = res;
          }),
      );
      const { result, toast } = setup({ updateTeam });
      let settled = false;
      await act(async () => {
        const advancing = result.current.advanceSeason().then(() => {
          settled = true;
        });
        await vi.advanceTimersByTimeAsync(30_000);
        await advancing;
      });
      // The page is not held hostage...
      expect(settled).toBe(true);
      // ...but nothing has been destroyed for a season that has not advanced,
      // and the coach is told the cleanup is still to come.
      expect(mockDeleteRound).not.toHaveBeenCalled();
      expect(mockSweepSignups).not.toHaveBeenCalled();
      expect(mockDropLegacyArray).not.toHaveBeenCalled();
      const pushed = (toast.push as jest.Mock).mock.calls.map((c) => c[0]);
      expect(pushed.map((t) => t.kind)).toEqual(["info"]);
      expect(pushed[0].title).toBe("Advancing to Spring 2026");

      // Back online: the patch lands, and only now do the sweeps run.
      await act(async () => {
        land(true);
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(mockDeleteRound).toHaveBeenCalledTimes(1);
      expect(mockSweepSignups).toHaveBeenCalledTimes(2);
      expect(mockDropLegacyArray).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a slow season patch that is finally REJECTED never sweeps", async () => {
    vi.useFakeTimers();
    try {
      let land: (ok: boolean) => void = () => {};
      const updateTeam = jest.fn(
        () =>
          new Promise<boolean>((res) => {
            land = res;
          }),
      );
      const { result, toast } = setup({ updateTeam });
      await act(async () => {
        const advancing = result.current.advanceSeason();
        await vi.advanceTimersByTimeAsync(30_000);
        await advancing;
      });
      await act(async () => {
        land(false);
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(mockDeleteRound).not.toHaveBeenCalled();
      expect(mockSweepSignups).not.toHaveBeenCalled();
      expect(mockDropLegacyArray).not.toHaveBeenCalled();
      expect(toast.push).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "error",
          title: "Season not advanced",
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("resets what belonged to the closed season: awards, Returning answers, catching log, tryout phase", async () => {
    const fixture = makeFixture() as Record<string, any>;
    fixture.players[0] = {
      ...fixture.players[0],
      // Last year's explicit "yes": kept, next year's planning would open
      // with this kid already confirmed before any family was asked.
      returning: true,
      // Innings caught per game — games that are being deleted.
      catching: { log: [{ date: "2025-09-20", innings: 4 }] },
      pitching: { recentPitches: 55, lastPitchDate: "2025-10-01" },
    };
    fixture.seasonAwards = { mvp: "p1", mostImproved: "__none__" };
    fixture.tryoutsPhase = "completed";
    const { result, updateTeam } = setup({ teamDataRef: { current: fixture } });
    await act(async () => {
      await result.current.advanceSeason();
    });
    const [patch] = updateTeam.mock.calls[0];
    // Manual award picks were decisions about the archived season.
    expect(patch.seasonAwards).toEqual({});
    // A stale "completed" must not label next season's Tryouts tab.
    expect(patch.tryoutsPhase).toBe("intake_closed");
    const ray = patch.players[0];
    expect(ray.id).toBe("p1");
    expect("returning" in ray).toBe(false);
    expect("catching" in ray).toBe(false);
    // (The pitching log beside it was already reset.)
    expect(ray.pitching).toEqual({ recentPitches: 0, lastPitchDate: null });
    // The roster decision itself is untouched: Ray is still on the team.
    expect(ray.playerStatus).toBe("returning");
  });

  it("prunes players who left from the depth chart and the fee exemptions — and nothing else", async () => {
    const fixture = makeFixture() as Record<string, any>;
    // p2 (Leaving Lee) is dropped by this advance; p1 stays.
    fixture.depthChart = { P: ["p2", "p1"], C: ["p2"], SS: ["p1"] };
    fixture.finances = {
      ...fixture.finances,
      feeExemptIds: ["p1", "p2"],
      nextClubFee: 650,
    };
    const { result, updateTeam } = setup({ teamDataRef: { current: fixture } });
    await act(async () => {
      await result.current.advanceSeason();
    });
    const [patch] = updateTeam.mock.calls[0];
    expect(patch.depthChart).toEqual({ P: ["p1"], C: [], SS: ["p1"] });
    // Fall → Spring normally leaves the ledger alone; pruning the exemption
    // sends finances WHOLE (a partial object would have its missing keys
    // deleted by the provider), with everything else exactly as it was.
    expect(patch.finances).toEqual({
      ...fixture.finances,
      feeExemptIds: ["p1"],
    });
  });

  it("leaves the depth chart and finances out of the patch when nobody listed in them left", async () => {
    const fixture = makeFixture() as Record<string, any>;
    fixture.depthChart = { P: ["p1"] };
    fixture.finances = { ...fixture.finances, feeExemptIds: ["p1"] };
    const { result, updateTeam } = setup({ teamDataRef: { current: fixture } });
    await act(async () => {
      await result.current.advanceSeason();
    });
    const [patch] = updateTeam.mock.calls[0];
    expect("depthChart" in patch).toBe(false);
    expect("finances" in patch).toBe(false);
  });

  it("bumps the age tier on Spring → Fall and self-heals a now-illegal pitching format (skipConfirm path)", async () => {
    const { result, confirm, updateTeam } = setup({
      teamDataRef: {
        current: {
          currentSeason: "Spring 2025",
          teamAge: "8U",
          pitchingFormat: "Coach Pitch",
          leagueRuleSet: "USSSA",
          players: [{ id: "p1", name: "Ray" }],
          games: [],
          practices: [],
          tournaments: [],
          tryoutSessions: [],
          tryoutSignups: [],
          evaluationEvents: [],
        },
      },
    });
    await act(async () => {
      await result.current.advanceSeason({ skipConfirm: true });
    });
    expect(confirm).not.toHaveBeenCalled(); // wizard already gated it
    expect(mockBackup).toHaveBeenCalledTimes(1); // snapshot still fires
    const [patch] = updateTeam.mock.calls[0];
    expect(patch.currentSeason).toBe("Fall 2025");
    expect(patch.teamAge).toBe("9U"); // Spring → Fall bumps the tier
    expect(patch.pitchingFormat).toBe("Kid Pitch"); // 9U is always Kid Pitch
    // Nothing meaningful to archive (blank stats, no games/evals): no
    // pastSeasons row is minted, and no eval rounds are touched or seeded.
    expect(patch.players[0].pastSeasons).toEqual([]);
    expect(mockDeleteRound).not.toHaveBeenCalled();
    expect(mockSaveRound).not.toHaveBeenCalled();
  });

  it("bails entirely when the confirm is declined", async () => {
    const { result, confirm, updateTeam, toast } = setup();
    confirm.mockResolvedValueOnce(false);
    await act(async () => {
      await result.current.advanceSeason();
    });
    expect(updateTeam).not.toHaveBeenCalled();
    expect(mockBackup).not.toHaveBeenCalled();
    expect(mockDeleteRound).not.toHaveBeenCalled();
    expect(mockSaveRound).not.toHaveBeenCalled();
    expect(toast.push).not.toHaveBeenCalled();
  });

  it("warns and mutates nothing when the season label is unparseable", async () => {
    const fixture = makeFixture();
    fixture.currentSeason = "Winter 2026"; // only Spring/Fall parse
    const { result, confirm, updateTeam, toast } = setup({
      teamDataRef: { current: fixture },
    });
    await act(async () => {
      await result.current.advanceSeason();
    });
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "warn",
        title: "Cannot determine next season",
      }),
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(updateTeam).not.toHaveBeenCalled();
    expect(mockBackup).not.toHaveBeenCalled();
  });
});

describe("advanceSeason — tournament subs keep their stats", () => {
  const withSub = () => {
    const base: any = makeFixture();
    base.players = [
      ...base.players,
      {
        id: "s1",
        name: "Guest Arm",
        isSub: true,
        subTournamentIds: ["trn1"],
        stats: { ...blankStats(), ab: 6, h: 3 },
        pitching: { recentPitches: 40, lastPitchDate: "2025-09-20" },
        pastSeasons: [],
      },
    ];
    return base;
  };

  const advanceWith = async (teamData: any) => {
    const { result, updateTeam } = setup({
      teamDataRef: { current: teamData } as any,
    });
    await act(async () => {
      await result.current.advanceSeason();
    });
    return updateTeam.mock.calls[0][0];
  };

  it("carries the sub forward instead of deleting them", async () => {
    const patch = await advanceWith(withSub());
    const ids = patch.players.map((p: any) => p.id);
    // Ray returns, Lee was marked not-returning and is dropped, and the sub
    // survives — a guest is never asked the Returning question.
    expect(ids).toContain("s1");
    expect(ids).toContain("p1");
    expect(ids).not.toContain("p2");
  });

  it("archives the sub's season line and resets the live counters", async () => {
    const patch = await advanceWith(withSub());
    const sub = patch.players.find((p: any) => p.id === "s1");
    expect(sub.pastSeasons).toHaveLength(1);
    expect(sub.pastSeasons[0]).toMatchObject({
      season: "Fall 2025",
      stats: expect.objectContaining({ ab: 6, h: 3 }),
    });
    // Same treatment as a roster player: the archive keeps the line, the live
    // stats and pitch counters start the new season clean.
    expect(sub.stats.ab).toBe(0);
    expect(sub.pitching).toEqual({ recentPitches: 0, lastPitchDate: null });
  });

  it("keeps them flagged a sub, not stamped a returning roster player", async () => {
    const patch = await advanceWith(withSub());
    const sub = patch.players.find((p: any) => p.id === "s1");
    expect(sub.isSub).toBe(true);
    expect(sub.playerStatus).toBeUndefined();
    // The tournaments array is wiped by the advance, so the attachment goes
    // stale — which is what makes them inert for next season's games.
    expect(patch.tournaments).toEqual([]);
  });
});

describe("uploadLogo", () => {
  it("downscales the image, saves the data URL, and toasts", async () => {
    const { result, updateTeam, toast } = setup();
    const file = new File(["a".repeat(500)], "logo.png", {
      type: "image/png",
    });
    await act(async () => {
      result.current.uploadLogo({
        target: { files: [file] },
      } as unknown as React.ChangeEvent<HTMLInputElement>);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockDownscale).toHaveBeenCalledWith(file, {
      maxDim: 512,
      targetBytes: 200_000,
    });
    expect(updateTeam).toHaveBeenCalledWith({
      logoUrl: "data:image/webp;base64,tiny",
    });
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "success",
        title: "Logo resized & saved",
      }),
    );
  });
});

describe("callback identity across snapshots (the teamDataRef refactor)", () => {
  it("keeps stable identities when only teamDataRef.current changes, yet reads the fresh data", async () => {
    const { result, rerender, args, updateTeam } = setup();
    const first = { ...result.current };
    // A new Firestore snapshot lands: the ref's CONTENT is replaced, the ref
    // object itself (and every other injected dependency) stays the same.
    const fresh = makeFixture();
    fresh.currentSeason = "Spring 2026";
    args.teamDataRef.current = fresh;
    rerender(args);
    expect(result.current.advanceSeason).toBe(first.advanceSeason);
    expect(result.current.switchTeam).toBe(first.switchTeam);
    expect(result.current.createTeam).toBe(first.createTeam);
    expect(result.current.uploadLogo).toBe(first.uploadLogo);
    expect(result.current.deleteTeamCmd).toBe(first.deleteTeamCmd);
    expect(result.current.leaveTeamCmd).toBe(first.leaveTeamCmd);
    // And the STALE-closure trap is actually avoided: the same advanceSeason
    // instance sees the swapped-in season.
    await act(async () => {
      await result.current.advanceSeason({ skipConfirm: true });
    });
    expect(updateTeam.mock.calls[0][0].currentSeason).toBe("Fall 2026");
  });
});
