import React, { useState } from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { DraftInput } from "../components/DraftInput";

describe("DraftInput / useDraftField", () => {
  it("writes once on blur, not on every keystroke", () => {
    const onCommit = vi.fn();
    render(<DraftInput aria-label="loc" value="" onCommit={onCommit} />);
    const input = screen.getByLabelText("loc") as HTMLInputElement;
    fireEvent.focus(input);
    for (const v of ["F", "Fi", "Fie", "Field 3"]) {
      fireEvent.change(input, { target: { value: v } });
    }
    expect(input.value).toBe("Field 3");
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("Field 3");
  });

  it("commits on Enter and does not write again on the blur that follows", () => {
    const onCommit = vi.fn();
    render(<DraftInput aria-label="loc" value="" onCommit={onCommit} />);
    const input = screen.getByLabelText("loc");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "Field 3" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it("does not write when nothing changed", () => {
    const onCommit = vi.fn();
    render(<DraftInput aria-label="loc" value="Field 3" onCommit={onCommit} />);
    const input = screen.getByLabelText("loc");
    fireEvent.focus(input);
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("normalizes (trims) what it commits and shows", () => {
    const onCommit = vi.fn();
    render(
      <DraftInput
        aria-label="season"
        value=""
        onCommit={onCommit}
        normalize={(s) => s.trim()}
      />,
    );
    const input = screen.getByLabelText("season") as HTMLInputElement;
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "Spring 2026 " } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith("Spring 2026");
    expect(input.value).toBe("Spring 2026");
  });

  it("follows the stored value while unfocused, and keeps the draft while focused", () => {
    let setRemote: (v: string) => void = () => {};
    const Host = () => {
      const [remote, set] = useState("A");
      setRemote = set;
      return <DraftInput aria-label="f" value={remote} onCommit={() => {}} />;
    };
    render(<Host />);
    const input = screen.getByLabelText("f") as HTMLInputElement;
    act(() => setRemote("B"));
    expect(input.value).toBe("B");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "mine" } });
    act(() => setRemote("C"));
    expect(input.value).toBe("mine");
  });

  it("commits a draft left in a focused field when it unmounts", () => {
    const onCommit = vi.fn();
    const { unmount } = render(
      <DraftInput aria-label="loc" value="" onCommit={onCommit} />,
    );
    const input = screen.getByLabelText("loc");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "Field 3" } });
    unmount();
    expect(onCommit).toHaveBeenCalledWith("Field 3");
  });
});
