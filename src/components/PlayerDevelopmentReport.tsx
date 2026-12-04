import React, { memo, Suspense, useMemo } from "react";
import { Navigate, useParams } from "react-router-dom";
import { Icons } from "../icons";
import { PageShell } from "./PageShell";
import { ScreenLoader } from "./LoadingScreens";
import { useBackOrFallback } from "../hooks/usePageNav";
import { findPlayerByParam } from "../utils/playerSlug";
import { useTeam, useToast } from "../contexts";
import { EVAL_CATEGORIES, getEvalCategoriesForTeam } from "../constants/ui";
import {
  evalCategoryLabel,
  readEvalCategoryConfig,
  scoredCustomCategories,
} from "../utils/evalCategories";
import { featureEnabled } from "../constants/features";
import { focusAreaDeltas } from "../utils/developmentPlan";
import { currentEvaluationScore100 } from "../utils/evaluationScore";
import { attIsPresent, attIsAbsent } from "../utils/attendance";
import {
  buildSeasonPositionVariety,
  countsTowardStats,
} from "../utils/helpers";

// Chart pieces load lazily from PlayerDevelopmentViz so this eager module
// (imported by modals.tsx) doesn't drag the recharts chunk into the startup
// bundle — same contract as modals.tsx → modals/statTrendViz.
const EvalTrajectoryChart = React.lazy(() =>
  import("./PlayerDevelopmentViz").then((m) => ({
    default: m.EvalTrajectoryChart,
  })),
);
const SeasonStatTrendRow = React.lazy(() =>
  import("./PlayerDevelopmentViz").then((m) => ({
    default: m.SeasonStatTrendRow,
  })),
);
const PositionInningsStrip = React.lazy(() =>
  import("./PlayerDevelopmentViz").then((m) => ({
    default: m.PositionInningsStrip,
  })),
);

// Per-player development one-pager: this season's stat line, evaluation
// (latest grade per category + within-season trend), season-over-season stat
// growth (from archived pastSeasons), attendance, and coach notes. Read-only;
// shareable via Copy and printable. Doubles as the banquet per-kid card.
// Lives at /roster/:playerId/report (see PlayerReportPage below), a routed
// page per the app-wide modals→pages rule.

type Kind = "int" | "dec2" | "dec3" | "pct" | "ip";

const num = (v: any): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

const read = (stats: any, ...keys: string[]): number | undefined => {
  for (const k of keys) {
    const n = num(stats?.[k]);
    if (n !== undefined) return n;
  }
  return undefined;
};

const fmt = (n: number | undefined, kind: Kind): string => {
  if (n === undefined) return "—";
  switch (kind) {
    case "int":
      return Math.round(n).toString();
    case "dec2":
      return n.toFixed(2);
    case "dec3":
      return n > 0 && n < 1 ? n.toFixed(3).replace(/^0/, "") : n.toFixed(3);
    case "pct":
      return `${(n <= 1 ? n * 100 : n).toFixed(1)}%`;
    case "ip":
      return n.toFixed(1);
  }
};

interface Def {
  key: string;
  label: string;
  kind: Kind;
  alts?: string[];
  hi: boolean; // higher is better (for growth delta coloring)
}

const BATTING: Def[] = [
  { key: "avg", label: "AVG", kind: "dec3", hi: true },
  { key: "obp", label: "OBP", kind: "dec3", hi: true },
  { key: "ops", label: "OPS", kind: "dec3", hi: true },
  { key: "h", label: "H", kind: "int", hi: true },
  { key: "hr", label: "HR", kind: "int", hi: true },
  { key: "rbi", label: "RBI", kind: "int", hi: true },
  { key: "sb", label: "SB", kind: "int", hi: true },
  { key: "ab", label: "AB", kind: "int", hi: true },
];

const PITCHING: Def[] = [
  { key: "ip", label: "IP", kind: "ip", alts: ["pIp"], hi: true },
  { key: "era", label: "ERA", kind: "dec2", alts: ["pEra"], hi: false },
  { key: "whip", label: "WHIP", kind: "dec2", alts: ["pWhip"], hi: false },
  { key: "kbb", label: "K/BB", kind: "dec2", alts: ["pKbb"], hi: true },
];

