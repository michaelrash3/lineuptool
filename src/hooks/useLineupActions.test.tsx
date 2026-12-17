import { renderHook, act } from "@testing-library/react";
import { useLineupActions } from "./useLineupActions";
import { makeToast } from "../test-utils";
import { vi } from "vitest";

// Mock the engine so we can drive the post-generation toast logic directly.
// Rec games route through generateLineup; Tournament (USSSA) games route
// through generateTournamentLineup — both mocks feed the same assertions.
const {
  generateLineupMock,
  generateTournamentLineupMock,
  generateBattingOnlyMock,
} = vi.hoisted(() => ({
  generateLineupMock: vi.fn(),
  generateTournamentLineupMock: vi.fn(),
  generateBattingOnlyMock: vi.fn(),
}));
vi.mock("../lineupEngine", () => ({
  generateLineup: generateLineupMock,
  generateTournamentLineup: generateTournamentLineupMock,
  generateBattingOnly: generateBattingOnlyMock,
  resolvePitchRuleSet: vi.fn(() => ({
    id: "littleLeague",
    limits: {},
    fallbackLimit: 105,
    restTiers: [],
  })),
}));

// These cover the hook's wiring (uiBridge / updateGame / updateTeam) for the
// non-engine paths. Full generation logic is covered by lineupEngine.test.js.
// Undo is intentionally NOT part of the hook's return — the snapshot is only
// reachable through the generate/re-roll toasts' Undo action, exercised in
// the game-scoped describe below.
const setup = (over: any = {}, inputs: any = null) => {
  const updateTeam = jest.fn();
  const updateGame = jest.fn();
  const persistTeam = jest.fn();
  const toast = makeToast();
  // Real ToastProvider.push returns a monotonically increasing id — the hook
  // records it for armed (Undo-carrying) toasts so the seams can dismiss.
  let nextToastId = 0;
  (toast.push as jest.Mock).mockImplementation(() => ++nextToastId);
  const uiBridge = {
    current: {
      getInputs: () => inputs,
      applyResult: jest.fn(),
      applyTemplate: jest.fn(),
      markSaved: jest.fn(),
    },
  };
  const previousLineupRef = { current: null };
  const undoToastIdRef = { current: null as number | null };
  const teamData = { players: [], games: [], lineupTemplates: [], ...over };
  const { result } = renderHook(() =>
    useLineupActions({
      teamDataRef: { current: teamData },
      updateTeam,
      updateGame,
      persistTeam,
      toast,
      uiBridge,
      previousLineupRef,
      undoToastIdRef,
    }),
  );
  return { result, updateTeam, updateGame, toast, uiBridge, undoToastIdRef };
};

describe("useLineupActions wiring", () => {
  it("saveCurrentGame writes the in-progress lineup to the game", () => {
    const inputs = {
      currentGame: { id: "g1" },
      currentGameAttendance: { p1: true },
      lineup: [{ P: { id: "p1" } }],
      battingLineup: [{ id: "p1" }],
      lineupQualityPenalty: 2,
    };
    const { result, updateGame, uiBridge } = setup({}, inputs);
    act(() => result.current.saveCurrentGame());
    expect(updateGame).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({
        lineup: inputs.lineup,
        battingLineup: inputs.battingLineup,
        attendance: { p1: true },
        qualityPenalty: 2,
      }),
    );
    expect(uiBridge.current.markSaved).toHaveBeenCalled();
  });

  it("saveCurrentGame warns and does not write when there is no lineup", () => {
    const { result, updateGame, toast } = setup(
      {},
      { currentGame: { id: "g1" }, lineup: null },
    );
    act(() => result.current.saveCurrentGame());
    expect(updateGame).not.toHaveBeenCalled();
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "warn" }),
    );
  });

  it("saveAttendance writes ONLY attendance — no lineup required", () => {
    const { result, updateGame, toast } = setup(
      {},
      {
        currentGame: { id: "g1" },
        currentGameAttendance: { p1: true, p2: false },
        lineup: null, // no lineup planned yet
      },
    );
    act(() => result.current.saveAttendance());
    expect(updateGame).toHaveBeenCalledWith("g1", {
      attendance: { p1: true, p2: false },
    });
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "success", title: "Attendance saved" }),
    );
  });

  it("saveLineupTemplate appends a capped template from the current lineup", () => {
    const { result, updateTeam } = setup(
      {},
      { lineup: [{ P: { id: "p1" } }], battingLineup: [] },
    );
    act(() => result.current.saveLineupTemplate("Tournament A"));
    const tpls = updateTeam.mock.calls[0][0].lineupTemplates;
    expect(tpls[tpls.length - 1]).toMatchObject({ name: "Tournament A" });
  });

  it("saveLineupTemplate stores each slot as {id, name, number}, not the engine's full record", () => {
    const fat = {
      id: "p1",
      name: "Ada",
      number: "7",
      stats: { ab: 40, h: 12 },
      pitching: { log: Array.from({ length: 30 }, (_, i) => ({ i })) },
      profile: { arm: 9, contact: 8 },
    };
    const { result, updateTeam } = setup(
      {},
      {
        lineup: [{ P: fat, BENCH: [fat] }],
        battingLineup: [fat],
      },
    );
    act(() => result.current.saveLineupTemplate("Slim"));
    const tpls = updateTeam.mock.calls[0][0].lineupTemplates;
    const tpl = tpls[tpls.length - 1];
    const slim = { id: "p1", name: "Ada", number: "7" };
    expect(tpl.lineup[0].P).toEqual(slim);
    expect(tpl.lineup[0].BENCH).toEqual([slim]);
    expect(tpl.battingLineup).toEqual([slim]);
  });

  it("applyLineupTemplate pushes the saved template into the editor via uiBridge", () => {
    const tpl = { id: "t1", name: "T1", lineup: [], battingLineup: [] };
    const { result, uiBridge } = setup({ lineupTemplates: [tpl] });
    act(() => result.current.applyLineupTemplate("t1"));
    expect(uiBridge.current.applyTemplate).toHaveBeenCalledWith(tpl);
  });

  it("deleteLineupTemplate removes the template by id", () => {
    const { result, updateTeam } = setup({
      lineupTemplates: [{ id: "t1" }, { id: "t2" }],
    });
    act(() => result.current.deleteLineupTemplate("t1"));
    expect(
      updateTeam.mock.calls[0][0].lineupTemplates.map((t: any) => t.id),
    ).toEqual(["t2"]);
  });
});

