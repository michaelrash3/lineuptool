import React, { memo, useMemo } from "react";
import { Icons } from "../../icons";
import { useTeam, useToast } from "../../contexts";
import { PageShell } from "../../components/PageShell";
import { useBackOrFallback } from "../../hooks/usePageNav";
import { buildSeasonSummary } from "../../utils/helpers";
import {
  readEvalCategoryConfig,
  scoredCustomCategories,
} from "../../utils/evalCategories";
import { currentEvaluationScore100 } from "../../utils/evaluationScore";
import { attIsPresent, attIsAbsent } from "../../utils/attendance";
import {
  readStat,
  formatStatDisplay,
  type StatDisplayKind,
} from "../../utils/stats";
import { rosterOnly } from "../../utils/subPlayers";
import {
  leaderNames,
  statLeader,
  teamGamesPlayed,
  type LeaderQualifier,
} from "../../utils/statLeaders";

// /season-report — End-of-Season team report: record + run diff + streak, top
// performers, attendance leaders, and biggest eval improvers. Read-only;
// shareable via Copy and printable. Built entirely from data already on the
// team. A routed page per the app-wide modals→pages rule.

// Stat display readers are shared with the awards page — this report
// renders missing values as an em dash.
const read = readStat;
const fmt = (n: number | undefined, kind: StatDisplayKind): string =>
  formatStatDisplay(n, kind, "—");

interface LeaderDef {
  label: string;
  kind: StatDisplayKind;
  hi: boolean;
  qualifier: LeaderQualifier;
  get: (s: any) => number | undefined;
}

