import { renderHook, act } from "@testing-library/react";
import { useTournamentCrud } from "./useTournamentCrud";
import { applyTeamOps, makeConfirm, makeToast } from "../test-utils";

const setup = (teamOver: any = {}) => {
  const updateTeamArrays = jest.fn();
  const toast = makeToast();
  const confirm = makeConfirm();
  const teamData = {
    tournaments: [],
    games: [],
    players: [],
    ...teamOver,
  };
  // ONE ref for the hook's lifetime, like the provider's: a test moves
  // `teamDataRef.current` forward to play "the team as it is by the time the
  // coach taps Undo".
  const teamDataRef: { current: any } = { current: teamData };
  const { result } = renderHook(() =>
    useTournamentCrud({
      teamDataRef,
      updateTeamArrays,
      toast,
      confirm,
    }),
  );
  return { result, teamData, teamDataRef, updateTeamArrays, toast, confirm };
};

describe("useTournamentCrud", () => {
  it("addTournament emits an append with a trimmed, clamped name and seedKey", () => {
    const { result, updateTeamArrays } = setup();
    let id: string | null = null;
    act(() => {
      id = result.current.addTournament({
        name: `  ${"x".repeat(80)}  `,
        gameIds: ["g1", "g2"],
        seedKey: "tour-2026-06-06",
      });
    });
    const op = updateTeamArrays.mock.calls[0][0];
    expect(op).toMatchObject({ op: "append", key: "tournaments" });
    expect(op.entries).toHaveLength(1);
    expect(op.entries[0].name).toBe("x".repeat(60));
    expect(op.entries[0].gameIds).toEqual(["g1", "g2"]);
    expect(op.entries[0].seedKey).toBe("tour-2026-06-06");
    expect(op.entries[0].id).toMatch(/^trn/);
    // The returned id lets the creation page navigate to the detail page.
    expect(id).toBe(op.entries[0].id);
  });

  it("addTournament warns and does not persist without a name or games", () => {
    const { result, updateTeamArrays, toast } = setup();
    let first: string | null = "x";
    let second: string | null = "x";
    act(() => {
      first = result.current.addTournament({ name: "  ", gameIds: ["g1"] });
    });
    act(() => {
      second = result.current.addTournament({ name: "Bash", gameIds: [] });
    });
    expect(first).toBeNull();
    expect(second).toBeNull();
    expect(updateTeamArrays).not.toHaveBeenCalled();
    expect(toast.push).toHaveBeenCalledTimes(2);
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "warn" }),
    );
  });

  it("updateTournament renames via mapEntries and drops an emptied name", () => {
    const { result, teamData, updateTeamArrays } = setup({
      tournaments: [{ id: "t1", name: "Old", gameIds: ["g1"] }],
    });
    act(() => result.current.updateTournament("t1", { name: " New Name " }));
    const next = applyTeamOps(teamData, updateTeamArrays.mock.calls[0][0]);
    expect(next.tournaments[0].name).toBe("New Name");

    updateTeamArrays.mockClear();
    act(() => result.current.updateTournament("t1", { name: "   " }));
    // Only key was an emptied name -> nothing to persist.
    expect(updateTeamArrays).not.toHaveBeenCalled();
  });

  it("setPlannedOutings writes one game's plan and preserves the others", () => {
    const { result, teamData, updateTeamArrays } = setup({
      tournaments: [
        {
          id: "t1",
          name: "Bash",
          gameIds: ["g1", "g2"],
          pitchPlan: { g1: [{ playerId: "p9", role: "start" }] },
        },
      ],
    });
    act(() =>
      result.current.setPlannedOutings("t1", "g2", [
        { playerId: "p1", role: "start", plannedPitches: 70 },
        { playerId: "p2", role: "relief" },
      ]),
    );
    const next = applyTeamOps(teamData, updateTeamArrays.mock.calls[0][0]);
    expect(next.tournaments[0].pitchPlan.g1).toEqual([
      { playerId: "p9", role: "start" },
    ]);
    expect(next.tournaments[0].pitchPlan.g2).toHaveLength(2);
    expect(next.tournaments[0].pitchPlan.g2[0]).toMatchObject({
      playerId: "p1",
      plannedPitches: 70,
    });
  });

  it("setPlannedOutings with an empty list removes the game's key (and an empty map)", () => {
    const { result, teamData, updateTeamArrays } = setup({
      tournaments: [
        {
          id: "t1",
          name: "Bash",
          gameIds: ["g1"],
          pitchPlan: { g1: [{ playerId: "p9", role: "start" }] },
        },
      ],
    });
    act(() => result.current.setPlannedOutings("t1", "g1", []));
    const next = applyTeamOps(teamData, updateTeamArrays.mock.calls[0][0]);
    expect(next.tournaments[0].pitchPlan).toBeUndefined();
  });

  it("removeTournament confirms, removes by id, and Undo re-adds exactly that tournament", async () => {
    // (Was "…and Undo restores the snapshot": Undo wrote the whole
    // pre-delete list back, deleting a tournament created since and
    // reverting any pitch plan saved since.)
    const tournaments = [
      { id: "t1", name: "Bash", gameIds: ["g1"] },
      { id: "t2", name: "Classic", gameIds: ["g2"] },
    ];
    const { result, teamData, teamDataRef, updateTeamArrays, toast } = setup({
      tournaments,
    });
    await act(async () => {
      await expect(result.current.removeTournament("t1")).resolves.toBe(true);
    });
    expect(updateTeamArrays).toHaveBeenCalledWith({
      op: "removeById",
      key: "tournaments",
      id: "t1",
    });
    const afterDelete = applyTeamOps(
      teamData,
      updateTeamArrays.mock.calls[0][0],
    );
    const since = {
      ...afterDelete,
      tournaments: [
        // A pitch plan saved on the other tournament since...
        {
          ...afterDelete.tournaments[0],
          pitchPlan: { g2: [{ playerId: "p1", role: "start" }] },
        },
        // ...and a tournament created since.
        { id: "t3", name: "Shootout", gameIds: [] },
      ],
    };
    teamDataRef.current = since;
    const toastArg = (toast.push as jest.Mock).mock.calls[0][0];
    expect(toastArg.action.label).toBe("Undo");
    updateTeamArrays.mockClear();
    toastArg.action.onClick();
    expect(updateTeamArrays.mock.calls[0][0]).toEqual({
      op: "append",
      key: "tournaments",
      entries: [tournaments[0]],
    });
    const restored = applyTeamOps(since, updateTeamArrays.mock.calls[0][0]);
    expect(restored.tournaments.map((t: any) => t.id).sort()).toEqual([
      "t1",
      "t2",
      "t3",
    ]);
    expect(
      restored.tournaments.find((t: any) => t.id === "t2").pitchPlan,
    ).toEqual({ g2: [{ playerId: "p1", role: "start" }] });

    // Already back: nothing more is written.
    teamDataRef.current = restored;
    toastArg.action.onClick();
    expect(updateTeamArrays).toHaveBeenCalledTimes(1);
  });

  it("removeTournament does nothing when the confirm is declined", async () => {
    const { result, updateTeamArrays, confirm } = setup({
      tournaments: [{ id: "t1", name: "Bash", gameIds: [] }],
    });
    (confirm as jest.Mock).mockResolvedValueOnce(false);
    await act(async () => {
      await expect(result.current.removeTournament("t1")).resolves.toBe(false);
    });
    expect(updateTeamArrays).not.toHaveBeenCalled();
  });
});
