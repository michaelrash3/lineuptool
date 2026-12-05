import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useToday } from "./useToday";

describe("useToday", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the local date, not the UTC one", () => {
    // 9 pm local on June 3rd — already June 4th in UTC for any US zone.
    vi.setSystemTime(new Date(2026, 5, 3, 21, 0, 0));
    const { result } = renderHook(() => useToday());
    expect(result.current).toBe("2026-06-03");
  });

  it("rolls over at local midnight while the screen stays open", () => {
    vi.setSystemTime(new Date(2026, 5, 3, 23, 59, 0));
    const { result } = renderHook(() => useToday());
    expect(result.current).toBe("2026-06-03");
    act(() => {
      vi.advanceTimersByTime(2 * 60 * 1000);
    });
    expect(result.current).toBe("2026-06-04");
    // ...and keeps rolling: the timer re-arms for the next midnight.
    act(() => {
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    });
    expect(result.current).toBe("2026-06-05");
  });

  it("catches up when the app comes back to the foreground", () => {
    vi.setSystemTime(new Date(2026, 5, 3, 20, 0, 0));
    const { result } = renderHook(() => useToday());
    // A backgrounded tab's timers are throttled or frozen: the clock moves on
    // without the midnight timer firing.
    vi.setSystemTime(new Date(2026, 5, 4, 7, 30, 0));
    expect(result.current).toBe("2026-06-03");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(result.current).toBe("2026-06-04");
  });

  it("catches up on window focus too", () => {
    vi.setSystemTime(new Date(2026, 5, 3, 20, 0, 0));
    const { result } = renderHook(() => useToday());
    vi.setSystemTime(new Date(2026, 5, 5, 7, 30, 0));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current).toBe("2026-06-05");
  });
});
