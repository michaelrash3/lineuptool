// GameChanger CSV import + game-line stat aggregation, extracted from
// helpers.ts. Self-contained: pure parsing/aggregation over the stat shapes,
// with no dependency on the rest of the helpers grab-bag.

import type { PlayerStats, CsvImportResult } from "../types";
import { countsTowardStats } from "./gameStatus";
import { csvUnprefix } from "./csv";

// Parse a percentage-ish cell ("75%", "0.75", "75") into a 0..1 fraction.
export const parsePercent = (val: unknown): number => {
  if (!val) return 0;
  const raw = parseFloat(String(val).replace("%", ""));
  if (Number.isNaN(raw)) return 0;
  return raw > 1 ? raw / 100 : raw;
};

// Parse CSV text into records. This intentionally mirrors the subset of
// PapaParse behavior this app needs while package installation is blocked in
// the current npm environment: quoted commas, escaped quotes, CRLF/LF line
// endings, UTF-8 BOMs, and quoted embedded newlines are all supported.
export const parseCsvRecords = (text: unknown): string[][] => {
  const source = String(text ?? "").replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  // csvUnprefix: a cell this app's own exports guarded with a leading
  // apostrophe (see utils/csv.ts) reads back as the value that was stored.
  const pushCell = (): void => {
    row.push(csvUnprefix(cell.trim()));
    cell = "";
  };
  const pushRow = (): void => {
    pushCell();
    if (row.some((value) => value.trim() !== "")) rows.push(row);
    row = [];
  };

  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    const next = source[i + 1];
    if (char === '"') {
      if (inQuotes && next === '"') {
        cell += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === "," && !inQuotes) {
      pushCell();
    } else if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && next === "\n") i++;
      pushRow();
    } else {
      cell += char;
    }
  }

  if (cell !== "" || row.length > 0) pushRow();
  return rows;
};

export interface CsvHeaderIndex {
  fn: number;
  ln: number;
  ops: number;
  obp: number;
  avg: number;
  contact: number;
  tp: number;
  ip: number;
  era: number;
  pa: number;
  ab: number;
  h: number;
  doubles: number;
  triples: number;
  hr: number;
  rbi: number;
  sb: number;
  k: number;
  fpct: number;
  tc: number;
  a: number;
  po: number;
  num: number;
  dob: number;
  phone: number;
  email: number;
  parent: number;
  position: number;
  ld: number;
  fb: number;
  gb: number;
  hard: number;
  qab: number;
  babip: number;
  bb: number;
  hbp: number;
  slg: number;
  isTeamSnap: boolean;
}

export const buildCsvHeaderIndex = (headers: string[]): CsvHeaderIndex => {
  const find = (...keys: string[]): number => {
    for (const k of keys) {
      const i = headers.indexOf(k);
      if (i !== -1) return i;
    }
    return -1;
  };
  const findContains = (substring: string): number =>
    headers.findIndex((h) => h.includes(substring));

  return {
    fn: find("first") !== -1 ? find("first") : findContains("first"),
    ln: find("last") !== -1 ? find("last") : findContains("last"),
    ops: find("ops"),
    obp: find("obp"),
    avg: find("avg"),
    contact: find("c%", "contact %", "contact%", "contact"),
    tp: find("#p", "pitches"),
    ip: find("ip"),
    era: find("era"),
    pa: find("pa", "plate appearances"),
    ab: find("ab"),
    h: find("h"),
    doubles: find("2b"),
    triples: find("3b"),
    hr: find("hr"),
    rbi: find("rbi"),
    sb: find("sb", "stolen bases", "stolen"),
    k: find("so", "k", "strikeouts"),
    fpct: find("fpct", "fpct%"),
    tc: find("tc", "total", "total chances"),
    a: find("a", "assists"),
    po: find("po", "putouts"),
    num: find("number", "#", "jersey", "no.", "jersey number"),
    dob: find("birthdate", "dob", "date of birth"),
    phone: find("phone number", "phone", "contact 1 phone", "parent phone"),
    email: find("email", "contact 1 email", "parent email"),
    parent: find("contact 1 name", "parent name"),
    position: find("position"),
    // The "%" spelling first, like QAB% below: a bare "fb" elsewhere in the
    // row is a different stat (the pitching section's fastball count), and
    // the first-occurrence search would read it as the fly-ball rate.
    ld: find("ld%", "ld", "line drive", "line drives"),
    fb: find("fb%", "fb", "fly ball", "fly balls"),
    gb: find("gb%", "gb", "ground ball", "ground balls"),
    hard: find("hard", "hard%", "hard hit", "hard hit%"),
    // QAB% before QAB: an export with both would otherwise read the at-bat
    // COUNT as a percentage.
    qab: find("qab%", "qab", "quality at bat"),
    babip: find("babip"),
    // Walks / hit-by-pitch (on-base, and at 9–12U a walk counts like a
    // double) and slugging (isolated power). First occurrence = the Batting
    // section, same as H and SO above.
    bb: find("bb", "walks"),
    hbp: find("hbp", "hit by pitch"),
    slg: find("slg"),
    isTeamSnap:
      headers.includes("contact 1 name") || headers.includes("jersey number"),
  };
};

