import {
  isSameScheduledGame,
  newScheduleCsvRows,
  parseClockTime,
  readScheduleCsvRow,
  scheduleCsvColumns,
} from "./scheduleCsv";

const cols = (header: string) =>
  scheduleCsvColumns(header.split(",").map((h) => h.toLowerCase().trim()));
const localIso = (y: number, m: number, d: number, h: number, min = 0) =>
  new Date(y, m - 1, d, h, min).toISOString();

describe("scheduleCsvColumns", () => {
  it("picks the Opponent column, not Home/Away, whichever comes first", () => {
    expect(cols("Date,Time,Home/Away,Opponent")).toEqual({
      date: 0,
      time: 1,
      homeAway: 2,
      opponent: 3,
      location: -1,
    });
    expect(cols("Opponent,Home or Away,Game Date,Field")).toMatchObject({
      opponent: 0,
      homeAway: 1,
      date: 2,
      location: 3,
    });
  });

  it("prefers Start Time and never reads Time Zone or End Time as the time", () => {
    expect(cols("Date,Time Zone,End Time,Start Time,Opponent").time).toBe(3);
    expect(cols("Date,Time Zone,Opponent").time).toBe(-1);
  });

  it("accepts a bare 'vs' header for the opponent", () => {
    expect(cols("Date,Vs").opponent).toBe(1);
  });
});

describe("parseClockTime", () => {
  it.each([
    ["6:00 PM", "18:00"],
    ["6pm", "18:00"],
    ["6:30p", "18:30"],
    ["12:00 AM", "00:00"],
    ["12:15 pm", "12:15"],
    ["18:05", "18:05"],
    ["9:00", "09:00"],
    ["9:00:00 a.m.", "09:00"],
  ])("reads %s as %s", (raw, out) => {
    expect(parseClockTime(raw)).toBe(out);
  });

  it.each(["", "TBD", "6", "25:00", "13 PM", "6:75 PM", null, undefined])(
    "returns null for %s",
    (raw) => {
      expect(parseClockTime(raw)).toBeNull();
    },
  );
});

describe("readScheduleCsvRow", () => {
  const c = cols("Date,Time,Home/Away,Opponent,Location");

  it("reads the date, start instant, side, opponent and location", () => {
    expect(
      readScheduleCsvRow(
        ["05/08/2026", "6:00 PM", "Away", " Cubs ", "Miller Field"],
        c,
      ),
    ).toEqual({
      date: "2026-05-08",
      startUtc: localIso(2026, 5, 8, 18),
      opponent: "Cubs",
      isHome: false,
      location: "Miller Field",
    });
  });

  it("leaves the side unknown and the time empty when the file doesn't say", () => {
    expect(
      readScheduleCsvRow(["2026-05-08", "TBD", "", "Cubs", ""], c),
    ).toMatchObject({ startUtc: null, isHome: null });
  });

  it("reads '@ Tigers' / 'vs Tigers' in the opponent cell as away / home", () => {
    const plain = cols("Date,Opponent");
    expect(readScheduleCsvRow(["2026-05-08", "@ Tigers"], plain)).toMatchObject(
      { opponent: "Tigers", isHome: false },
    );
    expect(
      readScheduleCsvRow(["2026-05-08", "vs. Tigers"], plain),
    ).toMatchObject({ opponent: "Tigers", isHome: true });
  });

  it("returns null for a blank row and an empty date for an unreadable one", () => {
    expect(readScheduleCsvRow(["", "", "", "NoDate", ""], c)).toBeNull();
    expect(readScheduleCsvRow(["someday", "", "", "Sharks", ""], c)?.date).toBe(
      "",
    );
  });
});

describe("isSameScheduledGame", () => {
  const row = {
    date: "2026-05-08",
    opponent: "Cubs",
    startUtc: localIso(2026, 5, 8, 18),
  };

  it("matches on day + opponent, ignoring case, punctuation and a leading @", () => {
    expect(
      isSameScheduledGame({ date: "2026-05-08", opponent: "@ cubs" }, row),
    ).toBe(true);
    expect(
      isSameScheduledGame({ date: "2026-05-09", opponent: "Cubs" }, row),
    ).toBe(false);
    expect(
      isSameScheduledGame({ date: "2026-05-08", opponent: "Rays" }, row),
    ).toBe(false);
  });

  it("tells a doubleheader's games apart when both carry a time", () => {
    expect(
      isSameScheduledGame(
        {
          date: "2026-05-08",
          opponent: "Cubs",
          startUtc: localIso(2026, 5, 8, 20),
        },
        row,
      ),
    ).toBe(false);
    expect(
      isSameScheduledGame(
        { date: "2026-05-08", opponent: "Cubs", startUtc: row.startUtc },
        row,
      ),
    ).toBe(true);
  });

  it("treats a blank opponent and TBD as the same placeholder", () => {
    expect(
      isSameScheduledGame(
        { date: "2026-05-08", opponent: "TBD" },
        { date: "2026-05-08", opponent: "" },
      ),
    ).toBe(true);
  });
});

describe("newScheduleCsvRows", () => {
  const table = (csv: string) => csv.split("\n").map((l) => l.split(","));

  it("throws when the file has no date column", () => {
    expect(() =>
      newScheduleCsvRows(table("Team,Opponent\nUs,Them"), []),
    ).toThrow("Could not find a date column.");
  });

  it("counts unreadable dates and games already on the schedule", () => {
    const out = newScheduleCsvRows(
      table(
        "Date,Opponent\n2026-05-01,Rays\n2026-05-08,Cubs\nsomeday,Sharks\n,Blank",
      ),
      [{ date: "2026-05-01", opponent: "rays" }],
    );
    expect(out.fresh.map((r) => r.opponent)).toEqual(["Cubs"]);
    expect(out).toMatchObject({ skipped: 1, duplicates: 1 });
  });

  it("keeps both games of a doubleheader — each existing game absorbs one row", () => {
    const csv = "Date,Opponent\n2026-05-01,Rays\n2026-05-01,Rays";
    expect(newScheduleCsvRows(table(csv), []).fresh).toHaveLength(2);
    // One of the two is already scheduled → only the other is new.
    expect(
      newScheduleCsvRows(table(csv), [{ date: "2026-05-01", opponent: "Rays" }])
        .fresh,
    ).toHaveLength(1);
    // Both already scheduled → nothing new.
    expect(
      newScheduleCsvRows(table(csv), [
        { date: "2026-05-01", opponent: "Rays" },
        { date: "2026-05-01", opponent: "Rays" },
      ]),
    ).toMatchObject({ fresh: [], duplicates: 2 });
  });
});
