import React from "react";
import { screen, waitFor, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ScheduleTab } from "./ScheduleTab";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { applyTeamOps, renderWithProviders } from "../test-utils";

const baseTeam = {
  games: [],
  players: [],
  leagueRuleSet: "USSSA",
  pitchingFormat: "Kid Pitch",
  defenseSize: 9,
  positionLock: false,
  battingSize: 10,
  teamAge: "10U",
  primaryColor: "#1d4ed8",
  tertiaryColor: "#ffffff",
  logoUrl: "",
};

const lineup = [
  {
    P: { id: "p1", name: "Pitcher" },
    C: { id: "p2", name: "Catcher" },
    "1B": { id: "p3", name: "First Base" },
    "2B": { id: "p4", name: "Second Base" },
    "3B": { id: "p5", name: "Third Base" },
    SS: { id: "p6", name: "Shortstop" },
    LF: { id: "p7", name: "Left Field" },
    CF: { id: "p8", name: "Center Field" },
    RF: { id: "p9", name: "Right Field" },
    BENCH: [],
  },
  {
    P: { id: "p2", name: "Catcher" },
    C: { id: "p1", name: "Pitcher" },
    "1B": { id: "p3", name: "First Base" },
    "2B": { id: "p4", name: "Second Base" },
    "3B": { id: "p5", name: "Third Base" },
    SS: { id: "p6", name: "Shortstop" },
    LF: { id: "p7", name: "Left Field" },
    CF: { id: "p8", name: "Center Field" },
    RF: { id: "p9", name: "Right Field" },
    BENCH: [],
  },
];

const players = [
  { id: "p1", name: "Pitcher" },
  { id: "p2", name: "Catcher" },
  { id: "p3", name: "First Base" },
  { id: "p4", name: "Second Base" },
  { id: "p5", name: "Third Base" },
  { id: "p6", name: "Shortstop" },
  { id: "p7", name: "Left Field" },
  { id: "p8", name: "Center Field" },
  { id: "p9", name: "Right Field" },
];

const renderGameEditor = (
  leagueRuleSet: string,
  over: {
    teamAge?: string;
    players?: any[];
    battingLineup?: any[];
    role?: "head" | "assistant";
    game?: Record<string, any>;
    attendance?: Record<string, boolean>;
    noLineup?: boolean;
    team?: Record<string, any>;
  } = {},
) => {
  const handleCellClick = jest.fn();
  const roster = over.players ?? players;
  const batting = over.battingLineup ?? players;
  return renderWithProviders(
    <MemoryRouter>
      <ScheduleTab />
    </MemoryRouter>,
    {
      team: {
        team: {
          ...baseTeam,
          leagueRuleSet,
          teamAge: over.teamAge ?? baseTeam.teamAge,
          players: roster,
          games: [
            {
              id: "g1",
              date: "2026-05-01",
              opponent: "Rays",
              status: "scheduled",
              leagueRuleSet,
              pitchingFormat: "Kid Pitch",
              defenseSize: 9,
              battingSize: 9,
              lineup,
              battingLineup: batting,
              ...over.game,
            },
          ],
          ...over.team,
        },
        record: { wins: 0, losses: 0, ties: 0 },
        currentRole: over.role ?? "head",
        updateGame: jest.fn(),
        saveCurrentGame: jest.fn(),
        saveAttendance: jest.fn(),
        generateLineup: jest.fn(),
        regenerateLineup: jest.fn(),
        regenerateBatting: jest.fn(),
        regenerateDefense: jest.fn(),
        applyLineupTemplate: jest.fn(),
      },
      ui: {
        selectedGameId: "g1",
        currentGameAttendance: over.attendance ?? {},
        setCurrentGameAttendance: jest.fn(),
        firstInningLineup: {},
        setFirstInningLineup: jest.fn(),
        lineup: over.noLineup ? null : lineup,
        battingLineup: over.noLineup ? null : batting,
        swapSelection: null,
        handleCellClick,
        moveBatter: jest.fn(),
        reorderBatter: jest.fn(),
      },
    },
  );
};

// The game's settings start folded under "Game details" on a phone-width
// screen (jsdom matches no media query, so it reads as a phone).
const openGameDetails = () =>
  userEvent.click(screen.getByRole("button", { name: /game details/i }));

// A stand-in for the browser's DataTransfer: jsdom has none, and the drag
// handlers read and write the dragged slot through it.
const makeDataTransfer = () => {
  const store: Record<string, string> = {};
  return {
    effectAllowed: "",
    dropEffect: "",
    setData: (key: string, value: string) => {
      store[key] = String(value);
    },
    getData: (key: string) => store[key] ?? "",
  };
};

