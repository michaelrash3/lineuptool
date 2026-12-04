import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { RosterStatsPanel } from "./RosterStatsPanel";
import { blankStats } from "../utils/helpers";

describe("RosterStatsPanel — team leaders", () => {
  it("shows no leaders for a roster that has no stats yet", () => {
    render(
      <RosterStatsPanel
        players={[
          { id: "a", name: "Ava Rivera", stats: blankStats() },
          { id: "b", name: "Mia Stone", stats: blankStats() },
        ]}
        selectedId={null}
        onSelect={() => {}}
      />,
    );
    expect(screen.getByText(/No stats yet/)).toBeInTheDocument();
    expect(screen.queryByText("Ava Rivera")).not.toBeInTheDocument();
  });

  it("holds a hitting rate to a qualifying sample for the games played", () => {
    render(
      <RosterStatsPanel
        players={[
          { id: "a", name: "Ava Rivera", stats: { avg: 1, pa: 2 } },
          { id: "b", name: "Mia Stone", stats: { avg: 0.4, pa: 30 } },
        ]}
        selectedId={null}
        onSelect={() => {}}
        gamesPlayed={10}
      />,
    );
    const row = screen.getByText("AVG").closest("li")!;
    expect(row).toHaveTextContent("Mia Stone");
    expect(row).not.toHaveTextContent("Ava Rivera");
  });

  it("lists co-leaders, each one tappable", () => {
    const onSelect = jest.fn();
    render(
      <RosterStatsPanel
        players={[
          { id: "a", name: "Ava Rivera", stats: { sb: 6 } },
          { id: "b", name: "Mia Stone", stats: { sb: 6 } },
          { id: "c", name: "Zoe Kim", stats: { sb: 1 } },
        ]}
        selectedId={null}
        onSelect={onSelect}
      />,
    );
    const row = screen.getByText("SB").closest("li")!;
    expect(row).toHaveTextContent("Ava Rivera");
    expect(row).toHaveTextContent("Mia Stone");
    expect(row).not.toHaveTextContent("Zoe Kim");
    fireEvent.click(screen.getByRole("button", { name: "Mia Stone" }));
    expect(onSelect).toHaveBeenCalledWith("b");
  });
});