// GameChanger reuses column names across the Batting / Pitching / Fielding
// sections (H, BB, SO, SB, CS, HR, GP, R, …). buildCsvHeaderIndex reads the
// Batting section correctly (first occurrence), but pulling pitching/fielding
// stats requires bounding the search to each section. The two-row export's
// label row ("batting"/"pitching"/"fielding") delimits the sections; we map the
// chosen columns within each range into section-namespaced PlayerStats fields.
const PITCHING_COLS: Record<string, keyof PlayerStats> = {
  ip: "pIp",
  bf: "pBf",
  "s%": "pStrikePct",
  "fps%": "pFps",
  "bb/inn": "pBbPerInn",
  "k/bb": "pKbb",
  whip: "pWhip",
  era: "pEra",
  baa: "pBaa",
  "k/bf": "pKbf",
  "sm%": "pSwingMiss",
  "weak%": "pWeak",
  "hhb%": "pHardPct",
  "go/ao": "pGoAo",
  topmph: "pTopMph",
  mphfb: "pFbMph",
};
const FIELDING_COLS: Record<string, keyof PlayerStats> = {
  fpct: "fFpct",
  e: "fErrors",
  tc: "fTc",
  a: "fAssists",
  po: "fPutouts",
  "cs%": "fCsPct",
  pb: "fPb",
  sb: "fSbAllowed",
  sbatt: "fSbAtt",
  // Per-position innings block at the end of the fielding section. Read ONLY
  // within the fielding range (extractAdvancedStats bounds by the label row),
  // so the duplicated "1b"/"2b"/"3b"/"sf"/"p" headers never collide with
  // Batting (doubles/triples/sac-fly) or other sections. "c" = innings caught;
  // "total" = total defensive innings; "sf" = short field (10-player rover).
  c: "fInnC",
  p: "fInnP",
  "1b": "fInn1B",
  "2b": "fInn2B",
  "3b": "fInn3B",
  ss: "fInnSS",
  lf: "fInnLF",
  cf: "fInnCF",
  rf: "fInnRF",
  sf: "fInnSF",
  total: "fInnTotal",
};
// Stored as 0–1 fractions (parsePercent). FPCT is already a 0–1 decimal in the
// CSV (e.g. ".952"), so it parses as a plain number.
const ADV_PCT_KEYS = new Set<string>([
  "pStrikePct",
  "pFps",
  "pSwingMiss",
  "pWeak",
  "pHardPct",
  "fCsPct",
]);

