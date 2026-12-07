// Single source of truth for the in-app Help Center: category taxonomy,
// topic articles, search ranking, and role/feature visibility. Pure data +
// pure functions — no React. The HelpCenter overlay renders from this, and
// content.test.ts enforces the
// referential integrity rules (related ids resolve, CTA tabs are real,
// head-only/feature gates match their CTA targets).

import { fuzzyScore } from "../utils/fuzzy";
import { featureEnabled, TeamFeatureId } from "../constants/features";
import { PLAYING_TIME_MODES } from "../constants/ui";

export type HelpCategoryId =
  | "getting-started"
  | "roster"
  | "schedule-games"
  | "lineups"
  | "in-game"
  | "evaluations"
  | "tryouts-recruiting"
  | "stats-analytics"
  | "practices"
  | "finances"
  | "parent-portals"
  | "settings-team"
  | "shortcuts"
  | "glossary";

export interface HelpCategory {
  id: HelpCategoryId;
  label: string;
  blurb: string;
  // Key into the Icons record (src/icons.tsx).
  icon: string;
}

export interface HelpSection {
  heading?: string;
  body: string;
  list?: string[];
}

export interface HelpCta {
  label: string;
  // Must be a key of TAB_TO_PATH (useMainShellRouting).
  tab: string;
  uiAction?: "addPlayer" | "addGame";
}

export interface HelpTopic {
  id: string;
  category: HelpCategoryId;
  title: string;
  summary: string;
  // Search synonyms not worth spelling out in the visible copy.
  keywords: string;
  sections: HelpSection[];
  related?: string[];
  cta?: HelpCta;
  // Hidden from assistant coaches (required when cta targets a head-only tab).
  headOnly?: boolean;
  // Hidden when the team has this feature toggled off in Settings.
  featureId?: TeamFeatureId;
}

// Display order: getting-started first, glossary last.
export const HELP_CATEGORIES: HelpCategory[] = [
  {
    id: "getting-started",
    label: "Getting Started",
    blurb: "What the app does and how to get a team up and running.",
    icon: "HomePlate",
  },
  {
    id: "roster",
    label: "Roster",
    blurb: "Players, positions, imports, and availability.",
    icon: "Users",
  },
  {
    id: "schedule-games",
    label: "Schedule & Games",
    blurb: "Games, game types, scores, and postponements.",
    icon: "Calendar",
  },
  {
    id: "lineups",
    label: "Lineups",
    blurb: "The generator, manual edits, batting order, and printing.",
    icon: "Clipboard",
  },
  {
    id: "in-game",
    label: "In-Game",
    blurb: "Game-day mode: swaps, injuries, and undo.",
    icon: "Forward",
  },
  {
    id: "evaluations",
    label: "Evaluations",
    blurb: "Grading rounds, trends, and what they feed.",
    icon: "FileText",
  },
  {
    id: "tryouts-recruiting",
    label: "Tryouts & Recruiting",
    blurb: "Signups, showcase grading, ranking, and interest leads.",
    icon: "UserPlus",
  },
  {
    id: "stats-analytics",
    label: "Stats & Analytics",
    blurb: "GameChanger imports, stat tables, trends, and development.",
    icon: "Chart",
  },
  {
    id: "practices",
    label: "Practices",
    blurb: "Practice schedule, attendance, and the drill library.",
    icon: "Glove",
  },
  {
    id: "finances",
    label: "Finances",
    blurb: "Budget, fees, the ledger, and treasurer reports.",
    icon: "Wallet",
  },
  {
    id: "parent-portals",
    label: "Parent Portals",
    blurb: "Public links parents use to send you information.",
    icon: "Link",
  },
  {
    id: "settings-team",
    label: "Settings & Team",
    blurb: "Identity, rules, coaches, feature toggles, and rollover.",
    icon: "Settings",
  },
  {
    id: "shortcuts",
    label: "Keyboard Shortcuts",
    blurb: "Every shortcut the app listens for.",
    icon: "Sparkles",
  },
  {
    id: "glossary",
    label: "Glossary",
    blurb: "Baseball stats and app terms, defined.",
    icon: "Book",
  },
];

