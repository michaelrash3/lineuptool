import React from "react";
import { screen, fireEvent } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { GameFinalizePage } from "./GameFinalizePage";
import { applyTeamOps, renderWithProviders } from "../../test-utils";

const game = {
  id: "g1",
  date: "2026-07-01",
  opponent: "Rivals",
  teamScore: 5,
  opponentScore: 3,
  lineup: [{}, {}, {}, {}, {}, {}],
};

const renderPage = (path = "/schedule/game/g1/final", ctxOver: any = {}) => {
  const finalizeGame = jest.fn();
  const updateGame = jest.fn();
  const utils = renderWithProviders(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/schedule" element={<div>SCHEDULE LIST</div>} />
        <Route
          path="/schedule/game/:gameId/final"
          element={<GameFinalizePage />}
        />
      </Routes>
    </MemoryRouter>,
    {
      team: {
        team: {
          games: [game],
          primaryColor: "#1d4ed8",
          tertiaryColor: "#fff",
        },
        currentRole: "head",
        finalizeGame,
        updateGame,
        ...ctxOver,
      },
    },
  );
  return { finalizeGame, updateGame, ...utils };
};

describe("GameFinalizePage", () => {
  it("finalizes the routed game and lands on the schedule", () => {
    const { finalizeGame } = renderPage();
    expect(screen.getByText("Final Score")).toBeInTheDocument();
    expect(screen.getByText(/vs\. Rivals/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /save final/i }));
    expect(finalizeGame).toHaveBeenCalledWith("g1", 5, 3, 6);
    expect(screen.getByText("SCHEDULE LIST")).toBeInTheDocument();
  });

  it("Cancel goes back without finalizing", () => {
    window.history.replaceState({ idx: 0 }, "");
    const { finalizeGame } = renderPage();
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
    expect(finalizeGame).not.toHaveBeenCalled();
    expect(screen.getByText("SCHEDULE LIST")).toBeInTheDocument();
  });

  it("redirects an unknown game to the schedule", () => {
    renderPage("/schedule/game/nope/final");
    expect(screen.getByText("SCHEDULE LIST")).toBeInTheDocument();
  });

  // Games arrive on their own listener after the app's loading gate clears,
  // so an empty list is the normal first frame of a deep link or refresh.
  it("holds a loader instead of bouncing while the games list is still arriving", () => {
    renderPage("/schedule/game/g1/final", {
      team: { games: [] },
      gamesReady: false,
    });
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.queryByText("SCHEDULE LIST")).not.toBeInTheDocument();
  });

  it("starts counting an already-imported box score toward the season when the final goes in", () => {
    const updateTeamArrays = jest.fn();
    const players = [{ id: "p1", name: "Ava", stats: {} }];
    const games = [
      {
        ...game,
        teamScore: null,
        opponentScore: null,
        playerStats: { p1: { ab: 3, h: 2 } },
      },
    ];
    const { finalizeGame } = renderPage("/schedule/game/g1/final", {
      team: { games, players },
      updateTeamArrays,
    });
    fireEvent.change(screen.getByLabelText("Our Score"), {
      target: { value: "5" },
    });
    fireEvent.change(screen.getByLabelText("Opp. Score"), {
      target: { value: "3" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save final/i }));
    expect(finalizeGame).toHaveBeenCalled();
    expect(updateTeamArrays).toHaveBeenCalledTimes(1);
    const next = applyTeamOps(
      { games, players },
      updateTeamArrays.mock.calls[0][0],
    );
    expect(next.players[0].stats).toMatchObject({ ab: 3, h: 2 });
  });

  it("clearing the final takes the game's box score back out of the season, in one write", () => {
    const updateTeamArrays = jest.fn();
    const players = [
      { id: "p1", name: "Ava", stats: { ab: 3, h: 2, avg: 2 / 3 } },
    ];
    const games = [
      { ...game, status: "final", playerStats: { p1: { ab: 3, h: 2 } } },
    ];
    window.history.replaceState({ idx: 0 }, "");
    const { updateGame } = renderPage("/schedule/game/g1/final", {
      team: { games, players },
      updateTeamArrays,
    });
    fireEvent.click(screen.getByRole("button", { name: /clear/i }));
    expect(updateGame).not.toHaveBeenCalled();
    const ops = updateTeamArrays.mock.calls[0][0];
    expect(ops.map((o: any) => o.key)).toEqual(["games", "players"]);
    const next = applyTeamOps({ games, players }, ops);
    expect(next.games[0]).toMatchObject({
      status: "scheduled",
      teamScore: null,
    });
    expect(next.players[0].stats.ab).toBeUndefined();
    expect(next.players[0].stats.h).toBeUndefined();
  });

  it("redirects assistants to the schedule", () => {
    renderPage("/schedule/game/g1/final", { currentRole: "assistant" });
    expect(screen.getByText("SCHEDULE LIST")).toBeInTheDocument();
  });
});