// Extract section-namespaced pitching + fielding stats from one data row, using
// the label row to bound each section so duplicate column names don't collide
// with Batting. Returns {} when the export has no section labels (batting-only).
export const extractAdvancedStats = (
  labelRow: string[] | undefined,
  headerRow: string[],
  cols: string[],
): PlayerStats => {
  if (!labelRow) return {};
  const pitchStart = labelRow.indexOf("pitching");
  const fieldStart = labelRow.indexOf("fielding");
  if (pitchStart === -1 && fieldStart === -1) return {};
  const end = headerRow.length;
  const ranges: Array<[Record<string, keyof PlayerStats>, number, number]> = [];
  if (pitchStart !== -1)
    ranges.push([
      PITCHING_COLS,
      pitchStart,
      fieldStart !== -1 && fieldStart > pitchStart ? fieldStart : end,
    ]);
  if (fieldStart !== -1) ranges.push([FIELDING_COLS, fieldStart, end]);

  const out: PlayerStats = {};
  for (const [map, lo, hi] of ranges) {
    for (let c = lo; c < hi && c < headerRow.length; c++) {
      const key = map[headerRow[c]];
      if (!key) continue;
      const raw = cols[c];
      if (raw === undefined || raw === "" || raw === "-") continue;
      if (ADV_PCT_KEYS.has(key as string)) {
        out[key] = parsePercent(raw);
      } else {
        const n = parseFloat(raw);
        if (Number.isFinite(n)) out[key] = n;
      }
    }
  }
  return out;
};

// ============================================================================
// Per-game stat imports (GameChanger CSV filtered to ONE game, attached to the
// finalized game). When per-game lines exist for a player, their season totals
// are DERIVED from those lines; pitching is kid-pitch-only at import time.
// ============================================================================

// Build the stats patch for ONE GameChanger CSV data row — the single source
// of truth for which columns map to which PlayerStats keys. Shared by the
// season importer (merges into player.stats) and the per-game importer
// (stores the line on the game). Only fields actually present in the CSV land
// in the patch, so a missing column never zeroes an existing stat.
export const buildStatsPatchFromCsvRow = (
  idx: CsvHeaderIndex,
  labelRow: string[] | undefined,
  rawHeaders: string[],
  cols: string[],
): Record<string, number> => {
  const patch: Record<string, number> = {};
  const setNum = (key: string, colIdx: number) => {
    if (colIdx === -1) return;
    const raw = cols[colIdx];
    if (raw === undefined || raw === "" || raw === "-") return;
    const n = parseFloat(raw);
    if (!Number.isNaN(n)) patch[key] = n;
  };
  const setInt = (key: string, colIdx: number) => {
    if (colIdx === -1) return;
    const raw = cols[colIdx];
    if (raw === undefined || raw === "" || raw === "-") return;
    const n = parseInt(raw, 10);
    if (!Number.isNaN(n)) patch[key] = n;
  };
  const setPct = (key: string, colIdx: number) => {
    if (colIdx === -1) return;
    const raw = cols[colIdx];
    if (raw === undefined || raw === "" || raw === "-") return;
    patch[key] = parsePercent(raw);
  };

  setNum("ops", idx.ops);
  setNum("obp", idx.obp);
  setNum("avg", idx.avg);
  setPct("contact", idx.contact);
  setInt("totalPitches", idx.tp);
  setNum("ip", idx.ip);
  setNum("era", idx.era);
  setInt("pa", idx.pa);
  setInt("ab", idx.ab);
  setInt("h", idx.h);
  setInt("doubles", idx.doubles);
  setInt("triples", idx.triples);
  setInt("hr", idx.hr);
  setInt("rbi", idx.rbi);
  setInt("sb", idx.sb);
  setInt("k", idx.k);
  setNum("fpct", idx.fpct);
  setInt("tc", idx.tc);
  setInt("a", idx.a);
  setInt("po", idx.po);
  setPct("ld", idx.ld);
  setPct("fb", idx.fb);
  setPct("gb", idx.gb);
  setPct("hard", idx.hard);
  setPct("qab", idx.qab);
  setNum("babip", idx.babip);
  setInt("bb", idx.bb);
  setInt("hbp", idx.hbp);
  setNum("slg", idx.slg);
  Object.assign(patch, extractAdvancedStats(labelRow, rawHeaders, cols));
  return patch;
};

