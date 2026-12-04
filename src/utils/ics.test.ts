import { describe, it, expect } from "vitest";
import { buildScheduleIcs, foldIcsLine } from "./ics";
import { parseGameChangerIcs } from "./icsParse";

const now = new Date(Date.UTC(2026, 4, 10, 12, 0, 0));
const octets = (s: string) => new TextEncoder().encode(s).length;

describe("foldIcsLine", () => {
  it("leaves a line of 75 octets or fewer alone", () => {
    const line = "SUMMARY:" + "a".repeat(67);
    expect(octets(line)).toBe(75);
    expect(foldIcsLine(line)).toBe(line);
  });

  it("folds a longer line into pieces of at most 75 octets, continued with a space", () => {
    const line = "LOCATION:" + "x".repeat(200);
    const pieces = foldIcsLine(line).split("\r\n");
    expect(pieces.length).toBeGreaterThan(1);
    for (const p of pieces) expect(octets(p)).toBeLessThanOrEqual(75);
    for (const p of pieces.slice(1)) expect(p.startsWith(" ")).toBe(true);
    expect(pieces.map((p, i) => (i ? p.slice(1) : p)).join("")).toBe(line);
  });

  it("never splits a multi-byte character across a fold", () => {
    // 2-, 3- and 4-byte characters, offset so folds land mid-character if
    // the cut were made on bytes or UTF-16 units.
    const line =
      "SUMMARY:a" + "é".repeat(40) + "場".repeat(40) + "⚾🧢".repeat(20);
    const folded = foldIcsLine(line);
    const pieces = folded.split("\r\n");
    for (const p of pieces) {
      expect(octets(p)).toBeLessThanOrEqual(75);
      // A lone surrogate encodes as U+FFFD, so a split pair would show here.
      expect(new TextDecoder().decode(new TextEncoder().encode(p))).toBe(p);
      expect(p).not.toContain("�");
    }
    expect(pieces.map((p, i) => (i ? p.slice(1) : p)).join("")).toBe(line);
  });
});

describe("buildScheduleIcs — folding and called-off games", () => {
  it("emits no content line over 75 octets and still round-trips through the parser", () => {
    const location =
      "Çà et là Memorial Athletic Complex, Field 12 (north lot), 1234 Old Régional Hwy, Florence, KY";
    const ics = buildScheduleIcs(
      [
        {
          id: "g1",
          date: "2026-05-16",
          startUtc: "2026-05-16T15:00:00.000Z",
          opponent: "Northern Kentucky Thunderbolts Baseball Club 10U Navy",
          location,
        },
      ],
      "Hawks",
      now,
    );
    for (const line of ics.split("\r\n")) {
      expect(octets(line)).toBeLessThanOrEqual(75);
    }
    // What api/calendar.js checks before serving a feed.
    expect(ics.indexOf("BEGIN:VCALENDAR")).toBe(0);
    const [ev] = parseGameChangerIcs(ics);
    expect(ev.location).toBe(location);
    expect(ev.opponent).toBe(
      "Northern Kentucky Thunderbolts Baseball Club 10U Navy",
    );
  });

  const games = [
    { id: "on", date: "2026-05-16", opponent: "Cubs" },
    { id: "off", date: "2026-05-18", opponent: "Rays", status: "cancelled" },
    { id: "rain", date: "2026-05-20", opponent: "Reds", status: "postponed" },
  ];

  it("leaves called-off games out of the one-time download", () => {
    const ics = buildScheduleIcs(games, "Hawks", now);
    expect(ics).toContain("UID:game-on@coachscard");
    expect(ics).not.toContain("game-off");
    expect(ics).not.toContain("game-rain");
    expect(ics).not.toContain("STATUS:CANCELLED");
  });

  it("keeps them in a feed under the same UID, marked STATUS:CANCELLED", () => {
    const ics = buildScheduleIcs(games, "Hawks", now, {
      includeCalledOff: true,
    });
    const blocks = ics.split("BEGIN:VEVENT").slice(1);
    const byUid = (id: string) =>
      blocks.find((b) => b.includes(`UID:game-${id}@coachscard`)) || "";
    expect(byUid("on")).not.toContain("STATUS:CANCELLED");
    expect(byUid("off")).toContain("STATUS:CANCELLED");
    expect(byUid("off")).toContain("SUMMARY:Cancelled: Hawks vs Rays");
    expect(byUid("rain")).toContain("STATUS:CANCELLED");
    expect(byUid("rain")).toContain("SUMMARY:Postponed: Hawks vs Reds");
    // Our own parser reads the feed back without the called-off games.
    expect(parseGameChangerIcs(ics).map((e) => e.uid)).toEqual([
      "game-on@coachscard",
    ]);
  });
});
