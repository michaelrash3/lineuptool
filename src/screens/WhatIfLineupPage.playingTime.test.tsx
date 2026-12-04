import React from "react";
import { vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { WhatIfLineupPage } from "./WhatIfLineupPage";
import { OptimalLineupPanel } from "../components/OptimalLineupPanel";
import { renderWithProviders } from "../test-utils";
import { generateTournamentLineup } from "../lineupEngine";

// The real engine still runs — the wrapper only records what it was handed,
// which is the thing under test: the sandbox must ask for the same Tournament
// playing-time mode the real Generate does (useLineupActions), or it previews
// a rotation the game will never be built with.
vi.mock("../lineupEngine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lineupEngine")>();
  return {
    ...actual,
    generateTournamentLineup: vi.fn((input: any) =>
      actual.generateTournamentLineup(input),
    ),
  };
});

const competitive = generateTournamentLineup as unknown as ReturnType<
  typeof vi.fn
>;

const roster = Array.from({ length: 11 }, (_, i) => ({
  id: `p${i}`,
  name: `Player ${i}`,
  number: `${i + 1}`,
  comfortablePositions: ["P", "C", "1B", "2B", "3B", "SS", "LF", "CF", "RF"],
  isCatcher: i < 3,
}));

const team = (
  teamOver: Record<string, unknown> = {},
  gameOver: Record<string, unknown> = {},
) => ({
  players: roster,
  games: [
    {
      id: "g1",
      date: "2099-05-01",
      opponent: "Rays",
      status: "scheduled",
      leagueRuleSet: "USSSA",
      ...gameOver,
    },
  ],
  evaluationEvents: [],
  teamAge: "10U",
  leagueRuleSet: "USSSA",
  defenseSize: 9,
  positionLock: false,
  battingSize: "roster",
  pitchingFormat: "Kid Pitch",
  inningsCount: 6,
  currentSeason: "Spring 2099",
  ...teamOver,
});

const modesAsked = () =>
  competitive.mock.calls.map((c: any[]) => c[0].playingTime);

describe("What-If sandbox — Tournament playing-time mode", () => {
  beforeEach(() => {
    competitive.mockClear();
  });

  const open = (t: ReturnType<typeof team>) =>
    renderWithProviders(
      <MemoryRouter>
        <WhatIfLineupPage />
      </MemoryRouter>,
      { team: { team: t, currentRole: "head", realRole: "head" } },
    );

  it("asks for the team's mode", () => {
    open(team({ tournamentPlayingTime: "starters" }));
    expect(competitive).toHaveBeenCalled();
    expect(new Set(modesAsked())).toEqual(new Set(["starters"]));
  });

  it("lets the game's own choice win", () => {
    open(team({ tournamentPlayingTime: "starters" }, { playingTime: "min1" }));
    expect(new Set(modesAsked())).toEqual(new Set(["min1"]));
  });

  it("falls back to balanced when neither is set", () => {
    open(team());
    expect(new Set(modesAsked())).toEqual(new Set(["balanced"]));
  });
});

describe("Optimal lineup preview — Tournament playing-time mode", () => {
  beforeEach(() => {
    competitive.mockClear();
  });

  it("asks for the game's mode, else the team's", () => {
    renderWithProviders(
      <MemoryRouter>
        <OptimalLineupPanel />
      </MemoryRouter>,
      {
        team: {
          team: team({ tournamentPlayingTime: "min2" }),
          currentRole: "head",
          realRole: "head",
        },
      },
    );
    expect(competitive).toHaveBeenCalled();
    expect(new Set(modesAsked())).toEqual(new Set(["min2"]));
  });
});