describe("ScheduleTab", () => {
  it("renders the schedule header and the empty state with no games", () => {
    renderWithProviders(
      <MemoryRouter>
        <ScheduleTab />
      </MemoryRouter>,
      {
        team: {
          team: baseTeam,
          record: { wins: 0, losses: 0, ties: 0 },
          currentRole: "head",
        },
      },
    );
    expect(screen.getByText("Schedule")).toBeInTheDocument();
    expect(screen.getByText("No Games Scheduled")).toBeInTheDocument();
  });

  it("downloads the upcoming games as a calendar file", () => {
    // The export had no button anywhere in the app — the builder was tested
    // but unreachable. Stub only the browser's download plumbing.
    const blobs: Blob[] = [];
    const createObjectURL = jest.fn((b: Blob) => {
      blobs.push(b);
      return "blob:calendar";
    });
    const revokeObjectURL = jest.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    const { toastValue } = renderWithProviders(
      <MemoryRouter>
        <ScheduleTab />
      </MemoryRouter>,
      {
        team: {
          team: {
            ...baseTeam,
            name: "Hawks",
            games: [
              {
                id: "g1",
                date: "2099-05-01",
                opponent: "Rays",
                status: "scheduled",
                startUtc: "2099-05-01T22:30:00.000Z",
              },
            ],
          },
          record: { wins: 0, losses: 0, ties: 0 },
          currentRole: "assistant",
        },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: /download calendar/i }));
    expect(click).toHaveBeenCalledTimes(1);
    expect(blobs[0].type).toContain("text/calendar");
    expect(toastValue.push).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Calendar file downloaded" }),
    );
    click.mockRestore();
  });

  it("offers no calendar download when nothing is upcoming", () => {
    renderWithProviders(
      <MemoryRouter>
        <ScheduleTab />
      </MemoryRouter>,
      {
        team: {
          team: {
            ...baseTeam,
            games: [
              {
                id: "g1",
                date: "2026-05-01",
                opponent: "Rays",
                status: "final",
                teamScore: 4,
                opponentScore: 2,
              },
            ],
          },
          record: { wins: 1, losses: 0, ties: 0 },
          currentRole: "head",
        },
      },
    );
    expect(
      screen.queryByRole("button", { name: /download calendar/i }),
    ).not.toBeInTheDocument();
  });

  it("offers Import Schedule at the bottom for head coaches", () => {
    renderWithProviders(
      <MemoryRouter>
        <ScheduleTab />
      </MemoryRouter>,
      {
        team: {
          team: baseTeam,
          record: { wins: 0, losses: 0, ties: 0 },
          currentRole: "head",
          uploadScheduleCsv: jest.fn(),
        },
      },
    );
    expect(screen.getByText("Import Schedule")).toBeInTheDocument();
  });

  it("hides Import Schedule from assistant coaches", () => {
    renderWithProviders(
      <MemoryRouter>
        <ScheduleTab />
      </MemoryRouter>,
      {
        team: {
          team: baseTeam,
          record: { wins: 0, losses: 0, ties: 0 },
          currentRole: "assistant",
        },
      },
    );
    expect(screen.queryByText("Import Schedule")).not.toBeInTheDocument();
  });

  it("lists scheduled games by opponent", () => {
    renderWithProviders(
      <MemoryRouter>
        <ScheduleTab />
      </MemoryRouter>,
      {
        team: {
          team: {
            ...baseTeam,
            games: [
              {
                id: "g1",
                date: "2026-05-01",
                opponent: "Rays",
                status: "scheduled",
              },
              {
                id: "g2",
                date: "2026-05-08",
                opponent: "Cubs",
                status: "scheduled",
              },
            ],
          },
          record: { wins: 0, losses: 0, ties: 0 },
          currentRole: "head",
        },
      },
    );
    expect(screen.queryByText("No Games Scheduled")).not.toBeInTheDocument();
    expect(screen.getAllByText(/Rays/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Cubs/).length).toBeGreaterThan(0);
  });

  it("submits the add-game form with the entered values (interaction)", async () => {
    const newGameForm = {
      date: "2026-05-01",
      opponent: "Rays",
      leagueRuleSet: "USSSA",
      pitchingFormat: "Kid Pitch",
    };
    const { teamValue } = renderWithProviders(
      <MemoryRouter>
        <ScheduleTab />
      </MemoryRouter>,
      {
        team: {
          team: baseTeam,
          record: { wins: 0, losses: 0, ties: 0 },
          currentRole: "head",
          addGame: jest.fn(),
        },
        ui: {
          isAddingGame: true,
          newGameForm,
          setNewGameForm: jest.fn(),
          setIsAddingGame: jest.fn(),
        },
      },
    );
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(teamValue.addGame).toHaveBeenCalledWith(newGameForm);
  });

  it("deletes a game from its row action (interaction)", async () => {
    const { teamValue } = renderWithProviders(
      <MemoryRouter>
        <ScheduleTab />
      </MemoryRouter>,
      {
        team: {
          team: {
            ...baseTeam,
            games: [
              {
                id: "g1",
                date: "2026-05-01",
                opponent: "Rays",
                status: "scheduled",
              },
            ],
          },
          record: { wins: 0, losses: 0, ties: 0 },
          currentRole: "head",
          deleteSavedGame: jest.fn(),
        },
      },
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete game" }));
    expect(teamValue.deleteSavedGame).toHaveBeenCalledWith("g1");
  });

  it("offers a read-only View Lineup door beside Edit Game once a lineup is set", async () => {
    renderWithProviders(
      <MemoryRouter initialEntries={["/schedule"]}>
        <Routes>
          <Route path="/schedule" element={<ScheduleTab />} />
          <Route
            path="/schedule/game/:gameId/lineup"
            element={<div>LINEUP VIEW</div>}
          />
        </Routes>
      </MemoryRouter>,
      {
        team: {
          team: {
            ...baseTeam,
            players,
            games: [
              {
                id: "g1",
                date: "2026-05-01",
                opponent: "Rays",
                status: "scheduled",
                lineup,
              },
            ],
          },
          record: { wins: 0, losses: 0, ties: 0 },
          currentRole: "head",
        },
      },
    );
    expect(screen.getByText("Edit Game")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: /view lineup/i }));
    expect(screen.getByText("LINEUP VIEW")).toBeInTheDocument();
  });

  it("hides View Lineup on a game nobody has planned yet", () => {
    renderWithProviders(
      <MemoryRouter>
        <ScheduleTab />
      </MemoryRouter>,
      {
        team: {
          team: {
            ...baseTeam,
            games: [
              {
                id: "g1",
                date: "2026-05-01",
                opponent: "Rays",
                status: "scheduled",
              },
            ],
          },
          record: { wins: 0, losses: 0, ties: 0 },
          currentRole: "head",
        },
      },
    );
    expect(screen.getByText("Plan Game")).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /view lineup/i }),
    ).not.toBeInTheDocument();
  });

  it("shows the Starting Lineup in tournament game edit view when a lineup exists", () => {
    renderGameEditor("USSSA");

    expect(screen.getByText("Starting Lineup")).toBeInTheDocument();
  });

  it("does not show the Active Lineup Grid in tournament game edit view", () => {
    renderGameEditor("USSSA");

    expect(screen.queryByText("Active Lineup Grid")).not.toBeInTheDocument();
  });

  it("only shows the first inning for tournament game lineups", () => {
    renderGameEditor("USSSA");

    expect(screen.getByText("Inn 1")).toBeInTheDocument();
    expect(screen.queryByText("Inn 2")).not.toBeInTheDocument();
  });

  it("keeps the tournament starting lineup editable", async () => {
    const { uiValue } = renderGameEditor("USSSA");

    await userEvent.click(
      screen.getAllByRole("button", { name: "Inning 1, P: Pitcher" })[0],
    );

    expect(uiValue.handleCellClick).toHaveBeenCalledWith(
      0,
      "P",
      expect.objectContaining({ id: "p1", name: "Pitcher" }),
    );
  });

  it("shows the Starting Lineup — not a per-inning grid — for REC games too", () => {
    // Pregame planning is identical for rec and tournament: the starting nine
    // only. The full-inning grid was a machine-pitch worldview; under kid
    // pitch the later innings are provisional until the in-game view, where
    // pitching changes re-flow them. The stored lineup keeps every inning —
    // this pins the pregame DISPLAY contract.
    renderGameEditor("NKB");

    expect(screen.getByText("Starting Lineup")).toBeInTheDocument();
    expect(screen.queryByText("Active Lineup Grid")).not.toBeInTheDocument();
  });
});

