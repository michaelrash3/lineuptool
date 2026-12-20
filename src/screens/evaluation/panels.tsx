// The eval sub-panels extracted from EvaluationTab
// (docs/EVALUATIONS-AUDIT.md finding 3.4): the round insights strip, the
// two-round comparison view and the grade chip row. Each is a leaf component
// used only from EvaluationTab; grouped here to share one import set.
import { memo, useMemo, useState } from "react";

import { Icons } from "../../icons";
import { EVAL_SCALE_LABELS, type EvalCategory } from "../../constants/ui";
import {
  avgUniversal,
  computeFlags,
  fmtDelta,
  type EvalRound,
} from "../../utils/evalScoring";
import type { EvalCategoryConfig } from "../../utils/evalCategories";
import type { Player } from "../../types";

interface InsightsPanelProps {
  rounds: EvalRound[];
  players: Player[];
  activeCategories: EvalCategory[];
  // The team's category configuration, so the per-player averages below count
  // this team's own categories. Omitted ⇒ stock behavior, unchanged.
  categoryConfig?: EvalCategoryConfig | null;
  onPlayerClick: (playerId: string) => void;
}

export const InsightsPanel = memo(
  ({
    rounds,
    players,
    activeCategories,
    categoryConfig,
    onPlayerClick,
  }: InsightsPanelProps) => {
    const flags = useMemo(
      () => computeFlags(rounds, players, activeCategories, categoryConfig),
      [rounds, players, activeCategories, categoryConfig],
    );
    if (rounds.length < 2) return null;
    const hasAny =
      flags.standouts.length ||
      flags.regressions.length ||
      flags.categoryDrops.length;
    if (!hasAny) return null;
    return (
      <div className="px-1 py-4 border-b border-line flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <span className="t-eyebrow">Round-Over-Round Insights</span>
          <span className="text-[10px] font-bold text-ink-3">
            {rounds[0].label || rounds[0].date} vs{" "}
            {rounds[1].label || rounds[1].date}
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {flags.standouts.length > 0 && (
            <div className="border-l-2 border-win pl-3 py-0.5">
              <div className="t-eyebrow text-win mb-2.5 flex items-center gap-1.5">
                <Icons.ChevronUp className="w-3 h-3" /> Standouts
              </div>
              <ul className="space-y-1.5">
                {flags.standouts.map((s) => (
                  <li
                    key={`std-${s.player.id}`}
                    className="flex items-center justify-between text-sm"
                  >
                    <button
                      type="button"
                      onClick={() => onPlayerClick(s.player.id)}
                      className="t-body-bold text-win hover:underline text-left truncate"
                    >
                      {s.player.name}
                    </button>
                    <span className="t-stat-num-sm text-win tabular-nums">
                      {fmtDelta(s.delta)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {flags.regressions.length > 0 && (
            <div className="border-l-2 border-loss pl-3 py-0.5">
              <div className="t-eyebrow text-loss mb-2.5 flex items-center gap-1.5">
                <Icons.ChevronDown className="w-3 h-3" /> Regressions
              </div>
              <ul className="space-y-1.5">
                {flags.regressions.map((r) => (
                  <li
                    key={`reg-${r.player.id}`}
                    className="flex items-center justify-between text-sm"
                  >
                    <button
                      type="button"
                      onClick={() => onPlayerClick(r.player.id)}
                      className="t-body-bold text-loss hover:underline text-left truncate"
                    >
                      {r.player.name}
                    </button>
                    <span className="t-stat-num-sm text-loss tabular-nums">
                      {fmtDelta(r.delta)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        {flags.categoryDrops.length > 0 && (
          <div className="border-l-2 border-warnfg pl-3 py-0.5">
            <div className="t-eyebrow text-warnfg mb-2.5 flex items-center gap-1.5">
              <Icons.Alert className="w-3 h-3" /> Category Drops (-2 or more)
            </div>
            <ul className="space-y-1.5">
              {flags.categoryDrops.map((d, i) => (
                <li
                  key={`drop-${d.player.id}-${d.category.id}-${i}`}
                  className="flex items-center justify-between text-sm flex-wrap gap-2"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => onPlayerClick(d.player.id)}
                      className="t-body-bold text-warnfg hover:underline text-left truncate"
                    >
                      {d.player.name}
                    </button>
                    <span className="t-eyebrow text-warnfg">
                      {d.category.label}
                    </span>
                  </span>
                  <span className="t-stat-num-sm text-warnfg tabular-nums">
                    {d.from} → {d.to}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  },
);

// Side-by-side round comparison view. Lists every player with the per-category
// delta between two saved rounds (left = older, right = newer). Chrome-
// agnostic content — the routed /evaluation/compare page (EvalComparePage)
// wraps it in PageShell; converted from an A11yDialog overlay per the
// app-wide modals→pages rule.
interface RoundComparisonViewProps {
  rounds: EvalRound[];
  players: Player[];
  activeCategories: EvalCategory[];
  categoryConfig?: EvalCategoryConfig | null;
  onPlayerClick: (playerId: string) => void;
}

export const RoundComparisonView = memo(
  ({
    rounds,
    players,
    activeCategories,
    categoryConfig,
    onPlayerClick,
  }: RoundComparisonViewProps) => {
    const [leftId, setLeftId] = useState(rounds[1]?.id || "");
    const [rightId, setRightId] = useState(rounds[0]?.id || "");
    const left = rounds.find((r: EvalRound) => r.id === leftId);
    const right = rounds.find((r: EvalRound) => r.id === rightId);
    return (
      <div className="cc-card overflow-hidden">
        <div className="px-6 py-3 border-b border-line flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 flex-1 min-w-[200px]">
            <span className="t-eyebrow shrink-0">From:</span>
            <select
              value={leftId}
              onChange={(e) => setLeftId(e.target.value)}
              className="flex-1 text-xs font-bold border border-line bg-surface text-ink px-3 py-2 rounded-lg cursor-pointer outline-none"
            >
              {rounds.map((r: EvalRound) => (
                <option key={r.id} value={r.id}>
                  {r.label || r.date} — {r.date}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 flex-1 min-w-[200px]">
            <span className="t-eyebrow shrink-0">To:</span>
            <select
              value={rightId}
              onChange={(e) => setRightId(e.target.value)}
              className="flex-1 text-xs font-bold border border-line bg-surface text-ink px-3 py-2 rounded-lg cursor-pointer outline-none"
            >
              {rounds.map((r: EvalRound) => (
                <option key={r.id} value={r.id}>
                  {r.label || r.date} — {r.date}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="overflow-auto flex-1">
          <table className="w-full text-left border-collapse text-sm whitespace-nowrap">
            <thead className="bg-app sticky top-0 z-10">
              <tr>
                <th className="p-3 t-eyebrow text-left w-48 sticky left-0 bg-app z-20 border-r border-line">
                  Player
                </th>
                {activeCategories.map((cat: EvalCategory) => (
                  <th key={cat.id} className="p-3 t-eyebrow text-center">
                    {cat.label}
                  </th>
                ))}
                <th className="p-3 t-eyebrow text-center bg-surface-2 border-l border-line">
                  Avg Δ
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {players.map((p: Player) => {
                const lg = left?.grades?.[p.id];
                const rg = right?.grades?.[p.id];
                const la = avgUniversal(lg, categoryConfig);
                const ra = avgUniversal(rg, categoryConfig);
                const avgDelta = la != null && ra != null ? ra - la : null;
                return (
                  <tr key={p.id} className="hover:bg-surface-2">
                    <td className="p-3 sticky left-0 bg-surface z-10 border-r border-line max-w-[200px]">
                      <button
                        type="button"
                        onClick={() => onPlayerClick(p.id)}
                        className="t-body-bold text-ink hover:text-team-primary uppercase tracking-tight text-left truncate"
                      >
                        {p.name}
                      </button>
                    </td>
                    {activeCategories.map((cat: EvalCategory) => {
                      const v1 = Number(lg?.[cat.id]);
                      const v2 = Number(rg?.[cat.id]);
                      const has1 = Number.isFinite(v1);
                      const has2 = Number.isFinite(v2);
                      const delta = has1 && has2 ? v2 - v1 : null;
                      return (
                        <td key={cat.id} className="p-2 text-center">
                          <div className="flex flex-col items-center leading-none gap-0.5">
                            <span className="text-sm font-black text-ink tabular-nums">
                              {has2 ? v2 : "—"}
                            </span>
                            {delta != null && delta !== 0 && (
                              <span
                                className={`text-[10px] font-black tabular-nums ${
                                  delta > 0 ? "text-win" : "text-loss"
                                }`}
                              >
                                {fmtDelta(delta)}
                              </span>
                            )}
                          </div>
                        </td>
                      );
                    })}
                    <td className="p-2 text-center bg-app border-l border-line">
                      <span
                        className={`text-sm font-black tabular-nums ${
                          avgDelta == null
                            ? "text-ink-3"
                            : avgDelta > 0
                              ? "text-win"
                              : avgDelta < 0
                                ? "text-loss"
                                : "text-ink-3"
                        }`}
                      >
                        {avgDelta != null ? fmtDelta(avgDelta) : "—"}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  },
);

export const GradeChipRow = memo(
  ({
    value,
    onChange,
    ariaLabel,
  }: {
    value?: number;
    onChange: (n: number) => void;
    ariaLabel: string;
  }) => (
    <div
      className="flex items-center gap-1"
      role="radiogroup"
      aria-label={ariaLabel}
    >
      {[1, 2, 3, 4, 5].map((n) => {
        const isActive = n === value;
        const label = EVAL_SCALE_LABELS[n - 1];
        return (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={isActive}
            onClick={() => onChange(n)}
            title={`${n} — ${label}`}
            aria-label={`${ariaLabel}: ${n} — ${label}`}
            className="flex items-center justify-center w-8 h-8 rounded-md border text-xs font-black tabular-nums transition-all"
            style={
              isActive
                ? {
                    backgroundColor: "var(--team-primary)",
                    color: "var(--team-on-primary)",
                    borderColor: "var(--team-primary)",
                  }
                : {
                    backgroundColor: "var(--surface)",
                    color: "var(--ink-2)",
                    borderColor: "var(--line)",
                  }
            }
          >
            {n}
          </button>
        );
      })}
    </div>
  ),
);
