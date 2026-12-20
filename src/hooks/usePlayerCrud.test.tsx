import { renderHook, act } from "@testing-library/react";
import { vi } from "vitest";

// Stub the subcollection writer so the eval-grade-strip describe below runs
// without a real Firestore. The main describes pass no db/appId/teamId, so
// the per-doc strip is skipped there.
vi.mock("../utils/evalRounds", () => ({
  saveEvalRound: vi.fn(() => Promise.resolve()),
}));
import { saveEvalRound } from "../utils/evalRounds";
import { usePlayerCrud } from "./usePlayerCrud";
import { applyTeamOps, makeConfirm, makeToast } from "../test-utils";

const setup = (teamOver: any = {}, handles: any = {}) => {
  const updateTeamArrays = jest.fn();
  const toast = makeToast();
  const confirm = makeConfirm();
  const teamData = {
    players: [],
    games: [],
    evaluationEvents: [],
    ...teamOver,
  };
  // ONE ref for the hook's lifetime, like the provider's: a test moves
  // `teamDataRef.current` forward to play "the team as it is by the time the
  // coach taps Undo".
  const teamDataRef: { current: any } = { current: teamData };
  const { result } = renderHook(() =>
    usePlayerCrud({
      teamDataRef,
      updateTeamArrays,
      toast,
      confirm,
      ...handles,
    }),
  );
  return { result, teamData, teamDataRef, updateTeamArrays, toast, confirm };
};

