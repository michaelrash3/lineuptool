import { vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useImportExportFlows } from "./useImportExportFlows";
import { makeToast } from "../test-utils";

// Backup restore, second half: the per-entry lanes (family submissions,
// evaluation rounds) that a team-doc write cannot carry. Before this, a
// restore silently dropped them — so the file Advance Season downloads "so
// you can undo this" could not undo the two things Advance Season deletes.

vi.mock("../utils/teamBackup", () => ({
  downloadTeamBackup: vi.fn(),
}));

const BACKUP = {
  name: "Hawks",
  players: [{ id: "p1", name: "Sam" }],
  games: [],
  tryoutSignups: [{ id: "s1", playerName: "Ada" }],
  evaluationEvents: [{ id: "r1", evaluatorId: "u1" }],
};

const setup = (opts: {
  updateTeam?: jest.Mock;
  restoreBackupLanes?: jest.Mock;
}) => {
  const updateTeam = opts.updateTeam ?? jest.fn();
  const toast = makeToast();
  const confirm = jest.fn().mockResolvedValue(true);
  const { result } = renderHook(() =>
    useImportExportFlows({
      teamDataRef: { current: { players: [], games: [] } },
      updateTeam,
      updateTeamArrays: jest.fn(),
      activeTeamId: "t1",
      toast,
      confirm,
      restoreBackupLanes: opts.restoreBackupLanes,
    }),
  );
  const run = (data: unknown) => {
    const file = new File([JSON.stringify(data)], "backup.json", {
      type: "application/json",
    });
    void result.current.importBackup({
      target: { files: [file], value: "" },
    } as any);
  };
  return { run, updateTeam, toast, confirm };
};

describe("importBackup — lanes outside the team doc", () => {
  it("hands the WHOLE file to the lane restore once the team write is persisted", async () => {
    const restoreBackupLanes = jest.fn().mockResolvedValue({
      ok: true,
      message: "Brought back 1 tryout signup and 1 evaluation round.",
    });
    const updateTeam = jest.fn().mockResolvedValue(true);
    const { run, toast } = setup({ updateTeam, restoreBackupLanes });
    run(BACKUP);
    await waitFor(() => expect(restoreBackupLanes).toHaveBeenCalledTimes(1));
    // The team-doc patch is sanitized (those keys can never be written back
    // onto the doc) ...
    const patch = updateTeam.mock.calls[0][0];
    expect("tryoutSignups" in patch).toBe(false);
    expect("evaluationEvents" in patch).toBe(false);
    // ... but the lane restore gets the file as it was, entries and all.
    const handed = restoreBackupLanes.mock.calls[0][0];
    expect(handed.tryoutSignups).toEqual(BACKUP.tryoutSignups);
    expect(handed.evaluationEvents).toEqual(BACKUP.evaluationEvents);
    await waitFor(() =>
      expect(toast.push).toHaveBeenCalledWith({
        kind: "success",
        title: "Signups and evaluations restored",
        message: "Brought back 1 tryout signup and 1 evaluation round.",
      }),
    );
  });

  it("does NOT touch the lanes when the team write was rejected", async () => {
    // A restore the rules refused (an assistant, a stale session) is reverted
    // by updateTeam; writing the lanes anyway would half-apply the file.
    const restoreBackupLanes = jest.fn();
    const updateTeam = jest.fn().mockResolvedValue(false);
    const { run } = setup({ updateTeam, restoreBackupLanes });
    run(BACKUP);
    await waitFor(() => expect(updateTeam).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(restoreBackupLanes).not.toHaveBeenCalled();
  });

  it("tells the coach plainly what was NOT restored, and keeps it on screen", async () => {
    const message =
      "Brought back 1 tryout signup. Not restored: 2 evaluation rounds entered by other coaches. Each coach's grades can only be saved from their own account, so they need to restore this same file while signed in.";
    const restoreBackupLanes = jest
      .fn()
      .mockResolvedValue({ ok: false, message });
    const { run, toast } = setup({
      updateTeam: jest.fn().mockResolvedValue(true),
      restoreBackupLanes,
    });
    run(BACKUP);
    await waitFor(() =>
      expect(toast.push).toHaveBeenCalledWith({
        kind: "warn",
        title: "Part of the backup was not restored",
        message,
        duration: 0,
      }),
    );
  });

  it("says so when the lane restore itself blows up", async () => {
    const restoreBackupLanes = jest.fn().mockRejectedValue(new Error("boom"));
    const { run, toast } = setup({
      updateTeam: jest.fn().mockResolvedValue(true),
      restoreBackupLanes,
    });
    run(BACKUP);
    await waitFor(() =>
      expect(toast.push).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "warn",
          title: "Part of the backup was not restored",
          duration: 0,
        }),
      ),
    );
  });

  it("stays quiet when there was nothing outside the team doc to restore", async () => {
    const restoreBackupLanes = jest.fn().mockResolvedValue(null);
    const { run, toast } = setup({
      updateTeam: jest.fn().mockResolvedValue(true),
      restoreBackupLanes,
    });
    run({ players: [], games: [] });
    await waitFor(() => expect(restoreBackupLanes).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect((toast.push as jest.Mock).mock.calls.map((c) => c[0].title)).toEqual(
      ["Backup restored"],
    );
  });

  it("still restores the lanes when updateTeam reports nothing (older call shape)", async () => {
    const restoreBackupLanes = jest.fn().mockResolvedValue(null);
    const { run } = setup({ updateTeam: jest.fn(), restoreBackupLanes });
    run(BACKUP);
    await waitFor(() => expect(restoreBackupLanes).toHaveBeenCalledTimes(1));
  });

  it("tells the coach up front that signups and evaluations come back too", async () => {
    const { run, confirm } = setup({
      updateTeam: jest.fn().mockResolvedValue(true),
      restoreBackupLanes: jest.fn().mockResolvedValue(null),
    });
    run(BACKUP);
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(confirm.mock.calls[0][0].message).toContain(
      "brings back any signups, parent forms and evaluation rounds in the file that the team no longer has",
    );
  });
});