// Parse a whole GameChanger stats CSV (season export OR the same export
// filtered to a single game) into per-player stat patches keyed by the
// player's display name. Handles the two-row section-label header layout and
// skips Totals/Glossary footer rows. Returns an error string for files that
// aren't a GameChanger stats export.
export const parseGameChangerStatsCsv = (
  text: string,
):
  | { rows: Array<{ name: string; patch: Record<string, number> }> }
  | { error: string } => {
  // parseCsvRecords strips the UTF-8 BOM GameChanger exports include.
  const rows = parseCsvRecords(text || "");
  if (rows.length < 2) return { error: "Empty file." };

  let headerRowIndex = 0;
  const firstRow = rows[0].map((h) => h.toLowerCase().trim());
  const filledFirstRow = firstRow.filter(Boolean).length;
  const hasSectionLabels = firstRow.some((h) =>
    ["batting", "pitching", "fielding"].includes(h),
  );
  if (hasSectionLabels && filledFirstRow < firstRow.length / 3) {
    headerRowIndex = 1;
  }
  const rawHeaders = rows[headerRowIndex].map((h) => h.toLowerCase().trim());
  const labelRow = headerRowIndex === 1 ? firstRow : undefined;
  const idx = buildCsvHeaderIndex(rawHeaders);
  if (idx.fn === -1 && idx.ln === -1)
    return { error: "Could not find name columns." };
  const isGameChanger = idx.ops !== -1 || idx.avg !== -1 || idx.ab !== -1;
  if (!isGameChanger)
    return { error: "Not a GameChanger stats export (no OPS/AVG/AB columns)." };

  const out: Array<{ name: string; patch: Record<string, number> }> = [];
  for (let i = headerRowIndex + 1; i < rows.length; i++) {
    const cols = rows[i];
    const fn = (idx.fn !== -1 ? cols[idx.fn] : "").trim();
    const ln = (idx.ln !== -1 ? cols[idx.ln] : "").trim();
    const name = `${fn} ${ln}`.trim();
    if (!name || !ln) continue; // GC always has Last; skips blank/footer rows
    const lcFn = fn.toLowerCase();
    const lcLn = ln.toLowerCase();
    if (
      lcFn === "totals" ||
      lcLn === "totals" ||
      lcFn === "glossary" ||
      lcLn === "glossary"
    )
      continue;
    const patch = buildStatsPatchFromCsvRow(idx, labelRow, rawHeaders, cols);
    if (Object.keys(patch).length === 0) continue;
    out.push({ name, patch });
  }
  return { rows: out };
};

// Drop every pitching stat from a per-game line when the game was Machine or
// Coach pitch — GameChanger still populates those columns (scorers track
// pitches faced) but no kid actually pitched. This is what keeps a mixed
// machine/coach + kid-pitch schedule from polluting the summed season
// pitching numbers: only Kid Pitch game lines ever carry pitching keys.
export const stripPitchingStatsForFormat = (
  patch: Record<string, number>,
  pitchingFormat: string | undefined,
): Record<string, number> => {
  if (!/machine|coach/i.test(pitchingFormat || "")) return patch;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (/^p[A-Z]/.test(k)) continue; // pIp, pEra, pStrikePct, …
    if (k === "ip" || k === "era" || k === "totalPitches") continue;
    out[k] = v;
  }
  return out;
};

// Innings pitched are written in baseball's thirds notation: the digit after
// the point counts OUTS, so 5.2 is 5⅔ innings and 4.2 + 3.2 + 0.2 is 9.0 —
// not the 7.6 plain decimal addition gives. Everything that adds or weights by
// innings goes through outs.
//
// A fraction digit of 3 or more can't be thirds notation; it is either a true
// decimal from another scoring app (4.33, 4.67) or a total an earlier version
// of this code mis-summed. Read those as decimal innings and round to the
// nearest out rather than inventing outs that were never recorded.
export const inningsToOuts = (ip: unknown): number => {
  const n = Number(ip);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const whole = Math.floor(n);
  const tenths = Math.round((n - whole) * 10);
  return tenths <= 2 ? whole * 3 + tenths : Math.round(n * 3);
};
export const outsToInnings = (outs: number): number =>
  Math.floor(outs / 3) + (outs % 3) / 10;

// Keys stored in thirds notation (season `ip` and the pitching section's).
const INNINGS_KEYS = new Set(["ip", "pIp"]);

