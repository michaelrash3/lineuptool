import { describe, it, expect } from "vitest";
import {
  gameHasLoggedWork,
  gcGameIdForUid,
  gcEventGames,
  gcEventKind,
  gcPracticesVsFeed,
  mergeGcEventsIntoGames,
  mergeGcEventsIntoPractices,
  practiceHasLoggedWork,
} from "./gcSync";
import type { GcEvent } from "./icsParse";

const defaults = {
  leagueRuleSet: "NKB",
  pitchingFormat: "Machine Pitch",
  defenseSize: "10",
  battingSize: "roster",
  positionLock: "1",
};

const ev = (over: Partial<GcEvent> & { uid: string }): GcEvent => ({
  startUtc: "2026-06-06T14:00:00.000Z",
  endUtc: null,
  allDay: false,
  startDate: "2026-06-06",
  summary: "Trash Pandas 8u vs Dirt Dobbers",
  opponent: "Dirt Dobbers",
  isHome: true,
  location: null,
  ...over,
});

describe("mergeGcEventsIntoGames", () => {
  it("adds new games stamped with gcUid + defaults", () => {
    const { games, added, updated } = mergeGcEventsIntoGames(
      [],
      [ev({ uid: "a" })],
      defaults,
    );
    expect(added).toBe(1);
    expect(updated).toBe(0);
    expect(games).toHaveLength(1);
    expect(games[0].gcUid).toBe("a");
    expect(games[0].opponent).toBe("Dirt Dobbers");
    expect(games[0].status).toBe("scheduled");
    expect(games[0].defenseSize).toBe("10");
    expect(typeof games[0].id).toBe("string");
  });

  // Two devices are on the Schedule tab the morning a game appears in the feed.
  // Both auto-sync from a schedule that doesn't have it yet. A random id gave
  // each device its own doc — the same game twice. A derived id makes both
  // writes land on one doc.
  it("two devices syncing the same new event mint the SAME game id", () => {
    const uid = "5f1c2e9a-77aa-4b1e-9c55-0123456789ab@gc.com";
    const deviceA = mergeGcEventsIntoGames([], [ev({ uid })], defaults);
    const deviceB = mergeGcEventsIntoGames([], [ev({ uid })], defaults);
    expect(deviceA.games[0].id).toBe(deviceB.games[0].id);
    expect(deviceA.games[0].id).toBe(gcGameIdForUid(uid));
  });

  it("derives an id that is safe as a Firestore doc id, a URL segment and a field-path key", () => {
    for (const uid of [
      "5f1c2e9a-77aa-4b1e-9c55-0123456789ab@gc.com",
      "a/b/c",
      "..",
      "__name__",
      "evt.2026 06 06#1",
      "x".repeat(400),
      "\u00e9v\u00e9nement",
    ]) {
      const id = gcGameIdForUid(uid);
      expect(id).toMatch(/^g-gc-[A-Za-z0-9-]+$/);
      expect(id.length).toBeLessThanOrEqual(64);
    }
  });

  it("keeps two feed UIDs that reduce to the same letters on different ids", () => {
    // "a/b" and "a.b" both slug to "a-b"; sharing an id would make one feed
    // game overwrite the other.
    expect(gcGameIdForUid("a/b")).not.toBe(gcGameIdForUid("a.b"));
    const { games, added } = mergeGcEventsIntoGames(
      [],
      [ev({ uid: "a/b" }), ev({ uid: "a.b", startDate: "2026-06-13" })],
      defaults,
    );
    expect(added).toBe(2);
    expect(new Set(games.map((g) => g.id)).size).toBe(2);
  });

  it("never re-ids a game that is already on the schedule", () => {
    // Games imported before ids were derived carry a random id, and lineups,
    // tournaments and deep links point at it. Matching stays by gcUid.
    const existing = [{ id: "g_old_random", gcUid: "a", opponent: "Old" }];
    const { games, added, updated } = mergeGcEventsIntoGames(
      existing,
      [ev({ uid: "a", opponent: "New Opp" }), ev({ uid: "b" })],
      defaults,
    );
    expect(added).toBe(1);
    expect(updated).toBe(1);
    expect(games[0].id).toBe("g_old_random");
    expect(games[0].opponent).toBe("New Opp");
    expect(games[1].id).toBe(gcGameIdForUid("b"));
  });

  it("never hands a new game an id another game already holds", () => {
    // A new game is written as a whole doc, so landing on an id that belongs
    // to a different game would replace that game.
    const squatter = { id: gcGameIdForUid("a"), opponent: "Hand-made" };
    const { games, added } = mergeGcEventsIntoGames(
      [squatter],
      [ev({ uid: "a" })],
      defaults,
    );
    expect(added).toBe(1);
    expect(games).toHaveLength(2);
    expect(games[0]).toBe(squatter);
    expect(games[1].id).not.toBe(squatter.id);
    expect(games[1].gcUid).toBe("a");
  });

  it("stamps classification on new games: pool for USSSA teams, league otherwise", () => {
    const rec = mergeGcEventsIntoGames([], [ev({ uid: "a" })], defaults);
    expect(rec.games[0].gameType).toBe("league");
    const tourney = mergeGcEventsIntoGames([], [ev({ uid: "a" })], {
      ...defaults,
      leagueRuleSet: "USSSA",
    });
    expect(tourney.games[0].gameType).toBe("pool");
  });

  it("re-sync never overwrites a coach's classification on an existing game", () => {
    const first = mergeGcEventsIntoGames([], [ev({ uid: "a" })], defaults);
    const coached = [{ ...first.games[0], gameType: "bracket" }];
    const { games, updated } = mergeGcEventsIntoGames(
      coached,
      [ev({ uid: "a", opponent: "New Opp" })],
      defaults,
    );
    expect(updated).toBe(1);
    expect(games[0].gameType).toBe("bracket");
  });

  it("routes GameChanger practice titles with matchup words to practices, not games", () => {
    const practice = ev({
      uid: "practice-vs",
      summary:
        "TrashPandas Baseball Club 9U vs TrashPandas Baseball Club 9U Practice",
      opponent: "TrashPandas Baseball Club 9U Practice",
      isHome: true,
      startDate: "2026-07-17",
      startUtc: "2026-07-17T23:00:00.000Z",
      endUtc: "2026-07-18T00:30:00.000Z",
      location: "Rec Kid Pitch",
    });

    const gameResult = mergeGcEventsIntoGames([], [practice], defaults);
    expect(gameResult.added).toBe(0);
    expect(gameResult.games).toHaveLength(0);

    const practiceResult = mergeGcEventsIntoPractices([], [practice]);
    expect(practiceResult.added).toBe(1);
    expect(practiceResult.practices).toHaveLength(1);
    expect(practiceResult.practices[0]).toMatchObject({
      gcUid: "practice-vs",
      date: "2026-07-17",
      startUtc: "2026-07-17T23:00:00.000Z",
      endUtc: "2026-07-18T00:30:00.000Z",
      location: "Rec Kid Pitch",
      source: "gamechanger",
      status: "scheduled",
    });
  });

  it("de-dupes by gcUid — re-syncing the same feed adds nothing", () => {
    const first = mergeGcEventsIntoGames([], [ev({ uid: "a" })], defaults);
    const second = mergeGcEventsIntoGames(
      first.games,
      [ev({ uid: "a" })],
      defaults,
    );
    expect(second.added).toBe(0);
    expect(second.updated).toBe(0);
    expect(second.games).toHaveLength(1);
  });

  it("returns the SAME array reference when nothing changed (no needless write)", () => {
    const existing = [
      {
        id: "g1",
        gcUid: "a",
        date: "2026-06-06",
        startUtc: "2026-06-06T14:00:00.000Z",
        opponent: "Dirt Dobbers",
        isHome: true,
        location: "",
      },
    ];
    const res = mergeGcEventsIntoGames(existing, [ev({ uid: "a" })], defaults);
    expect(res.added).toBe(0);
    expect(res.updated).toBe(0);
    expect(res.games).toBe(existing); // reference-equal
  });

  it("updates a rescheduled game in place and preserves scores/lineup", () => {
    const existing = [
      {
        id: "g1",
        gcUid: "a",
        date: "2026-06-06",
        opponent: "Dirt Dobbers",
        isHome: true,
        location: "",
        teamScore: 7,
        opponentScore: 3,
        lineup: [{ inning: 1 }],
        status: "final",
      },
    ];
    const { games, added, updated } = mergeGcEventsIntoGames(
      existing,
      [
        // moved a day
        ev({
          uid: "a",
          startUtc: "2026-06-07T14:00:00.000Z",
          startDate: "2026-06-07",
        }),
      ],
      defaults,
    );
    expect(added).toBe(0);
    expect(updated).toBe(1);
    expect(games[0].date).toBe("2026-06-07");
    // Scores, lineup, status, and id untouched.
    expect(games[0].teamScore).toBe(7);
    expect(games[0].opponentScore).toBe(3);
    expect(games[0].lineup).toEqual([{ inning: 1 }]);
    expect(games[0].status).toBe("final");
    expect(games[0].id).toBe("g1");
  });

  it("leaves manually-added (non-gcUid) games alone", () => {
    const existing = [{ id: "m1", opponent: "Manual", date: "2026-05-01" }];
    const { games, added } = mergeGcEventsIntoGames(
      existing,
      [ev({ uid: "a" })],
      defaults,
    );
    expect(added).toBe(1);
    expect(games).toHaveLength(2);
    expect(games.find((g) => g.id === "m1")).toBeTruthy();
  });

  it("all-day events keep their literal feed date and carry no instant", () => {
    const { games } = mergeGcEventsIntoGames(
      [],
      [ev({ uid: "t", allDay: true, startUtc: null, startDate: "2026-06-20" })],
      defaults,
    );
    // No UTC-midnight shift: the game lands on June 20, not June 19 local.
    expect(games[0].date).toBe("2026-06-20");
    expect(games[0].startUtc).toBeNull();
  });

  it("self-heals a previously day-shifted all-day game on re-sync", () => {
    // Imported before the fix: midnight-UTC instant shifted to June 19.
    const existing = [
      {
        id: "g1",
        gcUid: "t",
        date: "2026-06-19",
        startUtc: "2026-06-20T00:00:00.000Z",
        opponent: "Dirt Dobbers",
        isHome: true,
        location: "",
      },
    ];
    const { games, updated } = mergeGcEventsIntoGames(
      existing,
      [ev({ uid: "t", allDay: true, startUtc: null, startDate: "2026-06-20" })],
      defaults,
    );
    expect(updated).toBe(1);
    expect(games[0].date).toBe("2026-06-20");
    expect(games[0].startUtc).toBeNull();
  });

  it("no-op sync stays writeless for an all-day game (null startUtc both sides)", () => {
    const existing = [
      {
        id: "g1",
        gcUid: "t",
        date: "2026-06-20",
        startUtc: null,
        opponent: "Dirt Dobbers",
        isHome: true,
        location: "",
      },
    ];
    const res = mergeGcEventsIntoGames(
      existing,
      [ev({ uid: "t", allDay: true, startUtc: null, startDate: "2026-06-20" })],
      defaults,
    );
    expect(res.updated).toBe(0);
    expect(res.games).toBe(existing); // reference-equal
  });
});

