import React from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { screen, fireEvent, within } from "@testing-library/react";
import { vi } from "vitest";
import { StatsTab } from "./StatsTab";
import { renderWithProviders } from "../test-utils";
import { dateToIsoLocal } from "../utils/dates";

// The PDF export lazy-loads jspdf and does real canvas work; mock the whole
// renderer so the screen test only asserts the button wires through to it. The
// report shaping is covered by statsReportPdf.test.ts.
const { downloadStatsReportPdfMock } = vi.hoisted(() => ({
  downloadStatsReportPdfMock: vi.fn(),
}));
vi.mock("../stats/statsReportPdf", () => ({
  downloadStatsReportPdf: downloadStatsReportPdfMock,
}));

const team = {
  players: [
    {
      id: "a",
      name: "Apex",
      number: "1",
      stats: {
        ab: 20,
        ops: 1.2,
        avg: 0.4,
        hr: 3,
        pEra: 2.5,
        pWhip: 1.1,
        pGoAo: 2.1,
      },
    },
    {
      id: "b",
      name: "Bolt",
      number: "2",
      stats: {
        ab: 18,
        ops: 0.6,
        avg: 0.25,
        hr: 0,
        pEra: 6.0,
        pWhip: 1.9,
        pGoAo: 0.8,
      },
    },
  ],
  games: [],
  evaluationEvents: [],
  primaryColor: "#1d4ed8",
  tertiaryColor: "#ffffff",
};