// Stat keys that SUM across game lines (true counting stats).
const SUMMABLE_KEYS = [
  "pa",
  "ab",
  "h",
  "bb",
  "hbp",
  "doubles",
  "triples",
  "hr",
  "rbi",
  "sb",
  "k",
  "tc",
  "a",
  "po",
  "totalPitches",
  "ip",
  "pIp",
  "pBf",
  "fErrors",
  "fTc",
  "fAssists",
  "fPutouts",
  "fPb",
  "fSbAllowed",
  "fSbAtt",
  // Defensive innings (per position + total) sum across game lines.
  "fInnC",
  "fInnP",
  "fInn1B",
  "fInn2B",
  "fInn3B",
  "fInnSS",
  "fInnLF",
  "fInnCF",
  "fInnRF",
  "fInnSF",
  "fInnTotal",
];
// Rate keys that can't be summed: weighted-average them across lines using the
// given weight key (sample size). The per-plate-appearance rates (OBP, OPS,
// QAB%) weight by PA and fall back to AB on lines imported before PA was read,
// so an older line aggregates exactly as it used to; AVG is recomputed exactly
// from H/AB.
const WEIGHTED_KEYS: Array<{
  key: string;
  weightBy: string;
  weightAlt?: string;
}> = [
  { key: "obp", weightBy: "pa", weightAlt: "ab" },
  { key: "ops", weightBy: "pa", weightAlt: "ab" },
  { key: "slg", weightBy: "ab" },
  { key: "contact", weightBy: "ab" },
  { key: "qab", weightBy: "pa", weightAlt: "ab" },
  { key: "hard", weightBy: "ab" },
  { key: "ld", weightBy: "ab" },
  { key: "fb", weightBy: "ab" },
  { key: "gb", weightBy: "ab" },
  { key: "babip", weightBy: "ab" },
  { key: "era", weightBy: "ip" },
  { key: "pEra", weightBy: "pIp" },
  { key: "pWhip", weightBy: "pIp" },
  { key: "pStrikePct", weightBy: "pBf" },
  { key: "pFps", weightBy: "pBf" },
  { key: "pBbPerInn", weightBy: "pIp" },
  { key: "pKbb", weightBy: "pBf" },
  { key: "pBaa", weightBy: "pBf" },
  { key: "pKbf", weightBy: "pBf" },
  { key: "pSwingMiss", weightBy: "pBf" },
  { key: "pWeak", weightBy: "pBf" },
  { key: "pHardPct", weightBy: "pBf" },
  { key: "pGoAo", weightBy: "pBf" },
  { key: "fpct", weightBy: "tc" },
  { key: "fFpct", weightBy: "fTc" },
  { key: "fCsPct", weightBy: "fSbAtt" },
];

// The sample size one line contributes to a weighted rate: the primary weight
// key, the fallback key when that line predates it (PA → AB), else 1 so a line
// with no sample still counts once.
const sampleWeight = (
  line: Record<string, number | undefined>,
  weightBy: string,
  weightAlt?: string,
): number => {
  for (const k of weightAlt ? [weightBy, weightAlt] : [weightBy]) {
    const raw = Number(line[k]);
    if (!Number.isFinite(raw) || raw <= 0) continue;
    // Real innings (outs / 3), so a 0.2-inning outing weighs ⅔ of an inning
    // rather than a fifth of one.
    return INNINGS_KEYS.has(k) ? inningsToOuts(raw) / 3 : raw;
  }
  return 1;
};

// Aggregate several per-game stat lines into one line. Counting stats sum;
// AVG recomputes exactly from H/AB; other rates are sample-weighted averages;
// pTopMph/pFbMph take the max. Used for both the derived SEASON totals (all
// lines) and the Recent Form view (last N lines). Pure.
export const aggregateGameLines = (
  lines: Array<Record<string, number | undefined>>,
): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const k of SUMMABLE_KEYS) {
    let s = 0;
    let any = false;
    for (const line of lines) {
      const v = Number(line[k]);
      if (Number.isFinite(v)) {
        s += INNINGS_KEYS.has(k) ? inningsToOuts(v) : v;
        any = true;
      }
    }
    if (any) out[k] = INNINGS_KEYS.has(k) ? outsToInnings(s) : s;
  }
  if (Number.isFinite(out.ab) && out.ab > 0 && Number.isFinite(out.h)) {
    out.avg = out.h / out.ab;
  }
  for (const { key, weightBy, weightAlt } of WEIGHTED_KEYS) {
    if (key === "avg") continue;
    let acc = 0;
    let w = 0;
    for (const line of lines) {
      const v = Number(line[key]);
      if (!Number.isFinite(v)) continue;
      const weight = sampleWeight(line, weightBy, weightAlt);
      acc += v * weight;
      w += weight;
    }
    if (w > 0) out[key] = acc / w;
  }
  for (const k of ["pTopMph", "pFbMph"]) {
    let max = -Infinity;
    for (const line of lines) {
      const v = Number(line[k]);
      if (Number.isFinite(v) && v > max) max = v;
    }
    if (max > -Infinity) out[k] = max;
  }
  return out;
};

