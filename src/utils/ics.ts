// Schedule calendar export (.ics), extracted from helpers.ts.
//
// Reminders fired from the app only land while it's open (Spark plan — no
// backend push). Exporting the schedule as an .ics lets a coach add games to
// their phone/desktop calendar, which then handles reliable native reminders
// even when the app is closed. This builder is pure so it's unit-testable; the
// UI wraps the string in a Blob download.
//
// A game with a first-pitch time (startUtc) is a TIMED event, so the phone's
// calendar can alert before it and show it at the right hour; the instant is
// written in UTC and every calendar app converts it to the viewer's zone. A
// game with only a date is an all-day event on that day. The app stores no
// end time, so a timed game is given GAME_SLOT_MINUTES on the calendar.

import { APP_NAME } from "../constants/ui";
import { normalizeDateToIso } from "./dates";
import { isGameFinalized } from "./gameStatus";

const icsEscapeText = (value: string): string =>
  String(value)
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");

const icsCompactDate = (iso: string): string => iso.replace(/-/g, "");

// RFC 5545 §3.1: a content line is at most 75 OCTETS, longer ones continue on
// the next line after a single space. Counted in UTF-8 bytes, and cut only
// between characters — a fold inside a multi-byte character (an accented
// opponent, an emoji in a field name) leaves two invalid halves that strict
// parsers reject. Iterating the string by code point keeps surrogate pairs
// whole too.
const ICS_LINE_OCTETS = 75;
const utf8Length = (ch: string): number => {
  const cp = ch.codePointAt(0) ?? 0;
  return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
};
export const foldIcsLine = (line: string): string => {
  const out: string[] = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const n = utf8Length(ch);
    if (bytes + n > ICS_LINE_OCTETS) {
      out.push(cur);
      // The continuation's leading space counts toward its own 75.
      cur = " ";
      bytes = 1;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join("\r\n");
};

// A game the coach called off. It is not a normal event, but in a SUBSCRIBED
// feed it can't simply be left out either: an event that drops out of a feed
// is silently deleted from the subscriber's calendar (or lingers, depending on
// the app), and nobody is told. Keeping the same UID with STATUS:CANCELLED is
// how a calendar learns the game is off.
const calledOffLabel = (status: string | undefined): string | null =>
  status === "postponed"
    ? "Postponed"
    : status === "cancelled" || status === "canceled"
      ? "Cancelled"
      : null;

// All-day DTEND is exclusive, so it points at the day after DTSTART.
const icsNextDay = (iso: string): string => {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + 1);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}${pad(dt.getUTCMonth() + 1)}${pad(
    dt.getUTCDate(),
  )}`;
};

// How long a timed game occupies on the calendar. Games have a start time but
// no end; two hours covers a typical youth time limit plus warm-up overlap
// without swallowing the next slot of a doubleheader.
export const GAME_SLOT_MINUTES = 120;

const icsStamp = (now: Date): string => {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(
    now.getUTCDate(),
  )}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(
    now.getUTCSeconds(),
  )}Z`;
};

export interface ScheduleIcsOptions {
  // Keep games that have been played. The one-time download leaves them out
  // (nobody adds last week's game to a calendar), but a SUBSCRIBED feed must
  // keep them: an event that drops out of a feed is deleted from every
  // subscriber's calendar, so the season's history would vanish game by game.
  includePlayed?: boolean;
  // Names the calendar and asks subscribers to re-fetch hourly. Only a feed
  // needs it — a downloaded file is merged into a calendar the user picks.
  calendarName?: string;
  // Keep postponed and cancelled games, marked STATUS:CANCELLED. A feed wants
  // this (see calledOffLabel); the one-time download leaves them out, since
  // there is no point adding a game that is off to a calendar.
  includeCalledOff?: boolean;
}

