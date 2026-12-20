import { renderHook, act } from "@testing-library/react";
import { useGameCrud } from "./useGameCrud";
import { applyTeamOps, makeConfirm, makeToast } from "../test-utils";
import { rederiveSeasonStats } from "../utils/stats";

const setup = (teamOver: any = {}) => {
  const updateTeamArrays = jest.fn();
  const toast = makeToast();
  const confirm = makeConfirm();
  const teamData = {
    games: [],
    players: [],
    defenseSize: 9,
    battingSize: 10,
    positionLock: false,
    ...teamOver,
  };
  // ONE ref for the hook's lifetime, like the provider's: a test moves
  // `teamDataRef.current` forward to play "the team as it is by the time the
  // coach taps Undo".
  const teamDataRef: { current: any } = { current: teamData };
  const { result } = renderHook(() =>
    useGameCrud({
      teamDataRef,
      updateTeamArrays,
      toast,
      confirm,
    }),
  );
  return { result, teamData, teamDataRef, updateTeamArrays, toast, confirm };
};

describe("useGameCrud", () => {
  it("addGame emits an append (concurrency-safe) with a scheduled game", () => {
    const { result, updateTeamArrays } = setup();
    act(() =>
      result.current.addGame({
        date: "2026-05-01",
        opponent: " Rays ",
        leagueRuleSet: "USSSA",
        pitchingFormat: "Kid Pitch",
      }),
    );
    const op = updateTeamArrays.mock.calls[0][0];
    expect(op).toMatchObject({ op: "append", key: "games" });
    expect(op.entries).toHaveLength(1);
    expect(op.entries[0]).toMatchObject({
      date: "2026-05-01",
      opponent: "Rays",
      status: "scheduled",
    });
  });

  it("addGame stores manual location, home/away, and a computed startUtc", () => {
    const { result, updateTeamArrays } = setup();
    act(() =>
      result.current.addGame({
        date: "2026-05-01",
        time: "18:30",
        location: " Miller Field ",
        isHome: false,
        opponent: "Rays",
        leagueRuleSet: "USSSA",
        pitchingFormat: "Kid Pitch",
      }),
    );
    const game = updateTeamArrays.mock.calls[0][0].entries[0];
    expect(game.location).toBe("Miller Field");
    expect(game.isHome).toBe(false);
    // startUtc is a real instant that reads back as 18:30 local time.
    expect(
      new Date(game.startUtc as string).getHours() * 60 +
        new Date(game.startUtc as string).getMinutes(),
    ).toBe(18 * 60 + 30);
  });

  it("addGame leaves startUtc null when no time is entered (all-day)", () => {
    const { result, updateTeamArrays } = setup();
    act(() =>
      result.current.addGame({
        date: "2026-05-01",
        opponent: "Rays",
        leagueRuleSet: "USSSA",
        pitchingFormat: "Kid Pitch",
      }),
    );
    const game = updateTeamArrays.mock.calls[0][0].entries[0];
    expect(game.startUtc).toBeNull();
    expect(game.isHome).toBe(true);
  });

  it("addGame warns and does not persist when date/opponent missing", () => {
    const { result, updateTeamArrays, toast } = setup();
    act(() =>
      result.current.addGame({
        date: "",
        opponent: "",
        leagueRuleSet: "USSSA",
        pitchingFormat: "Kid Pitch",
      }),
    );
    expect(updateTeamArrays).not.toHaveBeenCalled();
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "warn" }),
    );
  });

  it("updateGame normalizes a slash date and drops an unparseable one", () => {
    const { result, teamData, updateTeamArrays } = setup({
      games: [{ id: "g1", date: "2026-05-01" }],
    });
    act(() => result.current.updateGame("g1", { date: "05/08/2026" }));
    const next = applyTeamOps(teamData, updateTeamArrays.mock.calls[0][0]);
    expect(next.games[0].date).toBe("2026-05-08");

    updateTeamArrays.mockClear();
    act(() => result.current.updateGame("g1", { date: "garbage" }));
    // Only key was a bad date -> nothing to persist.
    expect(updateTeamArrays).not.toHaveBeenCalled();
  });

  it("finalizeGame sets score and final status", () => {
    const { result, teamData, updateTeamArrays } = setup({
      games: [{ id: "g1", date: "2026-05-01", lineup: null }],
    });
    act(() => result.current.finalizeGame("g1", 5, 3, 6));
    const next = applyTeamOps(teamData, updateTeamArrays.mock.calls[0][0]);
    expect(next.games[0]).toMatchObject({
      teamScore: 5,
      opponentScore: 3,
      status: "final",
    });
  });

  it("finalizeGame no longer touches pitcher records (arm-care comes from imports)", () => {
    const { result, updateTeamArrays } = setup({
      games: [
        { id: "g1", date: "2026-05-01", lineup: null, pitchCounts: { p1: 40 } },
      ],
      players: [
        {
          id: "p1",
          name: "Ace",
          pitching: { recentPitches: 0, lastPitchDate: null },
        },
      ],
    });
    act(() => result.current.finalizeGame("g1", 1, 0, 6));
    // Finalize writes only the game (score/status); pitching is committed at
    // stats-import time, so no players op is produced here.
    const op = updateTeamArrays.mock.calls[0][0];
    expect(op).toMatchObject({ op: "mapEntries", key: "games" });
  });

  it("postponeGame clears scores and marks postponed", () => {
    const { result, teamData, updateTeamArrays } = setup({
      games: [{ id: "g1", date: "2026-05-01", teamScore: 2, opponentScore: 1 }],
    });
    act(() => result.current.postponeGame("g1"));
    const next = applyTeamOps(teamData, updateTeamArrays.mock.calls[0][0]);
    expect(next.games[0]).toMatchObject({
      status: "postponed",
      teamScore: null,
      opponentScore: null,
    });
  });

  it("deleteSavedGame emits removeById and offers undo, gated by confirm", async () => {
    const { result, teamData, teamDataRef, updateTeamArrays, toast, confirm } =
      setup({
        games: [{ id: "g1", opponent: "Rays" }],
      });
    confirm.mockResolvedValueOnce(false);
    await act(async () => result.current.deleteSavedGame("g1"));
    expect(updateTeamArrays).not.toHaveBeenCalled(); // declined

    await act(async () => result.current.deleteSavedGame("g1"));
    expect(updateTeamArrays.mock.calls[0][0]).toEqual({
      op: "removeById",
      key: "games",
      id: "g1",
    });
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Game deleted",
        action: expect.objectContaining({ label: "Undo" }),
      }),
    );
    // Undo re-adds THAT game — an append of one entry, which cannot remove
    // or rewrite anything else on the schedule.
    const afterDelete = applyTeamOps(
      teamData,
      updateTeamArrays.mock.calls[0][0],
    );
    teamDataRef.current = afterDelete;
    const undo = (toast.push as jest.Mock).mock.calls[0][0].action;
    act(() => undo.onClick());
    expect(updateTeamArrays.mock.calls[1][0]).toEqual({
      op: "append",
      key: "games",
      entries: [{ id: "g1", opponent: "Rays" }],
    });
    const restored = applyTeamOps(
      afterDelete,
      updateTeamArrays.mock.calls[1][0],
    );
    expect(restored.games.map((g: any) => g.id)).toEqual(["g1"]);

    // Tapped again (or the delete never landed): the game is already there,
    // so nothing more is written.
    teamDataRef.current = restored;
    act(() => undo.onClick());
    expect(updateTeamArrays).toHaveBeenCalledTimes(2);
  });

  it("Undo of a deleted game never deletes or reverts what happened since", async () => {
    // Undo used to write the pre-delete games array back whole: a game
    // added on another device while the toast was up was deleted, and a score
    // entered since went back to blank.
    const { result, teamData, teamDataRef, updateTeamArrays, toast } = setup({
      games: [
        { id: "g1", opponent: "Rays" },
        { id: "g2", opponent: "Cubs", status: "scheduled" },
      ],
    });
    await act(async () => result.current.deleteSavedGame("g1"));
    const afterDelete = applyTeamOps(
      teamData,
      updateTeamArrays.mock.calls[0][0],
    );
    const since = {
      ...afterDelete,
      games: [
        { ...afterDelete.games[0], status: "final", teamScore: 7 },
        { id: "g3", opponent: "Owls" },
      ],
    };
    teamDataRef.current = since;
    const undo = (toast.push as jest.Mock).mock.calls[0][0].action;
    act(() => undo.onClick());
    const restored = applyTeamOps(since, updateTeamArrays.mock.calls[1][0]);
    expect(restored.games.map((g: any) => g.id).sort()).toEqual([
      "g1",
      "g2",
      "g3",
    ]);
    expect(restored.games.find((g: any) => g.id === "g2")).toMatchObject({
      status: "final",
      teamScore: 7,
    });
  });

  describe("deleteSavedGame — season stats follow the box scores that are left", () => {
    // Season totals are derived from the per-game lines of counted games.
    const line = (ab: number, h: number) => ({ ab, h });
    const statsTeam = (): { players: any[]; games: any[] } => {
      const games = [
        {
          id: "g1",
          opponent: "Rays",
          status: "final",
          playerStats: { p1: line(4, 2), p2: line(4, 1) },
        },
        {
          id: "g2",
          opponent: "Cubs",
          status: "final",
          playerStats: { p1: line(3, 1) },
        },
      ];
      // The roster as a box-score import leaves it: totals already derived
      // from the lines above (plus one hand-entered number no line produces).
      const players = rederiveSeasonStats(
        [
          { id: "p1", name: "Ava", stats: { velo: 52 } },
          { id: "p2", name: "Mia", stats: {} },
        ],
        games,
      );
      return { players, games };
    };

    it("re-derives the affected players' totals in the SAME write as the delete", async () => {
      const { result, teamData, updateTeamArrays } = setup(statsTeam());
      await act(async () => result.current.deleteSavedGame("g1"));
      expect(updateTeamArrays).toHaveBeenCalledTimes(1);
      const ops = updateTeamArrays.mock.calls[0][0];
      expect(ops.map((u: any) => [u.op, u.key])).toEqual([
        ["removeById", "games"],
        ["mapEntries", "players"],
      ]);
      const next = applyTeamOps(teamData, ops);
      const [ava, mia] = next.players;
      // Ava keeps only the Cubs game's line...
      expect(ava.stats).toMatchObject({ ab: 3, h: 1 });
      // ...and a number no box score ever produced is left alone.
      expect(ava.stats.velo).toBe(52);
      // Mia's only line was in the deleted game: its numbers go with it.
      expect("ab" in mia.stats).toBe(false);
      expect("h" in mia.stats).toBe(false);
    });

    it("leaves a player with no line in the deleted game alone, whatever their totals say", async () => {
      const team = statsTeam();
      // Ava's totals have drifted from her lines (a season CSV on top), and
      // the game being deleted (g2) holds a line for Mia only.
      team.games[1] = { ...team.games[1], playerStats: { p2: line(2, 2) } };
      team.players[0] = {
        ...team.players[0],
        stats: { ...team.players[0].stats, ab: 40, h: 20 },
      };
      const { result, teamData, updateTeamArrays } = setup(team);
      await act(async () => result.current.deleteSavedGame("g2"));
      const next = applyTeamOps(teamData, updateTeamArrays.mock.calls[0][0]);
      expect(next.players[0].stats).toMatchObject({ ab: 40, h: 20 });
    });

    it("Undo counts the game's box score again", async () => {
      const { result, teamData, teamDataRef, updateTeamArrays, toast } =
        setup(statsTeam());
      await act(async () => result.current.deleteSavedGame("g1"));
      const afterDelete = applyTeamOps(
        teamData,
        updateTeamArrays.mock.calls[0][0],
      );
      teamDataRef.current = afterDelete;
      const undo = (toast.push as jest.Mock).mock.calls[0][0].action;
      act(() => undo.onClick());
      const undoOps = updateTeamArrays.mock.calls[1][0];
      expect(undoOps.map((u: any) => [u.op, u.key])).toEqual([
        ["append", "games"],
        ["mapEntries", "players"],
      ]);
      const restored = applyTeamOps(afterDelete, undoOps);
      expect(restored.players[0].stats).toMatchObject({ ab: 7, h: 3 });
      expect(restored.players[1].stats).toMatchObject({ ab: 4, h: 1 });
    });

    it("adds no players write when the deleted game has no box score, or doesn't count", async () => {
      const team = statsTeam();
      // Totals that have drifted from what the lines would give (a season
      // CSV imported on top): deleting a game that never counted must not
      // "correct" them as a side effect.
      team.players[0] = {
        ...team.players[0],
        stats: { ...team.players[0].stats, ab: 40, h: 20 },
      };
      const { result, updateTeamArrays } = setup({
        ...team,
        games: [
          ...team.games,
          { id: "g3", opponent: "Owls", status: "final" },
          {
            id: "g4",
            opponent: "Jays",
            status: "final",
            isScrimmage: true,
            playerStats: { p1: line(5, 5) },
          },
        ],
      });
      await act(async () => result.current.deleteSavedGame("g3"));
      await act(async () => result.current.deleteSavedGame("g4"));
      for (const [arg] of updateTeamArrays.mock.calls) {
        expect(arg).toMatchObject({ op: "removeById", key: "games" });
      }
    });
  });

  it("deleteSavedGame strips the game from tournaments in the same write, and Undo restores both", async () => {
    const tournaments = [
      {
        id: "t1",
        name: "Bash",
        gameIds: ["g1", "g2"],
        pitchPlan: {
          g1: [{ playerId: "p1", role: "start" }],
          g2: [{ playerId: "p2", role: "start" }],
        },
      },
    ];
    const { result, teamData, teamDataRef, updateTeamArrays, toast } = setup({
      games: [
        { id: "g1", opponent: "Rays" },
        { id: "g2", opponent: "Cubs" },
      ],
      tournaments,
    });
    await act(async () => result.current.deleteSavedGame("g1"));
    // One call carrying BOTH ops (atomic multi-array cascade).
    const ops = updateTeamArrays.mock.calls[0][0];
    expect(Array.isArray(ops)).toBe(true);
    expect(ops).toHaveLength(2);
    const next = applyTeamOps(teamData, ops);
    expect(next.games.map((g: any) => g.id)).toEqual(["g2"]);
    expect(next.tournaments[0].gameIds).toEqual(["g2"]);
    expect(next.tournaments[0].pitchPlan).toEqual({
      g2: [{ playerId: "p2", role: "start" }],
    });

    // Undo puts the game back AND re-links it — onto the tournaments as they
    // are now (here: one renamed, one created since the delete).
    const since = {
      ...next,
      tournaments: [
        { ...next.tournaments[0], name: "Summer Bash" },
        { id: "t2", name: "Classic", gameIds: [] },
      ],
    };
    teamDataRef.current = since;
    const undo = (toast.push as jest.Mock).mock.calls[0][0].action;
    act(() => undo.onClick());
    const restored = applyTeamOps(since, updateTeamArrays.mock.calls[1][0]);
    expect(restored.games.map((g: any) => g.id).sort()).toEqual(["g1", "g2"]);
    expect(restored.tournaments).toEqual([
      // Back in its old slot, with its pitch plan; the rename is kept.
      { ...tournaments[0], name: "Summer Bash" },
      { id: "t2", name: "Classic", gameIds: [] },
    ]);
  });
});
