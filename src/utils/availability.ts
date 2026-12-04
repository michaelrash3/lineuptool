// Availability / scheduled-absence helpers, extracted from helpers.ts. Pure
// date-and-roster math with no React or Firestore — the parent availability
// form, the coach's Availability calendar, and Game Day Attendance all share
// it. All dates are ISO yyyy-mm-dd, built from UTC parts so a viewer's local
// timezone never shifts a day.

// Scheduled absences: dates a family already knows the kid is out (vacation,
// school event), entered ahead of time on the player profile. A game on one
// of these dates defaults the kid to absent in Game Day Attendance — the
// coach can still toggle them back if plans change.
import { isRosterPlayer } from "./subPlayers";
import { isoInstantToLocalTimeInput } from "./icsParse";

const minutesFromTime = (value: unknown): number | null => {
  const m = String(value || "").match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (
    !Number.isFinite(h) ||
    !Number.isFinite(min) ||
    h < 0 ||
    h > 23 ||
    min < 0 ||
    min > 59
  )
    return null;
  return h * 60 + min;
};

const availabilityBlockOverlapsEvent = (
  block:
    | { date?: string; startTime?: string; endTime?: string }
    | null
    | undefined,
  event:
    | {
        date?: string | null;
        time?: string | null;
        startTime?: string | null;
        endTime?: string | null;
      }
    | string
    | null
    | undefined,
): boolean => {
  const eventDate = typeof event === "string" ? event : event?.date;
  if (!block?.date || !eventDate) return false;
  if (String(block.date).slice(0, 10) !== String(eventDate).slice(0, 10))
    return false;
  const blockStart = minutesFromTime(block.startTime);
  const blockEnd = minutesFromTime(block.endTime);
  const eventStart =
    typeof event === "string"
      ? null
      : minutesFromTime(event?.startTime || event?.time);
  const eventEnd =
    typeof event === "string" ? null : minutesFromTime(event?.endTime);
  const blockAllDay = blockStart == null || blockEnd == null;
  const eventAllDay = eventStart == null;
  if (blockAllDay || eventAllDay) return true;
  const normalizedBlockEnd = Math.max(blockStart + 1, blockEnd);
  const normalizedEventEnd =
    eventEnd == null ? eventStart + 120 : Math.max(eventStart + 1, eventEnd);
  return blockStart < normalizedEventEnd && eventStart < normalizedBlockEnd;
};

// What a game-day check is asked about: a bare date ("is he out that day at
// all?"), or the game itself, so a TIMED block can be compared with first
// pitch. A dentist appointment from 8 to 10 shouldn't sit a kid out of a 5 pm
// game. A game with no start time could be any time that day, so every block
// on its date still overlaps it — same as asking about the bare date.
export type AvailabilityEvent =
  | string
  | { date?: string | null; startUtc?: string | null }
  | null
  | undefined;

const eventDateOf = (when: AvailabilityEvent): string | null => {
  const raw = typeof when === "string" ? when : when?.date;
  return raw ? String(raw).slice(0, 10) : null;
};

// The game's first pitch as a LOCAL "HH:MM" (blocks are entered by parents in
// local wall-clock time), or null when the game has only a date.
export const gameLocalStartTime = (
  game: { startUtc?: string | null } | null | undefined,
): string | null => isoInstantToLocalTimeInput(game?.startUtc) || null;

export const isPlayerScheduledOut = (
  player:
    | {
        absences?: string[];
        availabilityBlocks?: Array<{
          date?: string;
          startTime?: string;
          endTime?: string;
        }>;
      }
    | null
    | undefined,
  when: AvailabilityEvent,
  eventTime?: string | null,
  eventEndTime?: string | null,
): boolean => {
  const date = eventDateOf(when);
  if (!date) return false;
  const event = {
    date,
    time:
      eventTime ||
      (typeof when === "object" ? gameLocalStartTime(when) : null) ||
      null,
    endTime: eventEndTime || null,
  };
  // `absences` are whole days by definition (a timed block's date is kept out
  // of this list when a submission is applied — see splitAvailability).
  if ((player?.absences || []).includes(event.date)) return true;
  return (player?.availabilityBlocks || []).some((block) =>
    availabilityBlockOverlapsEvent(block, event),
  );
};