export const HELP_TOPICS: HelpTopic[] = [
  // ------------------------------------------------------------ getting-started
  {
    id: "welcome",
    category: "getting-started",
    title: "What is The Bench Coach?",
    summary:
      "A youth-baseball coaching app: lineups, in-game swaps, evaluations, tryouts, and season stats in one place.",
    keywords: "about overview intro app bench coach lineuptool what is this",
    sections: [
      {
        body: "The Bench Coach builds inning-by-inning lineups with season-long fairness, runs game day with tap-to-swap and injury handling, and keeps evaluations, tryouts, practices, stats, and team finances in one team workspace.",
      },
      {
        heading: "Built for the whole staff",
        body: "Every coach on the team sees the same live data — changes sync in real time. Head coaches control settings, finances, and parent portals; assistant coaches get the roster, schedule, lineups, and their own evaluation submissions.",
      },
      {
        heading: "Works at the field",
        body: "It's a PWA: install it to your phone's home screen and it behaves like a native app. Everything you need on game day works from your pocket.",
      },
    ],
    related: ["first-season-checklist", "create-or-join-team"],
  },
  {
    id: "create-or-join-team",
    category: "getting-started",
    title: "Create a team vs. join one",
    summary:
      "Start a new team, or join an existing one with the 6-character code from your head coach.",
    keywords: "new team join code invite signup rec tournament nkb usssa",
    sections: [
      {
        heading: "Joining",
        body: "If your head coach already set the team up, ask for the 6-character join code and enter it on the welcome screen (or pick “Join a team with a code” from the team menu at the top). You'll come in as an assistant coach.",
      },
      {
        heading: "Creating",
        body: "Starting fresh? Name your team and pick a type. Rec: everybody plays — fairness across the season. Tournament: competitive — best lineup, with a minimum-play floor. Both the name and the type can be changed later in Settings.",
      },
      {
        body: "One coach can belong to several teams; switch between them from the team dropdown in the header.",
      },
    ],
    related: ["invite-coaches", "first-season-checklist"],
  },
  {
    id: "first-season-checklist",
    category: "getting-started",
    title: "First-season checklist",
    summary: "The setup order that makes everything downstream work well.",
    keywords: "setup checklist start onboarding steps new season",
    sections: [
      {
        body: "Work through these once and the rest of the season mostly runs itself:",
        list: [
          "Settings: team name, age group, league rules, and pitching format — these drive every recommendation.",
          "Roster: add players (one at a time, or CSV import), then set comfortable positions and the catcher flag.",
          "Schedule: add your games; flag scrimmages and Big Games.",
          "Open a game and tap Generate for your first lineup.",
          "On game day, Start Game from Home for live swaps.",
          "Afterwards: save the score, then grade an evaluation round.",
        ],
      },
    ],
    related: ["add-players", "add-games", "lineup-generator"],
    cta: { label: "Open your roster", tab: "roster" },
  },
  {
    id: "help-center",
    category: "getting-started",
    title: "This Help Center",
    summary: "Press ? anywhere to open Help. Browse by category or search.",
    keywords: "search help center question mark docs tutorials how-to",
    sections: [
      {
        heading: "Help Center",
        body: "Press ? (Shift+/) to open this Help Center. Browse by category or search; matching your exact words in a title ranks highest. Topics are filtered to what you can actually see — assistant coaches and teams with features switched off won't find articles about tabs they don't have.",
      },
    ],
    related: ["keyboard-shortcuts"],
  },

  // ----------------------------------------------------------------- roster
  {
    id: "add-players",
    category: "roster",
    title: "Adding players",
    summary: "Add players one at a time on the Roster tab, or bulk-import.",
    keywords: "roster add player kid new player create jersey number",
    sections: [
      {
        body: "Roster tab → Add Player. Name is all you need to start; jersey number, birth date, positions, and the rest can come later.",
      },
      {
        body: "Have a spreadsheet already? Import the whole roster at once from a TeamSnap or GameChanger CSV instead of typing each kid in.",
      },
    ],
    related: ["roster-csv-import", "player-positions"],
    cta: { label: "Add a player", tab: "roster", uiAction: "addPlayer" },
  },
  {
    id: "roster-csv-import",
    category: "roster",
    title: "Importing a roster CSV",
    summary:
      "Bulk-create players from a TeamSnap members export or a GameChanger stats export.",
    keywords: "csv import teamsnap gamechanger upload bulk roster spreadsheet",
    sections: [
      {
        body: "Settings → import a CSV. Two formats are recognized automatically: a TeamSnap members export, and a GameChanger stats export (which creates players and loads their season stat lines in one pass).",
      },
      {
        body: "Rows are matched to existing players by name, so re-uploading the same file updates stats in place instead of duplicating kids. Unmatched rows become new players.",
      },
    ],
    related: ["add-players", "gamechanger-import"],
    headOnly: true,
    cta: { label: "Open Settings", tab: "settings" },
  },
  {
    id: "player-positions",
    category: "roster",
    title: "Positions, the catcher flag, and primary/secondary",
    summary:
      "The position fields on a player profile and how the lineup engine reads them.",
    keywords:
      "comfortable positions catcher flag primary secondary restrictions profile",
    sections: [
      {
        heading: "Comfortable positions",
        body: 'The positions you\'re comfortable playing this kid. Leave it empty to mean "anywhere." Fair-mode lineups rotate players only through their comfortable positions.',
      },
      {
        heading: "Catcher flag",
        body: "Catching is opt-in — equipment, continuity, and a smaller group of trained kids make C special. Only flagged players enter the catching rotation, and the generator caps their innings behind the plate.",
      },
      {
        heading: "Primary & secondary",
        body: "Your depth-chart picks for each player. In a Big Game the generator fields players at their primary (or secondary) positions only, instead of rotating for fairness.",
      },
    ],
    related: ["lineup-generator", "game-types-and-flags"],
    cta: { label: "Open Roster", tab: "roster" },
  },
  {
    id: "absences-departed",
    category: "roster",
    title: "Absences and departed players",
    summary:
      "Mark dates a player is out, and keep departed players' history without them cluttering lineups.",
    keywords: "absence unavailable vacation missing quit released departed",
    sections: [
      {
        heading: "Absences",
        body: "Add unavailable dates on a player's profile and the generator benches them for those games automatically. Parents can also submit dates through the Availability portal; their submissions merge onto the player's absence list.",
      },
      {
        heading: "Out for part of a day",
        body: "An absence can cover only part of a day — a dentist appointment from 9 to noon. The player's profile lists those under Part of the day with the hours and the reason, and the player is only held out of a game being played during those hours — a morning appointment doesn't cost them an evening game. A game with no start time counts the player out, to be safe.",
      },
      {
        heading: "Departed players",
        body: "When a player leaves mid-season, mark them departed instead of deleting them. They drop out of lineups and rotations, but their stats and evaluation history stay on the books.",
      },
    ],
    related: ["availability-portal", "season-rollover"],
    cta: { label: "Open Roster", tab: "roster" },
  },
  {
    id: "player-development-plans",
    category: "roster",
    title: "Player development plans",
    summary:
      "Per-player focus areas, goals, assigned drills, and progress check-ins.",
    keywords:
      "development plan goals focus areas drills assigned check-in progress improve weakness",
    featureId: "development",
    sections: [
      {
        heading: "Where it lives",
        body: "Open a player's profile — the Development Plan card sits with the roster controls. Tap 'Suggest weakest' to seed focus areas from their lowest eval grades, add goals with an optional target date, and log dated check-ins as the season goes.",
      },
      {
        heading: "Drills that match",
        body: "Tag drills in the practice drill library with the eval category they train, and the plan suggests them for a player's focus areas. Assigned drills show up on the practice agenda as 'Targets: …' so you remember who each block is really for.",
      },
    ],
    related: ["injury-status", "eval-rounds", "practices"],
    cta: { label: "Open Roster", tab: "roster" },
  },
  {
    id: "injury-status",
    category: "roster",
    title: "Injury status: Out and Limited",
    summary:
      "Mark a player Out and games default them to absent until they're back.",
    keywords:
      "injury injured out limited health return date IL unavailable hurt",
    featureId: "development",
    sections: [
      {
        heading: "Out vs Limited",
        body: "Set health on the player's profile. Out gates availability: games default them to absent — until the expected return date if you set one, otherwise until you flip them back to Healthy. Limited is a visible flag only; it never benches anyone automatically.",
      },
      {
        heading: "From game day",
        body: "Removing a player mid-game for an injury offers to mark them Out in the same tap, so next week's lineup doesn't quietly include a kid in a sling. The roster tab shows Out/Limited badges and an Injured filter.",
      },
    ],
    related: [
      "player-development-plans",
      "absences-departed",
      "in-game-injury-undo",
    ],
    cta: { label: "Open Roster", tab: "roster" },
  },

  // --------------------------------------------------------- schedule-games
  {
    id: "add-games",
    category: "schedule-games",
    title: "Adding games",
    summary: "Schedule tab → Add Game: date, opponent, and any flags.",
    keywords: "schedule new game opponent add game calendar ics sync",
    sections: [
      {
        body: "Schedule tab → Add Game. Pick the date and opponent; time, location, and game type are optional but make the schedule and pitching plans smarter.",
      },
      {
        body: "Already keeping the schedule in GameChanger? Paste the team's calendar feed URL to sync games in — re-syncing updates dates and opponents in place and never touches scores or lineups on games already played.",
      },
      {
        heading: "From a spreadsheet",
        body: "Schedule tab → Import Schedule → Upload CSV takes a spreadsheet with a date and an opponent per row, plus optional time, location and home/away columns. Uploading the same file again adds only the games that aren't on the schedule yet, and tells you how many it left alone.",
      },
    ],
    related: ["game-types-and-flags", "scores-postponements", "calendar-link"],
    cta: { label: "Add a game", tab: "schedule", uiAction: "addGame" },
  },
  {
    id: "calendar-link",
    category: "schedule-games",
    title: "Games on your phone's calendar",
    summary:
      "Download the upcoming games once, or share a link calendars keep following.",
    keywords:
      "calendar ics subscribe subscription link webcal phone reminder alert apple google outlook export feed",
    sections: [
      {
        body: "At the bottom of the Schedule tab. Download calendar saves every upcoming game as a file your calendar app opens — a one-time copy, so download again after the schedule changes.",
      },
      {
        heading: "A link that stays current",
        body: "The head coach can create a calendar link. A calendar that subscribes to it follows the schedule on its own: move or add a game and it shows up there, usually within a few hours (each calendar app decides how often it checks). Any coach can copy the link to send to families. A game you postpone or cancel stays on subscribed calendars marked as cancelled, so families see it was called off instead of it silently vanishing.",
      },
      {
        heading: "Who can see it",
        body: "Anyone who has the link can see opponents, dates, times and fields — nothing about players. The head coach can turn the link off at any time; it stops working for everyone within a few minutes, and a link created later is a different one.",
      },
    ],
    related: ["add-games"],
    cta: { label: "Open the schedule", tab: "schedule" },
  },
  {
    id: "game-types-and-flags",
    category: "schedule-games",
    title: "Game types, scrimmages, and Big Games",
    summary:
      "League / pool / bracket types, the scrimmage flag, and the Big Game star.",
    keywords:
      "league pool bracket scrimmage exhibition big game star flag tournament",
    sections: [
      {
        body: "All of these live under Game details on the game screen, along with the date, time, field, rules, fielders, rotation and batters. On a phone, Game details starts folded so attendance comes first; the folded line still says how the game is set up, and calls out Big Game, Scrimmage, or Even Out Playing Time being off so they can't hide in there.",
      },
      {
        heading: "Game type",
        body: "League, pool play, or bracket. For 9U+ tournament teams the type drives how many pitchers the engine plans for — bracket games get a deeper pitcher pool than pool play.",
      },
      {
        heading: "Scrimmage",
        body: "Flag exhibition games as scrimmages and they're excluded from your W-L record and season stats. Great for preseason reps without skewing the numbers.",
      },
      {
        heading: "Big Game",
        body: "Star a game as a Big Game when winning matters most: the generator fields players at their primary (or secondary) positions only, instead of rotating everyone for fairness.",
      },
    ],
    related: ["lineup-generator", "player-positions"],
    cta: { label: "Open Schedule", tab: "schedule" },
  },
  {
    id: "tournament-weekends",
    category: "schedule-games",
    title: "Tournament weekends and the pitching plan",
    summary:
      "Group a weekend's games into a tournament and plan arms across all of them.",
    keywords:
      "tournament weekend rotation pitching plan arms rest pitch count cross-game doubleheader bracket pool",
    featureId: "tournaments",
    sections: [
      {
        heading: "Name the weekend",
        body: "When the schedule has tournament games on the same weekend, the Schedule tab suggests grouping them — tap 'Name this tournament' to make it real, or edit any tournament to change which games it includes.",
      },
      {
        heading: "Plan arms across games",
        body: "Open a tournament card and pencil each game's pitchers in with a pitch budget. A planned outing in the opener counts against the daily max and rest-day rules for every later game — so the plan shows which arms are truly left for Sunday, not just who's rested today.",
      },
      {
        heading: "When reality lands",
        body: "Once a game is finalized or its box-score import records the real outing, that plan entry greys out and the real pitch count takes over. Rule problems — a double-booked arm, a blown daily max, short rest — show as warnings on the game they belong to.",
      },
    ],
    related: ["game-types-and-flags", "add-games"],
    cta: { label: "Open Schedule", tab: "schedule" },
  },
  {
    id: "scores-postponements",
    category: "schedule-games",
    title: "Scores, your record, and postponements",
    summary:
      "Enter final scores from Home or Schedule; postponed games stay out of the record.",
    keywords: "final score win loss record rainout postponed cancel reschedule",
    sections: [
      {
        body: "After a game, enter the score from the Home dashboard or the Schedule tab. Finalized games drive your W-L record, run differential, and streak — scrimmages excluded.",
      },
      {
        body: "Rained out? Mark the game postponed. It keeps its slot on the schedule without counting anywhere, and you can set a new date when the league does.",
      },
      {
        body: "Saving a score also unlocks the evaluation prompt on Home, so grading the game while it's fresh is one tap away.",
      },
    ],
    related: ["eval-rounds", "season-trends"],
    cta: { label: "Open Schedule", tab: "schedule" },
  },

  // ---------------------------------------------------------------- lineups
  {
    id: "lineup-generator",
    category: "lineups",
    title: "How the lineup generator works",
    summary:
      "Season-long bench and position fairness, the catcher cap, pitch eligibility, and Big Game rules.",
    keywords:
      "generate lineup engine fairness rotation algorithm auto fill positions",
    sections: [
      {
        body: "Open a scheduled game, mark who's here, and tap Build Lineup. It sits in the bar pinned to the bottom of the screen, so it's in reach while you take attendance, and the screen moves to the new lineup when it's built. The engine fills positions inning by inning, balancing bench time and position variety across the whole season — not just this game — so nobody quietly accumulates extra sits.",
      },
      {
        body: "It also respects the hard rules for you:",
        list: [
          "Catcher inning cap — flagged catchers rotate behind the plate.",
          "Pitch eligibility — rest rules from your league's pitching format.",
          "Comfortable positions — kids only play where you said they can.",
          "Scarcity-aware ordering — thin positions get filled first.",
          "Big Game rules — primary/secondary positions only when starred.",
        ],
      },
      {
        body: "Don't like a result? Re-roll as often as you want (G on the keyboard), or lock the cells you're sure about first. Re-roll Batting and Re-roll Defense change just one half; on a phone they're under More in the same bar, with the lineup templates.",
      },
      {
        heading: "It saves itself",
        body: "Every build, re-roll, swap, batting-order move and attendance tap saves on its own a moment later — switching games or closing the app won't lose it. If another coach changes the same game while you're editing, autosave pauses and you choose: Save Game Data keeps yours, reopening the game loads theirs.",
      },
    ],
    related: [
      "lineup-locks-editing",
      "batting-order",
      "game-types-and-flags",
      "tournament-playing-time",
    ],
    cta: { label: "Open Schedule", tab: "schedule" },
  },
  {
    id: "tournament-playing-time",
    category: "lineups",
    title: "Tournament playing time",
    summary:
      "How much the bench plays in Tournament games: balanced, a guaranteed minimum, or starters all game.",
    keywords:
      "tournament playing time travel starters bench minimum innings balanced usssa sub sit mode",
    sections: [
      {
        body: "Rec games always rotate fairly — that never changes. For Tournament (USSSA) games you choose how the bench is used, under Settings → Tournament playing time:",
        // The same labels and one-line descriptions the Settings and
        // per-game selects show (constants/ui.ts), so the article can't
        // drift from the control.
        list: PLAYING_TIME_MODES.map(
          (m) =>
            `${m.label} — ${m.description}.${m.value === "balanced" ? " This is the default." : ""}`,
        ),
      },
      {
        heading: "One game at a time",
        body: "A single game can run differently from the rest — a bracket final, say. Open the game, expand Game details and set Playing time. Team default follows the team setting; anything else applies to that game only, and the choice shows in the Game details summary line. Build or re-roll the lineup after changing it.",
      },
      {
        heading: "During the game",
        body: "The setting stays in force once the game is under way. Remove a player, move someone, or make a pitching change, and the innings left are re-planned on the same setting: the lineup on the field is the starting lineup from there on, whoever stepped in for a removed player is one of them, and each bench player still gets what's left of the innings he's owed. Sending a bench player in by hand covers that inning only — the starter is back next inning — so repeat it, or trade the two again, if you mean it for longer. Balanced games re-plan the way they always have.",
      },
      {
        body: "The setting only shapes how lineups are built. It has nothing to do with the Playing Time Tracking switch under Settings → Features, which only shows or hides the playing-time report.",
      },
    ],
    related: [
      "lineup-generator",
      "tournament-weekends",
      "bench-equity-variety",
      "feature-toggles",
    ],
    cta: { label: "Open Schedule", tab: "schedule" },
  },
  {
    id: "lineup-locks-editing",
    category: "lineups",
    title: "Locks, edits, and swaps",
    summary:
      "Lock cells you're sure about, then regenerate around them or swap by hand.",
    keywords: "lock pin edit cell swap manual change position override",
    sections: [
      {
        body: "Every cell in the lineup grid is editable. Tap a cell to change who's playing there; the editor shows who's eligible and warns you about conflicts instead of silently allowing them.",
      },
      {
        heading: "Locks",
        body: "Lock a cell to protect it — regeneration fills everything around your locks. Typical flow: pin your pitcher and catcher plan, then let the engine handle the other seven spots fairly.",
      },
    ],
    related: ["lineup-generator", "keyboard-shortcuts"],
  },
  {
    id: "batting-order",
    category: "lineups",
    title: "Batting order",
    summary: "Generated alongside the defense; reorder or regenerate anytime.",
    keywords: "batting order lineup hitters order bat b key continuous",
    sections: [
      {
        body: "Each game gets a batting order along with the defensive grid. Drag a batter to a new slot on a computer, use the up/down arrows on any device, or regenerate the order (B on the keyboard) without touching the fielding assignments.",
      },
      {
        body: "The order balances over the season too — kids who've been hitting at the bottom drift up in later games.",
      },
    ],
    related: ["lineup-generator", "lineup-card-export"],
  },
  {
    id: "lineup-card-export",
    category: "lineups",
    title: "Printing the lineup card",
    summary: "Export a game's lineup as a printable PDF card for the dugout.",
    keywords: "print pdf export lineup card dugout share paper",
    sections: [
      {
        body: "From a game's lineup view, export the lineup card as a PDF — batting order plus the inning-by-inning defensive grid, ready to print or text to your assistants for the dugout fence.",
      },
    ],
    related: ["batting-order", "in-game-mode"],
  },
  {
    id: "bench-equity-variety",
    category: "lineups",
    title: "Playing time, bench equity and position variety",
    summary:
      "Who has sat more than their share, and who's been stuck at one position.",
    keywords:
      "playing time bench equity extra sits fairness position variety rotation stuck innings",
    sections: [
      {
        body: 'Playing time is its own page — open it from the Bench Equity tile on Home. It answers what every parent eventually asks — "is my kid playing enough?" — which is a different thing from how well anyone hit, pitched or fielded, so it lives apart from the Stats tab.',
      },
      {
        heading: "Bench equity",
        body: "Computed from imported box scores — actual innings, not planned ones. It counts each player's extra sits beyond the game's fair minimum, so you can spot (and fix) a kid quietly riding the bench.",
      },
      {
        heading: "Position variety",
        body: "Innings logged per position, grouped into infield, outfield, and battery. Surfaces who's never seen the infield and who's been parked in right field, so the rotation can be evened out.",
      },
    ],
    related: ["lineup-generator", "gamechanger-import"],
    // The page and its Home tile go with the Playing Time Tracking switch.
    featureId: "playingTime",
    cta: { label: "Open Home", tab: "home" },
  },

  // ---------------------------------------------------------------- in-game
  {
    id: "in-game-mode",
    category: "in-game",
    title: "Running In-Game mode",
    summary:
      "Start from the Home dashboard on game day; tap any cell to swap live.",
    keywords: "game day live start game in game mode swap tap dugout",
    sections: [
      {
        body: "On game day, tap Start Game on the Home dashboard. In-Game mode is a full-screen view of the live lineup built for a phone in one hand.",
      },
      {
        heading: "Tap to swap",
        body: "Tap any defensive cell, then tap the player to swap in — a highlight ring marks the pending swap until you confirm. Changes sync instantly to every coach's device.",
      },
      {
        heading: "Your change is what happened",
        body: "Whatever you set for the inning you're on is exactly what that inning becomes — nothing is refused and nothing else in it moves. If a move breaks a rule (a kid who isn't set as a catcher, or catching after pitching the same day), it still goes in and you get a heads-up. Every inning after it is then re-planned around what has actually happened: kids who already sat sit less, a catcher partway through a block finishes it, and the arm on the mound keeps the ball.",
      },
      {
        heading: "Counting pitches",
        body: "In Kid Pitch games each pitcher in the Pitchers panel has −1 / +1 / +5 buttons and shows what's left of today's limit. The count saves to their arm-care log as this game's outing, so rest-day rules see it right away; if you later import the GameChanger box score, its numbers replace yours.",
      },
      {
        heading: "Closing and resuming",
        body: "Close whenever you need the rest of the app — the lineup is saved and the inning is remembered. Home then shows Resume · Inning N, and Undo still works when you come back. An assistant watching the game follows your inning.",
      },
      {
        heading: "Finishing up",
        body: "Save & Finalize records the score, archives the lineup as played, and unlocks the evaluation prompt on Home.",
      },
    ],
    related: ["in-game-injury-undo", "scores-postponements"],
    cta: { label: "Go to Home", tab: "home" },
  },
  {
    id: "in-game-injury-undo",
    category: "in-game",
    title: "Injuries and undo",
    summary:
      "The Alert button takes a player out and re-plans the innings after; undo restores your last state.",
    keywords: "injury hurt alert rebalance remove player undo mistake revert",
    sections: [
      {
        heading: "Injury alert",
        body: "A kid goes down mid-game: tap the red Alert button and pick the player. In the inning you're on, the kid on the bench who has sat the most takes their spot and nobody else moves; the innings after are re-planned automatically — fairness math is prorated so nobody else's season totals get distorted. (If it's the pitcher, or nobody on the bench can play the spot, the engine re-solves the current inning too.)",
      },
      {
        heading: "Undo",
        body: "Every swap takes a snapshot of the whole game first. Fat-fingered the wrong cell? Undo puts back the inning and the innings it re-planned.",
      },
    ],
    related: ["in-game-mode"],
  },

  // ------------------------------------------------------------ evaluations
  {
    id: "eval-rounds",
    category: "evaluations",
    title: "Evaluation rounds",
    summary:
      "Hand-grade the eye-test dimensions 1–5 on a set cadence — hitting approach, speed, base running, and the intangibles.",
    keywords: "evaluate grade round 1-5 scale rating due date cadence notes",
    sections: [
      {
        body: "Evaluation tab → New Round. Grade each player 1–5 on the eye-test dimensions (hitting approach, speed, base running, baseball IQ, coachability, composure — plus pitching and catching for kid-pitch specialists) with optional notes. Save and every leaderboard and sparkline recomputes instantly.",
      },
      {
        heading: "Measurables grade themselves",
        body: "Power, fielding, arm strength, and accuracy never appear as hand grades — they're data-driven, seeded from tryout showcase measurements and taken over by GameChanger stats as real games accumulate.",
      },
      {
        heading: "How hitting is scored",
        body: "Hitting is about 40% of a player's score. You grade Approach (swing decisions: swinging at strikes, taking balls, battling with two strikes). The stats grade the results:",
        list: [
          "Getting on base (OBP) counts most. At 9–12U kid pitch a walk counts about like a double, so a kid who walks a lot ranks above a free swinger who strikes out.",
          "Not striking out comes next, and counts most at machine and coach pitch, where there are no walks and on-base is hits only.",
          "Power counts more from 13U up.",
          "Stats take over gradually: they count about halfway after roughly 35 plate appearances, so a hot first week doesn't jump a kid to the top.",
        ],
      },
      {
        heading: "Cadence",
        body: "Rounds are due on a calendar cadence so grading stays a habit, not a year-end scramble. Home nudges you when a round is due, and consistent rounds are what make the trend lines meaningful.",
      },
    ],
    related: ["assistant-evals", "eval-trends"],
    cta: { label: "Open Evaluation", tab: "evaluation" },
  },
  {
    id: "assistant-evals",
    category: "evaluations",
    title: "Assistant coach evaluations",
    summary:
      "Assistants submit their own rounds; the head coach reviews and finalizes.",
    keywords: "assistant submit review finalize second opinion grading staff",
    sections: [
      {
        body: "Assistant coaches grade with the same 1–5 rounds from their own Evaluation view. Their submissions queue for the head coach, who reviews and finalizes before anything lands in the team's canonical evaluation history.",
      },
      {
        body: "More graders means less bias — an average across the staff is a fairer read on a kid than one coach's game-day mood.",
      },
    ],
    related: ["eval-rounds", "invite-coaches"],
    cta: { label: "Open Evaluation", tab: "evaluation" },
  },
  {
    id: "eval-trends",
    category: "evaluations",
    title: "Where evaluations show up",
    summary:
      "Trends, leaderboards, the depth chart, and the development view all read from your rounds.",
    keywords: "trend sparkline leaderboard score 100 depth chart feeds",
    sections: [
      {
        body: "Each player's rounds roll up into a 0–100 score and a trend sparkline. Those feed the Evaluation leaderboards, the Depth Chart's position rankings, roster decisions at season end, and the improving/steady/declining signal in the Development view.",
      },
      {
        body: "That's why cadence matters: two rounds make a line, six make a story.",
      },
    ],
    related: ["eval-rounds", "development-view"],
    cta: { label: "Open Evaluation", tab: "evaluation" },
  },

  // ----------------------------------------------------- tryouts-recruiting
  {
    id: "tryout-setup",
    category: "tryouts-recruiting",
    title: "Setting up tryouts",
    summary:
      "Publish tryout dates, share the public signup link or QR code, and control intake.",
    keywords: "tryout dates signup form public portal qr code flyer open close",
    sections: [
      {
        body: "Settings → Tryouts: add your tryout dates and you get a public signup link with a downloadable QR code for flyers. Parents sign up without an account; submissions land in the Tryouts tab.",
      },
      {
        heading: "Opening and closing intake",
        body: "The tryouts-open switch controls whether the public form accepts submissions. Turning the Tryouts feature off in Settings only hides the tab for coaches — close intake with the switch, not the feature toggle.",
      },
    ],
    related: ["tryout-grading", "share-links-qr"],
    featureId: "tryouts",
    cta: { label: "Open Tryouts", tab: "tryouts" },
  },
  {
    id: "tryout-grading",
    category: "tryouts-recruiting",
    title: "Grading tryouts and projecting the roster",
    summary:
      "Showcase stations, attendance, the ranking board, and next season's projection.",
    keywords:
      "showcase station grade rank board projection offer accept number",
    sections: [
      {
        body: "On tryout day, take attendance and grade kids station by station — each signup gets a tryout number so graders don't need names. Scores roll up into the ranking board.",
      },
      {
        heading: "Roster projection",
        body: "Combine the ranking board with your returning players to project next season's roster. Mark signups accepted as offers go out; accepted kids carry into the Advance Season wizard automatically.",
      },
    ],
    related: ["tryout-setup", "season-rollover"],
    featureId: "tryouts",
    cta: { label: "Open Tryouts", tab: "tryouts" },
  },
  {
    id: "interest-portal",
    category: "tryouts-recruiting",
    title: "The player interest portal",
    summary:
      "A year-round public survey that collects recruiting leads in the Interest tab.",
    keywords: "interest survey lead recruit year round public form pipeline",
    sections: [
      {
        body: "Beyond tryout season, the interest portal is a year-round shareable survey (with its own QR code) for families curious about your program. Leads collect in the Interest tab with contact info until you're ready to invite them to a tryout.",
      },
    ],
    related: ["tryout-setup", "share-links-qr"],
    featureId: "interest",
    headOnly: true,
    cta: { label: "Open Interest", tab: "interest" },
  },

  // -------------------------------------------------------- stats-analytics
  {
    id: "gamechanger-import",
    category: "stats-analytics",
    title: "Importing GameChanger stats",
    summary:
      "Upload season CSVs or per-game box scores; rows match your roster by name.",
    keywords: "gamechanger csv stats import box score season upload sync",
    sections: [
      {
        heading: "Season import",
        body: "Export the season stats CSV from GameChanger and upload it. Rows are matched to your roster by name, and re-uploading the same file updates in place — no duplicates.",
      },
      {
        heading: "Per-game import",
        body: "Upload the same CSV format for a single game to attach a box score to it. Per-game lines are what power bench equity, position variety, and the development trends — the season totals alone can't say who sat when.",
      },
    ],
    related: ["stat-tables", "bench-equity-variety"],
    featureId: "stats",
    cta: { label: "Open Stats", tab: "stats" },
  },
  {
    id: "stat-tables",
    category: "stats-analytics",
    title: "Stat tables and recent form",
    summary: "Season lines, leaders, and who's hot over the last few games.",
    keywords: "stats table leaders sort avg obp ops hot cold recent form",
    sections: [
      {
        body: "The Stats tab shows every player's season line — batting, fielding, and pitching — sortable by any column, plus leaderboards for the headline stats. It's performance only: innings, bench time and rotation live on the Playing Time page instead.",
      },
      {
        heading: "Who counts as a leader",
        body: "Team Leaders, the season report and the awards only name a player who has earned it: a counting stat (HR, RBI, steals) needs at least one, a hitting rate needs a plate appearance per team game played (and never fewer than 5), a fielding rate needs 5 chances, and a pitching rate needs innings on the mound. Players who tie are all listed. Before any stats are in, the panels say so instead of crowning someone at .000.",
      },
      {
        heading: "Recent form",
        body: "With per-game imports, recent form compares a player's last 3 games against the games before them, so you can see who's heating up before the season averages catch up. It goes by on-base percentage, so walks count. A player is Hot or Cold only when the change is bigger than the usual swing from luck for that many trips to the plate; a 2-for-3 day isn't a streak. Hover a Form cell to see the numbers behind it.",
      },
    ],
    related: ["gamechanger-import", "season-trends"],
    featureId: "stats",
    cta: { label: "Open Stats", tab: "stats" },
  },
  {
    id: "season-trends",
    category: "stats-analytics",
    title: "Season Trends",
    summary:
      "Team-level direction over time: run differential by game and rolling win percentage.",
    keywords: "trend chart run differential rolling win percentage team graph",
    sections: [
      {
        body: 'Season Trends charts the team\'s trajectory: run differential game by game and a rolling win percentage. It answers "are we actually getting better?" with a line instead of a feeling.',
      },
      {
        body: "Scrimmages and postponed games are excluded, same as the record. The more finalized games with scores, the better the picture.",
      },
    ],
    related: ["scores-postponements", "development-view"],
    featureId: "stats",
    cta: { label: "Open Stats", tab: "stats" },
  },
  {
    id: "development-view",
    category: "stats-analytics",
    title: "Player development",
    summary:
      "Improving / steady / declining signals per player, plus a shareable development report.",
    keywords:
      "development improving declining steady growth signal report progress",
    sections: [
      {
        body: "The Development view blends three signals per player — batting production, evaluation scores, and position variety — into an improving, steady, or declining read, so a kid trending down gets attention before the season ends.",
      },
      {
        heading: "The batting signal",
        body: "Batting compares on-base percentage in the second half of the season's imported games against the first half. A change counts only when it's bigger than luck alone would explain for that many trips to the plate, and at least .050, so a kid isn't marked declining over one rough weekend. Hover the number to see both halves.",
      },
      {
        heading: "Development report",
        body: "Each player also gets a development report: season stats, evaluation growth, attendance, year-over-year history from archived seasons, and your coach notes — ready to walk a parent through at the end-of-season conversation.",
      },
    ],
    related: ["eval-trends", "season-rollover"],
    featureId: "stats",
    cta: { label: "Open Stats", tab: "stats" },
  },
  {
    id: "depth-chart",
    category: "stats-analytics",
    title: "Depth chart",
    summary:
      "Auto-ranked position depth built from evaluation grades and actual reps.",
    keywords: "depth chart position ranking backup starter thin bench order",
    sections: [
      {
        body: "The Depth Chart ranks your roster at every position from evaluation grades and real playing time, so you can see at a glance who's next up at shortstop — and which positions are one twisted ankle from trouble.",
      },
      {
        body: "Drag players into order (or use the arrow buttons) where the coach's eye disagrees with the numbers.",
      },
    ],
    related: ["eval-rounds", "development-view"],
    featureId: "depthChart",
    cta: { label: "Open Depth Chart", tab: "depthChart" },
  },

  // -------------------------------------------------------------- practices
  {
    id: "practices",
    category: "practices",
    title: "Practices, attendance, and drills",
    summary:
      "Schedule practices, track who showed up, and plan from the drill library.",
    keywords: "practice plan drill library attendance schedule reps",
    sections: [
      {
        heading: "Scheduling",
        body: "The Practices tab holds your practice calendar alongside the game schedule. Syncing a GameChanger calendar feed pulls practices in too.",
      },
      {
        heading: "Attendance",
        body: "Take attendance at each practice — it feeds each player's attendance rate, which shows up in the development report and the season archive.",
      },
      {
        heading: "Drills & plans",
        body: "Build practice plans from the drill library so an hour of field time doesn't get improvised on the drive over.",
      },
    ],
    related: ["development-view", "add-games"],
    featureId: "practices",
    cta: { label: "Open Practices", tab: "practices" },
  },

  // --------------------------------------------------------------- finances
  {
    id: "budget-fees",
    category: "finances",
    title: "Budget and team fees",
    summary:
      "Set the season budget, split fees per family, and track deposits and payments.",
    keywords: "money budget fees dues payment deposit family owed collect",
    sections: [
      {
        body: "The Finances tab tracks the season budget and per-family fees: who's paid, who's on a plan, and what's still owed. Deposits collected during offers (via the Advance Season flow) land here too.",
      },
      {
        body: "A printable fee sheet gives each family a clean statement instead of a text-message paper trail.",
      },
    ],
    related: ["ledger-treasurer", "season-rollover"],
    featureId: "finances",
    headOnly: true,
    cta: { label: "Open Finances", tab: "finances" },
  },
  {
    id: "ledger-treasurer",
    category: "finances",
    title: "The ledger and treasurer report",
    summary:
      "Categorized income and expenses, exportable for the league or the parents' meeting.",
    keywords: "ledger expense income category export treasurer report audit",
    sections: [
      {
        body: "Every dollar in or out goes in the ledger with a category — uniforms, tournament entries, field rentals, fundraising. The running balance updates as you go.",
      },
      {
        heading: "Treasurer report",
        body: 'Export a treasurer report summarizing the season by category — the answer to "where did the money go?" at the parents\' meeting, in one page.',
      },
    ],
    related: ["budget-fees"],
    featureId: "finances",
    headOnly: true,
    cta: { label: "Open Finances", tab: "finances" },
  },

  // ---------------------------------------------------------- parent-portals
  {
    id: "availability-portal",
    category: "parent-portals",
    title: "The availability portal",
    summary:
      "Parents submit the dates their kid can't make; you merge them onto the roster.",
    keywords:
      "availability parent portal absence submit vacation dates merge game practice days calendar",
    sections: [
      {
        body: "Share the availability link and parents mark the dates their kid is out — no account needed. A submission whose birthdate matches one roster player merges onto that player's absences on its own; anything else — a name with no birthdate, or a birthdate two players share — waits in a match queue for you to resolve.",
      },
      {
        body: "For each date a parent can add a start and end time and a reason. A date with times only keeps the player out of a game played during those hours; a date without them counts for the whole day. Once merged, the lineup generator benches the player for the games those dates cover automatically.",
      },
      {
        body: "Turn on “Show game and practice days on the form” in the Availability tab and the form's calendar marks the days you play or practice, so families know which dates matter. It shares dates only — no times, places or opponents — with anyone who has the link. Off until you turn it on.",
      },
    ],
    related: ["absences-departed", "share-links-qr"],
    featureId: "availability",
    headOnly: true,
    cta: { label: "Open Availability", tab: "availability" },
  },
  {
    id: "player-info-portal",
    category: "parent-portals",
    title: "The player info portal",
    summary:
      "A parent-submitted inbox for sizing and logistics — jersey sizes without the group text.",
    keywords: "player info sizing jersey size contact logistics parent form",
    sections: [
      {
        body: "Share the player info link and parents submit sizing and logistics details themselves. Submissions collect in the Player Info inbox for you to review and apply — one link instead of chasing twelve families for jersey sizes.",
      },
    ],
    related: ["share-links-qr"],
    featureId: "playerInfo",
    headOnly: true,
    cta: { label: "Open Player Info", tab: "playerInfo" },
  },
  {
    id: "share-links-qr",
    category: "parent-portals",
    title: "How share links and QR codes work",
    summary:
      "Public portal links parents can open without an account, each with a downloadable QR code.",
    keywords: "share link qr code public url flyer anonymous parents access",
    sections: [
      {
        body: "Tryout signup, player interest, availability, and player info all use the same pattern: a public link tied to your team that parents open without creating an account. Each link has a downloadable QR code sized for flyers and team banners.",
      },
      {
        body: "Parents can only submit through the form — they never see your roster, stats, or anything else. Turning a feature's tab off in Settings does not kill its link; intake has its own controls (like the tryouts-open switch).",
      },
    ],
    related: ["tryout-setup", "availability-portal", "feature-toggles"],
  },

  // ------------------------------------------------------------ settings-team
  {
    id: "team-identity-rules",
    category: "settings-team",
    title: "Team identity, league rules, and pitching format",
    summary:
      "Name, age group, colors, logo, and the rule set that drives the engine.",
    keywords:
      "team name age group colors logo brand league rules pitching format nkb usssa",
    sections: [
      {
        heading: "Identity",
        body: "Settings holds the team name, age group, and colors — the whole app re-themes to your colors, and the logo you upload is auto-compressed so it never bloats the team data.",
      },
      {
        heading: "League rules & pitching format",
        body: "Pick your league rule set and pitching format here. These drive pitch-eligibility math, the catcher cap, and lineup recommendations — get them right before you generate lineups, not after. Tournament playing time, next to them, sets how much the bench plays in Tournament games.",
      },
      {
        heading: "Home location",
        body: "Your town and state, or a ZIP. The game-day forecast on Home uses it when a game's location is only a field name it can't place on a map.",
      },
    ],
    related: ["lineup-generator", "tournament-playing-time", "feature-toggles"],
    headOnly: true,
    cta: { label: "Open Settings", tab: "settings" },
  },
  {
    id: "feature-toggles",
    category: "settings-team",
    title: "Feature toggles",
    summary:
      "Hide the modules your team doesn't use — a rec team without tryouts shouldn't carry the tab.",
    keywords: "toggle feature hide tab disable module enable switch off",
    sections: [
      {
        body: "Settings lets you switch off optional modules: Practices, Stats, Playing Time Tracking, Depth Chart, Tryouts, Player Interest, Player Info, Availability, and Finances. A toggle hides the tab and its routes for every coach; the core surfaces (Home, Roster, Schedule, Evaluation, Settings) can never be turned off.",
      },
      {
        heading: "Stats and Playing Time Tracking",
        body: "Stats off also hides the Season Report, the Awards and the per-stat trend pages, which are built on it. Playing Time Tracking is separate: off, the Bench Equity tile leaves Home and the Playing Time page closes — for a team that doesn't balance innings. It is a reporting switch only; lineups are built exactly the same either way.",
      },
      {
        body: "Public portal links keep working when a feature is hidden — closing intake is a separate control. Flip a feature back on anytime; nothing is deleted.",
      },
    ],
    related: ["share-links-qr", "team-identity-rules"],
    headOnly: true,
    cta: { label: "Open Settings", tab: "settings" },
  },
  {
    id: "letters",
    category: "tryouts-recruiting",
    title: "Letters to families",
    summary:
      "Put the offer, returning, decline and tryout-invite letters in your own words.",
    keywords:
      "letter offer returning decline rejection not returning invite wording template edit email",
    sections: [
      {
        body: "Open Settings › Letters and tap Edit on any letter: the returning-player offer, the new-player offer, the not-returning letter, the tryout decline, and the tryout invite. Each starts from the standard wording.",
      },
      {
        body: "Words in [brackets] fill in for each family: [Player Name], [Team Fees], [Deposit Amount], [Deposit Due Date], [Venmo Link] and more. Tap a field to add it where your cursor is, and use Preview to see the letter as a family will.",
      },
      {
        body: "Your wording is used for every letter you draft from then on. When you open one family's letter you can still change it just for them before you copy or email it. 'Use the standard letter instead' brings back the built-in wording. Only head coaches can change the wording, because these letters tell families where to pay.",
      },
    ],
    related: ["feature-toggles"],
    headOnly: true,
    cta: { label: "Open Settings", tab: "settings" },
  },
  {
    id: "invite-coaches",
    category: "settings-team",
    title: "Inviting coaches",
    summary:
      "Share the 6-character join code; assistants get everything except money, portals, and settings.",
    keywords:
      "invite assistant coach join code staff add coach roles permission",
    sections: [
      {
        body: "Share your team's 6-character join code and any coach who enters it joins as an assistant. The code is durable — one code works for your whole staff.",
      },
      {
        heading: "What assistants can do",
        body: "Assistants see the roster, schedule, lineups, stats, and tryouts, and submit their own evaluation rounds. Settings, Finances, and the parent-portal inboxes stay head-coach-only.",
      },
    ],
    related: ["assistant-evals", "create-or-join-team"],
    headOnly: true,
    cta: { label: "Open Settings", tab: "settings" },
  },
  {
    id: "season-rollover",
    category: "settings-team",
    title: "Advance Season",
    summary:
      "Archive the season per player, promote accepted tryout kids, and start clean.",
    keywords:
      "advance season rollover archive next year new season returning released",
    sections: [
      {
        body: "Advance Season is a two-step wizard: mark every player Returning or Released in one pass (accepted tryout players are locked in already), review the summary, and confirm.",
      },
      {
        heading: "What gets archived",
        body: "Each player's season stats plus a compact development summary — games played, attendance rate, evaluation start/end scores, and innings by position — are archived to their past-seasons history. That history powers year-over-year development views and multi-season stat blending.",
      },
      {
        heading: "What gets cleared",
        body: "Games, current-season stats, and evaluation rounds reset for the new season, along with injury statuses, the catching log, manual award picks, the tryout phase and each player's Returning answer. Released players leave the active roster — and the depth chart and fee-exemption list with it; accepted tryout signups you promote come onto it. Archiving also frees storage space in the team document.",
      },
    ],
    related: ["tryout-grading", "development-view"],
    headOnly: true,
    cta: { label: "Open Settings", tab: "settings" },
  },

  // -------------------------------------------------------------- shortcuts
  {
    id: "keyboard-shortcuts",
    category: "shortcuts",
    title: "Keyboard shortcuts",
    summary: "Every key the app listens for, and when they're active.",
    keywords: "keyboard shortcut hotkey keys cmd ctrl k g b escape numbers",
    sections: [
      {
        body: "Shortcuts work anywhere in the app once you're signed in, but are ignored while you're typing in a form field.",
        list: [
          "1–5 — jump to the first five tabs, in your tab bar's order",
          "? — open this Help Center",
          "G — regenerate the lineup (when a game is open for editing)",
          "B — regenerate the batting order (same rule as G)",
          "Esc — close the open dialog or overlay",
        ],
      },
    ],
    related: ["help-center", "lineup-locks-editing"],
  },

  // --------------------------------------------------------------- glossary
  {
    id: "glossary-terms",
    category: "glossary",
    title: "Glossary",
    summary: "The stats and app terms used across the tables and reports.",
    keywords:
      "glossary define definition pa plate appearance avg obp ops qab babip whip battery bench equity run differential pool bracket pitch eligibility big game",
    sections: [
      {
        heading: "Batting",
        body: "The core hitting numbers on the stat tables:",
        list: [
          "PA — plate appearances: every trip to the plate, including the walks, hit-by-pitch and sacrifices an at-bat leaves out. It's the fairest read of how much a kid has actually hit.",
          "AVG — batting average: hits divided by at-bats.",
          "OBP — on-base percentage: how often a plate appearance ends on base (hits, walks, hit-by-pitch).",
          "OPS — OBP plus slugging; a quick all-around number, but it undersells getting on base, which is what matters most at youth levels.",
          "QAB — quality at-bats: productive plate appearances (hard contact, moving runners, long counts), as scored in GameChanger.",
          "BABIP — batting average on balls in play; extreme values usually mean luck, not skill, at this level.",
        ],
      },
      {
        heading: "Pitching & defense",
        body: "Terms from the mound and behind the plate:",
        list: [
          "WHIP — walks plus hits per inning pitched; lower is better.",
          "Pitch eligibility — the rest rules from your league's pitching format that decide who's allowed to pitch today.",
          "Battery — the pitcher and catcher, as a unit.",
        ],
      },
      {
        heading: "The Bench Coach terms",
        body: "Words this app uses with a specific meaning:",
        list: [
          "Bench equity — how evenly bench time is spread; measured as extra sits beyond each game's fair minimum.",
          "Run differential — runs scored minus runs allowed; the trend line of team strength.",
          "Big Game — a starred game where the generator fields primary/secondary positions only instead of rotating.",
          "Pool / bracket play — tournament phases; bracket games are elimination games and get deeper pitching plans.",
        ],
      },
    ],
    related: ["stat-tables", "lineup-generator"],
  },
];