describe("ScheduleTab — the game screen on a phone", () => {
  it("puts attendance first and folds the game's settings into one summary line", async () => {
    renderGameEditor("NKB", {
      game: { isHome: false, location: "Field 3" },
    });
    const attendance = screen.getByText("Game Day Attendance");
    const details = screen.getByRole("button", { name: /game details/i });
    expect(
      attendance.compareDocumentPosition(details) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Folded: the settings aren't on screen, but the summary says what
    // they're set to.
    expect(details).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("Game type")).not.toBeInTheDocument();
    expect(details).toHaveTextContent(/Away · Field 3/);
    expect(details).toHaveTextContent(/Rec · Kid Pitch · 9 fielders · Bat 9/);

    await userEvent.click(details);
    expect(details).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("Game type")).toBeInTheDocument();
  });

  it("calls out Big Game on the folded summary, so it can't hide there", () => {
    renderGameEditor("NKB", { game: { isBigGame: true } });
    expect(
      screen.getByRole("button", { name: /game details/i }),
    ).toHaveTextContent(/Big Game/);
  });

  it("counts who's here on the attendance heading", () => {
    renderGameEditor("NKB", { attendance: { p1: false } });
    expect(screen.getByText("8 here")).toBeInTheDocument();
  });

  it("keeps Build and Re-roll in the pinned bar and folds the rest behind More", async () => {
    const { teamValue } = renderGameEditor("NKB", {
      team: { lineupTemplates: [{ id: "t1", name: "Opening day" }] },
    });
    const bar = screen.getByRole("group", { name: "Lineup actions" });

    await userEvent.click(
      within(bar).getByRole("button", { name: /build lineup/i }),
    );
    expect(teamValue.generateLineup).toHaveBeenCalled();
    await userEvent.click(
      within(bar).getByRole("button", { name: /^re-roll$/i }),
    );
    expect(teamValue.regenerateLineup).toHaveBeenCalled();

    const more = within(bar).getByRole("button", { name: /more/i });
    expect(more).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    const panel = document.getElementById(
      more.getAttribute("aria-controls") || "",
    )!;
    await userEvent.click(
      within(panel).getByRole("button", { name: /re-roll batting/i }),
    );
    expect(teamValue.regenerateBatting).toHaveBeenCalled();
    await userEvent.selectOptions(
      within(panel).getByLabelText("Lineup templates"),
      "apply:t1",
    );
    expect(teamValue.applyLineupTemplate).toHaveBeenCalledWith("t1");
  });

  it("says how many more kids are needed instead of offering Build", () => {
    renderGameEditor("NKB", {
      attendance: { p1: false, p2: false, p3: false },
    });
    const bar = screen.getByRole("group", { name: "Lineup actions" });
    expect(bar).toHaveTextContent(
      "Mark at least 7 players here to build a lineup — 6 so far.",
    );
    expect(
      within(bar).queryByRole("button", { name: /build lineup/i }),
    ).not.toBeInTheDocument();
  });

  it("offers only Build before there's a lineup and no templates", () => {
    renderGameEditor("NKB", { noLineup: true });
    const bar = screen.getByRole("group", { name: "Lineup actions" });
    expect(within(bar).getAllByRole("button")).toHaveLength(1);
    expect(
      within(bar).getByRole("button", { name: /build lineup/i }),
    ).toBeInTheDocument();
  });

  it("leaves the build bar off for an assistant, who can still share the lineup", () => {
    renderGameEditor("NKB", { role: "assistant" });
    expect(
      screen.queryByRole("group", { name: "Lineup actions" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /share/i })).toBeInTheDocument();
  });

  it("lifts the Help button above the bar while the bar is up", () => {
    const { unmount } = renderGameEditor("NKB");
    expect(
      document.documentElement.style.getPropertyValue("--bottom-bar-h"),
    ).toMatch(/px$/);
    unmount();
    expect(
      document.documentElement.style.getPropertyValue("--bottom-bar-h"),
    ).toBe("");
  });
});

