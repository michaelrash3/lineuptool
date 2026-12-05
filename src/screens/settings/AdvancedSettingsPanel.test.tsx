import React from "react";
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TeamManagementPanel } from "./AdvancedSettingsPanel";

// Leave / Delete on Settings → Advanced. Only the team's owner can delete it
// (the rules and the delete command both refuse anyone else), and the owner
// leaving would strand a team nobody can delete — so each coach is offered
// the one action that can work for them, with a line about the other.

const mount = (isOwner: boolean, teams: unknown[] = [{}, {}]) => {
  const leaveTeamCmd = vi.fn();
  const deleteTeamCmd = vi.fn();
  render(
    <TeamManagementPanel
      teams={teams}
      isOwner={isOwner}
      leaveTeamCmd={leaveTeamCmd}
      deleteTeamCmd={deleteTeamCmd}
    />,
  );
  return { leaveTeamCmd, deleteTeamCmd };
};

describe("TeamManagementPanel", () => {
  it("offers a co-head Leave, and says why Delete isn't there", () => {
    const { leaveTeamCmd, deleteTeamCmd } = mount(false);
    expect(screen.queryByRole("button", { name: "Delete Team" })).toBeNull();
    expect(
      screen.getByText("Only the coach who created this team can delete it."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Leave Team" }));
    expect(leaveTeamCmd).toHaveBeenCalledTimes(1);
    expect(deleteTeamCmd).not.toHaveBeenCalled();
  });

  it("offers the owner Delete, and says why Leave isn't there", () => {
    const { leaveTeamCmd, deleteTeamCmd } = mount(true);
    expect(screen.queryByRole("button", { name: "Leave Team" })).toBeNull();
    expect(
      screen.getByText(/You created this team, so you can't leave it/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete Team" }));
    expect(deleteTeamCmd).toHaveBeenCalledTimes(1);
    expect(leaveTeamCmd).not.toHaveBeenCalled();
  });

  it("still holds both back on a coach's only team", () => {
    // Unchanged rule: the app always needs one team to stand on.
    mount(true, [{}]);
    expect(screen.getByRole("button", { name: "Delete Team" })).toBeDisabled();
  });
});