// A GameChanger EVENT: no matchup in the title (the parser leaves isHome
// null). Taken from the real feed sample in icsParse.test.ts.
const tourneyEvent = (over: Partial<GcEvent> = {}) =>
  ev({
    uid: "ev1",
    allDay: true,
    startUtc: null,
    startDate: "2026-06-20",
    summary: "Father's Day Classic Jun 19–Jun 20",
    opponent: "Father's Day Classic Jun 19–Jun 20",
    isHome: null,
    ...over,
  });

describe("gcEventKind", () => {
  it("a matchup is a game, home or away", () => {
    expect(gcEventKind(ev({ uid: "a" }))).toBe("game");
    expect(gcEventKind(ev({ uid: "a", isHome: false }))).toBe("game");
  });
  it("anything that says practice is a practice, matchup or not", () => {
    expect(
      gcEventKind(ev({ uid: "p", summary: "Team vs Opponent Practice" })),
    ).toBe("practice");
    expect(
      gcEventKind(ev({ uid: "p", summary: "Practice", isHome: null })),
    ).toBe("practice");
  });
  it("everything else is an event", () => {
    expect(gcEventKind(tourneyEvent())).toBe("event");
    expect(
      gcEventKind(ev({ uid: "x", summary: "Team Photos", isHome: null })),
    ).toBe("event");
  });
});