describe("ScheduleTab — game classification is a real per-game control", () => {
  it("shows the Game Type selector for REC games and writes gameType directly", async () => {
    const { teamValue } = renderGameEditor("NKB");
    await openGameDetails();
    const select = screen.getByLabelText("Game type") as HTMLSelectElement;
    expect(select.value).toBe("league"); // unstamped rec game defaults to Rec
    await userEvent.selectOptions(select, "bracket");
    expect(teamValue.updateGame).toHaveBeenCalledWith("g1", {
      gameType: "bracket",
    });
  });

  it("defaults an unstamped Tournament game to Pool Play", async () => {
    renderGameEditor("USSSA");
    await openGameDetails();
    expect(
      (screen.getByLabelText("Game type") as HTMLSelectElement).value,
    ).toBe("pool");
  });

  it("switching Game Rules no longer rewrites the classification", async () => {
    const { teamValue } = renderGameEditor("NKB");
    await openGameDetails();
    // The Game Rules select currently displays "Rec" (NKB).
    await userEvent.selectOptions(screen.getByDisplayValue("Rec"), "USSSA");
    const calls = (teamValue.updateGame as jest.Mock).mock.calls;
    const rulesCall = calls.find((c: any[]) => c[1]?.leagueRuleSet === "USSSA");
    expect(rulesCall).toBeTruthy();
    expect(rulesCall![1]).not.toHaveProperty("gameType");
  });
});

describe("ScheduleTab — 9U+ pitching format is fixed to Kid Pitch", () => {
  it("shows a read-only Kid Pitch pill instead of a dropdown at 10U", async () => {
    renderGameEditor("USSSA");
    await openGameDetails();
    // The one legal format is stated as a fact…
    expect(screen.getByText("Kid Pitch")).toBeInTheDocument();
    // …and the other formats are gone from the editor entirely.
    expect(screen.queryByText("Machine Pitch")).not.toBeInTheDocument();
    expect(screen.queryByText("Coach Pitch")).not.toBeInTheDocument();
  });

  it("keeps the Kid/Coach dropdown for an 8U USSSA team", async () => {
    renderGameEditor("USSSA", { teamAge: "8U" });
    await openGameDetails();
    expect(
      screen.getByRole("option", { name: "Coach Pitch" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "Machine Pitch" }),
    ).not.toBeInTheDocument();
  });
});