const FIELDING: Def[] = [
  { key: "fpct", label: "FPCT", kind: "dec3", alts: ["fFpct"], hi: true },
  { key: "po", label: "PO", kind: "int", alts: ["fPutouts"], hi: true },
  { key: "a", label: "A", kind: "int", alts: ["fAssists"], hi: true },
  { key: "e", label: "E", kind: "int", alts: ["fErrors"], hi: false },
];

const getStat = (stats: any, d: Def) => read(stats, d.key, ...(d.alts || []));

const StatGrid = memo(
  ({ title, defs, stats }: { title: string; defs: Def[]; stats: any }) => (
    <div>
      <div className="t-eyebrow text-ink-3 mb-1.5">{title}</div>
      <div className="grid grid-cols-4 gap-1.5">
        {defs.map((d) => (
          <div
            key={d.key}
            className="bg-surface-2 border border-line rounded-lg px-1.5 py-1.5 text-center"
          >
            <div className="text-[9px] font-black uppercase tracking-widest text-ink-3">
              {d.label}
            </div>
            <div className="text-sm font-black tabular-nums text-ink mt-0.5">
              {fmt(getStat(stats, d), d.kind)}
            </div>
          </div>
        ))}
      </div>
    </div>
  ),
);

// Per-category latest grade (newest round that graded it) + overall within-season
// trend (first round's overall average vs the latest round's).
const useEvalTrend = (
  evaluationEvents: any[],
  player: any,
  playerId: string,
  categories: any[],
  teamAge?: string,
  extraCategories?: ReadonlyArray<{ id: string; weight: number }>,
  pitchingFormat?: string,
) =>
  useMemo(() => {
    const rounds = (evaluationEvents || [])
      .filter((e: any) => !e?.tryoutSignupId && e?.grades?.[playerId])
      .slice()
      .sort(
        (a: any, b: any) =>
          (a.date || "").localeCompare(b.date || "") ||
          (a.createdAt || 0) - (b.createdAt || 0),
      );
    if (rounds.length === 0) return null;
    const overallOf = (g: any) => {
      // Per-ROUND scoring: a team category the round never carried adds
      // nothing, so old rounds keep their original numbers forever.
      return (
        currentEvaluationScore100(
          g,
          player,
          teamAge,
          null,
          extraCategories,
          pitchingFormat,
        ) ?? undefined
      );
    };
    const first = overallOf(rounds[0].grades[playerId]);
    const last = overallOf(rounds[rounds.length - 1].grades[playerId]);
    // Latest value per category, walking newest-first.
    const latestByCat: Record<string, number> = {};
    for (let i = rounds.length - 1; i >= 0; i--) {
      const g = rounds[i].grades[playerId] || {};
      for (const c of categories) {
        if (latestByCat[c.id] === undefined) {
          const v = num(g[c.id]);
          if (v !== undefined) latestByCat[c.id] = v;
        }
      }
    }
    // Per-round overall score, chronological — feeds the trajectory chart.
    const series = rounds
      .map((r: any) => ({
        date: r.date || "",
        score: overallOf(r.grades[playerId]),
      }))
      .filter((p: any): p is { date: string; score: number } =>
        Number.isFinite(p.score),
      );
    return {
      rounds: rounds.length,
      overallFirst: first,
      overallLast: last,
      delta:
        first !== undefined && last !== undefined ? last - first : undefined,
      latestByCat,
      series,
    };
  }, [
    evaluationEvents,
    player,
    playerId,
    categories,
    teamAge,
    extraCategories,
    pitchingFormat,
  ]);

