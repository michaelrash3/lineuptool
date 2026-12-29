import { vi } from "vitest";
import {
  BACKUP_SIGNUP_LANES,
  backupLanePlanIsEmpty,
  describeBackupLaneRestore,
  downloadTeamBackup,
  planBackupLaneRestore,
  runBackupLaneRestore,
  type BackupLaneCurrent,
} from "./teamBackup";
import { getLocalDateString } from "../constants/ui";

const mockUpsertSignupDoc = vi.fn();
const mockSaveEvalRound = vi.fn();
vi.mock("./tryoutSignupDocs", () => ({
  upsertSignupDoc: (...a: unknown[]) => mockUpsertSignupDoc(...a),
}));
vi.mock("./evalRounds", () => ({
  saveEvalRound: (...a: unknown[]) => mockSaveEvalRound(...a),
}));

describe("downloadTeamBackup", () => {
  let origCreate: unknown;
  let origRevoke: unknown;
  let anchor: HTMLAnchorElement | null;

  beforeEach(() => {
    origCreate = (URL as unknown as { createObjectURL: unknown })
      .createObjectURL;
    origRevoke = (URL as unknown as { revokeObjectURL: unknown })
      .revokeObjectURL;
    (URL as unknown as { createObjectURL: unknown }).createObjectURL = jest.fn(
      () => "blob:test",
    );
    (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL =
      jest.fn();
    anchor = null;
    const realCreate = document.createElement.bind(document);
    jest
      .spyOn(document, "createElement")
      .mockImplementation((tag: string, ...rest: unknown[]) => {
        const el = realCreate(tag as any, ...(rest as []));
        if (tag === "a") {
          anchor = el as HTMLAnchorElement;
          (el as HTMLAnchorElement).click = jest.fn();
        }
        return el;
      });
  });

  afterEach(() => {
    (URL as unknown as { createObjectURL: unknown }).createObjectURL =
      origCreate;
    (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL =
      origRevoke;
    (
      document.createElement as unknown as { mockRestore?: () => void }
    ).mockRestore?.();
  });

  it("downloads a snapshot file named for the team + date", () => {
    downloadTeamBackup({ players: [] }, "t1", "snapshot");
    expect(
      (URL as unknown as { createObjectURL: ReturnType<typeof jest.fn> })
        .createObjectURL,
    ).toHaveBeenCalledTimes(1);
    expect(anchor).not.toBeNull();
    expect(anchor!.download).toBe(
      `lineup-snapshot-t1-${getLocalDateString()}.json`,
    );
    expect(anchor!.click).toHaveBeenCalledTimes(1);
  });

  it("keeps the blob URL alive while the browser starts the download", () => {
    // Revoking in the same tick as the click handed Safari and Firefox a dead
    // URL: the "safety copy" taken before Advance Season saved nothing.
    vi.useFakeTimers();
    try {
      const revoke = (
        URL as unknown as { revokeObjectURL: ReturnType<typeof jest.fn> }
      ).revokeObjectURL;
      downloadTeamBackup({ players: [] }, "t1", "snapshot");
      expect(anchor!.click).toHaveBeenCalledTimes(1);
      expect(revoke).not.toHaveBeenCalled();
      vi.advanceTimersByTime(5_000);
      expect(revoke).not.toHaveBeenCalled();
      vi.advanceTimersByTime(60_000);
      expect(revoke).toHaveBeenCalledWith("blob:test");
    } finally {
      vi.useRealTimers();
    }
  });

  it("clicks the anchor while it is in the document, then removes it", () => {
    let attachedAtClick = false;
    const realCreate = (
      document.createElement as unknown as {
        getMockImplementation: () => (tag: string) => HTMLElement;
      }
    ).getMockImplementation();
    jest.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const el = realCreate(tag);
      if (tag === "a") {
        (el as HTMLAnchorElement).click = jest.fn(() => {
          attachedAtClick = el.isConnected;
        });
      }
      return el;
    }) as typeof document.createElement);
    downloadTeamBackup({}, "t1");
    expect(attachedAtClick).toBe(true);
    expect(document.querySelector("a[download]")).toBeNull();
  });

  it("defaults to the 'backup' label and tolerates a missing team id", () => {
    downloadTeamBackup({}, null);
    expect(anchor!.download).toBe(
      `lineup-backup-team-${getLocalDateString()}.json`,
    );
  });

  it("no-ops without throwing when Blob URLs are unavailable", () => {
    (URL as unknown as { createObjectURL: unknown }).createObjectURL =
      undefined;
    expect(() => downloadTeamBackup({}, "t1")).not.toThrow();
    expect(anchor).toBeNull();
  });
});