describe("useLineupActions one-game-balance toast", () => {
  // Nine present players clears the >=7 floor; the engine is mocked to succeed
  // without seasonal fairness so the relaxed-fairness toast branch is exercised.
  const players = Array.from({ length: 9 }, (_, i) => ({
    id: `p${i}`,
    name: `P${i}`,
  }));
  const makeInputs = (leagueRuleSet: string) => ({
    currentGame: { id: "g1", leagueRuleSet, applySeasonalFairness: false },
    currentGameAttendance: {},
    firstInningLineup: {},
    previousLineup: null,
    previousBattingLineup: null,
  });

  beforeEach(() => {
    generateLineupMock.mockReset();
    generateLineupMock.mockReturnValue({ lineup: [{}], battingLineup: [] });
    generateTournamentLineupMock.mockReset();
    generateTournamentLineupMock.mockReturnValue({
      lineup: [{}],
      battingLineup: [],
      tournament: { starters: {}, substitutions: [], reliefOptions: [] },
    });
  });

  it("Rec game still warns about one-game balance when fairness is off", () => {
    const { result, toast } = setup(
      { players, leagueRuleSet: "NKB", teamAge: "10U" },
      makeInputs("NKB"),
    );
    act(() => result.current.generateLineup());
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "warn",
        title: "Lineup built (one-game balance)",
      }),
    );
  });

  it("Tournament game suppresses the one-game-balance warning", () => {
    const { result, toast } = setup(
      { players, leagueRuleSet: "USSSA", teamAge: "10U" },
      makeInputs("USSSA"),
    );
    act(() => result.current.generateLineup());
    // USSSA routes through the tournament pipeline, not the Rec engine.
    expect(generateTournamentLineupMock).toHaveBeenCalled();
    expect(generateLineupMock).not.toHaveBeenCalled();
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "success", title: "Lineup generated" }),
    );
    expect(toast.push).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "Lineup built (one-game balance)" }),
    );
  });
});

describe("useLineupActions game-scoped undo buffer", () => {
  // The undo snapshot is stamped with the game it was captured from, and its
  // single reader — the toast's Undo action (which outlives a game switch:
  // the ToastProvider stack is not remounted when selectedGameId changes) —
  // must refuse once a DIFFERENT game is selected. Otherwise game 1's
  // pre-roll lineup lands in game 2's editor and the next Save writes it onto
  // game 2. Sibling of the team-switch clear covered by
  // TeamProvider.teamSwitch.test.tsx.
  const players = Array.from({ length: 9 }, (_, i) => ({
    id: `p${i}`,
    name: `P${i}`,
  }));
  const g1Lineup = [
    { P: { id: "p0" }, C: { id: "p1" }, BENCH: [{ id: "p2" }] },
  ];
  // Deliberately disjoint from the defense slots above (p3+), so each
  // stale-roster case below exercises exactly one scan: position slot (p1),
  // BENCH (p2), batting order (p8).
  const g1Batting = players.slice(3).map((p) => ({ id: p.id, name: p.name }));

  // Inputs object is mutated in place to simulate UIProvider's game switch:
  // getInputs() closes over it, so readers see the NEW selection at click time
  // exactly as the real bridge does. The roster is a fresh copy per mount so
  // the stale-roster tests can splice players out without leaking.
  const mount = () => {
    const roster = players.map((p) => ({ ...p }));
    const inputs: any = {
      currentGame: { id: "g1" },
      currentGameAttendance: {},
      firstInningLineup: {},
      lineup: g1Lineup,
      battingLineup: g1Batting,
      previousLineup: g1Lineup,
      previousBattingLineup: g1Batting,
    };
    const mounted = setup({ players: roster }, inputs);
    const switchToGame = (id: string) => {
      inputs.currentGame = { id };
      // The game-switch effect loads the new game's saved state into the
      // editor; the fresh game has none.
      inputs.lineup = null;
      inputs.battingLineup = null;
      inputs.previousLineup = null;
      inputs.previousBattingLineup = null;
    };
    const lastUndoAction = () =>
      (mounted.toast.push as jest.Mock).mock.calls
        .map((c) => c[0])
        .filter((t) => t.action)
        .pop()?.action;
    const dropFromRoster = (id: string) =>
      roster.splice(
        roster.findIndex((p) => p.id === id),
        1,
      );
    return {
      ...mounted,
      inputs,
      roster,
      switchToGame,
      lastUndoAction,
      dropFromRoster,
    };
  };

  beforeEach(() => {
    generateLineupMock.mockReset();
    generateLineupMock.mockReturnValue({
      lineup: [{ P: { id: "p2" } }],
      battingLineup: g1Batting,
    });
    generateBattingOnlyMock.mockReset();
    generateBattingOnlyMock.mockReturnValue({
      battingLineup: [...g1Batting].reverse(),
    });
  });

  // All three paths that arm the buffer (and push an Undo toast).
  const reRolls: Array<[string, (r: any) => void]> = [
    ["generateLineup", (r) => r.generateLineup()],
    ["regenerateDefense", (r) => r.regenerateDefense()],
    ["regenerateBatting", (r) => r.regenerateBatting()],
  ];

  it.each(reRolls)(
    "%s: undo after a game switch is a no-op — no cross-game write",
    (_name, run) => {
      const { result, uiBridge, switchToGame, lastUndoAction } = mount();
      act(() => run(result.current));
      const undoAction = lastUndoAction();
      expect(undoAction).toBeTruthy();

      switchToGame("g2");
      (uiBridge.current.applyResult as jest.Mock).mockClear();

      // The still-live toast button is the snapshot's only reader.
      act(() => undoAction.onClick());
      expect(uiBridge.current.applyResult).not.toHaveBeenCalled();
    },
  );

  it.each(reRolls)(
    "%s: undo without a game switch still restores",
    (_name, run) => {
      const { result, uiBridge, lastUndoAction } = mount();
      act(() => run(result.current));
      (uiBridge.current.applyResult as jest.Mock).mockClear();

      act(() => lastUndoAction().onClick());
      expect(uiBridge.current.applyResult).toHaveBeenCalledWith({
        lineup: g1Lineup,
        battingLineup: g1Batting,
      });
    },
  );

  it("re-arms for the new game — the refusal doesn't disable undo permanently", () => {
    const { result, uiBridge, inputs, switchToGame, lastUndoAction } = mount();
    act(() => result.current.regenerateDefense());

    switchToGame("g2");
    // The coach builds game 2 a lineup, then re-rolls it — arming the buffer
    // with game 2's own pre-roll state.
    const g2Lineup = [{ P: { id: "p3" } }];
    const g2Batting = [{ id: "p3", name: "P3" }];
    inputs.lineup = g2Lineup;
    inputs.battingLineup = g2Batting;
    act(() => result.current.regenerateDefense());

    (uiBridge.current.applyResult as jest.Mock).mockClear();
    act(() => lastUndoAction().onClick());
    expect(uiBridge.current.applyResult).toHaveBeenCalledWith({
      lineup: g2Lineup,
      battingLineup: g2Batting,
    });
  });

  // Stale-roster guard: a re-roll toast can outlive a player removal, and
  // restoring a snapshot that still contains the deleted kid would write them
  // back into the editor (and, on Save, onto the game). Same silent no-op
  // contract as the game/team mismatch refusals above.
  it.each([
    ["a defense slot", "p1"],
    ["the bench", "p2"],
    ["the batting order only", "p8"],
  ])(
    "undo refuses when the snapshot references a player removed from %s",
    (_where, removedId) => {
      const { result, uiBridge, lastUndoAction, dropFromRoster } = mount();
      act(() => result.current.regenerateDefense());
      dropFromRoster(removedId);
      (uiBridge.current.applyResult as jest.Mock).mockClear();

      act(() => lastUndoAction().onClick());
      expect(uiBridge.current.applyResult).not.toHaveBeenCalled();
    },
  );

  it("undo still restores after an unrelated roster change (only snapshot players matter)", () => {
    const { result, uiBridge, roster, lastUndoAction } = mount();
    act(() => result.current.regenerateDefense());
    // A NEW player joining is not a stale snapshot — nothing in the snapshot
    // is missing from the roster.
    roster.push({ id: "p9", name: "P9" });
    (uiBridge.current.applyResult as jest.Mock).mockClear();

    act(() => lastUndoAction().onClick());
    expect(uiBridge.current.applyResult).toHaveBeenCalledWith({
      lineup: g1Lineup,
      battingLineup: g1Batting,
    });
  });
});

