import { useCallback } from "react";
import {
  blankStats,
  buildCsvHeaderIndex,
  buildStatsPatchFromCsvRow,
  normalizeDateToIso,
  parseCsvRecords,
  parseGameChangerStatsCsv,
  recordCatchingOuting,
  recordPitchingOuting,
  stripPitchingStatsForFormat,
  genId,
  dateToIsoLocal,
} from "../utils/helpers";
import { sanitizeBackup } from "../utils/backupSanitizer";
import { downloadTeamBackup } from "../utils/teamBackup";
import { getLocalDateString } from "../constants/ui";
import type { ConfirmContextValue, Player, ToastContextValue } from "../types";
import type { TeamArrayUpdate } from "../utils/teamArrayUpdates";
import { rosterOnly } from "../utils/subPlayers";
import { csvCell } from "../utils/csv";
import { newScheduleCsvRows } from "../utils/scheduleCsv";
import { rederivePlayerSeasonStats } from "../utils/stats";
import { countsTowardStats } from "../utils/gameStatus";

// The shared cell writer (utils/csv.ts): RFC-4180 quoting plus formula
// neutralising. Kept under this name for the exports below and their tests.
export const csvEscape = csvCell;

// teamDataRef is a ref to the live team doc — callbacks read
// teamDataRef.current at call time so they keep a stable identity across
// Firestore snapshots (same pattern as updateTeam in TeamProvider). The team
// carries more fields at runtime than the strict Team interface models
// (coachContacts, lastCsvImportDate, etc.). Typed permissively for now and
// meant to tighten as the data model is fully modeled in TS.
interface UseImportExportFlowsArgs {
  teamDataRef: React.MutableRefObject<any>;
  // Multi-key writes that mix arrays with scalars (season-CSV import, backup
  // restore) stay on updateTeam; pure array writes go through the
  // concurrency-safe updateTeamArrays.
  updateTeam: (
    patch: Record<string, unknown>,
    opts?: { allowEmptyPlayers?: boolean },
  ) => void;
  updateTeamArrays: (input: TeamArrayUpdate | TeamArrayUpdate[]) => void;
  activeTeamId: string | null;
  toast: ToastContextValue;
  confirm: ConfirmContextValue["confirm"];
  // Backup restore, second half: writes back the per-entry lanes a team-doc
  // write cannot carry (signups, parent forms, evaluation rounds) and returns
  // a plain-language account of what was and wasn't restored. Optional so
  // tests that don't exercise restore can omit it.
  restoreBackupLanes?: (
    backup: Record<string, unknown>,
  ) => Promise<{ message: string; ok: boolean } | null>;
}

const fileText = (ev: ProgressEvent<FileReader>): string =>
  String(ev.target?.result ?? "");

