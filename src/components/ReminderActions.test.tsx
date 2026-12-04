import React from "react";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { ReminderActions } from "./ReminderActions";
import { renderWithProviders } from "../test-utils";

const draft = { subject: "Practice Tuesday", body: "5:30 at Field 2." };

const withClipboard = (clipboard: unknown, run: () => Promise<void>) => {
  const prior = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    value: clipboard,
    configurable: true,
  });
  return run().finally(() => {
    if (prior) Object.defineProperty(navigator, "clipboard", prior);
    else delete (navigator as any).clipboard;
  });
};

describe("ReminderActions — Copy draft", () => {
  it("copies through the async clipboard when there is one", () =>
    withClipboard({ writeText: jest.fn(() => Promise.resolve()) }, async () => {
      const { toastValue: toast } = renderWithProviders(
        <ReminderActions draft={draft} />,
      );
      fireEvent.click(screen.getByRole("button", { name: /copy draft/i }));
      await waitFor(() =>
        expect(toast.push).toHaveBeenCalledWith(
          expect.objectContaining({ kind: "success", title: "Draft copied" }),
        ),
      );
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        expect.stringContaining("5:30 at Field 2."),
      );
    }));

  // An in-app webview has no navigator.clipboard at all. Calling it directly
  // threw outside the try's reach of a useful message; the shared helper's
  // hidden-textarea path copies anyway.
  it("still copies where the async clipboard API doesn't exist", () =>
    withClipboard(undefined, async () => {
      const exec = jest.fn(() => true);
      (document as any).execCommand = exec;
      try {
        const { toastValue: toast } = renderWithProviders(
          <ReminderActions draft={draft} />,
        );
        fireEvent.click(screen.getByRole("button", { name: /copy draft/i }));
        await waitFor(() =>
          expect(toast.push).toHaveBeenCalledWith(
            expect.objectContaining({ kind: "success", title: "Draft copied" }),
          ),
        );
        expect(exec).toHaveBeenCalledWith("copy");
      } finally {
        delete (document as any).execCommand;
      }
    }));

  it("says so when nothing could be copied", () =>
    withClipboard(
      { writeText: jest.fn(() => Promise.reject(new Error("denied"))) },
      async () => {
        const { toastValue: toast } = renderWithProviders(
          <ReminderActions draft={draft} />,
        );
        fireEvent.click(screen.getByRole("button", { name: /copy draft/i }));
        await waitFor(() =>
          expect(toast.push).toHaveBeenCalledWith(
            expect.objectContaining({ kind: "error", title: "Couldn't copy" }),
          ),
        );
      },
    ));
});