export const PlayerDevelopmentReport = memo(
  ({
    onBack,
    player,
    team,
    evaluationEvents = [],
    games = [],
    practices = [],
  }: any) => {
    const toast = useToast();
    // A player's report is a HISTORY surface: hidden categories stay in the
    // list so a grade recorded before the hide still shows up.
    // Destructured so the memo's deps are the two stored fields, not the whole
    // team object (a fresh identity on every Firestore snapshot).
    const { evalCategoryOverrides, evalCustomCategories } = team || {};
    const categoryConfig = useMemo(
      () =>
        readEvalCategoryConfig({ evalCategoryOverrides, evalCustomCategories }),
      [evalCategoryOverrides, evalCustomCategories],
    );
    const categories = useMemo(
      () =>
        getEvalCategoriesForTeam(team?.pitchingFormat, categoryConfig, {
          includeHidden: true,
        }),
      [team?.pitchingFormat, categoryConfig],
    );
    const extraCategories = useMemo(
      () => scoredCustomCategories(categoryConfig),
      [categoryConfig],
    );
    const evalTrend = useEvalTrend(
      evaluationEvents,
      player,
      player?.id,
      categories,
      team?.teamAge,
      extraCategories,
      team?.pitchingFormat,
    );

    const pitched = (read(player?.stats, "ip", "pIp") || 0) > 0;
    // Stripped stat display suppresses every chart in the report; the text
    // and table content is identical in both modes.
    const rich = team?.statDisplay !== "stripped";

    const positionInnings = useMemo(
      () =>
        (player?.id &&
          buildSeasonPositionVariety(games).get(player.id)?.byPosition) ||
        null,
      [games, player?.id],
    );
    const gamesWithLines = useMemo(
      () =>
        (games || []).filter(
          (g: any) => countsTowardStats(g) && g?.playerStats?.[player?.id],
        ).length,
      [games, player?.id],
    );

    // Archived per-season development summaries (written by Advance Season).
    // Older archives predate the summary field and simply don't appear here.
    const devSeasons = useMemo(
      () =>
        (Array.isArray(player?.pastSeasons) ? player.pastSeasons : [])
          .filter((s: any) => s?.summary)
          .map((s: any) => ({
            label: s.season || "Past",
            gp: num(s.summary.gamesWithLines),
            att: num(s.summary.attendanceRate),
            evalFirst: num(s.summary.evalFirst100),
            evalLast: num(s.summary.evalLast100),
            positions: num(s.summary.distinctPositions),
          })),
      [player],
    );

    const attendance = useMemo(() => {
      const maps = [
        ...(games || [])
          .filter((g: any) => g.attendance)
          .map((g: any) => g.attendance),
        ...(practices || [])
          .filter((p: any) => p.attendance)
          .map((p: any) => p.attendance),
      ];
      let present = 0;
      let marked = 0;
      for (const m of maps) {
        const v = m[player?.id];
        if (attIsPresent(v)) {
          present++;
          marked++;
        } else if (attIsAbsent(v)) {
          marked++;
        }
      }
      return marked > 0 ? { rate: present / marked, present, marked } : null;
    }, [games, practices, player?.id]);

    // Season-over-season: archived past seasons + the current line as columns.
    const growth = useMemo(() => {
      const past = Array.isArray(player?.pastSeasons) ? player.pastSeasons : [];
      const columns = [
        ...past.map((s: any) => ({
          label: s.season || "Past",
          stats: s.stats || {},
        })),
        {
          label: team?.currentSeason || "Now",
          stats: player?.stats || {},
          current: true,
        },
      ];
      const rows = [
        ...BATTING.slice(0, 3),
        ...(pitched ? PITCHING.slice(1, 3) : []),
      ];
      const prev = past.length ? past[past.length - 1].stats || {} : null;
      return { columns, rows, prev };
    }, [player, team?.currentSeason, pitched]);

    const reportText = useMemo(() => {
      if (!player) return "";
      const lines = [`${player.name} — Development Report`];
      lines.push(
        `${team?.currentSeason || ""} · ${team?.teamAge || ""}`.trim(),
      );
      lines.push("");
      lines.push(
        `Batting: AVG ${fmt(read(player.stats, "avg"), "dec3")} · OPS ${fmt(
          read(player.stats, "ops"),
          "dec3",
        )} · HR ${fmt(read(player.stats, "hr"), "int")} · RBI ${fmt(
          read(player.stats, "rbi"),
          "int",
        )}`,
      );
      if (pitched) {
        lines.push(
          `Pitching: IP ${fmt(read(player.stats, "ip", "pIp"), "ip")} · ERA ${fmt(
            read(player.stats, "era", "pEra"),
            "dec2",
          )} · WHIP ${fmt(read(player.stats, "whip", "pWhip"), "dec2")}`,
        );
      }
      if (evalTrend?.overallLast !== undefined) {
        const arrow =
          evalTrend.delta === undefined
            ? ""
            : evalTrend.delta > 0
              ? ` (▲ +${evalTrend.delta.toFixed(1)})`
              : evalTrend.delta < 0
                ? ` (▼ ${evalTrend.delta.toFixed(1)})`
                : " (→)";
        lines.push(`Eval: ${evalTrend.overallLast.toFixed(0)}/100${arrow}`);
      }
      if (growth.prev) {
        const dAvg =
          (read(player.stats, "avg") || 0) - (read(growth.prev, "avg") || 0);
        const dOps =
          (read(player.stats, "ops") || 0) - (read(growth.prev, "ops") || 0);
        lines.push(
          `Growth vs last season: AVG ${dAvg >= 0 ? "+" : ""}${dAvg.toFixed(
            3,
          )} · OPS ${dOps >= 0 ? "+" : ""}${dOps.toFixed(3)}`,
        );
      }
      if (attendance) {
        lines.push(`Attendance: ${Math.round(attendance.rate * 100)}%`);
      }
      if (player.notes) {
        lines.push("", `Notes: ${player.notes}`);
      }
      return lines.join("\n");
    }, [player, team, pitched, evalTrend, growth, attendance]);

    if (!player) return null;

    const copy = async () => {
      try {
        await navigator.clipboard.writeText(reportText);
        toast.push({ kind: "success", title: "Report copied" });
      } catch {
        toast.push({ kind: "error", title: "Couldn't copy" });
      }
    };

    const deltaCell = (
      cur: number | undefined,
      prev: number | undefined,
      hi: boolean,
    ) => {
      if (cur === undefined || prev === undefined) return null;
      const d = cur - prev;
      if (Math.abs(d) < 1e-9) return <span className="text-ink-3"> →</span>;
      const good = hi ? d > 0 : d < 0;
      return (
        <span className={good ? "text-win" : "text-loss"}>
          {" "}
          {d > 0 ? "▲" : "▼"}
        </span>
      );
    };

    return (
      <PageShell
        eyebrow="Development Report"
        title={player.name}
        onBack={onBack}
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
          {/* Header meta */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-bold text-ink-3">
            {player.number ? (
              <span className="tabular-nums">#{player.number}</span>
            ) : null}
            {player.primaryPosition && <span>{player.primaryPosition}</span>}
            <span>
              {team?.currentSeason || ""} · {team?.teamAge || ""}
            </span>
            <span>
              B/T {player.bats || "R"}/{player.throws || "R"}
            </span>
          </div>

          <StatGrid title="Batting" defs={BATTING} stats={player.stats} />
          {pitched && (
            <StatGrid title="Pitching" defs={PITCHING} stats={player.stats} />
          )}
          <StatGrid title="Fielding" defs={FIELDING} stats={player.stats} />

          {/* In-season batting trajectory from per-game imported lines. The
              component renders nothing when there are under 2 data points. */}
          {rich && gamesWithLines >= 2 && (
            <Suspense fallback={null}>
              <SeasonStatTrendRow games={games} playerId={player.id} />
            </Suspense>
          )}

          {/* Evaluation */}
          <div>
            <div className="t-eyebrow text-ink-3 mb-1.5">Evaluation</div>
            {!evalTrend ? (
              <p className="t-body text-ink-3 italic">
                No evaluations on file.
              </p>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center gap-3">
                  <div className="text-2xl font-black tabular-nums text-ink">
                    {evalTrend.overallLast?.toFixed(0) ?? "—"}
                    <span className="text-sm text-ink-3">/100</span>
                  </div>
                  {evalTrend.delta !== undefined && (
                    <span
                      className={`text-xs font-black ${
                        evalTrend.delta > 0
                          ? "text-win"
                          : evalTrend.delta < 0
                            ? "text-loss"
                            : "text-ink-3"
                      }`}
                    >
                      {evalTrend.delta > 0
                        ? "▲ +"
                        : evalTrend.delta < 0
                          ? "▼ "
                          : "→ "}
                      {evalTrend.delta !== 0
                        ? Math.abs(Math.round(evalTrend.delta))
                        : ""}
                      <span className="text-ink-3 font-bold">
                        {" "}
                        over {evalTrend.rounds}{" "}
                        {evalTrend.rounds === 1 ? "month" : "months"}
                      </span>
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                  {categories.map((c) => (
                    <div
                      key={c.id}
                      className="flex items-center justify-between bg-surface-2 border border-line rounded-lg px-2 py-1.5"
                    >
                      <span className="text-[10px] font-bold uppercase tracking-wide text-ink-3 truncate">
                        {c.label}
                      </span>
                      <span className="text-sm font-black tabular-nums text-ink shrink-0">
                        {evalTrend.latestByCat[c.id] !== undefined
                          ? evalTrend.latestByCat[c.id].toFixed(1)
                          : "—"}
                      </span>
                    </div>
                  ))}
                </div>
                {rich && evalTrend.series.length >= 2 && (
                  <Suspense fallback={null}>
                    <EvalTrajectoryChart series={evalTrend.series} />
                  </Suspense>
                )}
              </div>
            )}
          </div>

          {/* Where the innings actually went this season. */}
          {rich && positionInnings && (
            <div>
              <div className="t-eyebrow text-ink-3 mb-1.5">
                Defensive Innings by Position
              </div>
              <Suspense fallback={null}>
                <PositionInningsStrip byPosition={positionInnings} />
              </Suspense>
            </div>
          )}

          {/* Season-over-season growth */}
          {growth.columns.length > 1 && (
            <div>
              <div className="t-eyebrow text-ink-3 mb-1.5">
                Season-over-Season
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="text-[10px] font-black uppercase tracking-widest text-ink-3">
                      <th className="text-left p-1.5">Stat</th>
                      {growth.columns.map((col: any, i: number) => (
                        <th
                          key={i}
                          className="text-right p-1.5 whitespace-nowrap"
                        >
                          {col.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {growth.rows.map((d) => (
                      <tr key={d.key} className="border-t border-line">
                        <td className="p-1.5 font-bold text-ink-3">
                          {d.label}
                        </td>
                        {growth.columns.map((col: any, i: number) => {
                          const v = getStat(col.stats, d);
                          return (
                            <td
                              key={i}
                              className="p-1.5 text-right tabular-nums font-bold text-ink whitespace-nowrap"
                            >
                              {fmt(v, d.kind)}
                              {col.current &&
                                deltaCell(v, getStat(growth.prev, d), d.hi)}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Year-over-year development, from the summaries Advance Season
              archives (positions, eval growth, attendance). Only renders once
              at least one archived season carries a summary. */}
          {devSeasons.length > 0 && (
            <div>
              <div className="t-eyebrow text-ink-3 mb-1.5">
                Development by Season
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="text-[10px] font-black uppercase tracking-widest text-ink-3">
                      <th className="text-left p-1.5">Season</th>
                      <th className="text-right p-1.5">GP</th>
                      <th className="text-right p-1.5">Attend</th>
                      <th className="text-right p-1.5 whitespace-nowrap">
                        Eval (first → last)
                      </th>
                      <th className="text-right p-1.5">Positions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[
                      ...devSeasons,
                      {
                        label: `${team?.currentSeason || "Now"} (current)`,
                        gp: gamesWithLines || undefined,
                        att: attendance?.rate,
                        evalFirst: evalTrend?.overallFirst,
                        evalLast: evalTrend?.overallLast,
                        positions: positionInnings
                          ? Object.keys(positionInnings).length
                          : undefined,
                      },
                    ].map((row: any, i: number) => (
                      <tr key={i} className="border-t border-line">
                        <td className="p-1.5 font-bold text-ink-3 whitespace-nowrap">
                          {row.label}
                        </td>
                        <td className="p-1.5 text-right tabular-nums font-bold text-ink">
                          {row.gp !== undefined ? row.gp : "—"}
                        </td>
                        <td className="p-1.5 text-right tabular-nums font-bold text-ink">
                          {row.att !== undefined
                            ? `${Math.round(row.att * 100)}%`
                            : "—"}
                        </td>
                        <td className="p-1.5 text-right tabular-nums font-bold text-ink whitespace-nowrap">
                          {row.evalFirst !== undefined &&
                          row.evalLast !== undefined
                            ? `${Math.round(row.evalFirst)} → ${Math.round(row.evalLast)}`
                            : row.evalLast !== undefined
                              ? Math.round(row.evalLast)
                              : "—"}
                        </td>
                        <td className="p-1.5 text-right tabular-nums font-bold text-ink">
                          {row.positions !== undefined ? row.positions : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Attendance + notes */}
          <div className="flex flex-wrap gap-4">
            {attendance && (
              <div>
                <div className="t-eyebrow text-ink-3 mb-1">Attendance</div>
                <div className="text-lg font-black tabular-nums text-ink">
                  {Math.round(attendance.rate * 100)}%
                  <span className="text-[11px] font-bold text-ink-3">
                    {" "}
                    ({attendance.present}/{attendance.marked})
                  </span>
                </div>
              </div>
            )}
          </div>
          {/* Forward-looking development plan (read-only mirror of the
              profile's Development Plan card; edits happen there). */}
          {featureEnabled(team, "development") &&
            (player.health?.status === "out" ||
              player.health?.status === "limited" ||
              (player.devPlan?.focusAreas || []).length > 0 ||
              (player.devPlan?.goals || []).some(
                (g: any) => g.status === "active",
              ) ||
              (player.devPlan?.drillIds || []).length > 0 ||
              (player.devPlan?.checkIns || []).length > 0) && (
              <div>
                <div className="t-eyebrow text-ink-3 mb-1">
                  Development Plan
                </div>
                <div className="t-body text-ink-2 space-y-1">
                  {player.health?.status === "out" && (
                    <p className="font-bold text-loss">
                      Out{player.health?.note ? ` — ${player.health.note}` : ""}
                      {player.health?.expectedReturn
                        ? ` (back ${player.health.expectedReturn})`
                        : ""}
                    </p>
                  )}
                  {player.health?.status === "limited" && (
                    <p className="font-bold text-warnfg">
                      Limited
                      {player.health?.note ? ` — ${player.health.note}` : ""}
                    </p>
                  )}
                  {(player.devPlan?.focusAreas || []).length > 0 && (
                    <p>
                      <span className="font-bold text-ink">Focus:</span>{" "}
                      {(() => {
                        const deltas = focusAreaDeltas(
                          evaluationEvents,
                          player.id,
                          player.devPlan.focusAreas,
                        );
                        return (player.devPlan.focusAreas as string[])
                          .map((id) => {
                            const label = evalCategoryLabel(
                              id,
                              EVAL_CATEGORIES,
                              categoryConfig,
                            );
                            const d = deltas[id as keyof typeof deltas];
                            return d && d.first !== d.last
                              ? `${label} (${d.first}→${d.last})`
                              : label;
                          })
                          .join(", ");
                      })()}
                    </p>
                  )}
                  {(player.devPlan?.goals || []).filter(
                    (g: any) => g.status === "active",
                  ).length > 0 && (
                    <p>
                      <span className="font-bold text-ink">Goals:</span>{" "}
                      {(player.devPlan.goals as any[])
                        .filter((g) => g.status === "active")
                        .map((g) => g.text)
                        .join("; ")}
                    </p>
                  )}
                  {(player.devPlan?.drillIds || []).length > 0 && (
                    <p>
                      <span className="font-bold text-ink">Drills:</span>{" "}
                      {(player.devPlan.drillIds as string[])
                        .map(
                          (id: string) =>
                            (team?.drillLibrary || []).find(
                              (d: any) => d.id === id,
                            )?.name,
                        )
                        .filter(Boolean)
                        .join(", ")}
                    </p>
                  )}
                  {(player.devPlan?.checkIns || []).length > 0 && (
                    <p>
                      <span className="font-bold text-ink">
                        Latest check-in:
                      </span>{" "}
                      {player.devPlan.checkIns[0].date} —{" "}
                      {player.devPlan.checkIns[0].note}
                    </p>
                  )}
                </div>
              </div>
            )}
          {player.notes && (
            <div>
              <div className="t-eyebrow text-ink-3 mb-1">Coach Notes</div>
              <p className="t-body text-ink-2 whitespace-pre-wrap">
                {player.notes}
              </p>
            </div>
          )}
        </div>
      </PageShell>
    );
  },
);

// /roster/:playerId/report — the routed page. Assembles the report's inputs
// from the team context; an unknown player id lands back on the roster.
export const PlayerReportPage = memo(() => {
  const { playerId } = useParams();
  const { team, playersReady } = useTeam();
  const back = useBackOrFallback(playerId ? `/roster/${playerId}` : "/roster");
  const player = findPlayerByParam(playerId, team.players as any[]);
  if (!player) {
    // The roster arrives on its own listener after the app's loading gate
    // clears — an id missing from a list that hasn't landed isn't unknown yet.
    if (playersReady === false) return <ScreenLoader />;
    return <Navigate to="/roster" replace />;
  }
  return (
    <PlayerDevelopmentReport
      onBack={back}
      player={player}
      team={team}
      evaluationEvents={team.evaluationEvents || []}
      games={team.games || []}
      practices={team.practices || []}
    />
  );
});