describe("ScheduleTab — batting order rows", () => {
  const { within } = require("@testing-library/react");
  const batterRow = (name: string) => {
    // Attendance chips expose buttons with the same accessible name — the
    // batting row's name button is the font-black one.
    const nameButton = screen
      .getAllByRole("button", { name })
      .find((b) => b.className.includes("font-black"));
    return nameButton!.closest("div.bg-surface.border") as HTMLElement;
  };

  it("paints the order number with the contrast-adjusted team ink", () => {
    renderGameEditor("USSSA");
    const row = batterRow("Pitcher");
    const badge = within(row).getByText("1");
    // Raw team hex is invisible on the dark surface when the team color is
    // dark; the badge must use the theme-adjusted token.
    expect(badge).toHaveStyle({ color: "var(--team-ink)" });
  });

  it("joins slim batting entries to roster players for the stat line", () => {
    // battingLineup entries stay slim ({id, name}); the stats live only on
    // the roster player — the row must read them through the roster join.
    const roster = players.map((pl) =>
      pl.id === "p1"
        ? { ...pl, stats: { ab: 20, h: 9, avg: 0.45, ops: 1.1 } }
        : pl,
    );
    renderGameEditor("USSSA", { players: roster });
    const row = batterRow("Pitcher");
    expect(within(row).getByText("9/20")).toBeInTheDocument();
    expect(within(row).getByText(".450")).toBeInTheDocument();
    expect(within(row).getByText("1.100")).toBeInTheDocument();
    // A batter with no stats shows no chip.
    expect(
      within(batterRow("Catcher")).queryByText(/AVG:/),
    ).not.toBeInTheDocument();
  });

  it("shows plate appearances ahead of the hit line when the stat line has PA", () => {
    const roster = players.map((pl) =>
      pl.id === "p1"
        ? { ...pl, stats: { pa: 24, ab: 20, h: 9, avg: 0.45, ops: 1.1 } }
        : pl,
    );
    renderGameEditor("USSSA", { players: roster });
    const chip = within(batterRow("Pitcher")).getByText(/PA:/);
    expect(chip).toBeInTheDocument();
    expect(within(chip).getByText("24")).toBeInTheDocument();
  });

  it("omits PA for a stat line imported before plate appearances were read", () => {
    // No guessed count: a line with AB but no PA shows the rest and no PA.
    const roster = players.map((pl) =>
      pl.id === "p1" ? { ...pl, stats: { ab: 20, h: 9, avg: 0.45 } } : pl,
    );
    renderGameEditor("USSSA", { players: roster });
    const row = batterRow("Pitcher");
    expect(within(row).getByText("9/20")).toBeInTheDocument();
    expect(within(row).queryByText(/PA:/)).not.toBeInTheDocument();
  });

  it("gives a batter with only plate appearances a stat chip", () => {
    const roster = players.map((pl) =>
      pl.id === "p1" ? { ...pl, stats: { pa: 3 } } : pl,
    );
    renderGameEditor("USSSA", { players: roster });
    expect(within(batterRow("Pitcher")).getByText(/PA:/)).toBeInTheDocument();
  });

  it("drags a batter to a new slot, sliding the order rather than swapping", () => {
    const { uiValue } = renderGameEditor("USSSA");
    const from = batterRow("Right Field"); // 9th in the order
    const onto = batterRow("Pitcher"); // leadoff
    const dataTransfer = makeDataTransfer();
    fireEvent.dragStart(from, { dataTransfer });
    fireEvent.dragOver(onto, { dataTransfer });
    fireEvent.drop(onto, { dataTransfer });
    expect(uiValue.reorderBatter).toHaveBeenCalledWith(8, 0);
  });

  it("dims the dragged row and rings the slot it would land in", () => {
    renderGameEditor("USSSA");
    const from = batterRow("Right Field");
    const onto = batterRow("Pitcher");
    const dataTransfer = makeDataTransfer();
    fireEvent.dragStart(from, { dataTransfer });
    fireEvent.dragOver(onto, { dataTransfer });
    expect(batterRow("Right Field").className).toContain("opacity-40");
    expect(batterRow("Pitcher").className).toContain("ring-team-primary/40");
    // Dropping clears both.
    fireEvent.drop(onto, { dataTransfer });
    expect(batterRow("Right Field").className).not.toContain("opacity-40");
    expect(batterRow("Pitcher").className).not.toContain(
      "ring-team-primary/40",
    );
  });

  it("reads the dragged slot off the drag payload when the drop lands cold", () => {
    // A drop with no in-flight state (a drag that started elsewhere, or a
    // re-render mid-drag) still knows where the batter came from.
    const { uiValue } = renderGameEditor("USSSA");
    const dataTransfer = makeDataTransfer();
    dataTransfer.setData("text/plain", "3");
    fireEvent.drop(batterRow("Catcher"), { dataTransfer });
    expect(uiValue.reorderBatter).toHaveBeenCalledWith(3, 1);
  });

  it("gives up the drag when it ends outside the order", () => {
    renderGameEditor("USSSA");
    const from = batterRow("Right Field");
    const dataTransfer = makeDataTransfer();
    fireEvent.dragStart(from, { dataTransfer });
    expect(batterRow("Right Field").className).toContain("opacity-40");
    fireEvent.dragEnd(from);
    expect(batterRow("Right Field").className).not.toContain("opacity-40");
  });

  it("names the arrow buttons for screen readers and touch users", () => {
    renderGameEditor("USSSA");
    expect(
      screen.getByRole("button", { name: "Move Pitcher down in the order" }),
    ).toBeInTheDocument();
    // Leadoff can't move up, the last batter can't move down.
    expect(
      screen.getByRole("button", { name: "Move Pitcher up in the order" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", {
        name: "Move Right Field down in the order",
      }),
    ).toBeDisabled();
  });

  it("renders a departed batter (not on the roster) without stats or crash", () => {
    renderGameEditor("USSSA", {
      battingLineup: [...players, { id: "gone", name: "Left Team" }],
    });
    const row = batterRow("Left Team");
    expect(row).toBeInTheDocument();
    expect(within(row).queryByText(/AVG:/)).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Tournament subs on the attendance grid. A sub rides in team.players like
// everyone else, so the grid has to gate them by game: they are listed for the
// games of their own tournament and nowhere else.
// ---------------------------------------------------------------------------
const renderAttendanceGrid = (gameId: string, tournaments: any[]) =>
  renderWithProviders(
    <MemoryRouter>
      <ScheduleTab />
    </MemoryRouter>,
    {
      team: {
        team: {
          ...baseTeam,
          featureToggles: { tournaments: true },
          players: [
            ...players,
            {
              id: "sub1",
              name: "Guest Arm",
              number: "42",
              isSub: true,
              subTournamentIds: ["t1"],
            },
          ],
          tournaments,
          games: [
            {
              id: "g1",
              date: "2026-05-01",
              opponent: "Rays",
              status: "scheduled",
              leagueRuleSet: "USSSA",
              pitchingFormat: "Kid Pitch",
              defenseSize: 9,
              battingSize: 9,
              lineup,
              battingLineup: players,
            },
            {
              id: "g2",
              date: "2026-06-14",
              opponent: "Cubs",
              status: "scheduled",
              leagueRuleSet: "USSSA",
              pitchingFormat: "Kid Pitch",
              defenseSize: 9,
              battingSize: 9,
              lineup,
              battingLineup: players,
            },
          ],
        },
        record: { wins: 0, losses: 0, ties: 0 },
        currentRole: "head",
        updateGame: jest.fn(),
        saveCurrentGame: jest.fn(),
        saveAttendance: jest.fn(),
      },
      ui: {
        selectedGameId: gameId,
        currentGameAttendance: {},
        setCurrentGameAttendance: jest.fn(),
        firstInningLineup: {},
        setFirstInningLineup: jest.fn(),
        lineup,
        battingLineup: players,
        swapSelection: null,
        handleCellClick: jest.fn(),
        moveBatter: jest.fn(),
      },
    },
  );

const TOURNEYS = [
  { id: "t1", name: "Memorial Bash", gameIds: ["g1"] },
  { id: "t2", name: "Fall Brawl", gameIds: ["g2"] },
];

describe("ScheduleTab — tournament subs in Game Day Attendance", () => {
  it("lists the sub, badged, for their own tournament's game", () => {
    renderAttendanceGrid("g1", TOURNEYS);
    expect(screen.getAllByText(/Guest Arm/).length).toBeGreaterThan(0);
    // The "Sub" chip renders only on the attendance row, so it pins the
    // assertion to the grid rather than any other panel showing the name.
    expect(screen.getByText("Sub")).toBeInTheDocument();
  });

  it("leaves the sub off an unrelated game entirely", () => {
    renderAttendanceGrid("g2", TOURNEYS);
    expect(screen.queryByText(/Guest Arm/)).not.toBeInTheDocument();
    expect(screen.queryByText("Sub")).not.toBeInTheDocument();
    // The roster is unaffected.
    expect(screen.getAllByText(/Shortstop/).length).toBeGreaterThan(0);
  });

  it("leaves the sub off once their tournament stops claiming the game", () => {
    renderAttendanceGrid("g1", [
      { id: "t1", name: "Memorial Bash", gameIds: [] },
    ]);
    expect(screen.queryByText(/Guest Arm/)).not.toBeInTheDocument();
    expect(screen.queryByText("Sub")).not.toBeInTheDocument();
  });
});

// The on-open GameChanger sync. It covers BOTH halves of the feed, so a
// practice the coach deleted in GameChanger disappears without anyone
// re-running the manual import. The throttle is a module-level Map keyed by
// team id, so every case here uses its own activeTeamId.
describe("ScheduleTab GameChanger auto-sync", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    (globalThis as any).fetch = realFetch;
  });

  // All-day VEVENTs: a literal feed date, no timezone conversion in play.
  const icsFeed = (events: { uid: string; date: string; summary: string }[]) =>
    [
      "BEGIN:VCALENDAR",
      ...events.flatMap((e) => [
        "BEGIN:VEVENT",
        `UID:${e.uid}`,
        `DTSTART;VALUE=DATE:${e.date.replace(/-/g, "")}`,
        `SUMMARY:${e.summary}`,
        "END:VEVENT",
      ]),
      "END:VCALENDAR",
    ].join("\r\n");

  const stubFeed = (ics: string) => {
    (globalThis as any).fetch = jest
      .fn()
      .mockResolvedValue({ ok: true, text: async () => ics });
  };

  const renderSync = (teamId: string, over: any = {}, ctx: any = {}) => {
    const updateTeamArrays = jest.fn();
    const utils = renderWithProviders(
      <MemoryRouter>
        <ScheduleTab />
      </MemoryRouter>,
      {
        team: {
          team: {
            ...baseTeam,
            gcCalendarUrl: "webcal://gc.com/f.ics",
            ...over,
          },
          record: { wins: 0, losses: 0, ties: 0 },
          currentRole: "head",
          activeTeamId: teamId,
          gamesServerConfirmed: true,
          teamDocServerConfirmed: true,
          updateTeamArrays,
          ...ctx,
        },
      },
    );
    return { ...utils, updateTeamArrays };
  };

  // Already played, with attendance on it — the case the wall-clock fence used
  // to protect and the coach asked us to stop protecting.
  const droppedPractice = {
    id: "pr-gone",
    gcUid: "gone",
    date: "2026-05-09",
    source: "gamechanger",
    status: "scheduled",
    attendance: { p1: "absent" },
  };
  // Spans May 1 -> Jul 1, so the dropped practice sits inside the window the
  // feed demonstrably covers. Fixed dates: no fence reads the wall clock.
  const feedWithGames = () =>
    icsFeed([
      { uid: "g-early", date: "2026-05-01", summary: "Trash Pandas vs Rays" },
      { uid: "g-late", date: "2026-07-01", summary: "Trash Pandas vs Dobbers" },
    ]);

  it("deletes a played practice the feed no longer carries, and says so", async () => {
    stubFeed(feedWithGames());
    const { updateTeamArrays, toastValue } = renderSync("t-prune", {
      practices: [droppedPractice],
    });

    await waitFor(() => expect(updateTeamArrays).toHaveBeenCalled());
    const ops = updateTeamArrays.mock.calls[0][0];
    expect(ops.map((o: any) => o.key).sort()).toEqual(["games", "practices"]);
    expect(
      ops.find((o: any) => o.key === "practices").map([droppedPractice]),
    ).toEqual([]);
    expect(toastValue.push).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("Practices: 1 removed"),
      }),
    );
  });

  it("writes only the games op when no practice changed", async () => {
    stubFeed(feedWithGames());
    const { updateTeamArrays, toastValue } = renderSync("t-games-only", {
      practices: [],
    });

    await waitFor(() => expect(updateTeamArrays).toHaveBeenCalled());
    const ops = updateTeamArrays.mock.calls[0][0];
    expect(ops).toHaveLength(1);
    expect(ops[0].key).toBe("games");
    expect(toastValue.push).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.not.stringContaining("Practices:"),
      }),
    );
  });

  it("stays put until the team doc is server-confirmed", async () => {
    stubFeed(feedWithGames());
    const { updateTeamArrays } = renderSync(
      "t-unconfirmed",
      { practices: [droppedPractice] },
      { teamDocServerConfirmed: false },
    );

    // Nothing may be written off a cache-only view of the doc the practices
    // live on — and the throttle stamp must stay unspent for the real pass.
    await new Promise((r) => setTimeout(r, 20));
    expect(updateTeamArrays).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

// The automatic GameChanger sync that runs when the Schedule opens is what
// cleans up a coach's EXISTING event-as-game, so it's tested on its own path.
describe("ScheduleTab GameChanger auto-sync and events", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    (globalThis as any).fetch = realFetch;
  });

  it("takes an event an earlier sync made into a game off the schedule", async () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:ev1",
      "DTSTART;VALUE=DATE:20990620",
      "SUMMARY:Father's Day Classic Jun 19–Jun 20",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    (globalThis as any).fetch = jest
      .fn()
      .mockResolvedValue({ ok: true, text: async () => ics });
    const eventGame = {
      id: "g-ev",
      gcUid: "ev1",
      date: "2099-06-20",
      opponent: "Father's Day Classic Jun 19–Jun 20",
      isHome: null,
      lineup: null,
      battingLineup: null,
      attendance: {},
      status: "scheduled",
      teamScore: null,
      opponentScore: null,
    };
    const team = {
      ...baseTeam,
      gcCalendarUrl: "webcal://api.team-manager.gc.com/feed.ics",
      games: [eventGame],
      practices: [],
    };
    const updateTeamArrays = jest.fn();
    const { toastValue } = renderWithProviders(
      <MemoryRouter>
        <ScheduleTab />
      </MemoryRouter>,
      {
        team: {
          team,
          record: { wins: 0, losses: 0, ties: 0 },
          currentRole: "head",
          // A team id this suite hasn't synced yet (the sync is throttled per
          // team for 5 minutes).
          activeTeamId: "team-gc-events",
          gamesServerConfirmed: true,
          teamDocServerConfirmed: true,
          updateTeamArrays,
        },
      },
    );
    await waitFor(() => expect(updateTeamArrays).toHaveBeenCalled());
    const next = applyTeamOps(team, updateTeamArrays.mock.calls[0][0]);
    expect(next.games).toEqual([]);
    expect(toastValue.push).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("taken off the schedule"),
      }),
    );
  });
});