describe("GameChanger events are not games", () => {
  it("never imports an event as a game", () => {
    const res = mergeGcEventsIntoGames(
      [],
      [ev({ uid: "g" }), tourneyEvent()],
      defaults,
    );
    expect(res.added).toBe(1);
    expect(res.games.map((g) => g.gcUid)).toEqual(["g"]);
  });

  it("takes an event an earlier sync made into a game back off the schedule", () => {
    // What the old sync produced from the event: its title as the opponent.
    const wrongly = {
      id: "g-ev",
      gcUid: "ev1",
      date: "2026-06-20",
      startUtc: null,
      opponent: "Father's Day Classic Jun 19–Jun 20",
      isHome: null,
      location: "",
      lineup: null,
      battingLineup: null,
      attendance: {},
      status: "scheduled",
      teamScore: null,
      opponentScore: null,
    };
    const manual = { id: "m1", opponent: "Rivals", date: "2026-06-21" };
    const res = mergeGcEventsIntoGames(
      [wrongly, manual],
      [tourneyEvent()],
      defaults,
    );
    expect(res.removed).toBe(1);
    expect(res.games).toEqual([manual]);
  });

  it("keeps one a coach actually used, so nothing they entered is lost", () => {
    const used = {
      id: "g-ev",
      gcUid: "ev1",
      date: "2026-06-20",
      opponent: "Father's Day Classic Jun 19–Jun 20",
      isHome: null,
      attendance: { p1: true },
      status: "scheduled",
    };
    const res = mergeGcEventsIntoGames([used], [tourneyEvent()], defaults);
    expect(res.removed).toBe(0);
    expect(res.games).toEqual([used]);
    expect(gcEventGames([used], [tourneyEvent()])).toEqual({
      remove: [],
      keep: [used],
    });
  });

  it("an event-only feed against a clean schedule writes nothing", () => {
    const existing = [{ id: "m1", opponent: "Rivals" }];
    const res = mergeGcEventsIntoGames(existing, [tourneyEvent()], defaults);
    expect(res.games).toBe(existing);
    expect(res.added + res.updated + res.removed).toBe(0);
  });

  it("an event never becomes a practice either", () => {
    const res = mergeGcEventsIntoPractices([], [tourneyEvent()]);
    expect(res.added).toBe(0);
  });
});

