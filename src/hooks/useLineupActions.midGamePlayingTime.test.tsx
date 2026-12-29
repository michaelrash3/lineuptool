import { renderHook, act } from "@testing-library/react";
import { useLineupActions } from "./useLineupActions";
import { generateTournamentLineup } from "../lineupEngine";
import { makeToast } from "../test-utils";

// The real engine behind the real hook (the sibling test file mocks the
// engine): a player is removed mid-game from a Tournament game on "Starters
// play all game", and the innings left must still be that mode.

const ALL = ["P", "C", "1B", "2B", "3B", "SS", "LF", "CF", "RF"];
const roster = Array.from({ length: 11 }, (_, i) => ({
  id: `k${i}`,
  name: `Kid${i}`,
  number: String(i),
  comfortablePositions: ALL,
}));
const team = (game: any, over: any = {}) => ({
  players: roster,
  games: [game],
  lineupTemplates: [],
  evaluationEvents: [],
  leagueRuleSet: "USSSA",
  defenseSize: "9",
  battingSize: "roster",
  pitchingFormat: "Kid Pitch",
  teamAge: "10U",
  inningsCount: "6",
  tournamentPlayingTime: "starters",
  ...over,
});
const builtGame = (playingTime: string) => {
  const res = generateTournamentLineup({
    activePlayers: roster,
    allPlayers: roster,
    games: [],
    evaluationEvents: [],
    currentGame: { id: "g1", date: "2026-07-01" },
    totalInnings: 6,
    leagueRuleSet: "USSSA",
    teamAge: "10U",
    defenseSize: "9",
    battingSize: "roster",
    pitchingFormat: "Kid Pitch",
    playingTime,
    seed: 3,
  } as any);
  expect(res.error).toBeUndefined();
  return {
    id: "g1",
    date: "2026-07-01",
    leagueRuleSet: "USSSA",
    lineup: res.lineup,
    battingLineup: res.battingLineup,
    attendance: {},
    midGameRemovals: {},
    tournamentPlan: res.tournament,
  } as any;
};
const setup = (teamData: any) => {
  const updateGame = jest.fn();
  const toast = makeToast();
  const ref = { current: teamData };
  const { result } = renderHook(() =>
    useLineupActions({
      teamDataRef: ref,
      updateTeam: jest.fn(),
      updateGame,
      persistTeam: jest.fn(),
      toast,
      uiBridge: { current: { getInputs: () => ({}) } },
      previousLineupRef: { current: null },
      undoToastIdRef: { current: null },
    }),
  );
  return { result, updateGame, toast, ref };
};
const fieldIds = (inn: any) => ALL.map((pos) => inn[pos]?.id);
const benchIds = (inn: any) => (inn.BENCH || []).map((b: any) => b.id);
const posOf = (inn: any, id: string) => ALL.find((pos) => inn[pos]?.id === id);