// A parent's "out 8–10 am, dentist" used to mark the kid out for the whole
// day, and the coach never saw the window or the reason.
describe("ScheduleTab — a timed absence only counts when it reaches game time", () => {
  const eveningGame = {
    // 5:00 pm local on the game's date.
    startUtc: new Date(2026, 4, 1, 17, 0).toISOString(),
  };
  const withBlock = (block: Record<string, string>) => [
    { ...players[0], availabilityBlocks: [{ date: "2026-05-01", ...block }] },
    ...players.slice(1),
  ];
  const pitcherRow = () =>
    screen
      .getAllByRole("button")
      .find(
        (b) =>
          /Pitcher/.test(b.textContent || "") && b.querySelector(".truncate"),
      )!;

  it("shows a morning block as clear of an evening game, with its window and reason", () => {
    renderGameEditor("USSSA", {
      game: eveningGame,
      players: withBlock({
        startTime: "08:00",
        endTime: "10:00",
        reason: "Dentist",
      }),
    });
    const row = pitcherRow();
    expect(row).not.toHaveTextContent(/Scheduled out/);
    expect(row).toHaveTextContent(
      "Away 8:00 AM–10:00 AM · Dentist — clear of game time",
    );
  });

  it("flags a block that overlaps first pitch, with its window and reason", () => {
    renderGameEditor("USSSA", {
      game: eveningGame,
      players: withBlock({
        startTime: "16:00",
        endTime: "18:00",
        reason: "Recital",
      }),
    });
    expect(pitcherRow()).toHaveTextContent(
      "Scheduled out this date — 4:00 PM–6:00 PM · Recital",
    );
  });

  it("treats a game with no start time as overlapping any block that day", () => {
    renderGameEditor("USSSA", {
      players: withBlock({ startTime: "08:00", endTime: "10:00" }),
    });
    expect(pitcherRow()).toHaveTextContent(/Scheduled out this date/);
  });
});