export const useImportExportFlows = ({
  teamDataRef,
  updateTeam,
  updateTeamArrays,
  activeTeamId,
  toast,
  confirm,
  restoreBackupLanes,
}: UseImportExportFlowsArgs) => {
  const uploadScheduleCsv = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const teamData = teamDataRef.current;
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev: ProgressEvent<FileReader>) => {
        try {
          const text = fileText(ev);
          const rows = parseCsvRecords(text);
          if (rows.length < 2) throw new Error("File appears to be empty.");
          // Column matching, time / home-away reading and the "already on
          // the schedule" check live in utils/scheduleCsv.ts. Blank rows are
          // ignored silently; a row with a real-but-unrecognized date is
          // counted (`skipped`) so the coach knows some games didn't import
          // instead of the drop being invisible; a row for a game that's
          // already scheduled is counted (`duplicates`) and left alone, so
          // re-uploading a file doesn't double the schedule.
          const { fresh, skipped, duplicates } = newScheduleCsvRows(
            rows,
            teamData.games || [],
          );
          const newGames: any[] = [];
          for (const row of fresh) {
            // The same fields the Add Game form writes (useGameCrud.addGame),
            // so an imported game behaves like a hand-entered one: a start
            // time the reminders and calendar can use, home/away, and a
            // classification the engine's pitcher pools read.
            newGames.push({
              id: genId("g"),
              date: row.date,
              opponent: row.opponent || "TBD",
              location: row.location,
              isHome: row.isHome !== false,
              startUtc: row.startUtc,
              isScrimmage: false,
              leagueRuleSet: teamData.leagueRuleSet,
              gameType: teamData.leagueRuleSet === "USSSA" ? "pool" : "league",
              pitchingFormat: teamData.pitchingFormat,
              defenseSize: teamData.defenseSize,
              battingSize: teamData.battingSize,
              positionLock: teamData.positionLock,
              lineup: null,
              battingLineup: null,
              attendance: {},
              status: "scheduled",
              teamScore: null,
              opponentScore: null,
            });
          }
          // Bulk append → one variadic arrayUnion, so a big CSV import can't
          // erase games another coach adds at the same time.
          if (newGames.length > 0) {
            updateTeamArrays({ op: "append", key: "games", entries: newGames });
          }
          toast.push({
            kind: "success",
            title: `Imported ${newGames.length} game${
              newGames.length === 1 ? "" : "s"
            }`,
            message:
              [
                duplicates > 0
                  ? `${duplicates} already on the schedule ${
                      duplicates === 1 ? "was" : "were"
                    } left alone.`
                  : "",
                skipped > 0
                  ? `Skipped ${skipped} row${
                      skipped === 1 ? "" : "s"
                    } with an unrecognized date.`
                  : "",
              ]
                .filter(Boolean)
                .join(" ") || undefined,
          });
        } catch (err: any) {
          toast.push({
            kind: "error",
            title: "Schedule import failed",
            message: err.message,
          });
        }
      };
      reader.readAsText(file);
      e.target.value = "";
    },
    [teamDataRef, updateTeamArrays, toast],
  );

  const uploadStatsCsv = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const teamData = teamDataRef.current;
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev: ProgressEvent<FileReader>) => {
        try {
          // Strip UTF-8 BOM if present (GameChanger exports include one)
          const text = fileText(ev).replace(/^\uFEFF/, "");
          const rows = parseCsvRecords(text);
          if (rows.length < 2) throw new Error("Empty file.");

          // Detect GameChanger's two-row header layout. The first row is just
          // "Batting", "Pitching", "Fielding" section labels with most cells empty.
          // The second row has the real column names.
          let headerRowIndex = 0;
          const firstRow = rows[0].map((h) => h.toLowerCase().trim());
          const filledFirstRow = firstRow.filter(Boolean).length;
          const hasSectionLabels = firstRow.some((h) =>
            ["batting", "pitching", "fielding"].includes(h),
          );
          if (hasSectionLabels && filledFirstRow < firstRow.length / 3) {
            headerRowIndex = 1;
          }
          const rawHeaders = rows[headerRowIndex].map((h) =>
            h.toLowerCase().trim(),
          );
          // Label row (when present) bounds the Batting/Pitching/Fielding
          // sections for the advanced-stat extractor (see extractAdvancedStats).
          const labelRow = headerRowIndex === 1 ? firstRow : undefined;
          const idx = buildCsvHeaderIndex(rawHeaders);
          if (idx.fn === -1 && idx.ln === -1)
            throw new Error("Could not find name columns.");

          // Auto-detect file type by header signatures.
          // TeamSnap members export has "Contact 1 Name" / "Jersey Number" / "Position" with role values.
          // GameChanger stats export has "OPS" / "AVG" / "AB" with no contact columns.
          const isTeamSnap =
            idx.isTeamSnap || idx.parent !== -1 || idx.dob !== -1;
          const isGameChanger =
            !isTeamSnap && (idx.ops !== -1 || idx.avg !== -1 || idx.ab !== -1);

          if (!isTeamSnap && !isGameChanger) {
            throw new Error(
              "Unrecognized CSV format. Expected TeamSnap members export or GameChanger stats export.",
            );
          }

          const next: any[] = [...teamData.players];
          // Coach rows from TeamSnap are skipped from the roster but
          // captured here so the head coach has real coach contact
          // info (not parent emails) on file. Deduped by email.
          const nextCoachContacts: any[] = [...(teamData.coachContacts || [])];
          let updated = 0,
            added = 0,
            skipped = 0,
            coachesCaptured = 0;
          const dataStartIndex = headerRowIndex + 1;

          for (let i = dataStartIndex; i < rows.length; i++) {
            const cols = rows[i];
            const fn = (idx.fn !== -1 ? cols[idx.fn] : "").trim();
            const ln = (idx.ln !== -1 ? cols[idx.ln] : "").trim();
            const name = `${fn} ${ln}`.trim();
            if (!name) continue;

            // Skip GameChanger summary/footer rows
            if (isGameChanger) {
              const lcFn = fn.toLowerCase();
              const lcLn = ln.toLowerCase();
              if (
                lcFn === "totals" ||
                lcLn === "totals" ||
                lcFn === "glossary" ||
                lcLn === "glossary" ||
                !ln /* GC always has Last */
              ) {
                continue;
              }
            }

            // TeamSnap coach rows: skipped from the roster (they aren't
            // players), but captured into team.coachContacts so the
            // invite panel can use their real coach email instead of a
            // parent's. Dedupe by email so re-imports are idempotent.
            if (isTeamSnap && idx.position !== -1) {
              const role = (cols[idx.position] || "").toLowerCase();
              if (role.includes("coach") || role.includes("manager")) {
                const coachEmail =
                  idx.email !== -1 ? (cols[idx.email] || "").trim() : "";
                if (coachEmail) {
                  const lower = coachEmail.toLowerCase();
                  const exists = nextCoachContacts.some(
                    (c) => (c.email || "").toLowerCase() === lower,
                  );
                  if (!exists) {
                    nextCoachContacts.push({
                      id: genId("cc"),
                      name,
                      email: coachEmail,
                      sourceRole: cols[idx.position],
                    });
                    coachesCaptured++;
                  }
                }
                skipped++;
                continue;
              }
            }

            const existingIndex = next.findIndex(
              (p) => p.name.toLowerCase() === name.toLowerCase(),
            );

            if (isTeamSnap) {
              // Roster info only — never touch stats or pitching
              const rosterFields: Record<string, string> = {};
              if (idx.num !== -1 && cols[idx.num])
                rosterFields.number = cols[idx.num];
              if (idx.dob !== -1 && cols[idx.dob])
                rosterFields.dob = cols[idx.dob];
              if (idx.phone !== -1 && cols[idx.phone])
                rosterFields.phone = cols[idx.phone];
              if (idx.email !== -1 && cols[idx.email])
                rosterFields.email = cols[idx.email];
              if (idx.parent !== -1 && cols[idx.parent])
                rosterFields.parentName = cols[idx.parent];

              if (existingIndex >= 0) {
                next[existingIndex] = {
                  ...next[existingIndex],
                  ...rosterFields,
                };
                updated++;
              } else {
                next.push({
                  id: genId("p"),
                  name,
                  number: rosterFields.number || "",
                  dob: rosterFields.dob || "",
                  phone: rosterFields.phone || "",
                  email: rosterFields.email || "",
                  parentName: rosterFields.parentName || "",
                  bats: "R",
                  throws: "R",
                  present: true,
                  restrictions: [],
                  stats: blankStats(),
                  pitching: { recentPitches: 0, lastPitchDate: null },
                });
                added++;
              }
              continue;
            }

            // GameChanger path — stats only. The shared row→patch builder
            // includes ONLY fields actually present in this CSV (plus the
            // section-namespaced advanced pitching/fielding stats).
            const statsPatch = buildStatsPatchFromCsvRow(
              idx,
              labelRow,
              rawHeaders,
              cols,
            );

            if (Object.keys(statsPatch).length === 0) continue;

            if (existingIndex >= 0) {
              // Snapshot the PRIOR stats into statsHistory before merging.
              // Skip the snapshot if every field in the incoming patch already
              // matches the existing stats — same CSV re-uploaded, no movement
              // to record. Cap history at 20 entries to stay under Firestore's
              // 1 MB doc limit (~50 numeric stats × 8 bytes × 20 = ~8 KB).
              const priorStats = next[existingIndex].stats || blankStats();
              const changedFields = Object.keys(statsPatch).filter(
                (k) => Number(priorStats[k]) !== Number(statsPatch[k]),
              );
              let nextHistory = next[existingIndex].statsHistory || [];
              if (changedFields.length > 0) {
                nextHistory = [
                  ...nextHistory,
                  {
                    importedAt: new Date().toISOString(),
                    source: "csv",
                    stats: { ...priorStats },
                  },
                ].slice(-20);
              }
              // Merge stats over existing — preserves any field not in this CSV
              next[existingIndex] = {
                ...next[existingIndex],
                stats: {
                  ...priorStats,
                  ...statsPatch,
                },
                statsHistory: nextHistory,
                // pitching state (recentPitches / lastPitchDate) is intentionally untouched
              };
              updated++;
            } else {
              // New player from a stats CSV — minimal record
              next.push({
                id: genId("p"),
                name,
                number: idx.num !== -1 ? cols[idx.num] || "" : "",
                dob: "",
                phone: "",
                email: "",
                parentName: "",
                bats: "R",
                throws: "R",
                present: true,
                restrictions: [],
                stats: { ...blankStats(), ...statsPatch },
                pitching: { recentPitches: 0, lastPitchDate: null },
              });
              added++;
            }
          }

          // Pitch counts now come from per-game stat imports (uploadGameStatsCsv
          // logs each outing to the pitcher's arm-care log; the Arm Care panel
          // still supports hand-entered outings for games no CSV covers), so
          // the old game-day pitchCounts-vs-CSV sanity check has been retired.
          // The season importer still records totalPitches as a season
          // aggregate stat; nothing to reconcile here.
          const todayIso = new Date().toISOString().slice(0, 10);

          const patch: Record<string, any> = {
            players: next,
            lastCsvImportDate: todayIso,
          };
          if (coachesCaptured > 0) patch.coachContacts = nextCoachContacts;
          updateTeam(patch);
          const kind = isTeamSnap ? "Roster" : "Stats";
          let message = `${updated} updated, ${added} added.`;
          if (skipped > 0)
            message += ` (Skipped ${skipped} coach row${
              skipped === 1 ? "" : "s"
            }${
              coachesCaptured > 0
                ? `; captured ${coachesCaptured} coach email${
                    coachesCaptured === 1 ? "" : "s"
                  } for invites`
                : ""
            }.)`;
          toast.push({ kind: "success", title: `${kind} imported`, message });
        } catch (err: any) {
          toast.push({
            kind: "error",
            title: "CSV import failed",
            message: err.message,
          });
        }
      };
      reader.readAsText(file);
      e.target.value = "";
    },
    [teamDataRef, updateTeam, toast],
  );

  // Per-game stat import: the coach exports the SAME GameChanger stats CSV
  // filtered to a single game and uploads it right on the finalized game.
  // The line is stored on the game (game.playerStats by player id), and each
  // affected player's SEASON stats are immediately re-derived by summing all
  // their game lines (counting stats sum; AVG recomputes from H/AB; other
  // rates sample-weighted). Pitching is stripped at import for Machine/Coach
  // pitch games, so summed season pitching is kid-pitch-only — the reason
  // per-game pitching won't match a full-season CSV on a mixed schedule.
  // The full-season import remains available; a per-game import simply takes
  // over the derived fields for players who have game lines.
  const uploadGameStatsCsv = useCallback(
    (gameId: string, e: React.ChangeEvent<HTMLInputElement>) => {
      const teamData = teamDataRef.current;
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev: ProgressEvent<FileReader>) => {
        try {
          const game = (teamData.games || []).find((g: any) => g.id === gameId);
          if (!game) throw new Error("Game not found.");
          const parsed = parseGameChangerStatsCsv(fileText(ev));
          if ("error" in parsed) throw new Error(parsed.error);

          const fmt = game.pitchingFormat || teamData.pitchingFormat || "";
          const byName = new Map(
            (teamData.players || []).map((p: any) => [
              String(p.name || "")
                .trim()
                .toLowerCase(),
              p.id,
            ]),
          );
          const playerStats: Record<string, Record<string, number>> = {
            ...(game.playerStats || {}),
          };
          let matched = 0;
          let unmatched = 0;
          const touchedIds = new Set<string>();
          for (const { name, patch } of parsed.rows) {
            const pid = byName.get(name.trim().toLowerCase());
            if (!pid) {
              unmatched++;
              continue;
            }
            const line = stripPitchingStatsForFormat(patch, fmt);
            if (Object.keys(line).length === 0) continue;
            playerStats[pid as string] = line;
            touchedIds.add(pid as string);
            matched++;
          }
          if (matched === 0)
            throw new Error(
              "No rows matched your roster — check the player names in the CSV.",
            );

          const importedAt = new Date().toISOString();
          const attachLine = (g: any) =>
            g.id === gameId
              ? { ...g, playerStats, statsImportedAt: importedAt }
              : g;
          // Snapshot-merged games feed the season-totals derivation below; the
          // actual write re-attaches the line against the LATEST games via
          // mapEntries.
          const nextGames = (teamData.games || []).map(attachLine);
          // Re-derive season totals from ALL game lines for the players this
          // import touched. Derived fields overwrite; anything not derivable
          // from game lines (e.g. velocity hand-entered) is preserved.
          // Prior stats are snapshotted into statsHistory first (same as the
          // season-CSV import) so Recent Movement tracks per-game imports too;
          // capped at 20 entries to stay under Firestore's 1 MB doc limit.
          const applyLineToPlayer = (p: any) => {
            if (!touchedIds.has(p.id)) return p;
            // Season totals read COUNTED games only (final, not a scrimmage):
            // a scrimmage's box score stays on its game and moves nothing
            // here. The outing logs below are recorded either way — a pitch
            // thrown in a scrimmage is still a pitch thrown.
            const priorStats = p.stats || blankStats();
            const nextStats =
              rederivePlayerSeasonStats(
                { ...p, stats: priorStats },
                nextGames,
                teamData.games || [],
              ).stats || priorStats;
            const changed = nextStats !== priorStats;
            const statsHistory = changed
              ? [
                  ...(p.statsHistory || []),
                  {
                    importedAt: new Date().toISOString(),
                    source: "game-csv",
                    stats: { ...priorStats },
                  },
                ].slice(-20)
              : p.statsHistory || [];

            // Log this game's pitching/catching outings from the imported
            // line — the box score, not the planned lineup, now drives
            // arm-care rest. Both logs dedupe by gameId (recordPitchingOuting):
            // a re-import replaces the game's lone entry even when its date
            // changed (a corrected game date, or an Arm Care date edit), so
            // it never double-counts; only a log already split into several
            // entries for the gameId (a suspended game across two dates)
            // keeps per-(gameId, date) matching. Pitching
            // is already stripped for machine/coach games at import, so a
            // non-kid game leaves totalPitches undefined and logs nothing.
            const line = playerStats[p.id] || {};
            let pitching = p.pitching;
            let catching = p.catching;
            if (game.date) {
              const pitches = Number(line.totalPitches);
              if (Number.isFinite(pitches) && pitches > 0) {
                pitching = recordPitchingOuting(
                  p.pitching,
                  game.date,
                  pitches,
                  gameId,
                );
              }
              const caught = Number(line.fInnC);
              if (Number.isFinite(caught) && caught > 0) {
                catching = recordCatchingOuting(
                  p.catching,
                  game.date,
                  caught,
                  gameId,
                );
              }
            }

            return {
              ...p,
              stats: nextStats,
              statsHistory,
              pitching,
              catching,
            };
          };
          // One op list → one merged updateDoc; both arrays rewrite from the
          // LATEST state so this import only races within games/players, not
          // the whole team doc.
          updateTeamArrays([
            {
              op: "mapEntries",
              key: "games",
              map: (items) => items.map(attachLine),
            },
            {
              op: "mapEntries",
              key: "players",
              map: (items) => items.map(applyLineToPlayer),
            },
          ]);
          toast.push({
            kind: "success",
            title: "Game stats imported",
            message: `${matched} player line${matched === 1 ? "" : "s"} attached${
              game.opponent ? ` to vs ${game.opponent}` : ""
            }; ${
              countsTowardStats(game)
                ? "season totals updated from game lines."
                : "kept on the game — it doesn't count toward season totals."
            }${
              unmatched > 0
                ? ` ${unmatched} CSV row${unmatched === 1 ? "" : "s"} didn't match a roster name.`
                : ""
            }${
              /machine|coach/i.test(fmt)
                ? " Pitching ignored (machine/coach pitch game)."
                : ""
            }`,
          });
        } catch (err: any) {
          toast.push({
            kind: "error",
            title: "Game stats import failed",
            message: err.message,
          });
        }
      };
      reader.readAsText(file);
      e.target.value = "";
    },
    [teamDataRef, updateTeamArrays, toast],
  );

  const exportBackup = useCallback(() => {
    downloadTeamBackup(teamDataRef.current, activeTeamId);
  }, [teamDataRef, activeTeamId]);

  // Roster CSV — TeamSnap-import-template column order so the file can
  // be uploaded straight back into LineupTool or into a league portal.
  // Column choices mirror buildCsvHeaderIndex's TeamSnap detection
  // (Contact 1 Name / Jersey Number / Email / etc).
  // Cells go through the module-level csvEscape (utils/csv.ts): parent names,
  // phones and emails on this roster arrive from the public forms.
  const playersToCsv = useCallback((players: any[]) => {
    const headers = [
      "First",
      "Last",
      "Jersey Number",
      "Birthdate",
      "Bats",
      "Throws",
      "Contact 1 Name",
      "Contact 1 Phone",
      "Contact 1 Email",
      "Status",
    ];
    const rows = (players || []).map((p) => {
      const parts = (p.name || "").trim().split(/\s+/);
      const first =
        parts.length > 1 ? parts.slice(0, -1).join(" ") : parts[0] || "";
      const last = parts.length > 1 ? parts[parts.length - 1] : "";
      return [
        csvEscape(first),
        csvEscape(last),
        csvEscape(p.number),
        csvEscape(p.dob),
        csvEscape(p.bats || "R"),
        csvEscape(p.throws || "R"),
        csvEscape(p.parentName),
        csvEscape(p.phone),
        csvEscape(p.email),
        csvEscape(p.playerStatus || "returning"),
      ].join(",");
    });
    return [headers.map(csvEscape).join(","), ...rows].join("\r\n");
  }, []);

  const downloadCsv = (filename: string, csvText: string) => {
    const blob = new Blob([csvText], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportRosterCsv = useCallback(() => {
    const csv = playersToCsv(rosterOnly(teamDataRef.current.players || []));
    downloadCsv(`roster-${activeTeamId}-${getLocalDateString()}.csv`, csv);
    toast.push({ kind: "success", title: "Roster CSV downloaded" });
  }, [teamDataRef, activeTeamId, toast, playersToCsv]);

  // Player Info CSV — every field collected on the Player Info form, applied
  // onto the roster. Separate from the basic roster CSV so the sizing/contact
  // export stays self-contained. Parent 2 falls back to legacy emergency fields.
  const playerInfoToCsv = useCallback((players: any[]) => {
    const headers = [
      "First",
      "Last",
      "Jersey Number",
      "Birthdate",
      "Submitted At",
      "Parent 1 Name",
      "Parent 1 Phone",
      "Parent 1 Email",
      "Parent 2 Name",
      "Parent 2 Phone",
      "Parent 2 Email",
      "Hat Size",
      "Shirt Size",
      "Pants Size",
      "Height",
      "Weight",
      "School",
      "Grade",
      "Notes",
    ];
    const rows = (players || []).map((p) => {
      const parts = (p.name || "").trim().split(/\s+/);
      const first =
        parts.length > 1 ? parts.slice(0, -1).join(" ") : parts[0] || "";
      const last = parts.length > 1 ? parts[parts.length - 1] : "";
      return [
        first,
        last,
        p.number,
        p.dob,
        p.playerInfoSubmittedAt
          ? String(p.playerInfoSubmittedAt).slice(0, 10)
          : "",
        p.parentName,
        p.phone,
        p.email,
        p.parent2Name || p.emergencyName,
        p.parent2Phone || p.emergencyPhone,
        p.parent2Email,
        p.hatSize,
        p.shirtSize,
        p.pantsSize,
        p.height,
        p.weight,
        p.school,
        p.grade,
        p.notes,
      ]
        .map(csvEscape)
        .join(",");
    });
    return [headers.map(csvEscape).join(","), ...rows].join("\r\n");
  }, []);

  const exportPlayerInfoCsv = useCallback(() => {
    const csv = playerInfoToCsv(rosterOnly(teamDataRef.current.players || []));
    downloadCsv(`player-info-${activeTeamId}-${getLocalDateString()}.csv`, csv);
    toast.push({ kind: "success", title: "Player Info CSV downloaded" });
  }, [teamDataRef, activeTeamId, toast, playerInfoToCsv]);

  const exportNewPlayersCsv = useCallback(() => {
    const incoming = (teamDataRef.current.players || []).filter(
      (p: any) => p.playerStatus === "accepted",
    );
    if (incoming.length === 0) {
      toast.push({
        kind: "info",
        title: "No new players to export",
        message: 'Players join via tryout accept; status === "accepted".',
      });
      return;
    }
    const csv = playersToCsv(incoming);
    downloadCsv(`new-players-${activeTeamId}-${getLocalDateString()}.csv`, csv);
    toast.push({
      kind: "success",
      title: `Downloaded ${incoming.length} new player${
        incoming.length === 1 ? "" : "s"
      }`,
    });
  }, [teamDataRef, activeTeamId, toast, playersToCsv]);

  // Explicit Returning Y/N writer used by the Advance Season page. Writes
  // the player.returning boolean directly — isReturning() handles
  // legacy playerStatus reads at read-time so existing rosters work
  // unchanged.
  const setPlayerReturning = useCallback(
    (playerId: string, value: boolean | null | undefined) => {
      updateTeamArrays({
        op: "mapEntries",
        key: "players",
        // Clearing works because mapEntries replaces the whole array — the
        // dropped `returning` key simply isn't in the stored copy anymore.
        map: (items: Player[]) =>
          items.map((p) => {
            if (p.id !== playerId) return p;
            if (value == null) {
              const { returning: _cleared, ...rest } = p;
              return rest;
            }
            return { ...p, returning: value === true };
          }),
      });
    },
    [updateTeamArrays],
  );

  const importBackup = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      // Capture the input + file before awaiting — React may recycle the
      // synthetic event once the handler yields.
      const input = e.target;
      const file = input.files?.[0];
      if (!file) return;
      const ok = await confirm({
        title: "Restore backup?",
        message:
          "Replaces this team's roster, schedule, and settings with the backup file, and brings back any signups, parent forms and evaluation rounds in the file that the team no longer has. Your current team downloads as a backup file first, so you can undo this. This cannot be undone otherwise.",
        confirmLabel: "Restore",
        danger: true,
      });
      if (!ok) {
        input.value = "";
        return;
      }
      // Auto-snapshot the CURRENT team before the full replace, so a wrong or
      // unwanted restore can be rolled back from the downloaded file.
      downloadTeamBackup(teamDataRef.current, activeTeamId, "snapshot");
      const reader = new FileReader();
      reader.onload = (ev: ProgressEvent<FileReader>) => {
        try {
          const data = JSON.parse(fileText(ev));
          // JSON.parse succeeds for any valid JSON, but restore disables the
          // roster-wipe guard (allowEmptyPlayers) and does a full replace — so
          // a wrong file (some other app's export, a partial object) would
          // silently clobber the team. Require the parsed value to look like a
          // LineupTool backup (an object with a players array) before applying.
          const looksLikeBackup =
            data &&
            typeof data === "object" &&
            !Array.isArray(data) &&
            Array.isArray((data as any).players);
          if (!looksLikeBackup) {
            throw new Error("This file doesn't look like a LineupTool backup.");
          }
          // Strip ACL keys (a restore replaces content, never access control)
          // and repair malformed finance-entry dates — the restore path was
          // the one vector that could write undated money records.
          const { data: sanitized, repairedFinanceDates } = sanitizeBackup(
            data as Record<string, unknown>,
            dateToIsoLocal(new Date()),
          );
          // allowEmptyPlayers: restoring a backup is an explicitly-confirmed
          // full replace, so the persistTeam roster-wipe guard must defer to
          // whatever the backup file says — even an empty roster.
          // updateTeam resolves to whether the write was persisted (false =
          // rejected and reverted, with its own toast). Older callers and
          // test doubles return nothing, which reads as "not rejected".
          const persisted: unknown = updateTeam(sanitized, {
            allowEmptyPlayers: true,
          });
          toast.push({
            kind: "success",
            title: "Backup restored",
            ...(repairedFinanceDates > 0
              ? {
                  message: `${repairedFinanceDates} finance ${
                    repairedFinanceDates === 1 ? "entry" : "entries"
                  } had an invalid date and ${
                    repairedFinanceDates === 1 ? "was" : "were"
                  } set to today.`,
                }
              : {}),
          });
          // Second half: the lanes that live outside the team doc — every
          // family submission and every evaluation round. The team-doc write
          // above cannot carry them (sanitizeBackup strips them), so until
          // this existed the two things Advance Season destroys were the two
          // things its "download this first" file could not bring back. Only
          // after the team write is known not to have been REJECTED: a
          // restore the rules refused must not half-apply. And the coach is
          // told, in words, what came back and what did not.
          if (restoreBackupLanes) {
            void Promise.resolve(persisted)
              .then((ok) =>
                ok === false
                  ? null
                  : restoreBackupLanes(data as Record<string, unknown>),
              )
              .then(
                (said) => {
                  if (!said) return;
                  toast.push(
                    said.ok
                      ? {
                          kind: "success",
                          title: "Signups and evaluations restored",
                          message: said.message,
                        }
                      : {
                          kind: "warn",
                          title: "Part of the backup was not restored",
                          message: said.message,
                          duration: 0,
                        },
                  );
                },
                () => {
                  toast.push({
                    kind: "warn",
                    title: "Part of the backup was not restored",
                    message:
                      "The roster, schedule and settings were restored, but the signups, parent forms and evaluation rounds in the file could not be. Restore the same file again to retry — only what is still missing gets written.",
                    duration: 0,
                  });
                },
              );
          }
        } catch (err: any) {
          toast.push({
            kind: "error",
            title: "Could not parse backup",
            message: err.message,
          });
        }
      };
      reader.readAsText(file);
      input.value = "";
    },
    [updateTeam, toast, confirm, teamDataRef, activeTeamId, restoreBackupLanes],
  );

  return {
    uploadScheduleCsv,
    uploadStatsCsv,
    uploadGameStatsCsv,
    exportBackup,
    exportRosterCsv,
    exportPlayerInfoCsv,
    exportNewPlayersCsv,
    setPlayerReturning,
    importBackup,
  };
};
