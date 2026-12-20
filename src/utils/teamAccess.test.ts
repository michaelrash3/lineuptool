import { describe, it, expect } from "vitest";
import { isCoachOf } from "./teamAccess";

describe("isCoachOf", () => {
  it("is true for the owner, whatever the member list says", () => {
    expect(isCoachOf({ ownerId: "u1", members: ["u1"] }, "u1")).toBe(true);
    expect(isCoachOf({ ownerId: "u1", members: ["u1", "u2"] }, "u1")).toBe(
      true,
    );
    expect(isCoachOf({ ownerId: "u1" }, "u1")).toBe(true);
    expect(isCoachOf({ ownerId: "u1", members: [] }, "u1")).toBe(true);
  });

  it("is true for a listed coach an older version recorded as a head", () => {
    expect(
      isCoachOf(
        { ownerId: "u1", members: ["u1", "u2"], coachRoles: { u2: "head" } },
        "u2",
      ),
    ).toBe(true);
    // The same on a team nobody owns yet.
    expect(
      isCoachOf({ members: ["u1", "u2"], coachRoles: { u2: "head" } }, "u2"),
    ).toBe(true);
  });

  it("a recorded head who is no longer listed is nobody", () => {
    expect(
      isCoachOf(
        { ownerId: "u1", members: ["u1"], coachRoles: { u2: "head" } },
        "u2",
      ),
    ).toBe(false);
    expect(isCoachOf({ coachRoles: { u2: "head" } }, "u2")).toBe(false);
  });

  it("is true for the only one listed on a team nobody owns yet", () => {
    expect(isCoachOf({ members: ["u1"] }, "u1")).toBe(true);
    expect(isCoachOf({ ownerId: "", members: ["u1"] }, "u1")).toBe(true);
    expect(isCoachOf({ ownerId: null, members: ["u1"] }, "u1")).toBe(true);
  });

  it("is false on an unowned team that lists anyone else too", () => {
    expect(isCoachOf({ members: ["u1", "u2"] }, "u1")).toBe(false);
    expect(
      isCoachOf(
        { members: ["u1", "u2"], coachRoles: { u1: "assistant" } },
        "u1",
      ),
    ).toBe(false);
  });

  it("is false for someone who is merely listed on an owned team", () => {
    expect(isCoachOf({ ownerId: "u1", members: ["u1", "u2"] }, "u2")).toBe(
      false,
    );
    expect(
      isCoachOf(
        {
          ownerId: "u1",
          members: ["u1", "u2"],
          coachRoles: { u2: "assistant" },
        },
        "u2",
      ),
    ).toBe(false);
    // Alone on the list, but the team has an owner and it is not them.
    expect(isCoachOf({ ownerId: "u1", members: ["u2"] }, "u2")).toBe(false);
  });

  it("is false for anyone not on the team at all", () => {
    expect(isCoachOf({ ownerId: "u1", members: ["u1"] }, "u3")).toBe(false);
    expect(isCoachOf({ members: [] }, "u3")).toBe(false);
    expect(isCoachOf({}, "u3")).toBe(false);
  });

  it("is false without a team or a signed-in user", () => {
    expect(isCoachOf(null, "u1")).toBe(false);
    expect(isCoachOf(undefined, "u1")).toBe(false);
    expect(isCoachOf({ ownerId: "u1", members: ["u1"] }, null)).toBe(false);
    expect(isCoachOf({ ownerId: "u1", members: ["u1"] }, "")).toBe(false);
    // An unowned team must not match an empty uid against an empty owner.
    expect(isCoachOf({ ownerId: "", members: [""] }, "")).toBe(false);
  });

  it("ignores malformed access fields instead of throwing", () => {
    expect(isCoachOf({ members: "u1" }, "u1")).toBe(false);
    expect(
      isCoachOf(
        { ownerId: "u1", members: ["u1", "u2"], coachRoles: "head" },
        "u2",
      ),
    ).toBe(false);
    expect(
      isCoachOf(
        { ownerId: "u1", members: ["u1", "u2"], coachRoles: ["head"] },
        "u2",
      ),
    ).toBe(false);
    // A role inherited from Object.prototype is not a recorded role.
    expect(
      isCoachOf(
        { ownerId: "u1", members: ["u1", "toString"], coachRoles: {} },
        "toString",
      ),
    ).toBe(false);
  });
});
