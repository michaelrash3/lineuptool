import { test, expect, type Page } from "@playwright/test";
import { blockOutsideRequests } from "./support";

// A few journeys clicked through the real app — the things a per-screen
// render check can't see, because they only exist between two screens.
// Shares the harness and sample team with screens.e2e.ts.

test.beforeEach(async ({ page }) => {
  await blockOutsideRequests(page);
});

// Go somewhere the way an in-app link does — without reloading. The sample
// team lives in memory, so page.goto would bring back the team as it started
// and undo whatever the test just changed in Settings.
const routeTo = (page: Page, path: string) =>
  page.evaluate((to) => {
    window.history.pushState({}, "", to);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, path);

const switchFeatureOff = async (page: Page, label: string) => {
  await routeTo(page, "/settings/features");
  const box = page.getByRole("checkbox", { name: `${label} feature` });
  await expect(box).toBeChecked();
  await box.uncheck();
  await expect(box).not.toBeChecked();
};

test("a This Week game card opens that game", async ({ page }) => {
  await page.goto("/");
  const week = page.locator("div", {
    has: page.getByRole("heading", { name: "This Week" }),
  });
  // Not the first card: the first game of the week is also the "next game"
  // hero, so opening it would pass even if every card opened the same game.
  await week
    .getByRole("button", { name: /South County Sluggers/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/schedule\/game\/u2$/);
  await expect(
    page.getByRole("heading", { name: "Game Command Center" }),
  ).toBeVisible();
  await expect(page.locator("#main-content")).toContainText(
    /vs South County Sluggers/i,
  );
});

test("the week planner shows who is out instead of offering them as arms", async ({
  page,
}) => {
  // In the sample team Leo is out injured for nine days and Caleb is away
  // for the game two days out. Both are rested, so pitch counts alone would
  // list them as ready.
  await page.goto("/schedule/week");
  const main = page.locator("#main-content");
  await expect(
    main.getByText(/Leo Jankowski · injured, back /).first(),
  ).toBeVisible();
  await expect(main.getByText(/Caleb Garcia · away/)).toHaveCount(1);
  // Jack is only "limited" — still an arm, with the caution attached.
  await expect(main.getByText(/· limited/).first()).toBeVisible();
});

test("turning off Playing Time Tracking takes its tile and its page away", async ({
  page,
}) => {
  await page.goto("/");
  const main = page.locator("#main-content");
  const tile = main.getByRole("button", { name: /Playing time/i });
  await expect(tile).toBeVisible();

  await switchFeatureOff(page, "Playing Time Tracking");

  await routeTo(page, "/");
  await expect(main.getByRole("heading", { name: "This Week" })).toBeVisible();
  await expect(tile).toHaveCount(0);

  // A bookmark or typed URL bounces home, like any other feature-off page.
  await routeTo(page, "/playing-time");
  await expect(page).toHaveURL(/localhost:\d+\/$/);
  await expect(main.getByRole("heading", { name: "This Week" })).toBeVisible();

  // It is its own switch: the Stats pages are still there.
  await routeTo(page, "/season-report");
  await expect(page).toHaveURL(/\/season-report$/);
});

test("turning off Stats closes the pages built on it, not Playing Time", async ({
  page,
}) => {
  await page.goto("/");
  const main = page.locator("#main-content");
  await expect(
    main.getByRole("button", { name: /Season Report/i }),
  ).toBeVisible();

  await switchFeatureOff(page, "Stats");

  await routeTo(page, "/");
  await expect(main.getByRole("heading", { name: "This Week" })).toBeVisible();
  await expect(
    main.getByRole("button", { name: /Season Report/i }),
  ).toHaveCount(0);
  await expect(main.getByRole("button", { name: /Awards/i })).toHaveCount(0);

  for (const path of [
    "/season-report",
    "/awards",
    "/roster/mason-alvarez/trend/avg",
  ]) {
    await routeTo(page, path);
    await expect(page, `${path} should bounce home`).toHaveURL(
      /localhost:\d+\/$/,
    );
  }

  await routeTo(page, "/playing-time");
  await expect(page).toHaveURL(/\/playing-time$/);
  await expect(
    main.getByRole("heading", { name: "Playing Time" }),
  ).toBeVisible();
});

test("a sub sent in for the rest of the game stays in until the coach lets him out", async ({
  page,
}) => {
  await page.goto("/in-game/g1");
  const shortstop = page.getByRole("button", { name: /^SS / });
  const bench = page.getByRole("button", { name: /^BN / });
  await shortstop.click();
  const rest = page.getByRole("button", { name: "Rest of game" });
  await rest.click();
  await expect(rest).toHaveAttribute("aria-pressed", "true");
  const label = await bench.first().innerText();
  const sub = label.split("\n")[1].trim();
  await bench.first().click();
  await expect(shortstop).toContainText(sub);
  await expect(shortstop).toContainText("Stays in");

  // The next inning: still there, still tagged.
  await page.getByRole("button", { name: /next inning/i }).click();
  await expect(shortstop).toContainText(sub);
  await expect(shortstop).toContainText("Stays in");

  await shortstop.click();
  await page.getByRole("button", { name: `Stop keeping ${sub} in` }).click();
  await expect(shortstop).not.toContainText("Stays in");
});

test("the backup reminder waits until game day is over", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  const reminder = page.getByRole("region", { name: "Backup reminder" });
  await expect(page.getByRole("heading", { name: "This Week" })).toBeVisible();
  // The sample team plays today and has never been backed up.
  await expect(reminder).toHaveCount(0);

  // The app is left open and picked up again the next day, a day off.
  await page.clock.fastForward("24:00:00");
  await expect(reminder).toContainText("no backup of this team on record");
  await expect(
    reminder.getByRole("button", { name: "Download backup" }),
  ).toBeVisible();
  await reminder.getByRole("button", { name: "Not now" }).click();
  await expect(reminder).toHaveCount(0);

  await routeTo(page, "/settings/imports");
  await expect(page.getByText("Last backup: none on record")).toBeVisible();
});