describe("gameHasLoggedWork", () => {
  it("is false for an untouched feed game", () => {
    expect(
      gameHasLoggedWork({
        lineup: null,
        battingLineup: null,
        attendance: {},
        status: "scheduled",
        teamScore: null,
        opponentScore: null,
      }),
    ).toBe(false);
  });
  it("is true once there's a lineup, attendance, a score or play started", () => {
    expect(gameHasLoggedWork({ lineup: [{}] })).toBe(true);
    expect(gameHasLoggedWork({ battingLineup: [{ id: "a" }] })).toBe(true);
    expect(gameHasLoggedWork({ attendance: { p1: false } })).toBe(true);
    expect(gameHasLoggedWork({ teamScore: 0 })).toBe(true);
    expect(gameHasLoggedWork({ status: "final" })).toBe(true);
  });
});

describe("mergeGcEventsIntoPractices", () => {
  // A feed event that routes to the Practices tab, not the schedule.
  const practiceEv = (
    over: Partial<GcEvent> & { uid: string } = { uid: "p1" },
  ): GcEvent =>
    ev({
      summary: "Trash Pandas 8u Practice",
      opponent: "Trash Pandas 8u Practice",
      startDate: "2026-06-10",
      startUtc: "2026-06-10T23:00:00.000Z",
      ...over,
    });

  // A practice as the merge stores one. Every fence here is measured against
  // the FEED's own span, never the wall clock, so these dates are fixed.
  const stored = (over: Record<string, any> = {}) => ({
    id: "pr1",
    gcUid: "p1",
    date: "2026-06-10",
    startUtc: "2026-06-10T23:00:00.000Z",
    endUtc: null,
    location: "",
    source: "gamechanger",
    status: "scheduled",
    attendance: {},
    drills: [],
    planNotes: "",
    ...over,
  });

  // A feed that still publishes May 1 -> July 1 but no longer lists p1.
  const feedWithoutP1 = () => [
    ev({ uid: "g-early", startDate: "2026-05-01" }),
    ev({ uid: "g-late", startDate: "2026-07-01" }),
  ];

  it("removes a practice the feed no longer carries", () => {
    const { practices, removed, added, updated } = mergeGcEventsIntoPractices(
      [stored()],
      feedWithoutP1(),
    );
    expect(removed).toBe(1);
    expect(added).toBe(0);
    expect(updated).toBe(0);
    expect(practices).toHaveLength(0);
  });

  it("removes one already PLAYED, attendance and all", () => {
    // The fence is the feed's span, not today: a practice the feed covers and
    // no longer lists was deleted upstream, whether or not it has happened.
    const played = stored({
      id: "old",
      gcUid: "gone",
      date: "2026-05-04",
      attendance: { p1: "present", p2: "absent" },
      drills: [{ id: "d1", name: "Tee work" }],
    });
    const { practices, removed } = mergeGcEventsIntoPractices(
      [played],
      feedWithoutP1(),
    );
    expect(removed).toBe(1);
    expect(practices).toHaveLength(0);
  });

  it("removes a practice GameChanger retitled into a game", () => {
    // Same UID, summary no longer says practice: it belongs to the schedule
    // now, so it must not linger on the Practices tab as well.
    const { practices, removed } = mergeGcEventsIntoPractices(
      [stored()],
      [ev({ uid: "p1", startDate: "2026-06-10" }), ...feedWithoutP1()],
    );
    expect(removed).toBe(1);
    expect(practices).toHaveLength(0);
  });

  it("keeps a practice the feed still carries", () => {
    const res = mergeGcEventsIntoPractices([stored()], [practiceEv()]);
    expect(res.removed).toBe(0);
    expect(res.added).toBe(0);
    expect(res.updated).toBe(0);
    expect(res.practices).toHaveLength(1);
  });

  it("never removes a manually-added practice", () => {
    const manual = stored({ id: "m1", gcUid: undefined, source: "manual" });
    // A feed-created practice missing its source stamp is left alone too:
    // the prune wants both marks before it deletes anything.
    const unstamped = stored({ id: "u1", gcUid: "legacy", source: undefined });
    const { practices, removed } = mergeGcEventsIntoPractices(
      [manual, unstamped],
      feedWithoutP1(),
    );
    expect(removed).toBe(0);
    expect(practices).toHaveLength(2);
  });

  it("keeps a practice older than the feed reaches", () => {
    // This is what a feed that rolls old events off looks like. Its silence
    // about April is not evidence, so a season of attendance survives.
    const ancient = stored({ id: "old", gcUid: "gone", date: "2026-04-02" });
    const { practices, removed } = mergeGcEventsIntoPractices(
      [ancient],
      feedWithoutP1(),
    );
    expect(removed).toBe(0);
    expect(practices).toHaveLength(1);
  });

  it("keeps a practice dated past the feed's last event", () => {
    const far = stored({ id: "far", gcUid: "far-uid", date: "2026-08-30" });
    const { practices, removed } = mergeGcEventsIntoPractices(
      [far],
      feedWithoutP1(),
    );
    expect(removed).toBe(0);
    expect(practices).toHaveLength(1);
  });

  it("keeps a practice whose date is unusable", () => {
    const broken = stored({ id: "bad", gcUid: "bad-uid", date: "" });
    const res = mergeGcEventsIntoPractices([broken], feedWithoutP1());
    expect(res.removed).toBe(0);
  });

  it("an empty feed removes nothing", () => {
    // A feed that failed to publish must not read as "everything was cancelled".
    const existing = [stored()];
    const res = mergeGcEventsIntoPractices(existing, []);
    expect(res.removed).toBe(0);
    expect(res.practices).toBe(existing);
  });

  it("returns the SAME array reference when nothing changed", () => {
    const existing = [stored()];
    const res = mergeGcEventsIntoPractices(existing, [practiceEv()]);
    expect(res.practices).toBe(existing); // reference-equal: no write
  });

  it("adds, updates and removes in one pass", () => {
    const existing = [
      stored(), // still in the feed, but moved
      stored({ id: "pr2", gcUid: "p2", date: "2026-06-12" }), // dropped in GC
    ];
    const { practices, added, updated, removed } = mergeGcEventsIntoPractices(
      existing,
      [
        practiceEv({
          uid: "p1",
          startDate: "2026-06-11",
          startUtc: "2026-06-11T23:00:00.000Z",
        }),
        practiceEv({ uid: "p3", startDate: "2026-06-18" }),
      ],
    );
    expect({ added, updated, removed }).toEqual({
      added: 1,
      updated: 1,
      removed: 1,
    });
    expect(practices.map((p) => p.gcUid)).toEqual(["p1", "p3"]);
    expect(practices[0].date).toBe("2026-06-11");
    expect(practices[0].id).toBe("pr1"); // updated in place, not re-created
  });

  it("preserves logged work on a practice that only moved", () => {
    const worked = stored({
      attendance: { p1: "absent" },
      drills: [{ id: "d1", name: "Tee work" }],
      planNotes: "Infield focus",
    });
    const { practices, updated } = mergeGcEventsIntoPractices(
      [worked],
      [
        practiceEv({
          uid: "p1",
          startDate: "2026-06-11",
          startUtc: "2026-06-11T23:00:00.000Z",
        }),
      ],
    );
    expect(updated).toBe(1);
    expect(practices[0]).toMatchObject({
      date: "2026-06-11",
      attendance: { p1: "absent" },
      drills: [{ id: "d1", name: "Tee work" }],
      planNotes: "Infield focus",
    });
  });
});