// Injury gate: true while the player's coach-set health status is "out" —
// open-ended when no expectedReturn is set, else through the day BEFORE the
// expected return date (the kid is back on the return day itself). "limited"
// never gates; it's informational. A PARALLEL gate to scheduled absences on
// purpose: "out until further notice" can't be a finite date list, and
// clearing a healed player is one field write. Date compare is lexicographic
// on ISO yyyy-mm-dd — same convention as the rest of this module.
export const isPlayerHealthOut = (
  player:
    | { health?: { status?: string; expectedReturn?: string } }
    | null
    | undefined,
  dateIso: string | null | undefined,
): boolean => {
  if (!dateIso || player?.health?.status !== "out") return false;
  const ret = player.health.expectedReturn;
  if (!ret) return true;
  return String(dateIso).slice(0, 10) < String(ret).slice(0, 10);
};

// The one availability question game surfaces should ask: is this player out
// on this date for ANY reason — scheduled absence, overlapping availability
// block, or injury? Both gates short-circuit to false when their data is
// absent, so a roster with no health/absence data behaves exactly as before.
export const isPlayerUnavailable = (
  player:
    | {
        absences?: string[];
        availabilityBlocks?: Array<{
          date?: string;
          startTime?: string;
          endTime?: string;
        }>;
        health?: { status?: string; expectedReturn?: string };
      }
    | null
    | undefined,
  when: AvailabilityEvent,
  eventTime?: string | null,
  eventEndTime?: string | null,
): boolean =>
  isPlayerScheduledOut(player, when, eventTime, eventEndTime) ||
  isPlayerHealthOut(player, eventDateOf(when));

// ---------------------------------------------------------------------------
// Parent-submitted blocks. A block is a date plus, optionally, a time window
// and a reason. Everything a parent types arrives through a public form, so
// nothing about its shape can be assumed when it is read back.
// ---------------------------------------------------------------------------

export interface CleanAvailabilityBlock {
  date: string;
  startTime?: string;
  endTime?: string;
  reason?: string;
}

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const cleanIsoDay = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const day = v.trim().slice(0, 10);
  return ISO_DAY_RE.test(day) ? day : null;
};
const cleanClock = (v: unknown): string | undefined => {
  const mins = typeof v === "string" ? minutesFromTime(v.trim()) : null;
  if (mins == null) return undefined;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;
};

// Coerce a submission's `dates` / `blocks` into the shapes the app renders
// and merges: ISO-day strings, and blocks whose fields are strings. Anything
// else — a number, an object where a date should be, a block that is not an
// object — is dropped rather than passed on, because the coach's Availability
// screen renders these values directly and a non-string child throws ("Objects
// are not valid as a React child"), taking the whole tab down for one bad doc.
// A legacy submission with no `blocks` gets one all-day block per date.
export const sanitizeAvailabilitySubmission = (
  sub: { dates?: unknown; blocks?: unknown } | null | undefined,
): { dates: string[]; blocks: CleanAvailabilityBlock[] } => {
  const dates = [
    ...new Set(
      (Array.isArray(sub?.dates) ? sub!.dates : [])
        .map(cleanIsoDay)
        .filter((d): d is string => d != null),
    ),
  ].sort();
  const blocks: CleanAvailabilityBlock[] = Array.isArray(sub?.blocks)
    ? (sub!.blocks as unknown[]).flatMap((raw) => {
        if (!raw || typeof raw !== "object") return [];
        const b = raw as Record<string, unknown>;
        const date = cleanIsoDay(b.date);
        if (!date) return [];
        const startTime = cleanClock(b.startTime);
        const endTime = cleanClock(b.endTime);
        const reason =
          typeof b.reason === "string" ? b.reason.trim().slice(0, 140) : "";
        return [
          {
            date,
            ...(startTime ? { startTime } : {}),
            ...(endTime ? { endTime } : {}),
            ...(reason ? { reason } : {}),
          },
        ];
      })
    : dates.map((date) => ({ date }));
  return { dates, blocks };
};

// One submission as the coach's screens may render it: every field a string
// (or absent), dates and blocks sanitized as above. Returns null for something
// that isn't a submission at all, so a list can filter it out.
export interface CleanAvailabilitySubmission {
  id: string;
  submittedAt: string;
  firstName: string;
  lastName: string;
  dob: string;
  parentName: string;
  email: string;
  phone: string;
  dates: string[];
  blocks: CleanAvailabilityBlock[];
  appliedToPlayerId?: string;
  appliedAt?: string;
}
const cleanText = (v: unknown, max = 200): string =>
  typeof v === "string"
    ? v.trim().slice(0, max)
    : typeof v === "number" && Number.isFinite(v)
      ? String(v)
      : "";