describe("restoring the per-entry lanes from a backup", () => {
  const nothingYet: BackupLaneCurrent = {
    signups: {
      tryoutSignups: [],
      interestSignups: [],
      playerInfoSubmissions: [],
      availabilitySubmissions: [],
    },
    evalRounds: [],
  };

  beforeEach(() => {
    mockUpsertSignupDoc.mockReset().mockResolvedValue(undefined);
    mockSaveEvalRound.mockReset().mockResolvedValue(undefined);
  });

  it("plans every signup the file has that the team no longer does", () => {
    // The Advance Season case: the lane was swept, the file still has it.
    const plan = planBackupLaneRestore(
      {
        tryoutSignups: [
          { id: "s1", playerName: "Ada" },
          { id: "s2", playerName: "Bea" },
        ],
        availabilitySubmissions: [{ id: "a1", playerId: "p1" }],
      },
      nothingYet,
      "u1",
    );
    expect(plan.signups.tryoutSignups.map((e) => e.id)).toEqual(["s1", "s2"]);
    expect(plan.signups.availabilitySubmissions.map((e) => e.id)).toEqual([
      "a1",
    ]);
    expect(plan.unknownLanes).toEqual([]);
    expect(backupLanePlanIsEmpty(plan)).toBe(false);
  });

  it("never plans an entry that still exists — a restore must not overwrite newer data", () => {
    const plan = planBackupLaneRestore(
      {
        tryoutSignups: [
          { id: "s1", playerName: "stale copy" },
          { id: "s2", playerName: "Bea" },
        ],
        evaluationEvents: [
          { id: "r1", evaluatorId: "u1", grades: { p1: { hitting: 1 } } },
        ],
      },
      {
        ...nothingYet,
        signups: { ...nothingYet.signups, tryoutSignups: [{ id: "s1" }] },
        evalRounds: [{ id: "r1" }],
      },
      "u1",
    );
    expect(plan.signups.tryoutSignups.map((e) => e.id)).toEqual(["s2"]);
    expect(plan.evalRounds).toEqual([]);
  });

  it("restores only the caller's own evaluation rounds and counts the rest", () => {
    // The rules stamp a round with the account that creates it; a round
    // stamped with another account cannot be written from this one and must
    // not be re-stamped.
    const plan = planBackupLaneRestore(
      {
        evaluationEvents: [
          { id: "r1", evaluatorId: "u1" },
          { id: "r2", evaluatorId: "old-account" },
          { id: "r3" },
        ],
      },
      nothingYet,
      "u1",
    );
    expect(plan.evalRounds.map((r) => r.id)).toEqual(["r1"]);
    expect(plan.evalRounds[0].evaluatorId).toBe("u1");
    expect(plan.otherAccountRounds).toBe(2);
  });

  it("leaves assistant rounds out entirely — not restored, not counted", () => {
    const plan = planBackupLaneRestore(
      {
        evaluationEvents: [
          { id: "r1", evaluatorId: "u1", coachRole: "Head" },
          { id: "r2", evaluatorId: "asst", coachRole: "Assistant" },
          // Even one stamped with the caller's own uid.
          { id: "r3", evaluatorId: "u1", coachRole: "Assistant" },
        ],
      },
      nothingYet,
      "u1",
    );
    expect(plan.evalRounds.map((r) => r.id)).toEqual(["r1"]);
    expect(plan.otherAccountRounds).toBe(0);
    // A file holding nothing but assistant rounds plans nothing at all.
    const onlyAssistants = planBackupLaneRestore(
      {
        evaluationEvents: [
          { id: "r2", evaluatorId: "asst", coachRole: "Assistant" },
        ],
      },
      { ...nothingYet, evalRounds: null },
      "u1",
    );
    expect(backupLanePlanIsEmpty(onlyAssistants)).toBe(true);
  });

  it("skips a lane whose current contents are unknown, and says so", () => {
    const plan = planBackupLaneRestore(
      {
        tryoutSignups: [{ id: "s1" }],
        evaluationEvents: [{ id: "r1", evaluatorId: "u1" }],
      },
      {
        signups: { ...nothingYet.signups, tryoutSignups: null },
        evalRounds: null,
      },
      "u1",
    );
    expect(plan.signups.tryoutSignups).toEqual([]);
    expect(plan.evalRounds).toEqual([]);
    expect(plan.unknownLanes).toEqual(["tryoutSignups", "evaluationEvents"]);
  });

  it("ignores entries that cannot be a document, and duplicate ids", () => {
    const plan = planBackupLaneRestore(
      {
        tryoutSignups: [
          null,
          "nope",
          { playerName: "no id" },
          { id: "a/b" },
          { id: "" },
          { id: "__reserved__" },
          { id: "s1", n: 1 },
          { id: "s1", n: 2 },
        ],
        interestSignups: "not an array",
      },
      nothingYet,
      "u1",
    );
    expect(plan.signups.tryoutSignups).toEqual([{ id: "s1", n: 1 }]);
    expect(plan.signups.interestSignups).toEqual([]);
  });

  it("a backup with no lane entries plans nothing", () => {
    const plan = planBackupLaneRestore(
      { name: "Hawks", players: [] },
      nothingYet,
      "u1",
    );
    expect(backupLanePlanIsEmpty(plan)).toBe(true);
    expect(
      describeBackupLaneRestore(plan, {
        restored: {
          tryoutSignups: 0,
          interestSignups: 0,
          playerInfoSubmissions: 0,
          availabilitySubmissions: 0,
          evaluationEvents: 0,
        },
        failed: 0,
      }),
    ).toBeNull();
  });

  it("writes each planned entry through the per-doc helpers and counts failures", async () => {
    const plan = planBackupLaneRestore(
      {
        tryoutSignups: [{ id: "s1" }, { id: "s2" }],
        interestSignups: [{ id: "i1" }],
        evaluationEvents: [
          { id: "r1", evaluatorId: "u1" },
          { id: "r2", evaluatorId: "other" },
        ],
      },
      nothingYet,
      "u1",
    );
    mockUpsertSignupDoc.mockImplementation(
      (_db: unknown, _app: unknown, _team: unknown, _lane: unknown, e: any) =>
        e.id === "s2" ? Promise.reject(new Error("denied")) : Promise.resolve(),
    );
    const db = {} as never;
    const result = await runBackupLaneRestore(db, "app", "t1", plan);
    expect(mockUpsertSignupDoc).toHaveBeenCalledTimes(3);
    expect(mockUpsertSignupDoc).toHaveBeenCalledWith(
      db,
      "app",
      "t1",
      "tryoutSignups",
      { id: "s1" },
    );
    expect(mockSaveEvalRound).toHaveBeenCalledTimes(1);
    expect(mockSaveEvalRound).toHaveBeenCalledWith(db, "app", "t1", {
      id: "r1",
      evaluatorId: "u1",
    });
    expect(result.restored.tryoutSignups).toBe(1);
    expect(result.restored.interestSignups).toBe(1);
    expect(result.restored.evaluationEvents).toBe(1);
    expect(result.failed).toBe(1);

    const said = describeBackupLaneRestore(plan, result)!;
    expect(said.ok).toBe(false);
    expect(said.message).toContain(
      "Brought back 1 tryout signup, 1 interest signup and 1 evaluation round.",
    );
    expect(said.message).toContain("1 entry could not be saved");
    expect(said.message).toContain(
      "Not restored: 1 evaluation round entered from a different account",
    );
  });

  it("covers every family-submission lane", () => {
    expect([...BACKUP_SIGNUP_LANES].sort()).toEqual([
      "availabilitySubmissions",
      "interestSignups",
      "playerInfoSubmissions",
      "tryoutSignups",
    ]);
  });
});