describe("useLineupActions undo-toast id tracking", () => {
  // The hook's half of the stale-toast fix: record the id of every ARMED
  // (Undo-carrying) toast in the shared undoToastIdRef so the seams — game
  // switch (UIProvider → TeamProvider.dismissLineupUndoToast) and team switch
  // (TeamProvider's team-doc teardown) — can dismiss the live toast. And keep
  // at most ONE alive: a re-roll overwrites the snapshot, so the previous
  // toast's Undo button no longer describes what tapping it would restore.
  const players = Array.from({ length: 9 }, (_, i) => ({
    id: `p${i}`,
    name: `P${i}`,
  }));
  const lineup = [{ P: { id: "p0" } }];
  const batting = [{ id: "p0", name: "P0" }];
  const armedInputs = () => ({
    currentGame: { id: "g1" },
    currentGameAttendance: {},
    firstInningLineup: {},
    lineup,
    battingLineup: batting,
    previousLineup: lineup,
    previousBattingLineup: batting,
  });

  beforeEach(() => {
    generateLineupMock.mockReset();
    generateLineupMock.mockReturnValue({ lineup, battingLineup: batting });
    generateBattingOnlyMock.mockReset();
    generateBattingOnlyMock.mockReturnValue({
      battingLineup: [...batting].reverse(),
    });
  });

  it("records the armed toast's id so the seams can dismiss it", () => {
    const { result, toast, undoToastIdRef } = setup({ players }, armedInputs());
    act(() => result.current.generateLineup());
    const results = (toast.push as jest.Mock).mock.results;
    const armedId = results[results.length - 1].value;
    expect(undoToastIdRef.current).toBe(armedId);
    expect(toast.dismiss).not.toHaveBeenCalled();
  });

  it("does NOT track an Undo-less first build (nothing for the seams to dismiss)", () => {
    const { result, undoToastIdRef } = setup(
      { players },
      { ...armedInputs(), previousLineup: null, previousBattingLineup: null },
    );
    act(() => result.current.generateLineup());
    expect(undoToastIdRef.current).toBeNull();
  });

  it("a new roll dismisses ONLY the previous undo toast and re-arms with the new id", () => {
    const { result, toast, undoToastIdRef } = setup({ players }, armedInputs());
    act(() => result.current.regenerateDefense());
    const firstId = undoToastIdRef.current;
    act(() => result.current.regenerateBatting());
    const secondId = undoToastIdRef.current;
    expect(secondId).not.toBe(firstId);
    // Exactly the stale toast was dismissed — no unrelated ids.
    expect((toast.dismiss as jest.Mock).mock.calls).toEqual([[firstId]]);
  });

  it("a failed roll leaves the live toast (its snapshot is still valid)", () => {
    const { result, toast, undoToastIdRef } = setup({ players }, armedInputs());
    act(() => result.current.regenerateDefense());
    const armedId = undoToastIdRef.current;
    generateLineupMock.mockReturnValue({ error: "unsatisfiable" });
    act(() => result.current.regenerateDefense());
    // The error path never reached the snapshot overwrite — the armed toast's
    // Undo still restores exactly what it says.
    expect(toast.dismiss).not.toHaveBeenCalled();
    expect(undoToastIdRef.current).toBe(armedId);
  });
});

