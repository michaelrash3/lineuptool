import React from "react";
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { WelcomePage } from "./WelcomePage";

vi.mock("../firebase", () => ({ auth: {}, db: {}, appId: "test-app" }));
vi.mock("firebase/auth", () => ({ signOut: vi.fn().mockResolvedValue(null) }));

// The /welcome first-run page (routed, not an overlay). This covers the
// page's form wiring and inline error surfacing. It renders standalone (no
// providers needed — ConfirmContext falls back to window.confirm).

describe("WelcomePage", () => {
  it("requires a team type before creating, then creates with the name", async () => {
    const onCreate = vi.fn().mockResolvedValue(true);
    render(<WelcomePage onCreate={onCreate} />);

    fireEvent.click(screen.getByRole("button", { name: /Create Team/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Pick a team type/,
    );
    expect(onCreate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Tournament/ }));
    fireEvent.change(screen.getByLabelText("Team name"), {
      target: { value: "Hawks" },
    });
    // Age group is asked up front now (it drives pitch rules and defense).
    fireEvent.click(screen.getByRole("button", { name: /Create Team/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Pick your age group/,
    );
    fireEvent.change(screen.getByLabelText(/Age group/i), {
      target: { value: "10U" },
    });
    // 10U only plays Kid Pitch, so there's nothing to choose.
    expect(screen.getByText(/Kid Pitch — the only option/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Create Team/i }));
    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith("Hawks", "USSSA", {
        teamAge: "10U",
        pitchingFormat: "Kid Pitch",
      }),
    );
  });

  it("asks who pitches when the age and level allow more than one", async () => {
    const onCreate = vi.fn().mockResolvedValue(true);
    render(<WelcomePage onCreate={onCreate} />);
    fireEvent.click(screen.getByRole("button", { name: /Tournament/ }));
    fireEvent.change(screen.getByLabelText(/Age group/i), {
      target: { value: "8U" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Create Team/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Pick who pitches/,
    );
    fireEvent.click(screen.getByRole("radio", { name: "Coach Pitch" }));
    fireEvent.click(screen.getByRole("button", { name: /Create Team/i }));
    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith("My Team", "USSSA", {
        teamAge: "8U",
        pitchingFormat: "Coach Pitch",
      }),
    );
  });

  it("surfaces an inline error when the team could not be created", async () => {
    const onCreate = vi.fn().mockResolvedValue(false);
    render(<WelcomePage onCreate={onCreate} />);
    fireEvent.click(screen.getByRole("button", { name: /Rec/ }));
    fireEvent.change(screen.getByLabelText(/Age group/i), {
      target: { value: "10U" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Create Team/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /couldn't create your team/i,
    );
    // The button comes back so the coach can try again.
    expect(screen.getByRole("button", { name: /Create Team/i })).toBeEnabled();
  });

  it("routes sign-out through the confirm dialog and aborts on cancel", async () => {
    const { signOut } = await import("firebase/auth");
    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => false);
    render(<WelcomePage />);
    fireEvent.click(screen.getByRole("button", { name: "sign out" }));
    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    expect(signOut).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });
});