// Team-wide average for every stat: aggregate each rostered player's
// current-season stat line through aggregateGameLines (counting stats sum;
// AVG/rates are sample-weighted), so e.g. team AVG is total H / total AB
// rather than a mean of per-player averages. Used as the "Team avg" baseline
// drawn on a player's stat-trend charts. Pure; empty roster → {}.
export const teamStatAverages = (
  players:
    | Array<{ stats?: Record<string, number | undefined> | null }>
    | null
    | undefined,
): Record<string, number> => {
  const lines = (players || [])
    .map((p) => p?.stats)
    .filter((s): s is Record<string, number> => !!s && typeof s === "object");
  if (lines.length === 0) return {};
  return aggregateGameLines(lines);
};

// A game's stat lines feed season totals only while the game COUNTS: it is
// final and not a scrimmage (countsTowardStats — the same rule the record,
// hitting form and development trends use). A scrimmage's box score, or one
// left on a game whose score was since cleared, stays attached to the game
// but out of the season.
type GameWithLines = {
  date?: string;
  opponent?: string;
  playerStats?: Record<string, any>;
  status?: string;
  teamScore?: number | string | null;
  opponentScore?: number | string | null;
  isScrimmage?: boolean;
};
const countedLineGames = <G extends GameWithLines>(
  games: ReadonlyArray<G> | null | undefined,
  playerId: string,
): G[] =>
  (games || []).filter((g) => {
    const line = countsTowardStats(g) ? g?.playerStats?.[playerId] : null;
    return !!line && typeof line === "object";
  });

// Season totals derived from a player's per-game lines (counted games only).
// Pitching keys only exist on Kid Pitch lines (stripped at import), so
// the summed season pitching is kid-pitch-only by construction — exactly the
// rule for mixed machine/coach + kid-pitch schedules. Returns null when the
// player has no counted per-game lines (callers then leave season-CSV stats
// untouched).
export const deriveSeasonFromGameLines = (
  games: ReadonlyArray<GameWithLines> | null | undefined,
  playerId: string,
): Record<string, number> | null => {
  const lines = countedLineGames(games, playerId).map(
    (g) => g.playerStats![playerId] as Record<string, number>,
  );
  if (lines.length === 0) return null;
  return aggregateGameLines(lines);
};

// Bring one player's season stats back in line with the games as they stand
// now — after a game is deleted, flipped to/from a scrimmage, or has its score
// cleared or entered, none of which touch the lines themselves.
//
// Derived keys overwrite. A key the player's counted lines USED to produce
// (per `priorGames`, the schedule before the change) but no longer do is
// dropped, so a deleted outing doesn't leave its innings behind. Keys no
// game line ever produced — a season-CSV import for a player with no per-game
// lines, a hand-entered velocity — are never touched, and a player whose
// stats didn't move comes back as the same object (safe inside a mapEntries
// map, and a no-op write when nothing changed). Pure.
export const rederivePlayerSeasonStats = <
  P extends { id: string; stats?: Record<string, any> | null },
>(
  player: P,
  games: ReadonlyArray<GameWithLines> | null | undefined,
  priorGames?: ReadonlyArray<GameWithLines> | null,
): P => {
  const derived = deriveSeasonFromGameLines(games, player.id);
  const prior = priorGames
    ? deriveSeasonFromGameLines(priorGames, player.id)
    : null;
  if (!derived && !prior) return player;
  const current = player.stats || {};
  const next: Record<string, any> = { ...current };
  for (const k of Object.keys(prior || {})) {
    if (!derived || !(k in derived)) delete next[k];
  }
  Object.assign(next, derived || {});
  const keys = new Set([...Object.keys(current), ...Object.keys(next)]);
  for (const k of keys) {
    if (current[k] !== next[k]) return { ...player, stats: next };
  }
  return player;
};

