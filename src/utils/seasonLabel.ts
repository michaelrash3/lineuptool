// The season label ("Spring 2026") is free text the coach types in Settings,
// and two things are computed from it: every player's baseball age (the
// season YEAR) and what Advance Season rolls to (the TERM and the year). Both
// used to split the label on a single space and parseInt the last token, so
// "Spring 2026 " (a trailing space from autocomplete) or "Spring '26" quietly
// produced NaN — "Age ?" on the roster, no age-eligibility flags, and an
// Advance Season button that refused to do anything. This is the one parser
// both read through. Import-free on purpose: constants/ui.ts and utils/dates.ts
// both need it.

export type SeasonTerm = "spring" | "summer" | "fall" | "winter";

export interface ParsedSeason {
  // null when the label is just a year ("2026").
  term: SeasonTerm | null;
  year: number;
}

// Letter lookarounds rather than \b: "spring2026" has no word boundary
// between the term and the year.
const TERM_RE = /(?<![a-z])(spring|summer|fall|autumn|winter)(?![a-z])/i;
// A four-digit year wins ("Fall 2025-26" is 2025); otherwise a two-digit one,
// with or without the apostrophe ("Spring '26", "Spring 26"). The lookarounds
// keep a digit run inside something longer — "10U", "12345" — from matching.
const YEAR4_RE = /(?<![\d])((?:19|20)\d{2})(?![\dA-Za-z])/;
const YEAR2_RE = /(?<![\d])['’]?(\d{2})(?![\dA-Za-z])/;

export const parseSeasonLabel = (
  label: string | null | undefined,
): ParsedSeason | null => {
  const text = String(label ?? "").trim();
  if (!text) return null;
  const y4 = YEAR4_RE.exec(text);
  const y2 = y4 ? null : YEAR2_RE.exec(text);
  const year = y4 ? Number(y4[1]) : y2 ? 2000 + Number(y2[1]) : NaN;
  if (!Number.isFinite(year)) return null;
  const rawTerm = TERM_RE.exec(text)?.[1].toLowerCase() ?? null;
  const term = (rawTerm === "autumn" ? "fall" : rawTerm) as SeasonTerm | null;
  return { term, year };
};