describe("usePlayerCrud", () => {
  it("addPlayer emits an append (concurrency-safe) with defaults and returns the id", () => {
    const { result, updateTeamArrays } = setup();
    let id = "";
    act(() => {
      id = result.current.addPlayer({ name: " Ava " });
    });
    const op = updateTeamArrays.mock.calls[0][0];
    expect(op).toMatchObject({ op: "append", key: "players" });
    expect(op.entries).toHaveLength(1);
    expect(op.entries[0]).toMatchObject({
      id,
      name: "Ava",
      bats: "R",
      throws: "R",
      present: true,
    });
    expect(op.entries[0].pitching).toEqual({
      recentPitches: 0,
      lastPitchDate: null,
    });
  });

  it("updatePlayer merges shallow updates via mapEntries", () => {
    const { result, teamData, updateTeamArrays } = setup({
      players: [{ id: "p1", name: "Ava", number: "1" }],
    });
    act(() => result.current.updatePlayer("p1", { number: "9" }));
    const op = updateTeamArrays.mock.calls[0][0];
    expect(op).toMatchObject({ op: "mapEntries", key: "players" });
    expect(applyTeamOps(teamData, op).players[0]).toMatchObject({
      id: "p1",
      name: "Ava",
      number: "9",
    });
  });

  it("updatePlayerNested merges into a nested key", () => {
    const { result, teamData, updateTeamArrays } = setup({
      players: [
        {
          id: "p1",
          name: "Ava",
          pitching: { recentPitches: 0, lastPitchDate: null },
        },
      ],
    });
    act(() =>
      result.current.updatePlayerNested("p1", "pitching", {
        recentPitches: 30,
      }),
    );
    const next = applyTeamOps(teamData, updateTeamArrays.mock.calls[0][0]);
    expect(next.players[0].pitching).toEqual({
      recentPitches: 30,
      lastPitchDate: null,
    });
  });

  describe("removePlayer", () => {
    const team = {
      players: [
        { id: "p1", name: "Ava" },
        { id: "p2", name: "Mia" },
      ],
      games: [
        {
          id: "g1",
          lineup: [{ P: { id: "p1" }, BENCH: [{ id: "p2" }] }],
          battingLineup: [{ id: "p1" }, { id: "p2" }],
          attendance: { p1: true, p2: false },
          pitchCounts: { p1: 20 },
        },
      ],
      evaluationEvents: [
        { id: "e1", grades: { p1: { hit: 3 }, p2: { hit: 4 } } },
      ],
    };

    // Games as Firestore would hold them (slimmed lineup slots).
    const asStored = (games: any[]) =>
      applyTeamOps(
        { games },
        { op: "mapEntries", key: "games", map: (items: any[]) => items },
      ).games;

    it("does nothing when the confirm is declined", async () => {
      const { result, updateTeamArrays, confirm } = setup(team);
      confirm.mockResolvedValueOnce(false);
      await act(async () => result.current.removePlayer("p1"));
      expect(updateTeamArrays).not.toHaveBeenCalled();
    });

    it("emits ONE atomic op list — removeById + games mapEntries, and NEVER an evaluationEvents array op", async () => {
      // Eval rounds live per-doc in the evalRounds subcollection; writing the
      // subcollection-derived rounds back to the shared doc would resurrect
      // scoped data onto it (and recreate the dropped legacy field, which the
      // rules reject).
      const { result, teamData, updateTeamArrays } = setup(team);
      await act(async () => result.current.removePlayer("p1"));
      expect(updateTeamArrays).toHaveBeenCalledTimes(1);
      const ops = updateTeamArrays.mock.calls[0][0];
      expect(ops.map((u: any) => [u.op, u.key])).toEqual([
        ["removeById", "players"],
        ["mapEntries", "games"],
      ]);
      const next = applyTeamOps(teamData, ops);
      expect(next.players.map((p: any) => p.id)).toEqual(["p2"]);
      expect(next.games[0].lineup[0].P).toBeNull();
      expect(next.games[0].battingLineup.map((p: any) => p.id)).toEqual(["p2"]);
      expect(next.games[0].attendance).toEqual({ p2: false });
      expect(next.games[0].pitchCounts).toEqual({});
    });

    it("Undo puts the player back everywhere the removal took them out", async () => {
      // (Was "Undo restores the roster and games snapshots": it asserted the
      // same end state, but by writing the pre-delete arrays back whole —
      // see the next test for what that cost.)
      const { result, teamData, teamDataRef, updateTeamArrays, toast } =
        setup(team);
      await act(async () => result.current.removePlayer("p1"));
      const undo = (toast.push as jest.Mock).mock.calls[0][0].action;
      expect(undo.label).toBe("Undo");
      const afterDelete = applyTeamOps(
        teamData,
        updateTeamArrays.mock.calls[0][0],
      );
      teamDataRef.current = afterDelete;
      act(() => undo.onClick());
      const undoOps = updateTeamArrays.mock.calls[1][0];
      // The roster row comes back as an APPEND of that one player, and the
      // games as a per-game map — neither can remove anything.
      expect(undoOps.map((u: any) => [u.op, u.key])).toEqual([
        ["append", "players"],
        ["mapEntries", "games"],
      ]);
      expect(undoOps[0].entries).toEqual([{ id: "p1", name: "Ava" }]);
      const restored = applyTeamOps(afterDelete, undoOps);
      expect(restored.players.map((p: any) => p.id).sort()).toEqual([
        "p1",
        "p2",
      ]);
      // Every field the removal touched is back to what it was (compared in
      // the stored shape — games are slimmed on the way to Firestore).
      expect(restored.games).toEqual(asStored(team.games));
    });

    it("Undo never deletes or reverts what happened since the removal", async () => {
      // The toast stays up for ten seconds, and edits keep arriving from
      // another device.
      // Undo used to write the pre-delete players and games arrays back
      // whole: a player added since was deleted, a game added since was
      // dropped, and every game went back to how it looked before.
      const { result, teamData, teamDataRef, updateTeamArrays, toast } =
        setup(team);
      await act(async () => result.current.removePlayer("p1"));
      const afterDelete = applyTeamOps(
        teamData,
        updateTeamArrays.mock.calls[0][0],
      );
      const since = {
        ...afterDelete,
        // Another device added a player...
        players: [...afterDelete.players, { id: "p3", name: "Zoe" }],
        games: [
          {
            ...afterDelete.games[0],
            // ...entered the score...
            status: "final",
            teamScore: 5,
            opponentScore: 2,
            // ...marked Mia present after all...
            attendance: { p2: true },
            // ...and rebuilt the batting order around the new player.
            battingLineup: [{ id: "p3" }, { id: "p2" }],
          },
          // ...and put another game on the schedule.
          { id: "g9", opponent: "Owls" },
        ],
      };
      teamDataRef.current = since;
      const undo = (toast.push as jest.Mock).mock.calls[0][0].action;
      act(() => undo.onClick());
      const undoOps = updateTeamArrays.mock.calls[1][0];
      expect(undoOps.some((u: any) => u.op === "removeById")).toBe(false);
      const restored = applyTeamOps(since, undoOps);

      // Nothing that arrived since is gone.
      expect(restored.players.map((p: any) => p.id).sort()).toEqual([
        "p1",
        "p2",
        "p3",
      ]);
      expect(restored.games.map((g: any) => g.id)).toEqual(["g1", "g9"]);
      expect(restored.games[1]).toEqual({ id: "g9", opponent: "Owls" });
      const g1 = restored.games[0];
      // Fields the removal never touched keep what was entered since.
      expect(g1).toMatchObject({
        status: "final",
        teamScore: 5,
        opponentScore: 2,
      });
      // Attendance: Ava's OWN entry is back; Mia's later mark stands.
      expect(g1.attendance).toEqual({ p1: true, p2: true });
      expect(g1.pitchCounts).toEqual({ p1: 20 });
      // The batting order was rebuilt since — it is left as the coach made it.
      expect(g1.battingLineup.map((p: any) => p.id)).toEqual(["p3", "p2"]);
      // The lineup nobody touched since gets Ava's slot back.
      expect(g1.lineup).toEqual(asStored(team.games)[0].lineup);
    });

    it("Undo is a no-op for anything already back (the removal never landed)", async () => {
      const { result, updateTeamArrays, toast } = setup(team);
      await act(async () => result.current.removePlayer("p1"));
      // teamDataRef still holds the pre-delete team: the write was rejected
      // and rolled back.
      const undo = (toast.push as jest.Mock).mock.calls[0][0].action;
      act(() => undo.onClick());
      expect(updateTeamArrays).toHaveBeenCalledTimes(1);
    });

    it("strips the removed player from STANDALONE game pitch plans, and Undo restores them", async () => {
      // The week planner writes standalone plans to game.pitchPlan — a
      // deleted player must leave those too (the tournament path already
      // does), or the entry keeps folding into cross-game rest math.
      const withPlans = {
        ...team,
        games: [
          {
            ...team.games[0],
            pitchPlan: [
              { playerId: "p1", role: "start", plannedPitches: 40 },
              { playerId: "p2", role: "relief" },
            ],
          },
          {
            id: "g2",
            pitchPlan: [{ playerId: "p1", role: "start" }],
          },
        ],
      };
      const { result, teamData, teamDataRef, updateTeamArrays, toast } =
        setup(withPlans);
      await act(async () => result.current.removePlayer("p1"));
      const next = applyTeamOps(teamData, updateTeamArrays.mock.calls[0][0]);
      // p1 gone from g1's plan; g2's plan (p1 only) clears to null — the
      // stored "plan cleared" shape, matching the week planner's writes.
      expect(next.games[0].pitchPlan).toEqual([
        { playerId: "p2", role: "relief" },
      ]);
      expect(next.games[1].pitchPlan).toBeNull();

      // Undo puts the plans back (nobody re-planned in between).
      teamDataRef.current = next;
      const undo = (toast.push as jest.Mock).mock.calls[0][0].action;
      act(() => undo.onClick());
      const restored = applyTeamOps(next, updateTeamArrays.mock.calls[1][0]);
      expect(restored.games[0].pitchPlan).toEqual(withPlans.games[0].pitchPlan);
      expect(restored.games[1].pitchPlan).toEqual(withPlans.games[1].pitchPlan);
    });

    it("Undo leaves a pitch plan that was re-made since alone", async () => {
      const withPlan = {
        ...team,
        games: [
          {
            ...team.games[0],
            pitchPlan: [{ playerId: "p1", role: "start" }],
          },
        ],
      };
      const { result, teamData, teamDataRef, updateTeamArrays, toast } =
        setup(withPlan);
      await act(async () => result.current.removePlayer("p1"));
      const next = applyTeamOps(teamData, updateTeamArrays.mock.calls[0][0]);
      // With Ava gone the coach planned Mia to start instead.
      const replanned = {
        ...next,
        games: [
          { ...next.games[0], pitchPlan: [{ playerId: "p2", role: "start" }] },
        ],
      };
      teamDataRef.current = replanned;
      const undo = (toast.push as jest.Mock).mock.calls[0][0].action;
      act(() => undo.onClick());
      const restored = applyTeamOps(
        replanned,
        updateTeamArrays.mock.calls[1][0],
      );
      expect(restored.games[0].pitchPlan).toEqual([
        { playerId: "p2", role: "start" },
      ]);
    });

    it("strips the removed player from tournament pitch plans in the same write, and Undo restores them", async () => {
      const tournaments = [
        {
          id: "t1",
          name: "Bash",
          gameIds: ["g1", "g2"],
          pitchPlan: {
            g1: [
              { playerId: "p1", role: "start" },
              { playerId: "p2", role: "relief" },
            ],
            g2: [{ playerId: "p1", role: "start", plannedPitches: 40 }],
          },
        },
      ];
      // (g2 added to the schedule here: Undo only puts a plan back for a game
      // that still exists, and this fixture used to plan one that never did.)
      const withTournaments = {
        ...team,
        games: [...team.games, { id: "g2" }],
        tournaments,
      };
      const { result, teamData, teamDataRef, updateTeamArrays, toast } =
        setup(withTournaments);
      await act(async () => result.current.removePlayer("p1"));
      const ops = updateTeamArrays.mock.calls[0][0];
      expect(ops.map((u: any) => [u.op, u.key])).toEqual([
        ["removeById", "players"],
        ["mapEntries", "games"],
        ["mapEntries", "tournaments"],
      ]);
      const next = applyTeamOps(teamData, ops);
      // p1 gone from g1's plan; g2's plan (p1 only) drops its key entirely.
      expect(next.tournaments[0].pitchPlan).toEqual({
        g1: [{ playerId: "p2", role: "relief" }],
      });

      teamDataRef.current = next;
      const undo = (toast.push as jest.Mock).mock.calls[0][0].action;
      act(() => undo.onClick());
      const restored = applyTeamOps(next, updateTeamArrays.mock.calls[1][0]);
      expect(restored.tournaments).toEqual(tournaments);
    });

    it("Undo keeps a tournament added since, and skips a plan whose game was deleted since", async () => {
      const tournaments = [
        {
          id: "t1",
          name: "Bash",
          gameIds: ["g1", "g2"],
          pitchPlan: {
            g1: [{ playerId: "p1", role: "start" }],
            g2: [{ playerId: "p1", role: "start" }],
          },
        },
      ];
      const { result, teamData, teamDataRef, updateTeamArrays, toast } = setup({
        ...team,
        games: [...team.games, { id: "g2" }],
        tournaments,
      });
      await act(async () => result.current.removePlayer("p1"));
      const next = applyTeamOps(teamData, updateTeamArrays.mock.calls[0][0]);
      const since = {
        ...next,
        // g2 was deleted, and a second tournament created.
        games: next.games.filter((g: any) => g.id !== "g2"),
        tournaments: [
          { ...next.tournaments[0], gameIds: ["g1"] },
          { id: "t2", name: "Classic", gameIds: [] },
        ],
      };
      teamDataRef.current = since;
      const undo = (toast.push as jest.Mock).mock.calls[0][0].action;
      act(() => undo.onClick());
      const restored = applyTeamOps(since, updateTeamArrays.mock.calls[1][0]);
      expect(restored.tournaments.map((t: any) => t.id)).toEqual(["t1", "t2"]);
      expect(restored.tournaments[0].gameIds).toEqual(["g1"]);
      expect(restored.tournaments[0].pitchPlan).toEqual({
        g1: [{ playerId: "p1", role: "start" }],
      });
    });

    it("emits no tournaments op when the player is in no pitch plan", async () => {
      const withTournaments = {
        ...team,
        tournaments: [
          {
            id: "t1",
            name: "Bash",
            gameIds: ["g1"],
            pitchPlan: { g1: [{ playerId: "p2", role: "start" }] },
          },
        ],
      };
      const { result, updateTeamArrays } = setup(withTournaments);
      await act(async () => result.current.removePlayer("p1"));
      const ops = updateTeamArrays.mock.calls[0][0];
      expect(ops.map((u: any) => u.key)).toEqual(["players", "games"]);
    });

    describe("per-doc eval-grade strip (with Firestore handles)", () => {
      const handles = { db: {} as never, appId: "app1", teamId: "team1" };

      beforeEach(() => (saveEvalRound as any).mockClear());

      it("skips the strip entirely when the handles are absent", async () => {
        const { result } = setup(team);
        await act(async () => result.current.removePlayer("p1"));
        expect(saveEvalRound).not.toHaveBeenCalled();
      });

      it("strips the removed player's grades per-doc, only touching rounds that graded them", async () => {
        const twoRounds = {
          ...team,
          evaluationEvents: [
            { id: "e1", grades: { p1: { hit: 3 }, p2: { hit: 4 } } },
            { id: "e2", grades: { p2: { hit: 5 } } }, // never graded p1 → untouched
          ],
        };
        const { result } = setup(twoRounds, handles);
        await act(async () => result.current.removePlayer("p1"));
        expect(saveEvalRound).toHaveBeenCalledTimes(1);
        const [, appId, teamId, round] = (saveEvalRound as any).mock.calls[0];
        expect([appId, teamId]).toEqual(["app1", "team1"]);
        expect(round).toEqual({ id: "e1", grades: { p2: { hit: 4 } } });
      });

      it("Undo puts the player's grades back onto the round AS IT IS NOW", async () => {
        // (Was "Undo re-saves the pre-delete rounds per-doc": it saved the
        // whole pre-delete round, reverting every grade entered since.)
        const { result, teamDataRef, toast } = setup(
          {
            ...team,
            evaluationEvents: [
              { id: "e1", grades: { p1: { hit: 3 }, p2: { hit: 4 } } },
              { id: "e2", grades: { p1: { hit: 1 } } },
            ],
          },
          handles,
        );
        await act(async () => result.current.removePlayer("p1"));
        (saveEvalRound as any).mockClear();
        // Since the removal: the strip landed, Mia was re-graded in e1, and
        // round e2 was deleted.
        teamDataRef.current = {
          ...teamDataRef.current,
          evaluationEvents: [{ id: "e1", grades: { p2: { hit: 5 } } }],
        };
        const undo = (toast.push as jest.Mock).mock.calls[0][0].action;
        act(() => undo.onClick());
        expect(saveEvalRound).toHaveBeenCalledTimes(1);
        const round = (saveEvalRound as any).mock.calls[0][3];
        // Ava's grade is back; Mia's newer grade is kept; e2 stays deleted.
        expect(round).toEqual({
          id: "e1",
          grades: { p1: { hit: 3 }, p2: { hit: 5 } },
        });
      });
    });
  });
});

