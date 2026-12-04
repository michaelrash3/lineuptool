import { describe, it, expect } from "vitest";
import { csvCell, csvUnprefix } from "./csv";
import { parseCsvRecords } from "./stats";
import { evalRoundCsv } from "./evalExport";
import { ledgerCsv } from "./finances";
import { statsTableCsv } from "../stats/statsCsv";
import { csvEscape } from "../hooks/useImportExportFlows";

describe("csvCell", () => {
  it("quotes commas, quotes and line breaks (RFC 4180)", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
    expect(csvCell("cr\rhere")).toBe('"cr\rhere"');
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(0)).toBe("0");
  });

  it("neutralises a cell a spreadsheet would run as a formula", () => {
    expect(csvCell("=1+1")).toBe("'=1+1");
    expect(csvCell("+SUM(A1:A9)")).toBe("'+SUM(A1:A9)");
    expect(csvCell("-2+3")).toBe("'-2+3");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("\t=1+1")).toBe("'\t=1+1");
    expect(csvCell("\r=1+1")).toBe('"\'\r=1+1"');
    // Prefixed first, then quoted — the apostrophe sits inside the quotes.
    expect(csvCell('=HYPERLINK("http://x","Click")')).toBe(
      '"\'=HYPERLINK(""http://x"",""Click"")"',
    );
  });

  it("leaves plain numbers numeric", () => {
    for (const n of ["-3", "-0.25", "+4", "-.5", "12", "3.50", "-10."]) {
      expect(csvCell(n)).toBe(n);
    }
    expect(csvCell(-3)).toBe("-3");
    expect(csvCell(-0.25)).toBe("-0.25");
  });

  it("does not touch text that merely contains those characters", () => {
    expect(csvCell("a=b")).toBe("a=b");
    expect(csvCell("O'Brien")).toBe("O'Brien");
    expect(csvCell("coach@example.com")).toBe("coach@example.com");
    expect(csvCell("555-123-4567")).toBe("555-123-4567");
  });
});

describe("csvUnprefix / import round-trip", () => {
  it("undoes exactly the prefix csvCell adds", () => {
    for (const v of ["=1+1", "-Jr", "@handle", "+1 (555) 123-4567"]) {
      expect(csvUnprefix(csvCell(v))).toBe(v);
    }
    expect(csvUnprefix("O'Brien")).toBe("O'Brien");
    expect(csvUnprefix("'Tis")).toBe("'Tis");
  });

  it("the app's CSV reader gives back the stored value for a prefixed name", () => {
    const names = ["=Ava", "-Jr, Bo", '@"Cy"', "Dee O'Brien", "-3"];
    const text = ["Name", ...names.map(csvCell)].join("\r\n");
    expect(parseCsvRecords(text).map((r) => r[0])).toEqual(["Name", ...names]);
  });
});

describe("every export goes through it", () => {
  const evil = '=HYPERLINK("http://evil","x")';

  it("roster / player-info export (csvEscape)", () => {
    expect(csvEscape(evil)).toBe(csvCell(evil));
    expect(csvEscape(evil).startsWith(`"'=`)).toBe(true);
  });

  it("stats export", () => {
    const csv = statsTableCsv(
      [
        {
          id: "p1",
          name: "=cmd|' /C calc'!A0",
          number: "+7",
          stats: { avg: 0.3 },
          total: 50,
        } as any,
      ],
      { label: "Batting", cols: [], defaultKey: "avg" },
    );
    expect(csv).toContain("'=cmd|' /C calc'!A0");
    expect(csv).not.toMatch(/(^|,)=cmd/m);
  });

  it("eval round export", () => {
    const csv = evalRoundCsv(
      { date: "2026-05-01", grades: { p1: { notes: "@SUM(1)" } } },
      [{ id: "p1", name: "+Ava", number: "-" }] as any,
      [],
    );
    expect(csv).toContain("'+Ava");
    expect(csv).toContain("'@SUM(1)");
    expect(csv).toContain("'-");
  });

  it("finance ledger export", () => {
    const csv = ledgerCsv({
      expenses: [{ id: "e1", date: "2026-05-01", amount: 20, label: "=1+1" }],
    } as any);
    expect(csv).not.toMatch(/(^|,)=1\+1/m);
  });
});
