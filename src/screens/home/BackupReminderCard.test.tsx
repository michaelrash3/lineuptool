import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BackupReminderCard } from "./BackupReminderCard";
import { renderWithProviders } from "../../test-utils";

const TODAY = "2026-06-30";
const played = (date: string) => ({ id: date, date, status: "final" });
const renderCard = (
  { team = {}, ctx = {}, today = TODAY }: any = {},
  exportBackup = vi.fn(),
) => ({
  exportBackup,
  ...renderWithProviders(<BackupReminderCard todayStr={today} />, {
    team: {
      team: {
        players: [{ id: "p1", name: "Ada" }],
        games: [played("2026-06-20"), played("2026-06-27")],
        practices: [],
        evaluationEvents: [],
        ...team,
      },
      activeTeamId: "t1",
      gamesReady: true,
      playersReady: true,
      signupsReady: true,
      exportBackup,
      ...ctx,
    },
  }),
});
const card = () => screen.queryByRole("region", { name: "Backup reminder" });

describe("BackupReminderCard", () => {
  beforeEach(() => window.localStorage.clear());

  it("says there is no backup and downloads one", () => {
    const { exportBackup } = renderCard();
    expect(card()).toHaveTextContent("no backup of this team on record");
    fireEvent.click(screen.getByRole("button", { name: "Download backup" }));
    expect(exportBackup).toHaveBeenCalledTimes(1);
  });

  it("says how old the last one is and what it misses", () => {
    renderCard({
      team: { lastBackupAt: new Date("2026-06-10T09:00:00").getTime() },
    });
    expect(card()).toHaveTextContent(
      "Your last backup was 20 days ago, 2 games back.",
    );
  });

  it("is gone once a recent backup is on record", () => {
    renderCard({
      team: { lastBackupAt: new Date("2026-06-29T09:00:00").getTime() },
    });
    expect(card()).toBeNull();
  });

  it.each(["gamesReady", "playersReady", "signupsReady"])(
    "waits for the whole team to load (%s)",
    (flag) => {
      renderCard({ ctx: { [flag]: false } });
      expect(card()).toBeNull();
    },
  );

  it("Not now quiets it for a week, for this team only", () => {
    const first = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(card()).toBeNull();
    first.unmount();

    const again = (over: any) => {
      const r = renderCard(over);
      const shown = !!card();
      r.unmount();
      return shown;
    };
    expect(again({ today: "2026-07-06" })).toBe(false);
    expect(again({ today: "2026-07-07" })).toBe(true);
    expect(again({ ctx: { activeTeamId: "t2" } })).toBe(true);
  });
});