describe("gcPracticesVsFeed", () => {
  const stored = (over: Record<string, any>) => ({
    source: "gamechanger",
    attendance: {},
    drills: [],
    planNotes: "",
    ...over,
  });
  const feed = [
    ev({ uid: "g-early", startDate: "2026-05-01" }),
    ev({ uid: "g-late", startDate: "2026-07-01" }),
  ];

  it("splits the missing practices by whether the feed covers their date", () => {
    const inside = stored({ id: "in", gcUid: "a", date: "2026-06-10" });
    const tooOld = stored({ id: "old", gcUid: "b", date: "2026-04-01" });
    const tooNew = stored({ id: "new", gcUid: "c", date: "2026-08-01" });
    const diff = gcPracticesVsFeed([inside, tooOld, tooNew], feed);
    expect(diff.prune).toEqual([inside]);
    expect(diff.outsideWindow).toEqual([tooOld, tooNew]);
  });

  it("reports the span so the preview can explain what it skipped", () => {
    const diff = gcPracticesVsFeed(
      [stored({ id: "old", gcUid: "b", date: "2026-04-01" })],
      feed,
    );
    expect(diff.firstFeedDate).toBe("2026-05-01");
    expect(diff.lastFeedDate).toBe("2026-07-01");
  });

  it("reports an empty span for an empty feed", () => {
    const diff = gcPracticesVsFeed(
      [stored({ id: "in", gcUid: "a", date: "2026-06-10" })],
      [],
    );
    expect(diff).toMatchObject({
      prune: [],
      outsideWindow: [],
      firstFeedDate: "",
      lastFeedDate: "",
    });
  });
});

