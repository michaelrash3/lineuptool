import React from "react";
import { fireEvent, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { AwardsPage } from "./AwardsPage";
import { renderWithProviders } from "../../test-utils";
import { blankStats } from "../../utils/helpers";

const team = {
  name: "Hawks",
  currentSeason: "Spring 2026",
  pitchingFormat: "Machine Pitch",
  players: [
    { id: "p1", name: "Ava Rivera", stats: { ops: 0.95, rbi: 12, sb: 8 } },
    { id: "p2", name: "Mia Stone", stats: { ops: 0.7, rbi: 5, sb: 2 } },
  ],
  games: [],
  practices: [],
  evaluationEvents: [],
  seasonAwards: {},
};

const renderPage = (teamOver: Record<string, unknown> = {}) =>
  renderWithProviders(
    <MemoryRouter initialEntries={["/awards"]}>
      <Routes>
        <Route path="/" element={<div>HOME</div>} />
        <Route path="/awards" element={<AwardsPage />} />
      </Routes>
    </MemoryRouter>,
    { team: { team: { ...team, ...teamOver }, updateTeam: jest.fn() } as any },
  );

describe("AwardsPage", () => {
  it("auto-nominates winners from team data", () => {
    renderPage();
    expect(screen.getByText(/Top Hitter/)).toBeInTheDocument();
    expect(screen.getByText("RBI Leader")).toBeInTheDocument();
    // Ava leads OPS, RBI, and SB — appears as a nominee.
    expect(screen.getAllByText("Ava Rivera").length).toBeGreaterThan(0);
  });

  it("persists a coach override through updateTeam", () => {
    const { teamValue } = renderPage();
    fireEvent.change(screen.getByLabelText("Winner for RBI Leader"), {
      target: { value: "p2" },
    });
    expect(teamValue.updateTeam).toHaveBeenCalledWith({
      seasonAwards: { rbiLeader: "p2" },
    });
  });

  it("switches to the certificates view and back", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Certificates" }));
    expect(
      screen.getAllByText("Certificate of Achievement").length,
    ).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Award List" }));
    expect(screen.getByText("RBI Leader")).toBeInTheDocument();
  });

  it("Back falls back to the dashboard on a deep link", () => {
    window.history.replaceState({ idx: 0 }, "");
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("HOME")).toBeInTheDocument();
  });
});

// Every player starts on a line of zeros. "First defined value wins" used to
// hand the first kid on a new roster every stat award at .000 / 0 RBI.
describe("AwardsPage — a winner needs a real sample", () => {
  it("a roster with no stats yet has no winners and nothing to print", () => {
    renderPage({
      pitchingFormat: "Kid Pitch",
      players: [
        { id: "p1", name: "Ava Rivera", stats: blankStats() },
        { id: "p2", name: "Mia Stone", stats: blankStats() },
      ],
    });
    // Every award's auto pick is empty (the names still appear, as choices
    // in each override dropdown).
    const pickers = screen.getAllByRole("combobox");
    expect(pickers.length).toBeGreaterThanOrEqual(7);
    expect(screen.getAllByRole("option", { name: "Auto (none)" })).toHaveLength(
      pickers.length,
    );
    expect(screen.getByRole("button", { name: "Certificates" })).toBeDisabled();
  });

  it("one hit in one at-bat doesn't take Top Hitter from a qualified bat", () => {
    renderPage({
      players: [
        { id: "p1", name: "Ava Rivera", stats: { ops: 2, pa: 1 } },
        { id: "p2", name: "Mia Stone", stats: { ops: 0.81, pa: 14 } },
      ],
    });
    const row = screen.getByText(/Top Hitter/).closest("div")!.parentElement!;
    expect(within(row).getByText("Mia Stone")).toBeInTheDocument();
    expect(within(row).queryByText("Ava Rivera")).not.toBeInTheDocument();
  });

  it("names the players a tie-break pick was level with", () => {
    renderPage({
      players: [
        { id: "p1", name: "Ava Rivera", stats: { rbi: 9 } },
        { id: "p2", name: "Mia Stone", stats: { rbi: 9 } },
        { id: "p3", name: "Zoe Kim", stats: { rbi: 2 } },
      ],
    });
    const row = screen.getByText("RBI Leader").closest("div")!.parentElement!;
    expect(within(row).getByText("Ava Rivera")).toBeInTheDocument();
    expect(
      within(row).getByText(/Tied with Mia Stone — pick one to settle it/),
    ).toBeInTheDocument();
  });
});
