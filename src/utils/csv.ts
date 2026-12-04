// The one CSV cell writer for every export (roster, player info, stats, eval
// rounds, the finance ledger, practice attendance).
//
// Two jobs. RFC 4180 quoting: a cell containing a comma, quote or line break
// is wrapped in quotes with embedded quotes doubled. And formula
// neutralising: a spreadsheet treats a cell that STARTS with = + - @ (or a
// tab / carriage return, which Excel strips before looking) as a formula, and
// much of what these files carry was typed by someone outside the team — a
// parent's name on the tryout form, a note on the player-info form. A cell
// like `=HYPERLINK("http://…","Click")` would run when the coach, or the
// treasurer they forward the file to, opens it. The standard defence (OWASP
// "CSV injection") is a leading apostrophe, which every spreadsheet reads as
// "this is text" and does not display.
//
// A plain number is left alone: "-3" and "-0.25" start with a formula
// character but can only ever be a number, and prefixing them would turn a
// numeric column (run differential, a balance) into text.

const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

export const csvCell = (val: unknown): string => {
  if (val == null) return "";
  let s = String(val);
  if (FORMULA_START.test(s) && !PLAIN_NUMBER.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// The inverse, for the app's own CSV imports: a cell csvCell prefixed comes
// back as it was stored, so exporting a roster and importing it again doesn't
// grow an apostrophe on "-Jr" or "@handle". Only the exact shape csvCell
// writes is undone — an apostrophe that isn't guarding a formula character
// (O'Brien, 'Tis) is part of the value.
export const csvUnprefix = (cell: string): string =>
  /^'[=+\-@\t\r]/.test(cell) ? cell.slice(1) : cell;