describe("useLineupActions mid-game removal redraft", () => {
  const players = Array.from({ length: 10 }, (_, i) => ({
    id: `p${i}`,
    name: `P${i}`,
  }));
  const slim = (i: number) => ({ id: `p${i}`, name: `P${i}` });
  // p0 pitches, p1 plays SS, p2/p3 field; p8 and p9 rotate on the bench.
  const inning = (bench: number[]) => ({
    P: slim(0),
    SS: slim(1),
    "1B": slim(2),
    "2B": slim(3),
    BENCH: bench.map(slim),
  });
  // p9 has sat twice by inning 2 (index 2), p8 once.
  const lineup = [inning([9]), inning([8]), inning([9, 8]), inning([8])];
  const game = (leagueRuleSet: string) => ({
    id: "g1",
    date: "2026-06-20",
    leagueRuleSet,
    lineup,
    battingLineup: players.map((p) => ({ id: p.id, name: p.name })),
    attendance: {},
    tournamentPlan: { starters: {}, substitutions: [] },
  });
  const depthChart = { SS: ["p3"] };

  beforeEach(() => {
    generateLineupMock.mockReset();
    // Echo the lineup it was handed, so the merge is visible in the patch.
    generateLineupMock.mockImplementation((input: any) => ({
      lineup: input.currentLineup,
      battingLineup: [],
    }));
  });

  it("fills the vacated spot from the bench without moving anyone else in the current inning", () => {
    const rec = game("NKB");
    const { result, updateGame } = setup(
      { players, games: [rec], depthChart, leagueRuleSet: "NKB" },
      { currentGame: rec },
    );
    act(() =>
      result.current.removePlayerMidGame("p1", { fromInning: 2, gameId: "g1" }),
    );
    const patch = updateGame.mock.calls[0][1];
    const inn = patch.lineup[2];
    // p9 has sat the most (twice) — they take SS; nobody else moved.
    expect(inn.SS.id).toBe("p9");
    expect(inn.P.id).toBe("p0");
    expect(inn["1B"].id).toBe("p2");
    expect(inn["2B"].id).toBe("p3");
    expect(inn.BENCH.map((p: any) => p.id)).toEqual(["p8"]);
    // Innings already played are untouched.
    expect(patch.lineup[0]).toEqual(lineup[0]);
    expect(patch.lineup[1]).toEqual(lineup[1]);
    // The engine plans only the innings AFTER the current one, from the facts.
    const call = generateLineupMock.mock.calls[0][0];
    expect(call.fromInning).toBe(3);
    expect(call.currentLineup[2]).toEqual(inn);
    expect(call.activePlayers.some((p: any) => p.id === "p1")).toBe(false);
    expect(patch.midGameRemovals.p1).toMatchObject({ fromInning: 2 });
    expect(patch.battingLineup.some((p: any) => p.id === "p1")).toBe(false);
  });

  it("a kid on the bench just leaves it — the field is untouched", () => {
    const rec = game("NKB");
    const { result, updateGame } = setup(
      { players, games: [rec], leagueRuleSet: "NKB" },
      { currentGame: rec },
    );
    act(() =>
      result.current.removePlayerMidGame("p8", { fromInning: 1, gameId: "g1" }),
    );
    const inn = updateGame.mock.calls[0][1].lineup[1];
    expect(inn.BENCH).toEqual([]);
    expect(inn.SS.id).toBe("p1");
    expect(generateLineupMock.mock.calls[0][0].fromInning).toBe(2);
  });

  it("removing the pitcher lets the engine re-solve from the current inning", () => {
    const rec = game("NKB");
    const { result } = setup(
      { players, games: [rec], leagueRuleSet: "NKB" },
      { currentGame: rec },
    );
    act(() =>
      result.current.removePlayerMidGame("p0", { fromInning: 1, gameId: "g1" }),
    );
    expect(generateLineupMock).toHaveBeenCalledTimes(1);
    expect(generateLineupMock.mock.calls[0][0]).toMatchObject({
      fromInning: 1,
      currentLineup: lineup,
    });
  });

  it("falls back to re-solving the current inning when the re-plan fails", () => {
    const rec = game("NKB");
    generateLineupMock
      .mockReturnValueOnce({ error: "no catcher" })
      .mockImplementationOnce((input: any) => ({
        lineup: input.currentLineup,
        battingLineup: [],
      }));
    const { result, updateGame } = setup(
      { players, games: [rec], leagueRuleSet: "NKB" },
      { currentGame: rec },
    );
    act(() =>
      result.current.removePlayerMidGame("p1", { fromInning: 2, gameId: "g1" }),
    );
    expect(generateLineupMock.mock.calls[1][0].fromInning).toBe(2);
    expect(updateGame).toHaveBeenCalledTimes(1);
  });

  it("tournament removal redrafts competitively and clears the stale subs script", () => {
    const usssa = game("USSSA");
    const { result, updateGame } = setup(
      { players, games: [usssa], depthChart, leagueRuleSet: "USSSA" },
      { currentGame: usssa },
    );
    act(() =>
      result.current.removePlayerMidGame("p1", { fromInning: 1, gameId: "g1" }),
    );
    expect(generateLineupMock).toHaveBeenCalledWith(
      expect.objectContaining({ competitive: true, depthChart, fromInning: 2 }),
    );
    const patch = updateGame.mock.calls[0][1];
    expect(patch.tournamentPlan).toBeNull();
    expect(patch.midGameRemovals.p1).toMatchObject({ fromInning: 1 });
  });

  // A Tournament game on a starter-first playing-time mode keeps that mode
  // for the innings left: the tournament planner continues the game instead
  // of the competitive fairness engine.
  describe("Tournament playing-time mode", () => {
    const plan = {
      starters: { SS: slim(9) },
      substitutions: [],
      reliefOptions: [],
    };
    // The planner's own innings, recognisable in the patch.
    const planned = (input: any) => ({
      lineup: input.currentLineup.map((inn: any) => ({
        ...inn,
        planned: true,
      })),
      battingLineup: [],
      tournament: plan,
    });
    beforeEach(() => {
      generateTournamentLineupMock.mockReset();
      generateTournamentLineupMock.mockImplementation(planned);
    });

    it.each(["starters", "min1", "min2"])(
      "%s: the planner continues the game and its plan is saved",
      (mode) => {
        const usssa = { ...game("USSSA"), manualLocks: { "2B": "p3" } };
        const { result, updateGame } = setup(
          {
            players,
            games: [usssa],
            depthChart,
            leagueRuleSet: "USSSA",
            tournamentPlayingTime: mode,
          },
          { currentGame: usssa },
        );
        act(() =>
          result.current.removePlayerMidGame("p1", {
            fromInning: 1,
            gameId: "g1",
          }),
        );
        expect(generateLineupMock).not.toHaveBeenCalled();
        expect(generateTournamentLineupMock).toHaveBeenCalledTimes(1);
        const call = generateTournamentLineupMock.mock.calls[0][0];
        expect(call).toMatchObject({
          playingTime: mode,
          fromInning: 2,
          stickyOverridesById: { "2B": "p3" },
        });
        // The planner is told about this removal — it is how it knows whose
        // spot was taken over — and never handed the removed player.
        expect(call.currentGame.midGameRemovals.p1).toMatchObject({
          fromInning: 1,
        });
        expect(call.activePlayers.some((p: any) => p.id === "p1")).toBe(false);
        // The inning in play: the bench kid stepped in, exactly as before.
        expect(call.currentLineup[1].SS.id).toBe("p8");

        const patch = updateGame.mock.calls[0][1];
        expect(patch.lineup[0]).toEqual(lineup[0]);
        expect(patch.lineup[1]).toEqual(call.currentLineup[1]);
        // Only the innings after it are the planner's.
        expect(patch.lineup[1].planned).toBeUndefined();
        expect(patch.lineup[2].planned).toBe(true);
        expect(patch.lineup[3].planned).toBe(true);
        expect(patch.tournamentPlan).toEqual(plan);
        expect(patch.midGameRemovals.p1).toMatchObject({ fromInning: 1 });
      },
    );

    it("the game's own mode wins over the team's, both ways", () => {
      const own = { ...game("USSSA"), playingTime: "min1" };
      const a = setup(
        { players, games: [own], leagueRuleSet: "USSSA" },
        { currentGame: own },
      );
      act(() =>
        a.result.current.removePlayerMidGame("p1", {
          fromInning: 1,
          gameId: "g1",
        }),
      );
      expect(generateTournamentLineupMock).toHaveBeenCalledTimes(1);
      expect(generateTournamentLineupMock.mock.calls[0][0].playingTime).toBe(
        "min1",
      );

      generateTournamentLineupMock.mockClear();
      const balanced = { ...game("USSSA"), playingTime: "balanced" };
      const b = setup(
        {
          players,
          games: [balanced],
          leagueRuleSet: "USSSA",
          tournamentPlayingTime: "starters",
        },
        { currentGame: balanced },
      );
      act(() =>
        b.result.current.removePlayerMidGame("p1", {
          fromInning: 1,
          gameId: "g1",
        }),
      );
      expect(generateTournamentLineupMock).not.toHaveBeenCalled();
      expect(generateLineupMock).toHaveBeenCalledTimes(1);
      expect(b.updateGame.mock.calls[0][1].tournamentPlan).toBeNull();
    });

    it("a Rec game never uses the planner, whatever the team's mode says", () => {
      const rec = game("NKB");
      const { result } = setup(
        {
          players,
          games: [rec],
          leagueRuleSet: "NKB",
          tournamentPlayingTime: "starters",
        },
        { currentGame: rec },
      );
      act(() =>
        result.current.removePlayerMidGame("p1", {
          fromInning: 1,
          gameId: "g1",
        }),
      );
      expect(generateTournamentLineupMock).not.toHaveBeenCalled();
      expect(generateLineupMock).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["refuses", () => ({ error: "No eligible player available for C." })],
      [
        "throws",
        () => {
          throw new Error("boom");
        },
      ],
      ["comes back short", () => ({ lineup: [lineup[0]], battingLineup: [] })],
    ])(
      "when the planner %s, the competitive engine re-plans instead",
      (_label, impl) => {
        const errorSpy = jest
          .spyOn(console, "error")
          .mockImplementation(() => {});
        generateTournamentLineupMock.mockImplementation(impl as any);
        const usssa = game("USSSA");
        const { result, updateGame, toast } = setup(
          {
            players,
            games: [usssa],
            leagueRuleSet: "USSSA",
            tournamentPlayingTime: "starters",
          },
          { currentGame: usssa },
        );
        act(() =>
          result.current.removePlayerMidGame("p1", {
            fromInning: 1,
            gameId: "g1",
          }),
        );
        expect(generateLineupMock).toHaveBeenCalledWith(
          expect.objectContaining({ competitive: true, fromInning: 2 }),
        );
        const patch = updateGame.mock.calls[0][1];
        expect(patch.lineup[1].SS.id).toBe("p8");
        expect(patch.tournamentPlan).toBeNull();
        expect(patch.midGameRemovals.p1).toMatchObject({ fromInning: 1 });
        expect((toast.push as jest.Mock).mock.calls[0][0].kind).toBe("success");
        errorSpy.mockRestore();
      },
    );

    it("removing the pitcher re-solves the inning in play with the planner too", () => {
      const usssa = game("USSSA");
      const { result, updateGame, toast } = setup(
        {
          players,
          games: [usssa],
          leagueRuleSet: "USSSA",
          tournamentPlayingTime: "starters",
        },
        { currentGame: usssa },
      );
      act(() =>
        result.current.removePlayerMidGame("p0", {
          fromInning: 1,
          gameId: "g1",
        }),
      );
      expect(generateTournamentLineupMock).toHaveBeenCalledTimes(1);
      expect(generateTournamentLineupMock.mock.calls[0][0]).toMatchObject({
        fromInning: 1,
        currentLineup: lineup,
      });
      const patch = updateGame.mock.calls[0][1];
      // The inning already played is the record, not the planner's copy.
      expect(patch.lineup[0]).toEqual(lineup[0]);
      expect(patch.lineup[1].planned).toBe(true);
      expect(patch.tournamentPlan).toEqual(plan);
      expect((toast.push as jest.Mock).mock.calls[0][0].message).toMatch(
        /Defense re-planned on your playing-time setting/,
      );
    });

    it("tells the coach what the mode couldn't deliver in the innings left", () => {
      generateTournamentLineupMock.mockImplementation((input: any) => ({
        ...planned(input),
        warnings: [
          "Playing time: P9 is in the field for 0 of 1 inning — no spot P9 is cleared to play opens up for more.",
        ],
      }));
      const usssa = game("USSSA");
      const { result, toast } = setup(
        {
          players,
          games: [usssa],
          leagueRuleSet: "USSSA",
          tournamentPlayingTime: "min1",
        },
        { currentGame: usssa },
      );
      act(() =>
        result.current.removePlayerMidGame("p1", {
          fromInning: 1,
          gameId: "g1",
        }),
      );
      expect((toast.push as jest.Mock).mock.calls[0][0].message).toMatch(
        /Heads up: Playing time: P9 is in the field for 0 of 1 inning/,
      );
    });
  });

  it("rec removal keeps the relaxed rebuild and leaves the plan untouched", () => {
    const rec = game("NKB");
    const { result, updateGame } = setup(
      { players, games: [rec], depthChart, leagueRuleSet: "NKB" },
      { currentGame: rec },
    );
    act(() =>
      result.current.removePlayerMidGame("p1", { fromInning: 1, gameId: "g1" }),
    );
    expect(generateLineupMock).toHaveBeenCalledWith(
      expect.objectContaining({ competitive: false, relaxFairness: true }),
    );
    const patch = updateGame.mock.calls[0][1];
    expect(patch).not.toHaveProperty("tournamentPlan");
  });
});

