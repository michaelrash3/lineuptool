import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AvailabilityTab } from "./AvailabilityTab";
import { renderWithProviders } from "../test-utils";

const submission = (over: any = {}) => ({
  id: "sub1",
  firstName: "Ava",
  lastName: "Rivera",
  dates: ["2026-07-04", "2026-07-11"],
  submittedAt: "2026-06-01T00:00:00.000Z",
  ...over,
});

const setup = (teamOver: any = {}, ctx: any = {}) => {
  const applyAvailabilityToPlayer = jest.fn();
  const deleteAvailabilitySubmission = jest.fn();
  const autoApplyAvailability = jest.fn();
  const utils = renderWithProviders(<AvailabilityTab />, {
    team: {
      currentRole: "head",
      applyAvailabilityToPlayer,
      deleteAvailabilitySubmission,
      autoApplyAvailability,
      team: {
        currentSeason: "2026",
        defenseSize: 9,
        players: [],
        games: [],
        practices: [],
        availabilitySubmissions: [],
        ...teamOver,
      },
      ...ctx,
    },
  });
  return {
    applyAvailabilityToPlayer,
    deleteAvailabilitySubmission,
    autoApplyAvailability,
    ...utils,
  };
};

describe("AvailabilityTab", () => {
  it("auto-applies confident matches once on mount (head coach)", () => {
    const { autoApplyAvailability } = setup();
    expect(autoApplyAvailability).toHaveBeenCalledTimes(1);
  });

  it("does not auto-apply for an assistant", () => {
    const { autoApplyAvailability } = setup({}, { currentRole: "assistant" });
    expect(autoApplyAvailability).not.toHaveBeenCalled();
  });

  it("auto-matches a pending submission by name and applies its dates", async () => {
    const user = userEvent.setup();
    const { applyAvailabilityToPlayer } = setup({
      players: [{ id: "p1", name: "Ava Rivera" }],
      availabilitySubmissions: [submission()],
    });
    // guessMatch defaults the dropdown to the name-matched player, enabling
    // Apply without a manual pick.
    await user.click(screen.getByRole("button", { name: /apply dates/i }));
    expect(applyAvailabilityToPlayer).toHaveBeenCalledWith("sub1", "p1");
  });

  it("leaves Apply disabled until a submission is matched", () => {
    setup({
      players: [{ id: "p1", name: "Nobody Match" }],
      availabilitySubmissions: [submission()],
    });
    expect(screen.getByRole("button", { name: /apply dates/i })).toBeDisabled();
  });

  it("requires a second tap to confirm deleting a submission", async () => {
    const user = userEvent.setup();
    const { deleteAvailabilitySubmission, toastValue } = setup({
      players: [{ id: "p1", name: "Ava Rivera" }],
      availabilitySubmissions: [submission()],
    });
    // Before arming, the icon-only button's accessible name comes from its
    // title ("Delete"). Once armed it has no aria-label, so its name becomes
    // the visible "Confirm" text.
    const del = screen.getByRole("button", { name: /^delete$/i });
    await user.click(del);
    expect(deleteAvailabilitySubmission).not.toHaveBeenCalled();
    expect(toastValue.push).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /confirm/i }));
    expect(deleteAvailabilitySubmission).toHaveBeenCalledWith("sub1");
    expect(toastValue.push).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "success", title: "Submission deleted" }),
    );
  });

  it("surfaces the Availability Form share link in the header", async () => {
    const user = userEvent.setup();
    setup({ tryoutShareId: "abc123" });
    await user.click(
      screen.getByRole("button", { name: /availability form/i }),
    );
    // The modal shows this portal's URL — not another portal's.
    expect(screen.getByText(/availability-portal\/abc123/)).toBeInTheDocument();
  });

  it("tracks form completion across active players", () => {
    setup({
      players: [
        { id: "p1", name: "Ava Rivera", availabilitySubmittedAt: "2026-06-01" },
        { id: "p2", name: "Ben Stone" },
      ],
    });
    // 1 of 2 active players has submitted.
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
  });
});

