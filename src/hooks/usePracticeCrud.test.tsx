import { renderHook, act } from "@testing-library/react";
import { usePracticeCrud } from "./usePracticeCrud";
import { applyTeamOps, makeConfirm, makeToast } from "../test-utils";
import { DEFAULT_DRILL_LIBRARY } from "../constants/ui";

const setup = (teamOver: any = {}) => {
  const updateTeam = jest.fn();
  const updateTeamArrays = jest.fn();
  const toast = makeToast();
  const confirm = makeConfirm();
  const teamData = {
    practices: [],
    players: [],
    ...teamOver,
  };
  // ONE ref for the hook's lifetime, like the provider's: a test moves
  // `teamDataRef.current` forward to play "the team as it is by the time the
  // coach taps Undo".
  const teamDataRef: { current: any } = { current: teamData };
  const { result } = renderHook(() =>
    usePracticeCrud({
      teamDataRef,
      updateTeam,
      updateTeamArrays,
      toast,
      confirm,
    }),
  );
  return {
    result,
    teamData,
    teamDataRef,
    updateTeam,
    updateTeamArrays,
    toast,
    confirm,
  };
};

describe("usePracticeCrud — practices", () => {
  it("addPractice emits an append with a scheduled practice and empty agenda", () => {
    const { result, updateTeamArrays } = setup();
    act(() =>
      result.current.addPractice({
        date: "2026-05-01",
        location: " Cage ",
        environment: "indoor",
      }),
    );
    const op = updateTeamArrays.mock.calls[0][0];
    expect(op).toMatchObject({ op: "append", key: "practices" });
    expect(op.entries).toHaveLength(1);
    expect(op.entries[0]).toMatchObject({
      date: "2026-05-01",
      location: "Cage",
      environment: "indoor",
      status: "scheduled",
      drills: [],
    });
  });

  it("addPractice warns and does not persist without a date", () => {
    const { result, updateTeamArrays, toast } = setup();
    act(() => result.current.addPractice({ date: "" }));
    expect(updateTeamArrays).not.toHaveBeenCalled();
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "warn" }),
    );
  });

  it("updatePractice patches one practice via mapEntries", () => {
    const { result, teamData, updateTeamArrays } = setup({
      practices: [{ id: "p1", date: "2026-05-01" }],
    });
    act(() => result.current.updatePractice("p1", { location: "Field 2" }));
    const op = updateTeamArrays.mock.calls[0][0];
    expect(op).toMatchObject({ op: "mapEntries", key: "practices" });
    expect(applyTeamOps(teamData, op).practices[0]).toMatchObject({
      id: "p1",
      location: "Field 2",
    });
  });

  it("removePractice emits removeById and offers undo, gated by confirm", async () => {
    const { result, updateTeamArrays, confirm } = setup({
      practices: [{ id: "p1", date: "2026-05-01" }],
    });
    confirm.mockResolvedValueOnce(false);
    await act(async () => result.current.removePractice("p1"));
    expect(updateTeamArrays).not.toHaveBeenCalled(); // declined

    await act(async () => result.current.removePractice("p1"));
    expect(updateTeamArrays.mock.calls[0][0]).toEqual({
      op: "removeById",
      key: "practices",
      id: "p1",
    });
  });

  it("Undo re-adds the deleted practice — and nothing it writes can remove or revert another", async () => {
    // Undo used to write the pre-delete practices list back whole: a
    // practice added on another device while the toast was up was deleted, and
    // attendance saved since on any other practice was reverted.
    const { result, teamData, teamDataRef, updateTeamArrays, toast } = setup({
      practices: [
        { id: "p1", date: "2026-05-01", attendance: { a: true } },
        { id: "p2", date: "2026-05-03", attendance: {} },
      ],
    });
    await act(async () => result.current.removePractice("p1"));
    const afterDelete = applyTeamOps(
      teamData,
      updateTeamArrays.mock.calls[0][0],
    );
    const since = {
      ...afterDelete,
      practices: [
        // Attendance taken at the other practice since...
        { ...afterDelete.practices[0], attendance: { a: true, b: false } },
        // ...and a new practice scheduled.
        { id: "p3", date: "2026-05-08" },
      ],
    };
    teamDataRef.current = since;
    const undo = (toast.push as jest.Mock).mock.calls[0][0].action;
    expect(undo.label).toBe("Undo");
    act(() => undo.onClick());
    // One append of exactly the practice that was deleted.
    expect(updateTeamArrays.mock.calls[1][0]).toEqual({
      op: "append",
      key: "practices",
      entries: [{ id: "p1", date: "2026-05-01", attendance: { a: true } }],
    });
    const restored = applyTeamOps(since, updateTeamArrays.mock.calls[1][0]);
    expect(restored.practices.map((p: any) => p.id).sort()).toEqual([
      "p1",
      "p2",
      "p3",
    ]);
    expect(
      restored.practices.find((p: any) => p.id === "p2").attendance,
    ).toEqual({ a: true, b: false });

    // Already back (tapped twice, or the delete never landed): no write.
    teamDataRef.current = restored;
    act(() => undo.onClick());
    expect(updateTeamArrays).toHaveBeenCalledTimes(2);
  });
});

describe("usePracticeCrud — drill library", () => {
  it("addDrillToLibrary appends to the seed library on first edit", () => {
    const { result, updateTeam } = setup(); // no stored library
    act(() =>
      result.current.addDrillToLibrary({
        name: " Bunt defense ",
        category: "Fielding",
        defaultMinutes: 12,
        environment: "outdoor",
      }),
    );
    const lib = updateTeam.mock.calls[0][0].drillLibrary;
    // Seed is preserved, the new drill is appended (trimmed, with an id).
    expect(lib).toHaveLength(DEFAULT_DRILL_LIBRARY.length + 1);
    expect(lib[lib.length - 1]).toMatchObject({
      name: "Bunt defense",
      category: "Fielding",
      defaultMinutes: 12,
      environment: "outdoor",
    });
    expect(lib[lib.length - 1].id).toEqual(expect.any(String));
  });

  it("addDrillToLibrary warns and does not persist without a name", () => {
    const { result, updateTeam, toast } = setup();
    act(() =>
      result.current.addDrillToLibrary({ name: "  ", category: "Hitting" }),
    );
    expect(updateTeam).not.toHaveBeenCalled();
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "warn" }),
    );
  });

  it("removeDrillFromLibrary drops the matching drill, keeping the rest", () => {
    const library = [
      { id: "d1", name: "Tee", category: "Hitting" },
      { id: "d2", name: "Relays", category: "Fielding" },
    ];
    const { result, updateTeam } = setup({ drillLibrary: library });
    act(() => result.current.removeDrillFromLibrary("d1"));
    expect(updateTeam.mock.calls[0][0].drillLibrary).toEqual([
      { id: "d2", name: "Relays", category: "Fielding" },
    ]);
  });

  it("updateDrillInLibrary patches a single drill in place", () => {
    const library = [
      { id: "d1", name: "Tee", category: "Hitting", defaultMinutes: 10 },
    ];
    const { result, updateTeam } = setup({ drillLibrary: library });
    act(() =>
      result.current.updateDrillInLibrary("d1", { defaultMinutes: 20 }),
    );
    expect(updateTeam.mock.calls[0][0].drillLibrary[0]).toMatchObject({
      id: "d1",
      name: "Tee",
      defaultMinutes: 20,
    });
  });
});