describe("useLineupActions — every roll builds the same engine input", () => {
  // Generate, Re-roll Defense and Re-roll Batting used to assemble the engine
  // input three times by hand and drifted: the re-rolls lost the pitching
  // format (so a Kid-Pitch game lost its game-long pitcher and the pitch/catch
  // rule), skipped the sub gate, and Re-roll Defense ran the Rec engine on a
  // Tournament game. These pin what each one hands the engine.
  const regulars = Array.from({ length: 9 }, (_, i) => ({
    id: `p${i}`,
    name: `P${i}`,
  }));
  // A borrowed sub attached to no tournament, and a roster-inactive kid whose
  // stale attendance still says "present" — neither is in this game's pool.
  const guest = { id: "sub1", name: "Guest", isSub: true };
  const inactive = { id: "gone", name: "Gone", present: false };
  const players = [...regulars, guest, inactive];
  const lineup = [{ P: { id: "p0" }, C: { id: "p1" } }];
  const batting = regulars.map((p) => ({ id: p.id, name: p.name }));
  const plan = {
    starters: { P: { id: "p0" } },
    substitutions: [{ inning: 3 }],
    reliefOptions: [],
  };
  const team = (leagueRuleSet: string) => ({
    players,
    leagueRuleSet,
    teamAge: "10U",
    pitchingFormat: "Kid Pitch",
    catcherMaxInnings: "3",
    defenseSize: "9",
  });
  const inputsFor = (leagueRuleSet: string): any => ({
    currentGame: { id: "g1", date: "2026-06-20", leagueRuleSet },
    currentGameAttendance: { sub1: true, gone: true },
    firstInningLineup: { P: "p3" },
    lineup,
    battingLineup: batting,
    previousLineup: lineup,
    previousBattingLineup: batting,
    lineupQualityPenalty: 4,
    tournamentPlan: leagueRuleSet === "USSSA" ? plan : null,
  });
  const newLineup = [{ P: { id: "p3" }, C: { id: "p1" } }];
  const newPlan = { starters: { P: { id: "p3" } }, substitutions: [] };
  const poolIds = (call: any) =>
    call.activePlayers.map((p: any) => p.id).sort();
  const regularIds = regulars.map((p) => p.id).sort();

  beforeEach(() => {
    generateLineupMock.mockReset();
    generateLineupMock.mockReturnValue({
      lineup: newLineup,
      battingLineup: batting,
      qualityPenalty: 1,
    });
    generateTournamentLineupMock.mockReset();
    generateTournamentLineupMock.mockReturnValue({
      lineup: newLineup,
      battingLineup: batting,
      tournament: newPlan,
    });
    generateBattingOnlyMock.mockReset();
    generateBattingOnlyMock.mockReturnValue({
      battingLineup: [...batting].reverse(),
    });
  });

  const rolls: Array<[string, (r: any) => void, () => any]> = [
    ["generateLineup", (r) => r.generateLineup(), () => generateLineupMock],
    [
      "regenerateDefense",
      (r) => r.regenerateDefense(),
      () => generateLineupMock,
    ],
    [
      "regenerateBatting",
      (r) => r.regenerateBatting(),
      () => generateBattingOnlyMock,
    ],
  ];

  it.each(rolls)(
    "%s: Kid-Pitch rules, catcher policy and the game's own pool reach the engine",
    (_name, run, engine) => {
      const { result } = setup(team("NKB"), inputsFor("NKB"));
      act(() => run(result.current));
      expect(engine()).toHaveBeenCalledTimes(1);
      const call = engine().mock.calls[0][0];
      expect(call).toMatchObject({
        pitchingFormat: "Kid Pitch",
        catcherMaxInnings: "3",
        leagueRuleSet: "NKB",
        competitive: false,
        teamAge: "10U",
      });
      expect(call.sameDayRoles).toBeTruthy();
      expect(call.pitchRuleSet).toBeTruthy();
      // The sub gate and the roster-inactive kid: both out, whatever a stale
      // attendance map says.
      expect(poolIds(call)).toEqual(regularIds);
    },
  );

  it("Re-roll Defense keeps the coach's first-inning pins (the chosen pitcher)", () => {
    const { result } = setup(team("NKB"), inputsFor("NKB"));
    act(() => result.current.regenerateDefense());
    expect(
      generateLineupMock.mock.calls[0][0].firstInningOverridesById,
    ).toEqual({ P: "p3" });
  });

  it("Re-roll Defense on a Tournament game runs the tournament pipeline and keeps its plan", () => {
    const { result, uiBridge } = setup(team("USSSA"), inputsFor("USSSA"));
    act(() => result.current.regenerateDefense());
    expect(generateTournamentLineupMock).toHaveBeenCalledTimes(1);
    expect(generateLineupMock).not.toHaveBeenCalled();
    const call = generateTournamentLineupMock.mock.calls[0][0];
    expect(call).toMatchObject({
      pitchingFormat: "Kid Pitch",
      competitive: true,
      firstInningOverridesById: { P: "p3" },
    });
    expect(poolIds(call)).toEqual(regularIds);
    // The new defense arrives WITH its starters/subs plan; batting is kept.
    expect(uiBridge.current.applyResult).toHaveBeenCalledWith({
      lineup: newLineup,
      battingLineup: batting,
      qualityPenalty: undefined,
      tournament: newPlan,
    });
    expect(
      (uiBridge.current.applyResult as jest.Mock).mock.calls[0][0].tournament,
    ).toBe(newPlan);
  });

  // Tournament playing-time mode: the game's own choice, else the team's,
  // else "balanced" — and the same answer on Generate and on a re-roll.
  const tournamentRolls = rolls.slice(0, 2);
  it.each(tournamentRolls)(
    "%s: the Tournament playing-time mode reaches the engine (game, then team, then balanced)",
    (_name, run) => {
      const modeFor = (teamMode?: string, gameMode?: string) => {
        generateTournamentLineupMock.mockClear();
        const inputs = inputsFor("USSSA");
        if (gameMode !== undefined) inputs.currentGame.playingTime = gameMode;
        const { result } = setup(
          { ...team("USSSA"), tournamentPlayingTime: teamMode },
          inputs,
        );
        act(() => run(result.current));
        return generateTournamentLineupMock.mock.calls[0][0].playingTime;
      };
      expect(modeFor()).toBe("balanced");
      expect(modeFor("min2")).toBe("min2");
      // "" on the game = "use the team's".
      expect(modeFor("min2", "")).toBe("min2");
      expect(modeFor("min2", "starters")).toBe("starters");
      expect(modeFor(undefined, "min1")).toBe("min1");
    },
  );

  it("Re-roll Defense on a Rec game carries the new quality score", () => {
    const { result, uiBridge } = setup(team("NKB"), inputsFor("NKB"));
    act(() => result.current.regenerateDefense());
    expect(
      (uiBridge.current.applyResult as jest.Mock).mock.calls[0][0],
    ).toMatchObject({ lineup: newLineup, qualityPenalty: 1 });
  });

  it("a Tournament re-roll that changes nothing says so and arms no Undo", () => {
    generateTournamentLineupMock.mockReturnValue({
      lineup: [{ P: { id: "p0" }, C: { id: "p1" } }],
      battingLineup: batting,
      tournament: plan,
    });
    const { result, uiBridge, toast, undoToastIdRef } = setup(
      team("USSSA"),
      inputsFor("USSSA"),
    );
    act(() => result.current.regenerateDefense());
    expect(uiBridge.current.applyResult).not.toHaveBeenCalled();
    expect(undoToastIdRef.current).toBeNull();
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "info", title: "Defense unchanged" }),
    );
  });

  it("Re-roll Batting leaves the defense's plan and quality score in place", () => {
    const { result, uiBridge } = setup(team("USSSA"), inputsFor("USSSA"));
    act(() => result.current.regenerateBatting());
    const applied = (uiBridge.current.applyResult as jest.Mock).mock
      .calls[0][0];
    // Omitting these told the editor to clear them.
    expect(applied.tournament).toBe(plan);
    expect(applied.qualityPenalty).toBe(4);
    expect(applied.lineup).toBe(lineup);
  });

  it.each([
    ["regenerateDefense", (r: any) => r.regenerateDefense()],
    ["regenerateBatting", (r: any) => r.regenerateBatting()],
    ["generateLineup", (r: any) => r.generateLineup()],
  ])(
    "%s: Undo on a Tournament game brings the plan and quality score back",
    (_name, run) => {
      const { result, uiBridge, toast } = setup(
        team("USSSA"),
        inputsFor("USSSA"),
      );
      act(() => run(result.current));
      const undo = (toast.push as jest.Mock).mock.calls
        .map((c) => c[0])
        .filter((t) => t.action)
        .pop().action;
      (uiBridge.current.applyResult as jest.Mock).mockClear();
      act(() => undo.onClick());
      const restored = (uiBridge.current.applyResult as jest.Mock).mock
        .calls[0][0];
      expect(restored.lineup).toBe(lineup);
      expect(restored.battingLineup).toBe(batting);
      // Was restored as { lineup, battingLineup } only — which nulled the
      // substitution/relief plan and the quality chip.
      expect(restored.tournament).toBe(plan);
      expect(restored.qualityPenalty).toBe(4);
    },
  );

  it.each([
    ["generateLineup", (r: any) => r.generateLineup(), "Lineup generated"],
    [
      "regenerateDefense",
      (r: any) => r.regenerateDefense(),
      "Defense re-rolled",
    ],
  ])(
    "%s: a note the engine attaches to a built lineup reaches the coach",
    (_name, run, title) => {
      generateTournamentLineupMock.mockReturnValue({
        lineup: newLineup,
        battingLineup: batting,
        tournament: newPlan,
        warnings: ["Catcher limit of 2 innings can't be met — P1 catches 6."],
      });
      const { result, uiBridge, toast } = setup(
        team("USSSA"),
        inputsFor("USSSA"),
      );
      act(() => run(result.current));
      expect(uiBridge.current.applyResult).toHaveBeenCalled();
      expect(toast.push).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "warn",
          title,
          message: expect.stringContaining("Catcher limit of 2 innings"),
        }),
      );
    },
  );

  it.each([
    ["generateLineup", (r: any) => r.generateLineup()],
    ["regenerateDefense", (r: any) => r.regenerateDefense()],
  ])(
    "%s: an engine exception becomes an error toast, not a dead button",
    (_name, run) => {
      const spy = jest.spyOn(console, "error").mockImplementation(() => {});
      generateLineupMock.mockImplementation(() => {
        throw new TypeError("Cannot read properties of undefined");
      });
      const { result, uiBridge, toast } = setup(team("NKB"), inputsFor("NKB"));
      expect(() => act(() => run(result.current))).not.toThrow();
      expect(uiBridge.current.applyResult).not.toHaveBeenCalled();
      expect(toast.push).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "error",
          message: expect.stringContaining("Nothing was changed"),
        }),
      );
      spy.mockRestore();
    },
  );
});

