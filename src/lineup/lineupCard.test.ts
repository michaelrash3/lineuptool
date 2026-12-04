import { describe, it, expect } from "vitest";
import {
  cardOpponentLine,
  cardShowsPitchingPlan,
  fitCanvasText,
} from "./lineupCard";

describe("lineup card — Pitching Plan footer", () => {
  it("follows the GAME's pitching format, not the team's", () => {
    // A Kid Pitch team playing a coach-pitch scrimmage: no plan to print.
    expect(
      cardShowsPitchingPlan(
        { pitchingFormat: "Coach Pitch" },
        { pitchingFormat: "Kid Pitch" },
      ),
    ).toBe(false);
    // A Machine Pitch team's kid-pitch tournament game: there is one.
    expect(
      cardShowsPitchingPlan(
        { pitchingFormat: "Kid Pitch" },
        { pitchingFormat: "Machine Pitch" },
      ),
    ).toBe(true);
  });

  it("falls back to the team's format when the game doesn't set one", () => {
    expect(cardShowsPitchingPlan({}, { pitchingFormat: "Kid Pitch" })).toBe(
      true,
    );
    expect(cardShowsPitchingPlan({}, { pitchingFormat: "Machine Pitch" })).toBe(
      false,
    );
    expect(cardShowsPitchingPlan(null, null)).toBe(false);
  });
});

describe("lineup card — opponent line", () => {
  it('says "@" for an away game and "VS" at home', () => {
    expect(cardOpponentLine({ opponent: "Hawks", isHome: false })).toBe(
      "@ HAWKS",
    );
    expect(cardOpponentLine({ opponent: "Hawks", isHome: true })).toBe(
      "VS HAWKS",
    );
  });

  it("reads a game saved without the flag as home", () => {
    expect(cardOpponentLine({ opponent: "Hawks" })).toBe("VS HAWKS");
    expect(cardOpponentLine({ opponent: "" })).toBe("VS OPPONENT");
  });
});

describe("fitCanvasText", () => {
  // 6px a character — enough to exercise the measuring loop without a canvas.
  const ctx = { measureText: (t: string) => ({ width: t.length * 6 }) } as any;

  it("leaves text that fits alone", () => {
    expect(fitCanvasText(ctx, "Ava Rivera", 160)).toBe("Ava Rivera");
  });

  it("cuts a long pitcher name to the column, with an ellipsis", () => {
    const out = fitCanvasText(
      ctx,
      "Bartholomew Montgomery-Fitzgerald III",
      160,
    );
    expect(out.endsWith("…")).toBe(true);
    expect(ctx.measureText(out).width).toBeLessThanOrEqual(160);
    expect(
      "Bartholomew Montgomery-Fitzgerald III".startsWith(out.slice(0, -1)),
    ).toBe(true);
  });
});
