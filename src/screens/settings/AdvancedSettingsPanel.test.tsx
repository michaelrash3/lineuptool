import React from "react";
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TeamManagementPanel } from "./AdvancedSettingsPanel";

// Delete Team on Settings → Advanced. Only the team's owner can delete it (the
// rules and the delete command both refuse anyone else), so only the owner is
// shown the panel.

const mount = (isOwner: boolean, teams: unknown[] = [{}, {}]) => {
  const deleteTeamCmd = vi.fn();
  const { container } = render(
    <TeamManagementPanel
      teams={teams}
      isOwner={isOwner}
      deleteTeamCmd={deleteTeamCmd}
    />,
  );
  return { deleteTeamCmd, container };
};

describe("TeamManagementPanel", () => {
  it("offers the owner Delete", () => {
    const { deleteTeamCmd } = mount(true);
    fireEvent.click(screen.getByRole("button", { name: "Delete Team" }));
    expect(deleteTeamCmd).toHaveBeenCalledTimes(1);
  });

  it("shows nothing to a coach who doesn't own the team", () => {
    const { container } = mount(false);
    expect(container).toBeEmptyDOMElement();
  });

  it("still holds Delete back on a coach's only team", () => {
    // Unchanged rule: the app always needs one team to stand on.
    mount(true, [{}]);
    expect(screen.getByRole("button", { name: "Delete Team" })).toBeDisabled();
  });
});