describe("mid-game removal keeps the Tournament playing-time mode", () => {
  it("starters: whoever steps in plays the rest, and the other bench kid stays put — twice over", () => {
    const game = builtGame("starters");
    const [benchA, benchB] = benchIds(game.lineup[0]);
    // A field starter (not the battery) leaves in the third inning.
    const gone = fieldIds(game.lineup[2]).find(
      (id) => id !== game.lineup[2].P.id && id !== game.lineup[2].C.id,
    )!;
    const spot = posOf(game.lineup[2], gone)!;
    const { result, updateGame, ref } = setup(team(game));
    act(() =>
      result.current.removePlayerMidGame(gone, { fromInning: 2, gameId: "g1" }),
    );
    const patch = updateGame.mock.calls[0][1];
    expect(patch.lineup).toHaveLength(6);
    expect(patch.lineup.slice(0, 2)).toEqual(game.lineup.slice(0, 2));
    const stepIn = patch.lineup[2][spot].id;
    expect([benchA, benchB]).toContain(stepIn);
    const stays = stepIn === benchA ? benchB : benchA;
    for (const inn of patch.lineup.slice(2)) {
      expect(inn[spot].id).toBe(stepIn);
      expect(benchIds(inn)).toEqual([stays]);
      expect(fieldIds(inn)).not.toContain(gone);
      // Every other starter is exactly where the first inning had him.
      for (const pos of ALL)
        if (pos !== spot) expect(inn[pos].id).toBe(game.lineup[0][pos].id);
    }
    // The saved plan is the continued one: the step-in is a starter now.
    expect(patch.tournamentPlan.starters[spot].id).toBe(stepIn);
    expect(patch.midGameRemovals[gone]).toMatchObject({ fromInning: 2 });

    // The step-in himself leaves in the fifth inning: the last bench kid
    // takes the same spot for what is left.
    ref.current = team({ ...game, ...patch });
    act(() =>
      result.current.removePlayerMidGame(stepIn, {
        fromInning: 4,
        gameId: "g1",
      }),
    );
    const second = updateGame.mock.calls[1][1];
    expect(second.lineup.slice(0, 4)).toEqual(patch.lineup.slice(0, 4));
    for (const inn of second.lineup.slice(4)) {
      expect(inn[spot].id).toBe(stays);
      expect(benchIds(inn)).toEqual([]);
      expect(fieldIds(inn).every(Boolean)).toBe(true);
    }
    expect(second.tournamentPlan.starters[spot].id).toBe(stays);
  });

  it("min1: the bench kid who didn't step in still gets his inning", () => {
    const game = builtGame("min1");
    const bench = benchIds(game.lineup[0]);
    const gone = fieldIds(game.lineup[0]).find(
      (id) => id !== game.lineup[0].P.id && id !== game.lineup[0].C.id,
    )!;
    const spot = posOf(game.lineup[0], gone)!;
    const { result, updateGame, toast } = setup(
      team(game, { tournamentPlayingTime: "min1" }),
    );
    // He leaves in the very first inning, before any sub has been in.
    act(() =>
      result.current.removePlayerMidGame(gone, { fromInning: 0, gameId: "g1" }),
    );
    const patch = updateGame.mock.calls[0][1];
    const stepIn = patch.lineup[0][spot].id;
    const other = bench.find((id: string) => id !== stepIn)!;
    const innsOf = (id: string) =>
      patch.lineup.filter((inn: any) => fieldIds(inn).includes(id)).length;
    expect(innsOf(other)).toBe(1);
    // The step-in is a starter from here: he sits at most the one inning it
    // takes to give the other kid his.
    expect(innsOf(stepIn)).toBeGreaterThanOrEqual(5);
    for (const inn of patch.lineup) {
      expect(fieldIds(inn).every(Boolean)).toBe(true);
      // Ten players left, each accounted for once.
      expect(new Set([...fieldIds(inn), ...benchIds(inn)]).size).toBe(10);
    }
    expect((toast.push as jest.Mock).mock.calls[0][0].kind).toBe("success");
    expect((toast.push as jest.Mock).mock.calls[0][0].message).not.toMatch(
      /Heads up/,
    );
  });

  it.each(["balanced", "min2", "starters"])(
    "%s: a sub kept in for the rest of the game stays in when someone else leaves",
    (mode) => {
      const game = builtGame(mode);
      const first = game.lineup[0];
      const [sub] = benchIds(first);
      const out = first.SS;
      // Sent in at short in the first inning, for the rest of the game.
      const lineup = game.lineup.map((inn: any, i: number) =>
        i === 0
          ? {
              ...inn,
              SS: inn.BENCH.find((b: any) => b.id === sub),
              BENCH: inn.BENCH.map((b: any) => (b.id === sub ? out : b)),
            }
          : inn,
      );
      const gone = lineup[0].LF.id;
      const { result, updateGame } = setup(
        team(
          { ...game, lineup, manualLocks: { SS: sub }, staysInIds: [sub] },
          { tournamentPlayingTime: mode },
        ),
      );
      act(() =>
        result.current.removePlayerMidGame(gone, {
          fromInning: 0,
          gameId: "g1",
        }),
      );
      const patch = updateGame.mock.calls[0][1];
      for (const inn of patch.lineup) {
        expect(inn.SS.id).toBe(sub);
        expect(fieldIds(inn).every(Boolean)).toBe(true);
        expect(fieldIds(inn)).not.toContain(gone);
      }
    },
  );
});