describe("AvailabilityTab — time windows and reasons", () => {
  it("shows the window and reason the parent entered on each submitted date", () => {
    setup({
      availabilitySubmissions: [
        submission({
          blocks: [
            {
              date: "2026-07-04",
              startTime: "08:00",
              endTime: "10:00",
              reason: "Dentist",
            },
            { date: "2026-07-11", reason: "Vacation" },
          ],
        }),
      ],
    });
    const timed = screen.getByRole("button", { name: /Jul 4/ });
    expect(timed).toHaveTextContent("8:00 AM–10:00 AM");
    expect(timed).toHaveTextContent("Dentist");
    const allDay = screen.getByRole("button", { name: /Jul 11/ });
    expect(allDay).toHaveTextContent("Vacation");
    expect(allDay).not.toHaveTextContent(/AM|PM/);
    // The match queue's one-line summary carries the window too.
    expect(
      screen.getByText(/Jul 4 \(8:00 AM–10:00 AM\), Jul 11/),
    ).toBeInTheDocument();
  });

  it("says when and why each player is out on the selected day", async () => {
    const user = userEvent.setup();
    setup({
      players: [
        {
          id: "p1",
          name: "Ava Rivera",
          availabilityBlocks: [
            {
              date: "2026-07-04",
              startTime: "08:00",
              endTime: "10:00",
              reason: "Dentist",
            },
          ],
        },
        { id: "p2", name: "Ben Stone", absences: ["2026-07-04"] },
      ],
      availabilitySubmissions: [
        submission({ appliedToPlayerId: "p1", dates: ["2026-07-04"] }),
      ],
    });
    await user.click(screen.getByRole("button", { name: /Jul 4/ }));
    expect(screen.getByText("8:00 AM–10:00 AM · Dentist")).toBeInTheDocument();
    expect(screen.getByText("All day")).toBeInTheDocument();
  });
});

describe("AvailabilityTab — hostile submissions", () => {
  it("renders (and stays usable) when a submission's fields are the wrong type", () => {
    // What an anonymous client can write past the form: objects where dates,
    // blocks and names should be. Rendered raw, any one of these throws
    // "Objects are not valid as a React child" and blanks the tab.
    setup({
      players: [{ id: "p1", name: "Ava Rivera" }],
      availabilitySubmissions: [
        submission({
          id: "bad1",
          firstName: { $evil: true },
          lastName: ["x"],
          parentName: { a: 1 },
          email: 7,
          dob: { y: 2017 },
          submittedAt: { seconds: 1 },
          dates: [{ date: "2026-07-04" }, 42, "2026-07-05", null],
          blocks: [
            { date: { a: 1 }, reason: { b: 2 } },
            "nope",
            { date: "2026-07-05", startTime: { h: 8 }, reason: ["r"] },
          ],
        }),
        submission({ id: "bad2", dates: "2026-07-04", blocks: { a: 1 } }),
        null,
        "a string",
        submission({ id: "good" }),
      ],
    });
    // The well-formed one is there, the malformed ones are reduced to what
    // could be read from them, and nothing threw.
    expect(screen.getAllByText("Submitted forms").length).toBe(1);
    expect(screen.getAllByRole("button", { name: /^Jul 5$/ }).length).toBe(1);
    expect(screen.getAllByText(/No unavailable dates selected/).length).toBe(1);
    expect(screen.getAllByRole("button", { name: /^Jul 11$/ }).length).toBe(1);
  });
});

describe("AvailabilityTab — showing game and practice days on the form", () => {
  const toggle = () =>
    screen.queryByRole("checkbox", {
      name: /show game and practice days on the availability form/i,
    });

  it("is off until the head coach turns it on", () => {
    const updateTeam = jest.fn();
    setup({}, { updateTeam });
    expect(toggle()).not.toBeChecked();
    fireEvent.click(toggle()!);
    expect(updateTeam).toHaveBeenCalledWith({
      availabilityShowsSchedule: true,
    });
  });

  it("turns off to false (so the published days come down)", () => {
    const updateTeam = jest.fn();
    setup({ availabilityShowsSchedule: true }, { updateTeam });
    expect(toggle()).toBeChecked();
    fireEvent.click(toggle()!);
    expect(updateTeam).toHaveBeenCalledWith({
      availabilityShowsSchedule: false,
    });
  });

  it("isn't offered to an assistant", () => {
    setup({}, { currentRole: "assistant" });
    expect(toggle()).not.toBeInTheDocument();
  });
});
