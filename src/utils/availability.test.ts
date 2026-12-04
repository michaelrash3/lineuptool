import { describe, it, expect } from "vitest";
import {
  formatBlockWindow,
  gameLocalStartTime,
  isPlayerScheduledOut,
  isPlayerUnavailable,
  isTimedBlock,
  sanitizeAvailabilitySubmission,
  wholeDayAbsenceDates,
} from "./availability";
import { localDateTimeToIso } from "./icsParse";

// A game at a LOCAL clock time, the way the game form stores it.
const gameAt = (date: string, time: string | null) => ({
  date,
  startUtc: localDateTimeToIso(date, time),
});

describe("timed availability blocks vs the game's start", () => {
  const dentist = {
    availabilityBlocks: [
      { date: "2026-07-04", startTime: "08:00", endTime: "10:00" },
    ],
  };

  it("a morning block does not sit the kid out of a 5 pm game", () => {
    expect(isPlayerScheduledOut(dentist, gameAt("2026-07-04", "17:00"))).toBe(
      false,
    );
    expect(isPlayerUnavailable(dentist, gameAt("2026-07-04", "17:00"))).toBe(
      false,
    );
  });

  it("...but does for a game inside the window, or one that runs into it", () => {
    expect(isPlayerScheduledOut(dentist, gameAt("2026-07-04", "09:00"))).toBe(
      true,
    );
    // 7:00 first pitch, two-hour slot: still playing at 8.
    expect(isPlayerScheduledOut(dentist, gameAt("2026-07-04", "07:00"))).toBe(
      true,
    );
  });

  it("a game with no start time overlaps any block that day", () => {
    expect(isPlayerScheduledOut(dentist, gameAt("2026-07-04", null))).toBe(
      true,
    );
    expect(isPlayerScheduledOut(dentist, { date: "2026-07-04" })).toBe(true);
    // ...as does asking about the bare date.
    expect(isPlayerScheduledOut(dentist, "2026-07-04")).toBe(true);
  });

  it("a whole-day absence is out at any hour", () => {
    const away = { absences: ["2026-07-04"] };
    expect(isPlayerScheduledOut(away, gameAt("2026-07-04", "17:00"))).toBe(
      true,
    );
  });

  it("another day is never affected", () => {
    expect(isPlayerScheduledOut(dentist, gameAt("2026-07-05", "09:00"))).toBe(
      false,
    );
    expect(isPlayerScheduledOut(dentist, null)).toBe(false);
    expect(isPlayerScheduledOut(dentist, {})).toBe(false);
  });

  it("the injury gate still reads the game's date", () => {
    const hurt = { health: { status: "out", expectedReturn: "2026-07-10" } };
    expect(isPlayerUnavailable(hurt, gameAt("2026-07-04", "17:00"))).toBe(true);
    expect(isPlayerUnavailable(hurt, gameAt("2026-07-10", "17:00"))).toBe(
      false,
    );
  });

  it("gameLocalStartTime is the local HH:MM, or null without an instant", () => {
    expect(gameLocalStartTime(gameAt("2026-07-04", "17:05"))).toBe("17:05");
    expect(gameLocalStartTime({})).toBeNull();
    expect(gameLocalStartTime(null)).toBeNull();
  });
});

describe("wholeDayAbsenceDates", () => {
  it("leaves out a date that only has a timed block", () => {
    expect(
      wholeDayAbsenceDates(
        ["2026-07-04", "2026-07-11", "2026-07-12"],
        [
          { date: "2026-07-04", startTime: "08:00", endTime: "10:00" },
          { date: "2026-07-11" },
        ],
      ),
    ).toEqual(["2026-07-11", "2026-07-12"]);
  });

  it("keeps a date that has both a timed and an all-day block", () => {
    expect(
      wholeDayAbsenceDates(
        ["2026-07-04"],
        [
          { date: "2026-07-04", startTime: "08:00", endTime: "10:00" },
          { date: "2026-07-04", reason: "Actually gone all day" },
        ],
      ),
    ).toEqual(["2026-07-04"]);
  });

  it("treats half a window as the whole day", () => {
    expect(isTimedBlock({ startTime: "08:00" })).toBe(false);
    expect(
      wholeDayAbsenceDates(
        ["2026-07-04"],
        [{ date: "2026-07-04", startTime: "08:00" }],
      ),
    ).toEqual(["2026-07-04"]);
  });
});

describe("sanitizeAvailabilitySubmission", () => {
  it("keeps well-formed dates and blocks", () => {
    expect(
      sanitizeAvailabilitySubmission({
        dates: ["2026-07-11", "2026-07-04", "2026-07-04"],
        blocks: [
          {
            date: "2026-07-04",
            startTime: "8:00",
            endTime: "10:00",
            reason: " Dentist ",
          },
        ],
      }),
    ).toEqual({
      dates: ["2026-07-04", "2026-07-11"],
      blocks: [
        {
          date: "2026-07-04",
          startTime: "08:00",
          endTime: "10:00",
          reason: "Dentist",
        },
      ],
    });
  });

  it("drops anything that isn't a date string or a block object", () => {
    const out = sanitizeAvailabilitySubmission({
      dates: [{ a: 1 }, 7, null, "July 4th", "2026-07-04", ["2026-07-05"]],
      blocks: [
        { date: { a: 1 } },
        "2026-07-04",
        null,
        { date: "2026-07-04", startTime: { h: 8 }, reason: ["x"] },
        { date: "2026-07-05", startTime: "25:00", endTime: "10:99" },
      ],
    });
    expect(out.dates).toEqual(["2026-07-04"]);
    expect(out.blocks).toEqual([
      { date: "2026-07-04" },
      { date: "2026-07-05" },
    ]);
    // Every value that survives is a plain string — safe to render.
    for (const b of out.blocks)
      for (const v of Object.values(b)) expect(typeof v).toBe("string");
  });

  it("survives a submission whose fields aren't arrays at all", () => {
    expect(
      sanitizeAvailabilitySubmission({ dates: "2026-07-04", blocks: {} }),
    ).toEqual({ dates: [], blocks: [] });
    expect(sanitizeAvailabilitySubmission(null)).toEqual({
      dates: [],
      blocks: [],
    });
  });

  it("gives a legacy submission (no blocks) one all-day block per date", () => {
    expect(sanitizeAvailabilitySubmission({ dates: ["2026-07-04"] })).toEqual({
      dates: ["2026-07-04"],
      blocks: [{ date: "2026-07-04" }],
    });
  });
});

describe("formatBlockWindow", () => {
  it("renders a window in 12-hour time and nothing for a whole day", () => {
    expect(formatBlockWindow({ startTime: "08:00", endTime: "10:30" })).toBe(
      "8:00 AM–10:30 AM",
    );
    expect(formatBlockWindow({ startTime: "12:00", endTime: "17:05" })).toBe(
      "12:00 PM–5:05 PM",
    );
    expect(formatBlockWindow({ startTime: "08:00" })).toBe("");
    expect(formatBlockWindow({})).toBe("");
  });
});