export const SeasonReportPage = memo(() => {
  const { team } = useTeam();
  const toast = useToast();
  const back = useBackOrFallback("/");
  // The season report is a roster document — tournament subs played one
  // weekend and are not part of the season's story.
  const players = useMemo(
    () => rosterOnly<any>(team?.players || []),
    [team?.players],
  );
  const games = useMemo(() => team?.games || [], [team?.games]);
  const practices = useMemo(() => team?.practices || [], [team?.practices]);
  const evaluationEvents = useMemo(
    () => team?.evaluationEvents || [],
    [team?.evaluationEvents],
  );
  const isKidPitch =
    typeof team?.pitchingFormat === "string" &&
    team.pitchingFormat.toLowerCase().includes("kid");

  const summary = useMemo(() => buildSeasonSummary(games), [games]);

  const leaders = useMemo(() => {
    const defs: LeaderDef[] = [
      {
        label: "Top Hitter (OPS)",
        kind: "dec3",
        hi: true,
        qualifier: "pa",
        get: (s) => read(s, "ops"),
      },
      {
        label: "Top Average",
        kind: "dec3",
        hi: true,
        qualifier: "pa",
        get: (s) => read(s, "avg"),
      },
      {
        label: "Most HR",
        kind: "int",
        hi: true,
        qualifier: "count",
        get: (s) => read(s, "hr"),
      },
      {
        label: "Most RBI",
        kind: "int",
        hi: true,
        qualifier: "count",
        get: (s) => read(s, "rbi"),
      },
      {
        label: "Most SB",
        kind: "int",
        hi: true,
        qualifier: "count",
        get: (s) => read(s, "sb"),
      },
      {
        label: "Golden Glove (FPCT)",
        kind: "dec3",
        hi: true,
        qualifier: "chances",
        get: (s) => read(s, "fFpct", "fpct"),
      },
    ];
    if (isKidPitch) {
      defs.push(
        {
          label: "Ace (ERA)",
          kind: "dec2",
          hi: false,
          qualifier: "ip",
          get: (s) => read(s, "pEra", "era"),
        },
        {
          label: "Best WHIP",
          kind: "dec2",
          hi: false,
          qualifier: "ip",
          get: (s) => read(s, "pWhip"),
        },
      );
    }
    // The shared leader rule (utils/statLeaders.ts): qualifying samples, no
    // zero-stat "leaders", and ties named together rather than broken by
    // roster order.
    const gamesPlayed = teamGamesPlayed(games);
    return defs.flatMap((d) => {
      const lead = statLeader(players, d, gamesPlayed);
      return lead
        ? [
            {
              label: d.label,
              names: leaderNames(lead.players),
              value: fmt(lead.value, d.kind),
            },
          ]
        : [];
    });
  }, [players, games, isKidPitch]);

  const attendance = useMemo(() => {
    const maps = [
      ...games.filter((g: any) => g.attendance).map((g: any) => g.attendance),
      ...practices
        .filter((p: any) => p.attendance)
        .map((p: any) => p.attendance),
    ];
    if (maps.length === 0) return null;
    let teamPresent = 0;
    let teamMarked = 0;
    const byPlayer: Record<string, { present: number; marked: number }> = {};
    for (const m of maps) {
      for (const [pid, v] of Object.entries(m)) {
        if (!byPlayer[pid]) byPlayer[pid] = { present: 0, marked: 0 };
        if (attIsPresent(v)) {
          byPlayer[pid].present++;
          byPlayer[pid].marked++;
          teamPresent++;
          teamMarked++;
        } else if (attIsAbsent(v)) {
          byPlayer[pid].marked++;
          teamMarked++;
        }
      }
    }
    const perfect = Object.entries(byPlayer)
      .filter(
        ([, c]) =>
          c.marked >= Math.min(3, maps.length) && c.present === c.marked,
      )
      .map(([pid]) => players.find((p: any) => p.id === pid))
      .filter(Boolean)
      .slice(0, 6);
    return {
      teamRate: teamMarked > 0 ? teamPresent / teamMarked : null,
      events: maps.length,
      perfect,
    };
  }, [games, practices, players]);

  // The team's own eval categories, so these deltas match the Evaluations tab
  // (src/utils/evalCategories.ts). Empty for an unconfigured team, which keeps
  // every number below exactly as it was. Destructured deps so the memo tracks
  // the two stored fields, not the whole team object.
  const { evalCategoryOverrides, evalCustomCategories } = team || {};
  const extraCategories = useMemo(
    () =>
      scoredCustomCategories(
        readEvalCategoryConfig({ evalCategoryOverrides, evalCustomCategories }),
      ),
    [evalCategoryOverrides, evalCustomCategories],
  );

  const improvers = useMemo(() => {
    const overallOf = (g: any, p: any) =>
      currentEvaluationScore100(
        g,
        p,
        team?.teamAge,
        null,
        extraCategories,
        team?.pitchingFormat,
      ) ?? undefined;
    const out: Array<{ player: any; delta: number }> = [];
    for (const p of players) {
      const rounds = evaluationEvents
        .filter((e: any) => !e?.tryoutSignupId && e?.grades?.[p.id])
        .slice()
        .sort(
          (a: any, b: any) =>
            (a.date || "").localeCompare(b.date || "") ||
            (a.createdAt || 0) - (b.createdAt || 0),
        );
      if (rounds.length < 2) continue;
      const first = overallOf(rounds[0].grades[p.id], p);
      const last = overallOf(rounds[rounds.length - 1].grades[p.id], p);
      if (first === undefined || last === undefined) continue;
      const delta = last - first;
      if (delta > 0) out.push({ player: p, delta });
    }
    return out.sort((a, b) => b.delta - a.delta).slice(0, 3);
  }, [
    players,
    evaluationEvents,
    team?.teamAge,
    team?.pitchingFormat,
    extraCategories,
  ]);

  const reportText = useMemo(() => {
    const lines = [
      `${team?.name || "Team"} — ${team?.currentSeason || ""} Season Report`.trim(),
    ];
    lines.push(
      `Record: ${summary.wins}-${summary.losses}${summary.ties ? `-${summary.ties}` : ""} · Run diff ${
        summary.runDiff >= 0 ? "+" : ""
      }${summary.runDiff} · ${summary.streakType ? `${summary.streakType}${summary.streakCount} streak` : "no streak"}`,
    );
    if (leaders.length) {
      lines.push("", "Top performers:");
      for (const l of leaders)
        lines.push(`• ${l.label}: ${l.names} (${l.value})`);
    }
    if (attendance?.teamRate != null) {
      lines.push(
        "",
        `Team attendance: ${Math.round(attendance.teamRate * 100)}%`,
      );
      if (attendance.perfect.length)
        lines.push(
          `Perfect attendance: ${attendance.perfect.map((p: any) => p.name).join(", ")}`,
        );
    }
    if (improvers.length) {
      lines.push("", "Most improved (eval):");
      for (const im of improvers)
        lines.push(`• ${im.player.name} (+${im.delta.toFixed(1)})`);
    }
    return lines.join("\n");
  }, [team, summary, leaders, attendance, improvers]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(reportText);
      toast.push({ kind: "success", title: "Report copied" });
    } catch {
      toast.push({ kind: "error", title: "Couldn't copy" });
    }
  };

  return (
    <PageShell
      eyebrow="Season Report"
      title={`${team?.currentSeason || "Season"} — ${team?.name || "Team"}`}
      onBack={back}
      actions={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => window.print()}
            className="tap-h px-4 py-2 text-xs font-black uppercase tracking-widest border border-line rounded-lg text-ink hover:bg-surface-2 transition-colors inline-flex items-center gap-1.5"
          >
            <Icons.Printer className="w-4 h-4" /> Print
          </button>
          <button
            type="button"
            onClick={copy}
            className="tap-h px-4 py-2 text-xs font-black uppercase tracking-widest text-white rounded-lg shadow-md inline-flex items-center gap-1.5"
            style={{ backgroundColor: "var(--team-primary)" }}
          >
            <Icons.Clipboard className="w-4 h-4" /> Copy
          </button>
        </div>
      }
    >
      <div className="cc-card p-5 space-y-4">
        {/* Record / run diff / streak */}
        <div className="grid grid-cols-3 gap-2">
          <div className="bg-surface-2 border border-line rounded-lg p-3 text-center">
            <div className="t-eyebrow text-ink-3">Record</div>
            <div className="text-xl font-black tabular-nums text-ink mt-0.5">
              {summary.wins}-{summary.losses}
              {summary.ties ? `-${summary.ties}` : ""}
            </div>
          </div>
          <div className="bg-surface-2 border border-line rounded-lg p-3 text-center">
            <div className="t-eyebrow text-ink-3">Run Diff</div>
            <div
              className={`text-xl font-black tabular-nums mt-0.5 ${
                summary.runDiff >= 0 ? "text-win" : "text-loss"
              }`}
            >
              {summary.runDiff >= 0 ? `+${summary.runDiff}` : summary.runDiff}
            </div>
          </div>
          <div className="bg-surface-2 border border-line rounded-lg p-3 text-center">
            <div className="t-eyebrow text-ink-3">Streak</div>
            <div className="text-xl font-black tabular-nums text-ink mt-0.5">
              {summary.streakType
                ? `${summary.streakType}${summary.streakCount}`
                : "—"}
            </div>
          </div>
        </div>

        {/* Top performers */}
        <div>
          <div className="t-eyebrow text-ink-3 mb-1.5">Top Performers</div>
          {leaders.length === 0 ? (
            <p className="t-body text-ink-3 italic">No stats imported yet.</p>
          ) : (
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {leaders.map((l) => (
                <li
                  key={l.label}
                  className="flex items-center justify-between gap-2 bg-surface-2 border border-line rounded-lg px-3 py-2"
                >
                  <span className="min-w-0">
                    <span className="block text-[10px] font-black uppercase tracking-widest text-ink-3">
                      {l.label}
                    </span>
                    <span className="block text-xs font-bold text-ink truncate">
                      {l.names}
                    </span>
                  </span>
                  <span className="text-sm font-black tabular-nums text-ink shrink-0">
                    {l.value}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Attendance */}
        {attendance && (
          <div>
            <div className="t-eyebrow text-ink-3 mb-1.5">Attendance</div>
            <div className="flex items-baseline gap-2">
              <span className="text-xl font-black tabular-nums text-ink">
                {attendance.teamRate == null
                  ? "—"
                  : `${Math.round(attendance.teamRate * 100)}%`}
              </span>
              <span className="t-meta text-ink-3">
                team · {attendance.events} event
                {attendance.events === 1 ? "" : "s"}
              </span>
            </div>
            {attendance.perfect.length > 0 && (
              <div className="mt-1.5 text-[11px] font-bold text-ink-2">
                <span className="text-ink-3">Perfect: </span>
                {attendance.perfect.map((p: any) => p.name).join(" · ")}
              </div>
            )}
          </div>
        )}

        {/* Most improved */}
        {improvers.length > 0 && (
          <div>
            <div className="t-eyebrow text-ink-3 mb-1.5">
              Most Improved (Eval)
            </div>
            <ul className="space-y-1">
              {improvers.map((im) => (
                <li
                  key={im.player.id}
                  className="flex items-center justify-between gap-2 bg-surface-2 border border-line rounded-lg px-3 py-2"
                >
                  <span className="text-xs font-bold text-ink truncate">
                    {im.player.name}
                  </span>
                  <span className="text-sm font-black tabular-nums text-win shrink-0">
                    ▲ +{im.delta.toFixed(1)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </PageShell>
  );
});