const TOPICS_BY_ID = new Map(HELP_TOPICS.map((t) => [t.id, t]));

export const getHelpTopic = (id: string): HelpTopic | undefined =>
  TOPICS_BY_ID.get(id);

// The topics a given viewer should see: assistants lose headOnly topics,
// and a feature toggled off in Settings takes its articles with it.
export const visibleHelpTopics = (
  team: { disabledFeatures?: string[] } | null | undefined,
  role: string | null | undefined,
): HelpTopic[] =>
  HELP_TOPICS.filter(
    (t) =>
      !(t.headOnly && role === "assistant") &&
      (!t.featureId || featureEnabled(team, t.featureId)),
  );

// Contextual help: which category the Help Center opens to for each tab.
export const TAB_TO_HELP_CATEGORY: Record<string, HelpCategoryId> = {
  home: "getting-started",
  schedule: "schedule-games",
  practices: "practices",
  roster: "roster",
  stats: "stats-analytics",
  depthChart: "evaluations",
  evaluation: "evaluations",
  tryouts: "tryouts-recruiting",
  interest: "tryouts-recruiting",
  families: "parent-portals",
  playerInfo: "parent-portals",
  availability: "parent-portals",
  finances: "finances",
  settings: "settings-team",
};

// Where the match landed decides its weight: a title hit beats a keyword hit
// beats a body hit. Offsets are larger than any realistic substring index but
// smaller than fuzzyScore's +1000 loose-match penalty, so a loose title match
// still ranks below an exact body match.
const KEYWORD_OFFSET = 50;
const BODY_OFFSET = 200;
const MAX_RESULTS = 12;

// Rank `topics` against `query`. A topic's score is the best (lowest) of its
// title / keyword / body component scores; a component that misses (-1) just
// doesn't contribute, and the topic is dropped only when all three miss.
// An empty or whitespace-only query returns the input list unchanged — the
// caller shows the browse view.
export const searchHelpTopics = (
  topics: HelpTopic[],
  query: string,
): HelpTopic[] => {
  const q = query.trim();
  if (!q) return topics;

  const scored: Array<{ topic: HelpTopic; score: number; index: number }> = [];
  topics.forEach((topic, index) => {
    const components: number[] = [];
    const title = fuzzyScore(topic.title, q);
    if (title !== -1) components.push(title);
    const keywords = fuzzyScore(topic.keywords, q);
    if (keywords !== -1) components.push(keywords + KEYWORD_OFFSET);
    const body = fuzzyScore(
      topic.summary + " " + topic.sections.map((s) => s.body).join(" "),
      q,
    );
    if (body !== -1) components.push(body + BODY_OFFSET);
    if (components.length === 0) return;
    scored.push({ topic, score: Math.min(...components), index });
  });

  scored.sort((a, b) => a.score - b.score || a.index - b.index);
  return scored.slice(0, MAX_RESULTS).map((s) => s.topic);
};