describe("practiceHasLoggedWork", () => {
  it("is false for an untouched practice", () => {
    expect(
      practiceHasLoggedWork({ attendance: {}, drills: [], planNotes: "" }),
    ).toBe(false);
    expect(practiceHasLoggedWork({})).toBe(false);
  });

  it("is true once a coach has put anything into it", () => {
    expect(practiceHasLoggedWork({ attendance: { p1: "absent" } })).toBe(true);
    expect(practiceHasLoggedWork({ drills: [{ id: "d1", name: "Tee" }] })).toBe(
      true,
    );
    expect(practiceHasLoggedWork({ planNotes: "Infield" })).toBe(true);
  });
});

// GameChanger keeps a cancelled game or practice in the feed, marked
// STATUS:CANCELLED. The sync reads that mark instead of treating the entry as
// either "still on" or "gone".
describe("events cancelled in GameChanger", () => {
  const practice = (over: Partial<GcEvent> & { uid: string }): GcEvent =>
    ev({
      summary: "Trash Pandas 8u Practice",
      opponent: undefined,
      isHome: null,
      ...over,
    });

  it("never adds a cancelled game", () => {
    const res = mergeGcEventsIntoGames(
      [],
      [ev({ uid: "a", cancelled: true })],
      defaults,
    );
    expect(res.added).toBe(0);
    expect(res.games).toHaveLength(0);
  });

  it("marks a synced game postponed, and a second sync changes nothing", () => {
    const first = mergeGcEventsIntoGames([], [ev({ uid: "a" })], defaults);
    const off = mergeGcEventsIntoGames(
      first.games,
      [ev({ uid: "a", cancelled: true })],
      defaults,
    );
    expect(off.updated).toBe(1);
    expect(off.games[0].status).toBe("postponed");
    const again = mergeGcEventsIntoGames(
      off.games,
      [ev({ uid: "a", cancelled: true })],
      defaults,
    );
    expect(again.updated).toBe(0);
    expect(again.games).toBe(off.games);
  });

  it("leaves a game the coach has logged work on alone", () => {
    const first = mergeGcEventsIntoGames([], [ev({ uid: "a" })], defaults);
    const played = [{ ...first.games[0], status: "final", teamScore: 4 }];
    const res = mergeGcEventsIntoGames(
      played,
      [ev({ uid: "a", cancelled: true })],
      defaults,
    );
    expect(res.updated).toBe(0);
    expect(res.games).toBe(played);
  });

  it("puts a game back on when GameChanger does, but not one the coach postponed", () => {
    const first = mergeGcEventsIntoGames([], [ev({ uid: "a" })], defaults);
    const off = mergeGcEventsIntoGames(
      first.games,
      [ev({ uid: "a", cancelled: true })],
      defaults,
    );
    const backOn = mergeGcEventsIntoGames(
      off.games,
      [ev({ uid: "a" })],
      defaults,
    );
    expect(backOn.games[0].status).toBe("scheduled");
    expect(backOn.games[0].gcCancelled).toBeUndefined();

    const byHand = [{ ...first.games[0], status: "postponed" }];
    const res = mergeGcEventsIntoGames(byHand, [ev({ uid: "a" })], defaults);
    expect(res.games[0].status).toBe("postponed");
  });

  it("marks a cancelled practice cancelled instead of deleting it", () => {
    const first = mergeGcEventsIntoPractices([], [practice({ uid: "p" })]);
    const withWork = [{ ...first.practices[0], attendance: { k1: "present" } }];
    const feed = [
      practice({ uid: "p", cancelled: true }),
      ev({ uid: "g1", startDate: "2026-06-01" }),
      ev({ uid: "g2", startDate: "2026-06-30" }),
    ];
    expect(gcPracticesVsFeed(withWork, feed).prune).toHaveLength(0);
    const res = mergeGcEventsIntoPractices(withWork, feed);
    expect(res.removed).toBe(0);
    expect(res.practices[0].status).toBe("cancelled");
    expect(res.practices[0].attendance).toEqual({ k1: "present" });
    // …and a repeat sync is a no-op.
    expect(mergeGcEventsIntoPractices(res.practices, feed).practices).toBe(
      res.practices,
    );
  });

  it("never adds a cancelled practice", () => {
    const res = mergeGcEventsIntoPractices(
      [],
      [practice({ uid: "p", cancelled: true })],
    );
    expect(res.added).toBe(0);
  });
});