export const readAvailabilitySubmission = (
  raw: unknown,
): CleanAvailabilitySubmission | null => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = cleanText(r.id);
  if (!id) return null;
  const appliedToPlayerId = cleanText(r.appliedToPlayerId);
  const appliedAt = cleanText(r.appliedAt);
  return {
    id,
    submittedAt: cleanText(r.submittedAt),
    firstName: cleanText(r.firstName),
    lastName: cleanText(r.lastName),
    dob: cleanText(r.dob),
    parentName: cleanText(r.parentName),
    email: cleanText(r.email),
    phone: cleanText(r.phone),
    ...sanitizeAvailabilitySubmission(r),
    ...(appliedToPlayerId ? { appliedToPlayerId } : {}),
    ...(appliedAt ? { appliedAt } : {}),
  };
};

// A block only narrows the absence to part of the day when BOTH ends of the
// window are known; with either missing the overlap check treats it as the
// whole day, so it is one.
export const isTimedBlock = (
  block: { startTime?: unknown; endTime?: unknown } | null | undefined,
): boolean =>
  minutesFromTime(block?.startTime) != null &&
  minutesFromTime(block?.endTime) != null;

// The dates of a submission that are WHOLE-DAY absences: every date that has
// no timed block, or that also has an all-day one. Only these belong in a
// player's `absences` — that list marks the kid out for any game that day, so
// a date carried there would discard the window the parent entered.
export const wholeDayAbsenceDates = (
  dates: ReadonlyArray<string>,
  blocks: ReadonlyArray<CleanAvailabilityBlock>,
): string[] => {
  const timedOnly = new Set<string>();
  const allDay = new Set<string>();
  for (const b of blocks) (isTimedBlock(b) ? timedOnly : allDay).add(b.date);
  const out = new Set<string>();
  for (const d of dates) if (!timedOnly.has(d) || allDay.has(d)) out.add(d);
  for (const d of allDay) out.add(d);
  return [...out].sort();
};