describe("useLineupActions mid-game removal — safety of the automatic fill", () => {
  const ALL = ["P", "C", "1B", "2B", "3B", "SS", "LF", "CF", "RF"];
  const slim = (i: number) => ({ id: `p${i}`, name: `P${i}` });
  const inning = (bench: number[]) => ({
    P: slim(0),
    C: slim(1),
    SS: slim(2),
    "1B": slim(3),
    BENCH: bench.map(slim),
  });
  // p9 has sat the most by inning index 2, then p8, then p7.
  const lineup = [
    inning([9, 8]),
    inning([9, 7]),
    inning([9, 8, 7]),
    inning([8]),
  ];
  const roster = (over: Record<string, any> = {}) =>
    Array.from({ length: 10 }, (_, i) => ({
      id: `p${i}`,
      name: `P${i}`,
      comfortablePositions: ALL,
      ...(over[`p${i}`] || {}),
    }));
  const game = (over: any = {}) => ({
    id: "g1",
    date: "2026-06-20",
    leagueRuleSet: "NKB",
    lineup,
    battingLineup: [],
    attendance: {},
    ...over,
  });

  beforeEach(() => {
    generateLineupMock.mockReset();
    generateLineupMock.mockImplementation((input: any) => ({
      lineup: input.currentLineup,
      battingLineup: [],
    }));
  });

  it("does not drop an outfield-only kid at shortstop", () => {
    // p9 has sat the most but lists only the outfield — the modern way a team
    // says "not the infield". Only the legacy restrictions list was checked.
    const g = game();
    const { result, updateGame } = setup(
      {
        players: roster({ p9: { comfortablePositions: ["LF", "CF", "RF"] } }),
        games: [g],
        leagueRuleSet: "NKB",
      },
      { currentGame: g },
    );
    act(() =>
      result.current.removePlayerMidGame("p2", { fromInning: 2, gameId: "g1" }),
    );
    const inn = updateGame.mock.calls[0][1].lineup[2];
    expect(inn.SS.id).toBe("p8");
    expect(inn.BENCH.map((p: any) => p.id)).toEqual(["p9", "p7"]);
  });

  it("only a kid cleared to catch takes over behind the plate", () => {
    const noC = { comfortablePositions: ALL.filter((p) => p !== "C") };
    const g = game();
    const { result, updateGame } = setup(
      { players: roster({ p9: noC, p8: noC }), games: [g] },
      { currentGame: g },
    );
    act(() =>
      result.current.removePlayerMidGame("p1", { fromInning: 2, gameId: "g1" }),
    );
    expect(updateGame.mock.calls[0][1].lineup[2].C.id).toBe("p7");
  });

  it("Kid Pitch: a kid who already pitched today is not sent to catch", () => {
    // p9 threw in this morning's game; the pitch/catch rule keeps him out from
    // behind the plate even though he has sat the most.
    const g = game({ pitchingFormat: "Kid Pitch" });
    const players = roster({
      p9: {
        pitching: {
          log: [{ date: "2026-06-20", pitches: 20, gameId: "g0" }],
        },
      },
    });
    const { result, updateGame } = setup(
      { players, games: [g] },
      { currentGame: g },
    );
    act(() =>
      result.current.removePlayerMidGame("p1", { fromInning: 2, gameId: "g1" }),
    );
    expect(updateGame.mock.calls[0][1].lineup[2].C.id).toBe("p8");
  });

  it("nobody on the bench is cleared: the engine re-solves the inning instead", () => {
    const of = { comfortablePositions: ["LF", "CF", "RF"] };
    const g = game();
    const { result } = setup(
      { players: roster({ p9: of, p8: of, p7: of }), games: [g] },
      { currentGame: g },
    );
    act(() =>
      result.current.removePlayerMidGame("p2", { fromInning: 2, gameId: "g1" }),
    );
    expect(generateLineupMock).toHaveBeenCalledTimes(1);
    expect(generateLineupMock.mock.calls[0][0]).toMatchObject({
      fromInning: 2,
      currentLineup: lineup,
    });
  });

  it("a full re-solve leaves the innings already played exactly as recorded", () => {
    // The engine replays played innings from the players still in the game,
    // so the hurt kid is gone from every bench he sat on earlier — his sat
    // innings must not vanish from the saved game with him.
    generateLineupMock.mockImplementation((input: any) => {
      const still = new Set(input.activePlayers.map((p: any) => p.id));
      return {
        lineup: input.currentLineup.map((inn: any) => ({
          ...inn,
          BENCH: inn.BENCH.filter((b: any) => still.has(b.id)),
        })),
        battingLineup: [],
      };
    });
    // p0 sat the first inning and has pitched since. Replacing a pitcher is
    // always the engine's call, so this is a full re-solve from inning 2.
    const played = { ...inning([0, 9]), P: slim(5) };
    const g = game({ lineup: [played, inning([5, 9]), inning([5, 9])] });
    const { result, updateGame } = setup(
      { players: roster(), games: [g] },
      { currentGame: g },
    );
    act(() =>
      result.current.removePlayerMidGame("p0", { fromInning: 1, gameId: "g1" }),
    );
    expect(generateLineupMock.mock.calls[0][0].fromInning).toBe(1);
    const saved = updateGame.mock.calls[0][1].lineup;
    expect(saved[0]).toEqual(played);
    expect(saved[1].BENCH.map((p: any) => p.id)).toEqual(["p5", "p9"]);
  });

  it("the rebuild gets the game's pitching format and pool, like Generate", () => {
    const g = game({ pitchingFormat: "Kid Pitch" });
    const players = [
      ...roster(),
      { id: "sub1", name: "Guest", isSub: true },
      { id: "gone", name: "Gone", present: false },
    ];
    const { result } = setup(
      { players, games: [g], catcherMaxInnings: "2" },
      { currentGame: g },
    );
    act(() =>
      result.current.removePlayerMidGame("p2", { fromInning: 1, gameId: "g1" }),
    );
    const call = generateLineupMock.mock.calls[0][0];
    expect(call).toMatchObject({
      pitchingFormat: "Kid Pitch",
      catcherMaxInnings: "2",
      relaxFairness: true,
    });
    const ids = call.activePlayers.map((p: any) => p.id);
    expect(ids).not.toContain("p2");
    expect(ids).not.toContain("sub1");
    expect(ids).not.toContain("gone");
    expect(ids).toHaveLength(9);
  });

  it("an engine exception is reported and the game is left untouched", () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    generateLineupMock.mockImplementation(() => {
      throw new TypeError(
        "Cannot read properties of undefined (reading 'positions')",
      );
    });
    const g = game();
    const { result, updateGame, toast } = setup(
      { players: roster(), games: [g] },
      { currentGame: g },
    );
    // Removing the pitcher always goes to the engine.
    expect(() =>
      act(() =>
        result.current.removePlayerMidGame("p0", {
          fromInning: 1,
          gameId: "g1",
        }),
      ),
    ).not.toThrow();
    expect(updateGame).not.toHaveBeenCalled();
    expect(toast.push).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "error",
        title: "Rebuild failed",
        message: expect.stringContaining("Nothing was changed"),
      }),
    );
    spy.mockRestore();
  });

  it("a re-plan that throws falls through to the full re-solve", () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    generateLineupMock
      .mockImplementationOnce(() => {
        throw new Error("boom");
      })
      .mockImplementationOnce((input: any) => ({
        lineup: input.currentLineup,
        battingLineup: [],
      }));
    const g = game();
    const { result, updateGame } = setup(
      { players: roster(), games: [g] },
      { currentGame: g },
    );
    act(() =>
      result.current.removePlayerMidGame("p2", { fromInning: 1, gameId: "g1" }),
    );
    expect(generateLineupMock).toHaveBeenCalledTimes(2);
    expect(generateLineupMock.mock.calls[1][0].fromInning).toBe(1);
    expect(updateGame).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});