// Season stats are derived from the box scores of the games that count.
// Flipping a game to a scrimmage doesn't touch its lines, so the roster's
// totals have to move with it — in the same write.
describe("ScheduleTab — season stats follow a game in and out of the season", () => {
  const boxScore = { p1: { ab: 3, h: 2, hr: 1 } };
  const roster = [
    { ...players[0], stats: { ab: 3, h: 2, hr: 1, avg: 2 / 3, velo: 52 } },
    ...players.slice(1),
  ];
  const finalGame = {
    status: "final",
    teamScore: 5,
    opponentScore: 3,
    playerStats: boxScore,
  };

  it("turning Scrimmage on drops that game's lines from season totals (one write)", async () => {
    const { teamValue: team } = renderGameEditor("USSSA", {
      players: roster,
      game: finalGame,
    });
    await openGameDetails();
    await userEvent.click(
      screen.getByRole("button", { name: "Toggle scrimmage" }),
    );
    expect(team.updateGame).not.toHaveBeenCalled();
    const ops = (team.updateTeamArrays as jest.Mock).mock.calls[0][0];
    expect(ops.map((o: any) => o.key)).toEqual(["games", "players"]);
    const next = applyTeamOps(team.team, ops);
    expect(next.games[0].isScrimmage).toBe(true);
    // The line stays on the game…
    expect(next.games[0].playerStats).toEqual(boxScore);
    // …the derived totals go; what no game line produced (velo) stays.
    expect(next.players[0].stats.ab).toBeUndefined();
    expect(next.players[0].stats.hr).toBeUndefined();
    expect(next.players[0].stats.velo).toBe(52);
  });

  it("turning Scrimmage off brings them back", async () => {
    const { teamValue: team } = renderGameEditor("USSSA", {
      players: [{ ...players[0], stats: {} }, ...players.slice(1)],
      game: { ...finalGame, isScrimmage: true },
    });
    await openGameDetails();
    await userEvent.click(
      screen.getByRole("button", { name: "Toggle scrimmage" }),
    );
    const next = applyTeamOps(
      team.team,
      (team.updateTeamArrays as jest.Mock).mock.calls[0][0],
    );
    expect(next.games[0].isScrimmage).toBe(false);
    expect(next.players[0].stats).toMatchObject({ ab: 3, h: 2, hr: 1 });
  });

  it("a game with no box score is a plain game edit — the roster isn't written", async () => {
    const { teamValue: team } = renderGameEditor("USSSA", { players: roster });
    await openGameDetails();
    await userEvent.click(
      screen.getByRole("button", { name: "Toggle scrimmage" }),
    );
    expect(team.updateGame).toHaveBeenCalledWith("g1", { isScrimmage: true });
    expect(team.updateTeamArrays).not.toHaveBeenCalled();
  });
});