// "8:00 AM–10:00 AM" for a timed block, "" for a whole day.
const clockLabel = (hhmm: string): string => {
  const mins = minutesFromTime(hhmm);
  if (mins == null) return "";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${
    h < 12 ? "AM" : "PM"
  }`;
};
export const formatBlockWindow = (
  block: { startTime?: unknown; endTime?: unknown } | null | undefined,
): string =>
  isTimedBlock(block)
    ? `${clockLabel(String(block!.startTime))}–${clockLabel(String(block!.endTime))}`
    : "";

// Walk an inclusive yyyy-mm-dd range via UTC parts (no local-TZ drift) and
// merge each day into the existing absence list, deduped + sorted. Reversed
// inputs are swapped; absurd ranges are capped at 60 days so a typo'd year
// can't generate thousands of entries.
const isoToUtcMs = (iso: string): number | null => {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
};

const DAY_MS = 24 * 60 * 60 * 1000;
const ABSENCE_RANGE_CAP_DAYS = 60;

export const addAbsenceDateRange = (
  absences: string[] | null | undefined,
  fromIso: string,
  toIso?: string | null,
): string[] => {
  const startMs = isoToUtcMs(fromIso);
  // Blank "to" = a single-day absence.
  const endMs = toIso ? isoToUtcMs(toIso) : startMs;
  if (startMs == null || endMs == null) return [...(absences || [])];
  const lo = Math.min(startMs, endMs);
  const hi = Math.min(
    Math.max(startMs, endMs),
    lo + (ABSENCE_RANGE_CAP_DAYS - 1) * DAY_MS,
  );
  const out = new Set(absences || []);
  for (let ms = lo; ms <= hi; ms += DAY_MS) {
    out.add(new Date(ms).toISOString().slice(0, 10));
  }
  return [...out].sort();
};

export const removeAbsenceDates = (
  absences: string[] | null | undefined,
  dates: string[],
): string[] => {
  const drop = new Set(dates);
  return (absences || []).filter((d) => !drop.has(d));
};

// Fold a flat absence list into contiguous ranges for display: consecutive
// days collapse into one { from, to } chip; `dates` carries the exact days a
// chip's remove button should delete.
export const foldAbsenceRanges = (
  absences: string[] | null | undefined,
): Array<{ from: string; to: string; dates: string[] }> => {
  const sorted = [...new Set(absences || [])]
    .filter((d) => isoToUtcMs(d) != null)
    .sort();
  const out: Array<{ from: string; to: string; dates: string[] }> = [];
  for (const d of sorted) {
    const last = out[out.length - 1];
    if (last && isoToUtcMs(d) === (isoToUtcMs(last.to) as number) + DAY_MS) {
      last.to = d;
      last.dates.push(d);
    } else {
      out.push({ from: d, to: d, dates: [d] });
    }
  }
  return out;
};

// ---------------------------------------------------------------------------
// Availability calendar helpers. The coach's Availability tab blocks out dates
// where the team can't field a full defense; the parent form and that calendar
// share the month-grid date math here. All dates are ISO yyyy-mm-dd, built from
// UTC parts so a viewer's local timezone never shifts a day.
// ---------------------------------------------------------------------------

// A player counts toward availability unless they've left the team. Departed
// players are excluded; everyone else still counts. `rosterStatus` is typed as
// unknown so the loose `Player` shape (open index signature) passes without a
// cast at every call site.
export const isDepartedPlayer = (
  player: { rosterStatus?: unknown; [key: string]: unknown } | null | undefined,
): boolean => player?.rosterStatus === "departed";

// How many non-departed players are available on a date (i.e. NOT scheduled
// out via their absences, an overlapping availability block, or an injury).
export const countAvailableOnDate = (
  players:
    | Array<{ rosterStatus?: string; absences?: string[] }>
    | null
    | undefined,
  dateIso: string | null | undefined,
): number => {
  if (!dateIso) return 0;
  const day = String(dateIso).slice(0, 10);
  return (players || []).filter(
    (p) => isRosterPlayer(p) && !isPlayerUnavailable(p, day),
  ).length;
};

// True when fewer than `minPlayers` players are available on the date — the
// signal to block the day out on the calendar. `minPlayers` is the team's
// defenseSize (9 or 10).
export const isShortHandedOnDate = (
  players:
    | Array<{ rosterStatus?: string; absences?: string[] }>
    | null
    | undefined,
  dateIso: string | null | undefined,
  minPlayers: number,
): boolean => countAvailableOnDate(players, dateIso) < minPlayers;

// The non-departed players out on a date (scheduled OR injured) — drives the
// "who's out" panel when the coach taps a day.
export const playersOutOnDate = <
  T extends { rosterStatus?: string; absences?: string[] },
>(
  players: T[] | null | undefined,
  dateIso: string | null | undefined,
): T[] => {
  if (!dateIso) return [];
  const day = String(dateIso).slice(0, 10);
  return (players || []).filter(
    (p) => isRosterPlayer(p) && isPlayerUnavailable(p, day),
  );
};

// "8:00 AM–10:00 AM · Dentist", "All day · Vacation", "All day": what a block
// says beyond its date — the part a bare date chip used to throw away.
export const describeBlock = (
  block: { startTime?: unknown; endTime?: unknown; reason?: unknown } | null,
): string =>
  [
    formatBlockWindow(block) || "All day",
    typeof block?.reason === "string" ? block.reason.trim() : "",
  ]
    .filter(Boolean)
    .join(" · ");

// A player's blocks on one date, sanitized (player records carry whatever an
// applied submission held). A whole-day absence with no block of its own —
// entered by the coach on the profile — comes back as one all-day block, so a
// "who's out" row always has something to say.
export const playerBlocksOnDate = (
  player:
    | { absences?: unknown; availabilityBlocks?: unknown }
    | null
    | undefined,
  dateIso: string | null | undefined,
): CleanAvailabilityBlock[] => {
  const day = String(dateIso || "").slice(0, 10);
  if (!day) return [];
  const blocks = sanitizeAvailabilitySubmission({
    dates: [],
    blocks: Array.isArray(player?.availabilityBlocks)
      ? player!.availabilityBlocks
      : [],
  }).blocks.filter((b) => b.date === day);
  if (blocks.length > 0) return blocks;
  return Array.isArray(player?.absences) && player!.absences.includes(day)
    ? [{ date: day }]
    : [];
};
