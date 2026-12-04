import React from "react";
import { screen, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { SettingsTab } from "./SettingsTab";
import { renderWithProviders } from "../test-utils";

// Settings mounts behind the same routes App.tsx registers: /settings is the
// category index and /settings/:section is one open category. Tests render it
// this way so clicking a category actually navigates (and so a test can deep
// link straight into a panel, which is the point of the URLs).
const settingsRoutes = (
  <Routes>
    <Route path="/settings" element={<SettingsTab />} />
    <Route path="/settings/:section" element={<SettingsTab />} />
  </Routes>
);

const teamData = {
  leagueRuleSet: "USSSA",
  pitchingFormat: "Kid Pitch",
  teamAge: "10U",
  inningsCount: 6,
  positionLock: false,
  battingSize: 10,
  defenseSize: 9,
  catcherMaxInnings: 2,
  catcherConsecutive: false,
  primaryColor: "#1d4ed8",
  secondaryColor: "#0f172a",
  tertiaryColor: "#ffffff",
  logoUrl: "",
  coaches: [],
  players: [],
  currentSeason: "Spring 2026",
};

describe("SettingsTab", () => {
  it("renders the settings shell on the default Team section", () => {
    renderWithProviders(
      <MemoryRouter initialEntries={["/settings"]}>
        {settingsRoutes}
      </MemoryRouter>,
      {
        team: { team: teamData, currentRole: "head", realRole: "head" },
        ui: {
          isAddingCoach: false,
          setIsAddingCoach: jest.fn(),
          newCoachForm: {},
          setNewCoachForm: jest.fn(),
        },
      },
    );
    expect(screen.getByText("Settings")).toBeInTheDocument();
  });

  it("persists a league-rules change via updateTeam (interaction)", async () => {
    const { teamValue } = renderWithProviders(
      <MemoryRouter initialEntries={["/settings"]}>
        {settingsRoutes}
      </MemoryRouter>,
      {
        team: {
          team: teamData,
          currentRole: "head",
          realRole: "head",
          updateTeam: jest.fn(),
        },
        ui: {
          isAddingCoach: false,
          setIsAddingCoach: jest.fn(),
          newCoachForm: {},
          setNewCoachForm: jest.fn(),
        },
      },
    );
    const leagueSelect = screen
      .getAllByRole("combobox")
      .find((sel) => within(sel).queryByText("Tournament"));
    expect(leagueSelect).toBeTruthy();
    await userEvent.selectOptions(leagueSelect as HTMLSelectElement, "NKB");
    expect(teamValue.updateTeam).toHaveBeenCalledWith({ leagueRuleSet: "NKB" });
  });

  it("renames the team from Settings (commit on blur, blank snaps back)", async () => {
    const { teamValue } = renderWithProviders(
      <MemoryRouter initialEntries={["/settings"]}>
        {settingsRoutes}
      </MemoryRouter>,
      {
        team: {
          team: { ...teamData, name: "Hawks" },
          currentRole: "head",
          realRole: "head",
          updateTeam: jest.fn(),
        },
        ui: {
          isAddingCoach: false,
          setIsAddingCoach: jest.fn(),
          newCoachForm: {},
          setNewCoachForm: jest.fn(),
        },
      },
    );
    const input = screen.getByLabelText("Team name");
    expect(input).toHaveValue("Hawks");
    await userEvent.clear(input);
    await userEvent.type(input, "  River Hawks  ");
    fireEvent.blur(input);
    expect(teamValue.updateTeam).toHaveBeenCalledWith({ name: "River Hawks" });
    // Blanking the field must never erase the stored name.
    (teamValue.updateTeam as jest.Mock).mockClear();
    await userEvent.clear(input);
    fireEvent.blur(input);
    expect(teamValue.updateTeam).not.toHaveBeenCalled();
    expect(input).toHaveValue("Hawks");
  });

  it("no longer offers a Reminders section", () => {
    renderWithProviders(
      <MemoryRouter initialEntries={["/settings"]}>
        {settingsRoutes}
      </MemoryRouter>,
      {
        team: { team: teamData, currentRole: "head", realRole: "head" },
        ui: {
          isAddingCoach: false,
          setIsAddingCoach: jest.fn(),
          newCoachForm: {},
          setNewCoachForm: jest.fn(),
        },
      },
    );
    expect(
      screen.queryByRole("button", { name: /Reminders/ }),
    ).not.toBeInTheDocument();
  });

  it("Staff panel resolves member names, shows the owner, and toggles roles", async () => {
    const user = userEvent.setup();
    const setCoachRole = jest.fn();
    renderWithProviders(
      <MemoryRouter initialEntries={["/settings"]}>
        {settingsRoutes}
      </MemoryRouter>,
      {
        team: {
          team: {
            ...teamData,
            ownerId: "ownerUID",
            members: ["ownerUID", "asstUID"],
            coachRoles: { asstUID: "assistant" },
            coachContacts: [{ uid: "asstUID", name: "Coach Bob" }],
          },
          currentRole: "head",
          realRole: "head",
          user: { uid: "ownerUID" },
          setCoachRole,
        },
        ui: {
          isAddingCoach: false,
          setIsAddingCoach: jest.fn(),
          newCoachForm: {},
          setNewCoachForm: jest.fn(),
        },
      },
    );
    await user.click(screen.getByRole("link", { name: /^Staff$/ }));
    // Display-only names block is clearly relabeled.
    expect(screen.getByText("Lineup-Card Coaches")).toBeInTheDocument();
    // Real-access block resolves the member's name from coachContacts (not a
    // truncated UID) and surfaces the owner row.
    expect(screen.getByText("Coach Bob")).toBeInTheDocument();
    expect(screen.getByText("Head Coach · Owner")).toBeInTheDocument();
    // Role toggle drives the real setCoachRole mutation.
    await user.click(screen.getByRole("button", { name: "Make Head" }));
    expect(setCoachRole).toHaveBeenCalledWith("asstUID", "head");
  });

  it("turns a feature off and back on from the Features section", async () => {
    const { teamValue } = renderWithProviders(
      <MemoryRouter initialEntries={["/settings"]}>
        {settingsRoutes}
      </MemoryRouter>,
      {
        team: {
          team: { ...teamData, disabledFeatures: ["tryouts"] },
          currentRole: "head",
          realRole: "head",
          updateTeam: jest.fn(),
        },
        ui: {
          isAddingCoach: false,
          setIsAddingCoach: jest.fn(),
          newCoachForm: {},
          setNewCoachForm: jest.fn(),
        },
      },
    );
    await userEvent.click(screen.getByRole("link", { name: /Features/ }));
    // Finances is on → unchecking it disables it ALONGSIDE the stored tryouts.
    const finances = screen.getByRole("checkbox", {
      name: "Finances feature",
    });
    expect(finances).toBeChecked();
    await userEvent.click(finances);
    expect(teamValue.updateTeam).toHaveBeenCalledWith({
      disabledFeatures: ["tryouts", "finances"],
    });
    // Tryouts is stored as off → its switch reads unchecked, and re-checking
    // it re-enables (leaving nothing disabled from THIS fixture's list).
    const tryouts = screen.getByRole("checkbox", { name: "Tryouts feature" });
    expect(tryouts).not.toBeChecked();
    await userEvent.click(tryouts);
    expect(teamValue.updateTeam).toHaveBeenCalledWith({
      disabledFeatures: [],
    });
  });
});

describe("SettingsTab — category URLs", () => {
  const renderAt = (path: string) =>
    renderWithProviders(
      <MemoryRouter initialEntries={[path]}>{settingsRoutes}</MemoryRouter>,
      {
        team: {
          team: {
            ...teamData,
            ownerId: "ownerUID",
            members: ["ownerUID"],
          },
          currentRole: "head",
          realRole: "head",
          user: { uid: "ownerUID" },
        },
        ui: {
          isAddingCoach: false,
          setIsAddingCoach: jest.fn(),
          newCoachForm: {},
          setNewCoachForm: jest.fn(),
        },
      },
    );

  // The category used to live in useState, so /settings was the only address
  // the whole screen had — nothing could link to a panel, a reload dropped
  // you back on Team, and on a phone "back" was an in-page button rather than
  // the browser's.
  it("opens the category named by the URL on a cold load", () => {
    renderAt("/settings/staff");
    expect(screen.getByText("Lineup-Card Coaches")).toBeInTheDocument();
  });

  it("opens a different category from its own URL", () => {
    renderAt("/settings/features");
    // A toggle label only the Features panel renders.
    expect(screen.getByText("Tournament Ops")).toBeInTheDocument();
  });

  it("defaults to Team when no category segment is present", () => {
    renderAt("/settings");
    expect(screen.getByText("Game Default Configuration")).toBeInTheDocument();
  });

  it("links every category to its own address", () => {
    renderAt("/settings");
    expect(screen.getByRole("link", { name: /^Staff$/ })).toHaveAttribute(
      "href",
      "/settings/staff",
    );
    expect(screen.getByRole("link", { name: /^Advanced$/ })).toHaveAttribute(
      "href",
      "/settings/advanced",
    );
  });

  it("falls back to the index for an unknown category segment", () => {
    renderAt("/settings/not-a-real-section");
    // Bounced to /settings, which renders the Team panel — never a titleless
    // empty panel.
    expect(screen.getByText("Game Default Configuration")).toBeInTheDocument();
  });
});

describe("SettingsTab — 9U+ pitching format is fixed to Kid Pitch", () => {
  const renderSettings = (over: Record<string, unknown> = {}) =>
    renderWithProviders(
      <MemoryRouter initialEntries={["/settings"]}>
        {settingsRoutes}
      </MemoryRouter>,
      {
        team: {
          team: { ...teamData, ...over },
          currentRole: "head",
          realRole: "head",
          updateTeam: jest.fn(),
        },
        ui: {
          isAddingCoach: false,
          setIsAddingCoach: jest.fn(),
          newCoachForm: {},
          setNewCoachForm: jest.fn(),
        },
      },
    );

  it("shows a read-only Kid Pitch pill at 10U — no Machine/Coach anywhere", () => {
    renderSettings();
    expect(screen.getByText("Kid Pitch")).toBeInTheDocument();
    expect(screen.queryByText("Machine Pitch")).not.toBeInTheDocument();
    expect(screen.queryByText("Coach Pitch")).not.toBeInTheDocument();
  });

  it("keeps the Kid/Coach dropdown for an 8U USSSA team", () => {
    renderSettings({ teamAge: "8U" });
    expect(
      screen.getByRole("option", { name: "Coach Pitch" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "Machine Pitch" }),
    ).not.toBeInTheDocument();
  });
});

// ---- Eval categories panel (docs/EVALUATIONS-AUDIT.md §4) -------------------
// The head-coach editor for the team's own category list. The semantics it
// enforces (ids never change, hiding is forward-only, a category with history
// can't be deleted) are proven in src/utils/evalCategories*.test.ts; these
// pin the WIRING — that each control writes the right patch through updateTeam.
describe("SettingsTab — eval categories", () => {
  const renderPanel = async (over: Record<string, unknown> = {}) => {
    const rendered = renderWithProviders(
      <MemoryRouter initialEntries={["/settings"]}>
        {settingsRoutes}
      </MemoryRouter>,
      {
        team: {
          team: { ...teamData, ...over },
          currentRole: "head",
          realRole: "head",
          updateTeam: jest.fn(),
        },
        ui: {
          isAddingCoach: false,
          setIsAddingCoach: jest.fn(),
          newCoachForm: {},
          setNewCoachForm: jest.fn(),
        },
      },
    );
    await userEvent.click(screen.getByRole("link", { name: /Evaluations/ }));
    return rendered;
  };

  it("lists the stock hand-graded categories for an unconfigured team", async () => {
    await renderPanel();
    expect(screen.getByText("Eval Categories")).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "Approach category name" }),
    ).toHaveValue("Approach");
    // Data-driven tangibles are never hand-graded, so they're not listed.
    expect(
      screen.queryByRole("textbox", { name: "Arm Strength category name" }),
    ).not.toBeInTheDocument();
  });

  it("adds a category, writing both config fields", async () => {
    const { teamValue } = await renderPanel();
    await userEvent.type(
      screen.getByRole("textbox", { name: "New category name" }),
      "Bunting",
    );
    await userEvent.click(screen.getByRole("button", { name: /^Add$/ }));
    expect(teamValue.updateTeam).toHaveBeenCalledWith({
      evalCategoryOverrides: {},
      evalCustomCategories: [
        { id: "custom_bunting", label: "Bunting", group: "Intangibles" },
      ],
    });
  });

  it("renames a category as a display override, never touching its id", async () => {
    const { teamValue } = await renderPanel();
    const field = screen.getByRole("textbox", {
      name: "Coachability category name",
    });
    await userEvent.clear(field);
    await userEvent.type(field, "Buy-In");
    fireEvent.blur(field);
    expect(teamValue.updateTeam).toHaveBeenCalledWith({
      evalCategoryOverrides: { coachability: { label: "Buy-In" } },
      evalCustomCategories: [],
    });
  });

  it("hides a category", async () => {
    const { teamValue } = await renderPanel();
    await userEvent.click(
      screen.getByRole("button", { name: "Hide Coachability" }),
    );
    expect(teamValue.updateTeam).toHaveBeenCalledWith({
      evalCategoryOverrides: { coachability: { hidden: true } },
      evalCustomCategories: [],
    });
  });

  it("keeps a hidden category listed so the hide is reversible", async () => {
    const { teamValue } = await renderPanel({
      evalCategoryOverrides: { coachability: { hidden: true } },
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Show Coachability" }),
    );
    expect(teamValue.updateTeam).toHaveBeenCalledWith({
      evalCategoryOverrides: {},
      evalCustomCategories: [],
    });
  });

  const CUSTOM = [{ id: "custom_bunting", label: "Bunting", group: "Hitting" }];

  it("deletes an added category that no round has graded", async () => {
    const { teamValue } = await renderPanel({ evalCustomCategories: CUSTOM });
    // Built-ins are never deletable.
    expect(
      screen.queryByRole("button", { name: "Delete Approach" }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Delete Bunting" }),
    );
    expect(teamValue.updateTeam).toHaveBeenCalledWith({
      evalCategoryOverrides: {},
      evalCustomCategories: [],
    });
  });

  it("refuses to delete a category with graded history — Hide is the exit", async () => {
    await renderPanel({
      evalCustomCategories: CUSTOM,
      evaluationEvents: [
        {
          id: "r1",
          date: "2026-03-01",
          coachRole: "Head",
          evaluatorId: "u1",
          grades: { p1: { custom_bunting: 4 } },
        },
      ],
    });
    expect(
      screen.queryByRole("button", { name: "Delete Bunting" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Hide Bunting" }),
    ).toBeInTheDocument();
  });

  it("offers the kid-pitch starter set as an opt-in preset", async () => {
    const { teamValue } = await renderPanel();
    await userEvent.click(
      screen.getByRole("button", { name: /kid-pitch starter set/ }),
    );
    expect(teamValue.updateTeam).toHaveBeenCalledWith({
      evalCategoryOverrides: {},
      evalCustomCategories: [
        expect.objectContaining({ label: "Mechanics", group: "Pitching" }),
        expect.objectContaining({
          label: "Fields the Position",
          group: "Pitching",
        }),
      ],
    });
  });

  it("hides the kid-pitch preset on a team that doesn't play kid pitch", async () => {
    await renderPanel({ pitchingFormat: "Coach Pitch", teamAge: "8U" });
    expect(
      screen.queryByRole("button", { name: /kid-pitch starter set/ }),
    ).not.toBeInTheDocument();
  });

  it("lets the owner remove a coach, and changes the team code with it", async () => {
    const removeMember = jest.fn(() => true);
    const regenerateJoinCode = jest.fn();
    const confirmSpy = jest.spyOn(window, "confirm").mockReturnValue(true);
    renderWithProviders(
      <MemoryRouter initialEntries={["/settings/staff"]}>
        {settingsRoutes}
      </MemoryRouter>,
      {
        team: {
          team: {
            ...teamData,
            ownerId: "owner",
            members: ["owner", "asst-1"],
            coachRoles: { "asst-1": "assistant" },
            coachContacts: [{ uid: "asst-1", name: "Pat Lee" }],
          },
          user: { uid: "owner" },
          currentRole: "head",
          realRole: "head",
          removeMember,
          regenerateJoinCode,
        },
        ui: {
          isAddingCoach: false,
          setIsAddingCoach: jest.fn(),
          newCoachForm: {},
          setNewCoachForm: jest.fn(),
        },
      },
    );
    await userEvent.click(
      screen.getByRole("button", { name: /remove pat lee from the team/i }),
    );
    expect(removeMember).toHaveBeenCalledWith("asst-1");
    expect(regenerateJoinCode).toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it("shows no Remove button to a coach who isn't the owner", () => {
    renderWithProviders(
      <MemoryRouter initialEntries={["/settings/staff"]}>
        {settingsRoutes}
      </MemoryRouter>,
      {
        team: {
          team: {
            ...teamData,
            ownerId: "owner",
            members: ["owner", "asst-1", "cohead"],
            coachRoles: { "asst-1": "assistant", cohead: "head" },
          },
          user: { uid: "cohead" },
          currentRole: "head",
          realRole: "head",
        },
        ui: {
          isAddingCoach: false,
          setIsAddingCoach: jest.fn(),
          newCoachForm: {},
          setNewCoachForm: jest.fn(),
        },
      },
    );
    expect(screen.queryByRole("button", { name: /from the team/i })).toBeNull();
  });
});

describe("SettingsTab — fields that save when you're done, not per keystroke", () => {
  const mount = (teamOver: Record<string, unknown> = {}, path = "/settings") =>
    renderWithProviders(
      <MemoryRouter initialEntries={[path]}>{settingsRoutes}</MemoryRouter>,
      {
        team: {
          team: { ...teamData, ...teamOver },
          currentRole: "head",
          realRole: "head",
          updateTeam: jest.fn(),
        },
        ui: {
          isAddingCoach: false,
          setIsAddingCoach: jest.fn(),
          newCoachForm: {},
          setNewCoachForm: jest.fn(),
        },
      },
    );

  it("saves Current Season once, on blur, trimmed", async () => {
    const { teamValue } = mount();
    const input = screen.getByLabelText("Current Season");
    await userEvent.clear(input);
    await userEvent.type(input, "Fall 2026 ");
    expect(teamValue.updateTeam).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(teamValue.updateTeam).toHaveBeenCalledTimes(1);
    expect(teamValue.updateTeam).toHaveBeenCalledWith({
      currentSeason: "Fall 2026",
    });
    expect(input).toHaveValue("Fall 2026");
  });

  it("warns when the season label can't be read, and not when it can", () => {
    const { unmount } = mount({ currentSeason: "Travel Ball" });
    expect(screen.getByRole("status")).toHaveTextContent(
      /term and a year, like .Spring 2026./,
    );
    expect(screen.getByLabelText("Current Season")).toHaveAccessibleDescription(
      /Player ages and Advance Season/,
    );
    unmount();
    mount({ currentSeason: "Spring '26" });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("does not write while a color is being dragged — only when the pick is committed", () => {
    const { teamValue } = mount();
    const swatch = screen.getByLabelText("Primary color picker");
    // What a drag through the native picker produces: an `input` per move.
    for (const v of ["#111111", "#222222", "#333333", "#444444"]) {
      fireEvent.input(swatch, { target: { value: v } });
    }
    expect(teamValue.updateTeam).not.toHaveBeenCalled();
    // The hex field follows the drag, so the coach sees the value move.
    expect(screen.getByLabelText("Primary color hex code")).toHaveValue(
      "#444444",
    );
    // Picker closed: the DOM `change` event.
    fireEvent.change(swatch, { target: { value: "#555555" } });
    expect(teamValue.updateTeam).toHaveBeenCalledTimes(1);
    expect(teamValue.updateTeam).toHaveBeenCalledWith({
      primaryColor: "#555555",
    });
    // The blur that follows doesn't save it a second time.
    fireEvent.blur(swatch);
    expect(teamValue.updateTeam).toHaveBeenCalledTimes(1);
  });

  it("saves the home location on blur and flags one it can't place", async () => {
    const { teamValue, unmount } = mount();
    const input = screen.getByLabelText("Home location");
    await userEvent.type(input, " Florence, KY ");
    expect(teamValue.updateTeam).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(teamValue.updateTeam).toHaveBeenCalledWith({
      homeLocation: "Florence, KY",
    });
    expect(input).toHaveAccessibleDescription(/game-day forecast uses it/);
    unmount();
    mount({ homeLocation: "the big field" });
    expect(screen.getByLabelText("Home location")).toHaveAccessibleDescription(
      /town and state, like .Florence, KY., or a 5-digit ZIP/,
    );
  });

  it("saves the head coach's phone and public name on blur", async () => {
    const { teamValue } = mount({}, "/settings/tryouts");
    const phone = screen.getByLabelText(/head coach phone/i);
    await userEvent.type(phone, "5551234567");
    const name = screen.getByLabelText(/coach name \(public\)/i);
    await userEvent.type(name, "Coach Smith");
    // Moving from phone to name blurred phone: one write, not ten.
    expect(teamValue.updateTeam).toHaveBeenCalledTimes(1);
    expect(teamValue.updateTeam).toHaveBeenCalledWith({
      headCoachPhone: "5551234567",
    });
    fireEvent.blur(name);
    expect(teamValue.updateTeam).toHaveBeenCalledTimes(2);
    expect(teamValue.updateTeam).toHaveBeenLastCalledWith({
      headCoachName: "Coach Smith",
    });
  });
});

// A travel team that plays its best nine picks how much the bench fields in
// Tournament-style games; the default is the engine's long-standing rotation.
describe("SettingsTab — Tournament playing time", () => {
  const mount = (teamOver: Record<string, unknown> = {}, path = "/settings") =>
    renderWithProviders(
      <MemoryRouter initialEntries={[path]}>{settingsRoutes}</MemoryRouter>,
      {
        team: {
          team: { ...teamData, ...teamOver },
          currentRole: "head",
          realRole: "head",
          updateTeam: jest.fn(),
        },
        ui: {
          isAddingCoach: false,
          setIsAddingCoach: jest.fn(),
          newCoachForm: {},
          setNewCoachForm: jest.fn(),
        },
      },
    );

  it("defaults to Balanced, with all four choices and what the current one means", () => {
    mount();
    const select = screen.getByLabelText("Tournament playing time");
    expect(select).toHaveValue("balanced");
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([
      "Balanced",
      "Bench plays 2+ innings",
      "Bench plays 1+ inning",
      "Starters play all game",
    ]);
    expect(select).toHaveAccessibleDescription(
      /Nobody sits more than a third of the game\. Applies to Tournament games only — Rec games always rotate fairly/,
    );
  });

  it("saves the choice through updateTeam", async () => {
    const { teamValue } = mount();
    await userEvent.selectOptions(
      screen.getByLabelText("Tournament playing time"),
      "starters",
    );
    expect(teamValue.updateTeam).toHaveBeenCalledWith({
      tournamentPlayingTime: "starters",
    });
  });

  it("shows the stored choice and its one-line description", () => {
    mount({ tournamentPlayingTime: "min1" });
    const select = screen.getByLabelText("Tournament playing time");
    expect(select).toHaveValue("min1");
    expect(select).toHaveAccessibleDescription(
      /Starters stay in; each bench player gets at least 1 inning in the field/,
    );
  });

  it("reads a value it doesn't recognise as Balanced", () => {
    mount({ tournamentPlayingTime: "bogus" });
    expect(screen.getByLabelText("Tournament playing time")).toHaveValue(
      "balanced",
    );
  });

  it("offers the Playing Time Tracking switch and stores it as a disabled feature", async () => {
    const { teamValue } = mount({}, "/settings/features");
    const toggle = screen.getByRole("checkbox", {
      name: "Playing Time Tracking feature",
    });
    expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    expect(teamValue.updateTeam).toHaveBeenCalledWith({
      disabledFeatures: ["playingTime"],
    });
  });
});

describe("SettingsTab — Advanced: leaving and deleting the team", () => {
  // The owner is the coach whose uid is on team.ownerId. Anyone else who can
  // open Settings (a co-head) can only leave; a team with no recorded owner
  // is treated as "not mine", the way the delete command treats it.
  const mount = (ownerId: string | undefined, uid = "u1") =>
    renderWithProviders(
      <MemoryRouter initialEntries={["/settings/advanced"]}>
        {settingsRoutes}
      </MemoryRouter>,
      {
        team: {
          team: { ...teamData, ...(ownerId ? { ownerId } : {}) },
          teams: [{ id: "t1" }, { id: "t2" }],
          activeTeamId: "t1",
          user: { uid },
          currentRole: "head",
          realRole: "head",
          leaveTeamCmd: jest.fn(),
          deleteTeamCmd: jest.fn(),
        } as any,
      },
    );

  it("gives the owner Delete Team and no Leave Team", () => {
    const { teamValue } = mount("u1");
    expect(screen.queryByRole("button", { name: "Leave Team" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Delete Team" }));
    expect(teamValue.deleteTeamCmd).toHaveBeenCalledTimes(1);
  });

  it("gives a co-head Leave Team and no Delete Team", () => {
    const { teamValue } = mount("someone-else");
    expect(screen.queryByRole("button", { name: "Delete Team" })).toBeNull();
    expect(
      screen.getByText("Only the coach who created this team can delete it."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Leave Team" }));
    expect(teamValue.leaveTeamCmd).toHaveBeenCalledTimes(1);
  });

  it("does not offer Delete on a team with no recorded owner", () => {
    mount(undefined);
    expect(screen.queryByRole("button", { name: "Delete Team" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Leave Team" }),
    ).toBeInTheDocument();
  });
});