// ---------------------------------------------------------------------------
// Tournament subs (guest players): borrowed for one weekend, never rostered.
// ---------------------------------------------------------------------------
describe("usePlayerCrud — tournament subs", () => {
  it("addSubPlayer appends a flagged, tournament-attached player", () => {
    const { result, updateTeamArrays } = setup();
    let id: string | null = null;
    act(() => {
      id = result.current.addSubPlayer("t1", {
        name: "  Guest Arm  ",
        number: "42",
        throws: "L",
        comfortablePositions: ["P", "1B"],
      });
    });
    const op = updateTeamArrays.mock.calls[0][0];
    expect(op).toMatchObject({ op: "append", key: "players" });
    expect(op.entries[0]).toMatchObject({
      id,
      name: "Guest Arm",
      number: "42",
      throws: "L",
      present: true,
      isSub: true,
      subTournamentIds: ["t1"],
      comfortablePositions: ["P", "1B"],
    });
  });

  it("addSubPlayer refuses without a name or a tournament", () => {
    const { result, updateTeamArrays, toast } = setup();
    let noName: string | null = "x";
    let noTournament: string | null = "x";
    act(() => {
      noName = result.current.addSubPlayer("t1", { name: "   " });
    });
    act(() => {
      noTournament = result.current.addSubPlayer("", { name: "Guest" });
    });
    expect(noName).toBeNull();
    expect(noTournament).toBeNull();
    expect(updateTeamArrays).not.toHaveBeenCalled();
    expect(toast.push).toHaveBeenCalledTimes(2);
  });

  it("addSubToTournament reuses the record so stats and pitch log carry over", () => {
    const players = [
      {
        id: "s1",
        name: "Guest",
        isSub: true,
        subTournamentIds: ["t1"],
        stats: { ab: 9, h: 4 },
        pitching: {
          recentPitches: 42,
          log: [{ date: "2026-06-06", pitches: 42 }],
        },
      },
    ];
    const { result, teamData, updateTeamArrays } = setup({ players });
    act(() => {
      result.current.addSubToTournament("s1", "t2");
    });
    const next = applyTeamOps(teamData, updateTeamArrays.mock.calls[0][0]);
    // One record, now attached to both weekends — NOT a second row, which is
    // what would hand the rest rules a fresh arm.
    expect(next.players).toHaveLength(1);
    expect(next.players[0].subTournamentIds).toEqual(["t1", "t2"]);
    expect(next.players[0].stats).toEqual({ ab: 9, h: 4 });
    expect(next.players[0].pitching.recentPitches).toBe(42);
  });

  it("addSubToTournament is idempotent and ignores unknown players", () => {
    const players = [
      { id: "s1", name: "Guest", isSub: true, subTournamentIds: ["t1"] },
    ];
    const { result, updateTeamArrays } = setup({ players });
    act(() => {
      result.current.addSubToTournament("s1", "t1");
      result.current.addSubToTournament("nobody", "t2");
      result.current.addSubToTournament("s1", "");
    });
    expect(updateTeamArrays).not.toHaveBeenCalled();
  });

  it("removeSubFromTournament only detaches while other tournaments remain", async () => {
    const players = [
      {
        id: "s1",
        name: "Guest",
        isSub: true,
        subTournamentIds: ["t1", "t2"],
      },
    ];
    const { result, teamData, updateTeamArrays, confirm } = setup({ players });
    await act(async () => {
      await result.current.removeSubFromTournament("s1", "t1");
    });
    // No confirm: the player stays, just not for this weekend.
    expect(confirm).not.toHaveBeenCalled();
    const next = applyTeamOps(teamData, updateTeamArrays.mock.calls[0][0]);
    expect(next.players[0].subTournamentIds).toEqual(["t2"]);
  });

  it("removeSubFromTournament runs the full removal once nothing is left", async () => {
    const players = [
      { id: "s1", name: "Guest", isSub: true, subTournamentIds: ["t1"] },
      { id: "p1", name: "Rostered" },
    ];
    const games = [
      {
        id: "g1",
        lineup: [{ P: { id: "s1" }, C: { id: "p1" }, BENCH: [] }],
        battingLineup: [{ id: "s1" }, { id: "p1" }],
        attendance: { s1: true, p1: true },
      },
    ];
    const { result, teamData, updateTeamArrays, confirm } = setup({
      players,
      games,
    });
    await act(async () => {
      await result.current.removeSubFromTournament("s1", "t1");
    });
    // Confirmed with sub-specific copy — this is not a roster removal.
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Remove this sub?" }),
    );
    const next = applyTeamOps(teamData, updateTeamArrays.mock.calls[0][0]);
    expect(next.players.map((p: any) => p.id)).toEqual(["p1"]);
    // And they leave the lineup, batting order and attendance with them.
    expect(next.games[0].lineup[0].P).toBeNull();
    expect(next.games[0].battingLineup.map((b: any) => b.id)).toEqual(["p1"]);
    expect(next.games[0].attendance).toEqual({ p1: true });
  });

  it("a cancelled sub removal changes nothing", async () => {
    const players = [
      { id: "s1", name: "Guest", isSub: true, subTournamentIds: ["t1"] },
    ];
    const { result, updateTeamArrays, confirm } = setup({ players });
    confirm.mockResolvedValueOnce(false);
    await act(async () => {
      await result.current.removeSubFromTournament("s1", "t1");
    });
    expect(updateTeamArrays).not.toHaveBeenCalled();
  });
});
