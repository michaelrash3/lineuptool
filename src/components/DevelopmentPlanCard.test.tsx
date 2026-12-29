import React from "react";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DevelopmentPlanCard } from "./DevelopmentPlanCard";
import { renderWithProviders } from "../test-utils";

const player = (over: any = {}) => ({
  id: "p1",
  name: "Ava Lopez",
  comfortablePositions: ["SS"],
  ...over,
});

const baseTeam = (over: any = {}) => ({
  players: [player()],
  games: [],
  evaluationEvents: [],
  drillLibrary: [
    { id: "d1", name: "Tee ladder", category: "Hitting" },
    {
      id: "d2",
      name: "Two-strike battles",
      category: "Hitting",
      evalCategory: "contact",
    },
  ],
  teamAge: "10U",
  pitchingFormat: "Kid Pitch",
  ...over,
});

const actions = () => ({
  setPlayerHealth: jest.fn(),
  updateDevPlan: jest.fn(),
  addGoal: jest.fn(),
  setGoalStatus: jest.fn(),
  removeGoal: jest.fn(),
  addCheckIn: jest.fn(),
  toggleAssignedDrill: jest.fn(),
});

describe("DevelopmentPlanCard", () => {
  it("sets a player Out and clears back to healthy with null", async () => {
    const a = actions();
    const p = player();
    renderWithProviders(<DevelopmentPlanCard player={p} />, {
      team: { team: baseTeam(), ...a },
    });
    await userEvent.click(screen.getByText("Out"));
    expect(a.setPlayerHealth).toHaveBeenCalledWith("p1", { status: "out" });

    await userEvent.click(screen.getByText("Healthy"));
    expect(a.setPlayerHealth).toHaveBeenLastCalledWith("p1", null);
  });

  it("shows the availability warning while Out", () => {
    renderWithProviders(
      <DevelopmentPlanCard
        player={player({
          health: { status: "out", expectedReturn: "2026-06-10" },
        })}
      />,
      { team: { team: baseTeam(), ...actions() } },
    );
    expect(screen.getByText(/games default Ava to absent/)).toBeInTheDocument();
  });

  it("adds a goal and logs a check-in", async () => {
    const a = actions();
    renderWithProviders(<DevelopmentPlanCard player={player()} />, {
      team: { team: baseTeam(), ...a },
    });
    await userEvent.type(
      screen.getByLabelText("New goal for Ava Lopez"),
      "Backhand picks",
    );
    await userEvent.click(screen.getByLabelText("Add goal for Ava Lopez"));
    expect(a.addGoal).toHaveBeenCalledWith("p1", "Backhand picks", undefined);

    await userEvent.type(
      screen.getByLabelText("New check-in for Ava Lopez"),
      "Looked sharp",
    );
    await userEvent.click(screen.getByLabelText("Add check-in for Ava Lopez"));
    expect(a.addCheckIn).toHaveBeenCalledWith("p1", "Looked sharp");
  });

  it("annotates focus chips with the first→last eval delta", () => {
    renderWithProviders(
      <DevelopmentPlanCard
        player={player({ devPlan: { focusAreas: ["approach"] } })}
      />,
      {
        team: {
          team: baseTeam({
            evaluationEvents: [
              {
                id: "r1",
                date: "2026-04-01",
                coachRole: "Head",
                grades: { p1: { approach: 2 } },
              },
              {
                id: "r2",
                date: "2026-05-01",
                coachRole: "Head",
                grades: { p1: { approach: 4 } },
              },
            ],
          }),
          ...actions(),
        },
      },
    );
    expect(screen.getByText("2→4")).toBeInTheDocument();
  });

  it("suggests drills matching the focus areas and assigns on tap", async () => {
    const a = actions();
    renderWithProviders(
      <DevelopmentPlanCard
        player={player({ devPlan: { focusAreas: ["contact"] } })}
      />,
      { team: { team: baseTeam(), ...a } },
    );
    // Exact evalCategory match pinned first among the dashed suggestions.
    await userEvent.click(screen.getByText("Two-strike battles"));
    expect(a.toggleAssignedDrill).toHaveBeenCalledWith("p1", "d2");
  });

  it("hides entirely when the development module is off", () => {
    const { container } = renderWithProviders(
      <DevelopmentPlanCard player={player()} />,
      {
        team: {
          team: baseTeam({ disabledFeatures: ["development"] }),
          ...actions(),
        },
      },
    );
    expect(container).toBeEmptyDOMElement();
  });
});