// Travel teams coach pool play and a bracket game differently, so a game can
// depart from the team's Tournament playing-time setting.
describe("ScheduleTab — per-game Playing time (Tournament games)", () => {
  it("defaults to the team's setting, named in the first option, and stores nothing", async () => {
    renderGameEditor("USSSA", { team: { tournamentPlayingTime: "min2" } });
    await openGameDetails();
    const select = screen.getByLabelText("Playing time") as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([
      "Team default (Bench plays 2+ innings)",
      "Balanced",
      "Bench plays 2+ innings",
      "Bench plays 1+ inning",
      "Starters play all game",
    ]);
    // The line under it describes what this game will actually use.
    expect(select).toHaveAccessibleDescription(
      /each bench player gets at least 2 innings in the field/,
    );
  });

  it("stores an override on the game", async () => {
    const { teamValue } = renderGameEditor("USSSA");
    await openGameDetails();
    await userEvent.selectOptions(
      screen.getByLabelText("Playing time"),
      "starters",
    );
    expect(teamValue.updateGame).toHaveBeenCalledWith("g1", {
      playingTime: "starters",
    });
  });

  it("shows a stored override and clears it back to the team default", async () => {
    const { teamValue } = renderGameEditor("USSSA", {
      game: { playingTime: "min1" },
    });
    await openGameDetails();
    const select = screen.getByLabelText("Playing time") as HTMLSelectElement;
    expect(select.value).toBe("min1");
    expect(select).toHaveAccessibleDescription(
      /each bench player gets at least 1 inning in the field/,
    );
    // The fold names it too: it changes who plays how much.
    expect(screen.getAllByText("Bench plays 1+ inning").length).toBeGreaterThan(
      1,
    );
    await userEvent.selectOptions(select, "");
    // undefined removes the field (the data layer turns a vanished key into a
    // delete), so the game follows Settings again.
    expect(teamValue.updateGame).toHaveBeenCalledWith("g1", {
      playingTime: undefined,
    });
  });

  it("is not offered on a Rec game, which always rotates fairly", async () => {
    renderGameEditor("NKB", { game: { playingTime: "starters" } });
    await openGameDetails();
    expect(screen.queryByLabelText("Playing time")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Starters play all game"),
    ).not.toBeInTheDocument();
  });
});

describe("ScheduleTab — game location saves once, not per keystroke", () => {
  it("writes on blur with the finished text", async () => {
    const { teamValue: team } = renderGameEditor("USSSA");
    await openGameDetails();
    const input = screen.getByPlaceholderText("Field / Location");
    await userEvent.type(input, "Miller Field");
    expect(team.updateGame).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(team.updateGame).toHaveBeenCalledTimes(1);
    expect(team.updateGame).toHaveBeenCalledWith("g1", {
      location: "Miller Field",
    });
  });
});

describe("ScheduleTab — per-game Import Stats", () => {
  const renderList = (game: Record<string, any>) =>
    renderWithProviders(
      <MemoryRouter>
        <ScheduleTab />
      </MemoryRouter>,
      {
        team: {
          team: {
            ...baseTeam,
            games: [
              {
                id: "g1",
                date: "2026-05-01",
                opponent: "Rays",
                status: "final",
                teamScore: 5,
                opponentScore: 3,
                ...game,
              },
            ],
          },
          record: { wins: 1, losses: 0, ties: 0 },
          currentRole: "head",
          uploadGameStatsCsv: jest.fn(),
        },
      },
    );

  // display:none took the input out of the tab order, so the import could
  // not be reached from the keyboard. Every other import uses sr-only.
  it("keeps the file input focusable (sr-only, not hidden) with a visible focus ring on its label", () => {
    renderList({});
    const label = screen.getByText("Import Stats").closest("label")!;
    const input = label.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).toHaveClass("sr-only");
    expect(input).not.toHaveClass("hidden");
    expect(label.className).toMatch(/focus-within:ring-2/);
    input.focus();
    expect(input).toHaveFocus();
  });

  it("tells a coach a scrimmage's stats stay on the game", () => {
    renderList({ isScrimmage: true });
    expect(screen.getByText("Import Stats").closest("label")).toHaveAttribute(
      "title",
      expect.stringMatching(/never count toward season totals/),
    );
  });
});
