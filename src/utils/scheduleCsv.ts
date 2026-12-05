// Reading a schedule spreadsheet (Schedule → Import): which column is which,
// what a row says, and whether that game is already on the schedule. Pure —
// useImportExportFlows.uploadScheduleCsv does the file reading and the write.

import { normalizeDateToIso } from "./dates";
import { localDateTimeToIso } from "./icsParse";

export interface ScheduleCsvColumns {
  date: number;
  time: number;
  opponent: number;
  homeAway: number;
  location: number;
}

// Which column is which, from the lower-cased header row. The opponent column
// is one whose header says "opponent" — NOT the first of "opponent" or
// "home/away", which on the common "Date,Time,Home/Away,Opponent" layout
// picked Home/Away and imported every opponent as "Home" or "Away".
export const scheduleCsvColumns = (headers: string[]): ScheduleCsvColumns => {
  const find = (test: (h: string) => boolean) => headers.findIndex(test);
  const opponent = find((h) => h.includes("opponent"));
  // "Start Time" before a bare "Time"; never "Time Zone" or "End Time".
  const startTime = find((h) => /start.*time|time.*start/.test(h));
  return {
    date: find((h) => h.includes("date")),
    time:
      startTime !== -1
        ? startTime
        : find((h) => /\btime\b/.test(h) && !/zone|end|arriv/.test(h)),
    opponent:
      opponent !== -1
        ? opponent
        : find((h) => ["vs", "vs.", "versus", "against"].includes(h)),
    homeAway: find(
      (h) => /home\s*(\/|or|-)?\s*away/.test(h) || h === "h/a" || h === "site",
    ),
    location: find(
      (h) =>
        h.includes("location") ||
        h.includes("venue") ||
        h.includes("field") ||
        h === "where",
    ),
  };
};

// "6:00 PM", "6pm", "6:30p", "18:00" → 24h "HH:MM"; null for anything else
// ("TBD", blank), which leaves the game with a date and no clock time.
export const parseClockTime = (raw: unknown): string | null => {
  const m = /^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(?:([ap])\.?m?\.?)?$/i.exec(
    String(raw ?? "").trim(),
  );
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? "0");
  const half = m[3]?.toLowerCase();
  // A bare number with no minutes and no am/pm ("6") is not a time.
  if (!half && m[2] == null) return null;
  if (half) {
    if (h < 1 || h > 12) return null;
    if (half === "p" && h !== 12) h += 12;
    if (half === "a" && h === 12) h = 0;
  }
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
};

const HOME_WORDS = /^(h|home|vs\.?|v)$/i;
const AWAY_WORDS = /^(a|away|@|at|visitor|road)$/i;

export interface ScheduleCsvRow {
  // "" when the cell held something that isn't a date.
  date: string;
  // The game's start as a UTC instant, the way the Add Game form stores it
  // (Game.startUtc); null when the row has no usable time.
  startUtc: string | null;
  opponent: string;
  // null when the file doesn't say.
  isHome: boolean | null;
  location: string;
}

// One data row → the game it describes, or null for a blank row.
export const readScheduleCsvRow = (
  cells: string[],
  cols: ScheduleCsvColumns,
): ScheduleCsvRow | null => {
  const cell = (i: number) => (i === -1 ? "" : (cells[i] || "").trim());
  const rawDate = cell(cols.date);
  if (!rawDate) return null;
  let opponent = cell(cols.opponent);
  let isHome: boolean | null = null;
  const site = cell(cols.homeAway);
  if (HOME_WORDS.test(site)) isHome = true;
  else if (AWAY_WORDS.test(site)) isHome = false;
  // "@ Tigers" / "vs Tigers" in the opponent cell says the same thing.
  const lead = /^(@|at|vs\.?|v\.?)\s+(.+)$/i.exec(opponent);
  if (lead) {
    if (isHome === null) isHome = !/^(@|at)$/i.test(lead[1]);
    opponent = lead[2].trim();
  }
  const date = normalizeDateToIso(rawDate) || "";
  return {
    date,
    startUtc: date
      ? localDateTimeToIso(date, parseClockTime(cell(cols.time)))
      : null,
    opponent,
    isHome,
    location: cell(cols.location),
  };
};

const normOpponent = (v: unknown): string =>
  String(v ?? "")
    .toLowerCase()
    .replace(/^(@|at|vs\.?|v\.?)\s+/, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// Is this CSV row a game that's already on the schedule? Same day and same
// opponent — and, when BOTH carry a start time, the same time, so the second
// game of a doubleheader is not mistaken for the first. A row with no
// opponent only matches a game that has none either ("TBD").
export const isSameScheduledGame = (
  game: { date?: string; opponent?: string; startUtc?: string | null },
  row: { date: string; opponent: string; startUtc?: string | null },
): boolean => {
  if (String(game?.date || "").slice(0, 10) !== row.date) return false;
  const a = normOpponent(game?.opponent);
  const b = normOpponent(row.opponent);
  const blank = (s: string) => s === "" || s === "tbd";
  if (a !== b && !(blank(a) && blank(b))) return false;
  const ta = Date.parse(game?.startUtc || "");
  const tb = Date.parse(row.startUtc || "");
  return Number.isNaN(ta) || Number.isNaN(tb) || ta === tb;
};

// The rows of a parsed file that are NEW games, given what's already on the
// schedule. Each existing game absorbs ONE matching row: re-uploading the
// same file (or an updated copy) adds only what's new, while a doubleheader —
// two rows, two games — stays two.
export const newScheduleCsvRows = (
  rows: string[][],
  existingGames: ReadonlyArray<{
    date?: string;
    opponent?: string;
    startUtc?: string | null;
  }>,
): {
  fresh: ScheduleCsvRow[];
  // Rows whose date cell couldn't be read.
  skipped: number;
  // Rows that matched a game already on the schedule.
  duplicates: number;
} => {
  const cols = scheduleCsvColumns(
    (rows[0] || []).map((h) => h.toLowerCase().trim()),
  );
  if (cols.date === -1) throw new Error("Could not find a date column.");
  const unclaimed = [...existingGames];
  const fresh: ScheduleCsvRow[] = [];
  let skipped = 0;
  let duplicates = 0;
  for (let i = 1; i < rows.length; i++) {
    const row = readScheduleCsvRow(rows[i], cols);
    if (!row) continue;
    if (!row.date) {
      skipped++;
      continue;
    }
    const twin = unclaimed.findIndex((g) => isSameScheduledGame(g, row));
    if (twin !== -1) {
      unclaimed.splice(twin, 1);
      duplicates++;
      continue;
    }
    fresh.push(row);
  }
  return { fresh, skipped, duplicates };
};