// Build an RFC 5545 VCALENDAR string for the team's games. Rows without a
// parseable date are omitted, as are played games unless `includePlayed` and
// postponed/cancelled games unless `includeCalledOff`; events are sorted by
// date, then by start time. Returns a valid (empty) calendar when nothing
// qualifies.
export const buildScheduleIcs = (
  games:
    | Array<{
        id?: string;
        date?: string;
        time?: string;
        startUtc?: string | null;
        opponent?: string;
        isHome?: boolean | null;
        location?: string;
        status?: string;
        teamScore?: number | string | null;
        opponentScore?: number | string | null;
      }>
    | null
    | undefined,
  teamName: string | null | undefined,
  now: Date = new Date(),
  {
    includePlayed = false,
    calendarName = "",
    includeCalledOff = false,
  }: ScheduleIcsOptions = {},
): string => {
  const stamp = icsStamp(now);
  const team = (teamName || "").trim() || "Team";

  const events = (Array.isArray(games) ? games : [])
    .filter((g) => g && g.id)
    .filter((g) => includeCalledOff || !calledOffLabel(g!.status))
    .filter((g) => includePlayed || !isGameFinalized(g!))
    .map((g) => ({
      g: g!,
      iso: normalizeDateToIso(g!.date),
      // NaN (not 0) when there is no usable instant, so it can't be mistaken
      // for a real start.
      startMs: Date.parse(g!.startUtc || ""),
    }))
    .filter((e) => !!e.iso)
    .sort(
      (a, b) =>
        a.iso.localeCompare(b.iso) || (a.startMs || 0) - (b.startMs || 0),
    );

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:-//${APP_NAME}//Schedule//EN`,
    "CALSCALE:GREGORIAN",
    ...(calendarName
      ? [
          `X-WR-CALNAME:${icsEscapeText(calendarName)}`,
          // Two spellings of the same hint; calendar apps each read one.
          "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
          "X-PUBLISHED-TTL:PT1H",
        ]
      : []),
  ];
  for (const { g, iso, startMs } of events) {
    const opp = (g.opponent || "").trim() || "TBD";
    const matchup = `${team} ${g.isHome === false ? "@" : "vs"} ${opp}`;
    const timed = !Number.isNaN(startMs);
    // An all-day event has nowhere else to carry a clock time; `time` is the
    // free-text field on games saved before startUtc existed.
    const legacyTime = timed ? "" : (g.time || "").trim();
    const calledOff = calledOffLabel(g.status);
    const summary =
      (calledOff ? `${calledOff}: ` : "") +
      (legacyTime ? `${matchup} (${legacyTime})` : matchup);
    const location = String(g.location || "").trim();
    lines.push(
      "BEGIN:VEVENT",
      `UID:game-${g.id}@coachscard`,
      `DTSTAMP:${stamp}`,
      ...(timed
        ? [
            `DTSTART:${icsStamp(new Date(startMs))}`,
            `DTEND:${icsStamp(new Date(startMs + GAME_SLOT_MINUTES * 60_000))}`,
          ]
        : [
            `DTSTART;VALUE=DATE:${icsCompactDate(iso)}`,
            `DTEND;VALUE=DATE:${icsNextDay(iso)}`,
          ]),
      `SUMMARY:${icsEscapeText(summary)}`,
      ...(location ? [`LOCATION:${icsEscapeText(location)}`] : []),
      ...(calledOff ? ["STATUS:CANCELLED"] : []),
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldIcsLine).join("\r\n") + "\r\n";
};

// Hand the calendar to the browser as a download. On a phone the OS offers to
// open the .ics in its calendar app, which adds every event in one step.
export const downloadScheduleIcs = (
  games: Parameters<typeof buildScheduleIcs>[0],
  teamName: string | null | undefined,
): void => {
  const blob = new Blob([buildScheduleIcs(games, teamName)], {
    type: "text/calendar;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const slug = (teamName || "team")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  a.download = `${slug || "team"}-schedule.ics`;
  a.click();
  URL.revokeObjectURL(url);
};