// rederivePlayerSeasonStats over a roster. Returns the SAME array when no
// player's stats moved, so a caller can skip the write.
export const rederiveSeasonStats = <
  P extends { id: string; stats?: Record<string, any> | null },
>(
  players: ReadonlyArray<P> | null | undefined,
  games: ReadonlyArray<GameWithLines> | null | undefined,
  priorGames?: ReadonlyArray<GameWithLines> | null,
): P[] => {
  const list = (players || []) as P[];
  let changed = false;
  const next = list.map((p) => {
    const out = rederivePlayerSeasonStats(p, games, priorGames);
    if (out !== p) changed = true;
    return out;
  });
  return changed ? next : list;
};

// Recent Movement for per-game importers: a player's season
// stats derived from all of their game lines vs the same derivation with the
// newest game excluded. Lets Recent Movement work for coaches who import
// stats per game (no statsHistory snapshots from a season-CSV upload).
// Null when the player has fewer than two counted game lines — no
// before/after.
export const latestGameLineMovement = (
  games: ReadonlyArray<GameWithLines> | null | undefined,
  playerId: string,
): {
  prior: Record<string, number>;
  current: Record<string, number>;
  date?: string;
  opponent?: string;
} | null => {
  const withLines = countedLineGames(games, playerId).sort((a, b) =>
    String(a.date || "").localeCompare(String(b.date || "")),
  );
  if (withLines.length < 2) return null;
  const latest = withLines[withLines.length - 1];
  const prior = deriveSeasonFromGameLines(withLines.slice(0, -1), playerId);
  const current = deriveSeasonFromGameLines(withLines, playerId);
  if (!prior || !current) return null;
  return { prior, current, date: latest.date, opponent: latest.opponent };
};

// A player's season line as it stood after each imported game, chronological:
// entry i aggregates their first i+1 counted game lines. The per-game-import
// equivalent of the statsHistory snapshot trail — powers the profile's
// Recent Movement sparklines for coaches who never upload a season CSV.
export const seasonSeriesFromGameLines = (
  games: ReadonlyArray<GameWithLines> | null | undefined,
  playerId: string,
): Array<Record<string, number>> => {
  const lines = countedLineGames(games, playerId)
    .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")))
    .map((g) => g.playerStats![playerId] as Record<string, number>);
  return lines.map((_, i) => aggregateGameLines(lines.slice(0, i + 1)));
};

// --- Stat display readers (shared by the season report + awards pages) ---

// How a leaderboard/award value renders: whole number, 2- or 3-decimal
// (batting-average style, leading zero stripped), percentage (accepts both
// 0-1 rates and already-scaled numbers), or innings-pitched (one decimal).
export type StatDisplayKind = "int" | "dec2" | "dec3" | "pct" | "ip";

// A finite number or nothing — imported stats can carry nulls/strings.
export const finiteStat = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

// First finite value among alternate key spellings (e.g. "fFpct", "fpct").
export const readStat = (
  stats: unknown,
  ...keys: string[]
): number | undefined => {
  for (const k of keys) {
    const n = finiteStat((stats as Record<string, unknown> | undefined)?.[k]);
    if (n !== undefined) return n;
  }
  return undefined;
};

export const formatStatDisplay = (
  n: number | undefined,
  kind: StatDisplayKind,
  empty = "",
): string => {
  if (n === undefined) return empty;
  switch (kind) {
    case "int":
      return Math.round(n).toString();
    case "dec2":
      return n.toFixed(2);
    case "dec3":
      return n > 0 && n < 1 ? n.toFixed(3).replace(/^0/, "") : n.toFixed(3);
    case "pct":
      return `${(n <= 1 ? n * 100 : n).toFixed(1)}%`;
    case "ip":
      return n.toFixed(1);
  }
};