describe("StatsTab", () => {
  it("shows an empty state when there are no players (no header card)", () => {
    renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      {
        team: { team: { players: [], games: [] } },
      },
    );
    expect(
      screen.getByText(/Add players and import stats/i),
    ).toBeInTheDocument();
    // The "Stats & Dashboard" title card was removed — content leads the tab.
    expect(screen.queryByText("Stats & Dashboard")).toBeNull();
  });

  it("offers Import Stats at the bottom for head coaches", () => {
    renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      {
        team: { team, currentRole: "head", uploadStatsCsv: jest.fn() },
      },
    );
    expect(screen.getByText("Import Stats")).toBeInTheDocument();
  });

  it("hides Import Stats from assistant coaches", () => {
    renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      {
        team: { team, currentRole: "assistant" },
      },
    );
    expect(screen.queryByText("Import Stats")).not.toBeInTheDocument();
  });

  it("renders the batting table with players and sortable headers", () => {
    renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      { team: { team } },
    );
    expect(screen.getByRole("button", { name: /OPS/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Overall/ })).toBeInTheDocument();
    // Player appears at least in the table (and possibly leader cards).
    expect(
      screen.getAllByRole("button", { name: /Apex/ }).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByRole("button", { name: /Bolt/ }).length,
    ).toBeGreaterThan(0);
    // Pitching-only columns are not shown in the batting view.
    expect(screen.queryByRole("button", { name: /WHIP/ })).toBeNull();
  });

  it("leads the batting table with a sortable PA column", () => {
    renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      { team: { team } },
    );
    expect(
      screen.getByRole("button", { name: /Sort by PA/ }),
    ).toBeInTheDocument();
    // First stat column, ahead of AB.
    const headers = Array.from(document.querySelectorAll("th")).map(
      (h) => h.textContent || "",
    );
    const paIdx = headers.findIndex((h) => h.startsWith("PA"));
    const abIdx = headers.findIndex((h) => h.startsWith("AB"));
    expect(paIdx).toBeGreaterThanOrEqual(0);
    expect(paIdx).toBeLessThan(abIdx);
  });

  it("switches to the pitching view and reveals advanced pitching columns", () => {
    renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      { team: { team } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Pitching" }));
    expect(screen.getByRole("button", { name: /WHIP/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /SM%/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /GO\/AO/ })).toBeInTheDocument();
  });

  it("does not render the removed Game Log or Leaders sections", () => {
    renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      { team: { team } },
    );
    expect(screen.queryByText("Leaders")).toBeNull();
    expect(screen.queryByText(/Season Log|Recent Games|Game Log/i)).toBeNull();
  });

  it("opens the player profile when a name is tapped", () => {
    const openPlayerProfile = jest.fn();
    renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      {
        team: { team },
        ui: { openPlayerProfile },
      },
    );
    fireEvent.click(screen.getAllByRole("button", { name: /Apex/ })[0]);
    expect(openPlayerProfile).toHaveBeenCalledWith("a");
  });

  it("draws an eval-trend sparkline for a player with multiple rounds", () => {
    const withEvals = {
      ...team,
      evaluationEvents: [
        {
          id: "r1",
          date: "2026-02-01",
          coachRole: "Head",
          grades: { a: { contact: 2, glove: 2 } },
        },
        {
          id: "r2",
          date: "2026-03-01",
          coachRole: "Head",
          grades: { a: { contact: 5, glove: 5 } },
        },
      ],
    };
    const { container } = renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      {
        team: { team: withEvals },
      },
    );
    // The sparkline is a fixed-size recharts AreaChart, which draws paths.
    expect(container.querySelector("svg .recharts-area-curve")).toBeTruthy();
  });

  it("shows the export buttons to assistants too (export is read-only)", () => {
    renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      {
        team: { team, currentRole: "assistant" },
      },
    );
    expect(screen.getByLabelText("Export stats CSV")).toBeInTheDocument();
    expect(
      screen.getByLabelText("Download stats report PDF"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Import Stats")).not.toBeInTheDocument();
  });

  it("downloads the current table as CSV with a success toast", () => {
    const createObjectURL = jest.fn(() => "blob:x");
    const revokeObjectURL = jest.fn();
    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectURL,
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeObjectURL,
      configurable: true,
    });
    const { toastValue } = renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      { team: { team } },
    );
    fireEvent.click(screen.getByLabelText("Export stats CSV"));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:x");
    expect(toastValue.push).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "success" }),
    );
  });

  it("wires the PDF button through to the stats-report builder with scoped rows", () => {
    renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      { team: { team } },
    );
    fireEvent.click(screen.getByLabelText("Download stats report PDF"));
    expect(downloadStatsReportPdfMock).toHaveBeenCalledTimes(1);
    const arg = downloadStatsReportPdfMock.mock.calls[0][0];
    // No teamAge on the fixture → age defaults to 10 → stats lock to Kid Pitch.
    expect(arg.scopeLabel).toBe("Kid Pitch");
    expect(arg.rows.map((r: { id: string }) => r.id)).toEqual(["a", "b"]);
  });

  it("marks sortable stat columns with aria-sort and toggles direction", () => {
    renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      { team: { team } },
    );
    // Batting defaults to its marquee stat, OPS, descending. (The <th> takes
    // its accessible name from the button's visible text; the sort state
    // lives in the button's aria-label.)
    expect(screen.getByRole("columnheader", { name: "OPS" })).toHaveAttribute(
      "aria-sort",
      "descending",
    );
    fireEvent.click(screen.getByRole("button", { name: /Sort by AVG/ }));
    expect(screen.getByRole("columnheader", { name: "AVG" })).toHaveAttribute(
      "aria-sort",
      "descending",
    );
    expect(screen.getByRole("columnheader", { name: "OPS" })).toHaveAttribute(
      "aria-sort",
      "none",
    );
    fireEvent.click(screen.getByRole("button", { name: /Sort by AVG/ }));
    expect(screen.getByRole("columnheader", { name: "AVG" })).toHaveAttribute(
      "aria-sort",
      "ascending",
    );
  });

  it("exposes the pill rows as labelled toggle groups", () => {
    renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      // 8U team → the pitching-format filter isn't locked, so all three
      // groups render.
      { team: { team: { ...team, teamAge: "8U" } } },
    );
    expect(
      screen.getByRole("group", { name: "Stats view" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("group", { name: "Pitching format filter" }),
    ).toBeInTheDocument();
    const catGroup = screen.getByRole("group", { name: "Stat category" });
    expect(
      within(catGroup).getByRole("button", { name: "Batting" }),
    ).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(catGroup).getByRole("button", { name: "Pitching" }));
    expect(
      within(catGroup).getByRole("button", { name: "Batting" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      within(catGroup).getByRole("button", { name: "Pitching" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("surfaces an arm-care banner for an overused Kid-Pitch pitcher", () => {
    const daysAgo = (n: number) => {
      const d = new Date();
      d.setDate(d.getDate() - n);
      return dateToIsoLocal(d);
    };
    const kidPitch = {
      ...team,
      pitchingFormat: "Kid Pitch",
      players: [
        {
          id: "a",
          name: "Apex",
          number: "1",
          stats: {},
          pitching: {
            // The last three days, relative to the run date: overuse flags
            // are about "right now" and lapse a week after the last outing,
            // so fixed calendar dates stop raising one as soon as they age.
            log: [daysAgo(2), daysAgo(1), daysAgo(0)].map((date) => ({
              date,
              pitches: 20,
            })),
          },
        },
      ],
    };
    renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      {
        team: { team: kidPitch, currentRole: "head" },
      },
    );
    expect(screen.getByText(/Arm Care/i)).toBeInTheDocument();
  });
});

// Stats is the performance page: hitting, pitching and fielding. Playing time,
// bench equity and position variety are fairness questions and live on
// /playing-time, so none of them may reappear here.
describe("StatsTab — performance only", () => {
  // A finalized game with an imported box score: enough data that bench equity
  // and position variety WOULD render if they were still on this screen.
  const withBoxScore = {
    ...team,
    games: [
      {
        id: "g1",
        date: "2026-04-04",
        opponent: "Hawks",
        status: "final",
        teamScore: 5,
        opponentScore: 3,
        // A saved lineup as well as a box score, so the head-coach Playing
        // Time card would have everything it needs to render.
        lineup: [
          { P: { id: "a", name: "Apex" }, C: { id: "b", name: "Bolt" } },
          { P: { id: "b", name: "Bolt" }, BENCH: [{ id: "a", name: "Apex" }] },
        ],
        playerStats: {
          a: { fInnSS: 2, fInnTotal: 2, pa: 4, ab: 3, h: 2, avg: 0.667 },
          b: { fInnTotal: 0, pa: 3, ab: 3, h: 0, avg: 0 },
        },
      },
    ],
  };

  const renderOverview = (role: "head" | "assistant" = "head") =>
    renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      { team: { team: withBoxScore, currentRole: role, realRole: role } },
    );

  it("keeps playing time, bench equity and position variety off the Overview", () => {
    renderOverview();
    expect(screen.queryByText("Playing Time")).toBeNull();
    expect(screen.queryByText("Bench Equity & Attendance")).toBeNull();
    expect(screen.queryByText("Position Variety")).toBeNull();
  });

  it("leads with the stat table, with Recent Form beneath it", () => {
    const { container } = renderOverview();
    const headings = Array.from(container.querySelectorAll("h2")).map(
      (h) => h.textContent,
    );
    expect(headings.indexOf("Player Stats")).toBeGreaterThanOrEqual(0);
    expect(headings.indexOf("Player Stats")).toBeLessThan(
      headings.indexOf("Recent Form"),
    );
  });

  it("counts plate appearances in Recent Form", () => {
    const { container } = renderOverview();
    const recentForm = Array.from(container.querySelectorAll("table")).find(
      (t) => (t.textContent || "").includes("Form"),
    ) as HTMLTableElement;
    const headers = Array.from(recentForm.querySelectorAll("th")).map(
      (h) => h.textContent,
    );
    expect(headers).toContain("PA");
    // Apex's one game line: 4 PA on 3 AB.
    const apexRow = Array.from(recentForm.querySelectorAll("tbody tr")).find(
      (r) => (r.textContent || "").includes("Apex"),
    ) as HTMLTableRowElement;
    const cells = Array.from(apexRow.querySelectorAll("td")).map(
      (c) => c.textContent,
    );
    expect(cells[headers.indexOf("PA")]).toBe("4");
  });

  it("still shows the performance sections it owns", () => {
    renderOverview();
    expect(screen.getByText("Player Stats")).toBeInTheDocument();
    expect(screen.getByText("Recent Form")).toBeInTheDocument();
  });

  it("keeps position variety off the Development view too", () => {
    renderWithProviders(
      <MemoryRouter initialEntries={["/stats/development"]}>
        <Routes>
          <Route path="/stats/:view" element={<StatsTab />} />
        </Routes>
      </MemoryRouter>,
      { team: { team: withBoxScore, currentRole: "head", realRole: "head" } },
    );
    expect(screen.queryByText("Position Variety")).toBeNull();
  });
});

describe("StatsTab — Recent Form reads on-base", () => {
  const game = (i: number, lines: Record<string, Record<string, number>>) => ({
    id: `g${i}`,
    date: `2026-04-${String(i).padStart(2, "0")}`,
    opponent: "Hawks",
    status: "final",
    teamScore: 5,
    opponentScore: 3,
    playerStats: lines,
  });

  const renderForm = (games: any[], players: any[] = team.players) => {
    const { container } = renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      {
        team: {
          team: { ...team, players, games },
          currentRole: "head",
          realRole: "head",
        },
      },
    );
    const table = Array.from(container.querySelectorAll("table")).find((t) =>
      (t.textContent || "").includes("Form"),
    ) as HTMLTableElement;
    const headers = Array.from(table.querySelectorAll("th")).map(
      (h) => h.textContent,
    );
    const cell = (name: string, header: string) => {
      const row = Array.from(table.querySelectorAll("tbody tr")).find((r) =>
        (r.textContent || "").includes(name),
      ) as HTMLTableRowElement;
      return row.querySelectorAll("td")[headers.indexOf(header)];
    };
    return { cell };
  };

  it("calls a kid who's walking their way on base hot, though their average held", () => {
    // Apex: 6-for-18 with no walks, then 3-for-9 with 9 walks over the last
    // three games. Same .333 average; on-base .333 → .667.
    // Bolt: .250 → .333 on 12 trips a side, inside the usual luck swing.
    const earlier = { pa: 6, ab: 6, h: 2, bb: 0 };
    const walking = { pa: 6, ab: 3, h: 1, bb: 3 };
    const games = [1, 2, 3, 4, 5, 6].map((i) =>
      game(i, {
        a: i <= 3 ? earlier : walking,
        b: { pa: 4, ab: 4, h: i === 6 ? 2 : 1, bb: 0 },
      }),
    );
    const { cell } = renderForm(games);
    expect(cell("Apex", "OBP").textContent).toBe(".667");
    expect(cell("Apex", "AVG").textContent).toBe(".333");
    expect(cell("Apex", "Form").textContent).toBe("Hot ↑");
    expect(cell("Apex", "Form")).toHaveAttribute(
      "title",
      expect.stringMatching(/^Recent on-base \.667, \.333 before/),
    );
    expect(cell("Bolt", "Form").textContent).toBe("Steady");
  });

  it("measures the last games against the season line when earlier games weren't imported one by one", () => {
    const players = [
      { ...team.players[0], stats: { pa: 40, ab: 40, h: 10, bb: 0 } },
      team.players[1],
    ];
    const recent = { pa: 4, ab: 2, h: 1, bb: 2 };
    const { cell } = renderForm(
      [1, 2, 3].map((i) => game(i, { a: recent })),
      players,
    );
    expect(cell("Apex", "Form").textContent).toBe("Hot ↑");
    expect(cell("Apex", "Form")).toHaveAttribute(
      "title",
      expect.stringMatching(/^Recent on-base \.750, \.250 before/),
    );
  });

  it("makes no call on too few trips to the plate", () => {
    const { cell } = renderForm([
      game(1, { a: { pa: 4, ab: 3, h: 2, bb: 1 } }),
    ]);
    expect(cell("Apex", "Form").textContent).toBe("—");
    expect(cell("Apex", "Form")).toHaveAttribute(
      "title",
      "Not enough trips to the plate yet to tell",
    );
  });

  it("leaves scrimmages out", () => {
    const hot = { pa: 6, ab: 3, h: 1, bb: 3 };
    const games: any[] = [1, 2, 3, 4, 5, 6].map((i) =>
      game(i, { a: i <= 3 ? { pa: 6, ab: 6, h: 2, bb: 0 } : hot }),
    );
    // A cold scrimmage last: it doesn't count, so the hot run still stands.
    games.push({
      ...game(7, { a: { pa: 6, ab: 6, h: 0, bb: 0 } }),
      isScrimmage: true,
    });
    const { cell } = renderForm(games);
    expect(cell("Apex", "Form").textContent).toBe("Hot ↑");
  });
});

// Overview / Season Trends / Development used to be one useState inside the
// screen, so all three shared the single /stats address. Each is its own URL
// now: linkable, reload-safe, and steppable with the back button.
describe("StatsTab — view URLs", () => {
  const statsRoutes = (
    <Routes>
      <Route path="/stats" element={<StatsTab />} />
      <Route path="/stats/:view" element={<StatsTab />} />
    </Routes>
  );

  const renderAt = (path: string) =>
    renderWithProviders(
      <MemoryRouter initialEntries={[path]}>{statsRoutes}</MemoryRouter>,
      { team: { team, currentRole: "head", realRole: "head" } },
    );

  it("opens Season Trends straight from its URL", () => {
    renderAt("/stats/trends");
    expect(screen.getByRole("link", { name: "Season Trends" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("opens Development straight from its URL", () => {
    renderAt("/stats/development");
    expect(screen.getByRole("link", { name: "Development" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("treats bare /stats as Overview", () => {
    renderAt("/stats");
    expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("falls back to Overview for an unknown view segment", () => {
    renderAt("/stats/not-a-view");
    expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("points each switcher pill at its own address", () => {
    renderAt("/stats");
    expect(screen.getByRole("link", { name: "Season Trends" })).toHaveAttribute(
      "href",
      "/stats/trends",
    );
    expect(screen.getByRole("link", { name: "Development" })).toHaveAttribute(
      "href",
      "/stats/development",
    );
    // Overview is the section root, not a segment.
    expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute(
      "href",
      "/stats",
    );
  });
});

// The format filter rebuilds each player's line from game box scores. It has
// to read the same games the season totals do — final, not a scrimmage — or
// "Kid Pitch" shows numbers "All Formats" doesn't have.
describe("StatsTab — format view counts only games that count", () => {
  it("leaves scrimmage and not-yet-final box scores out of the Kid Pitch view", () => {
    const line = (hr: number) => ({ a: { ab: 4, h: 2, hr } });
    const scoped = {
      ...team,
      // Under 9U the format filter is offered (older teams are all Kid Pitch).
      teamAge: "8U",
      pitchingFormat: "Kid Pitch",
      games: [
        {
          id: "g1",
          date: "2026-05-01",
          status: "final",
          teamScore: 5,
          opponentScore: 3,
          playerStats: line(1),
        },
        {
          id: "g2",
          date: "2026-05-02",
          status: "final",
          teamScore: 2,
          opponentScore: 1,
          isScrimmage: true,
          playerStats: line(7),
        },
        { id: "g3", date: "2026-05-03", playerStats: line(20) },
      ],
    };
    renderWithProviders(
      <MemoryRouter>
        <StatsTab />
      </MemoryRouter>,
      { team: { team: scoped, currentRole: "head" } },
    );
    fireEvent.click(
      within(
        screen.getByRole("group", { name: "Pitching format filter" }),
      ).getByRole("button", { name: "Kid Pitch" }),
    );
    const row = screen.getAllByText("Apex")[0].closest("tr") as HTMLElement;
    const cells = within(row)
      .getAllByRole("cell")
      .map((c) => c.textContent);
    // One counted game: 4 AB, 1 HR — not 12 AB / 28 HR.
    expect(cells).toContain("4");
    expect(cells).toContain("1");
    expect(cells).not.toContain("12");
    expect(cells).not.toContain("28");
    expect(cells).not.toContain("8");
  });
});
