import React, { memo, useMemo, useState } from "react";
import { Icons } from "../../icons";
import { useTeam } from "../../contexts";
import { PageShell } from "../../components/PageShell";
import { useBackOrFallback } from "../../hooks/usePageNav";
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

// /awards — auto season awards / superlatives. Each award nominates a winner
// straight from the team's data; the coach can override per award (persisted
// on the team as seasonAwards: { [awardId]: playerId | "__none__" }) and
// print certificates (an in-page view mode, toggled by the footer buttons).
// A routed page per the app-wide modals→pages rule.

// Stat display readers are shared with the season report page; awards
// render missing values as an empty string (the chip is simply omitted).
const read = readStat;
const fmt = formatStatDisplay;

const NONE = "__none__";

export const AwardsPage = memo(() => {
  const { team, updateTeam } = useTeam();
  const back = useBackOrFallback("/");
  // Season awards go to the roster, never to a weekend sub.
  const players: any[] = useMemo(
    () => rosterOnly<any>(team?.players || []),
    [team?.players],
  );
  const games: any[] = useMemo(() => team?.games || [], [team?.games]);
  const practices: any[] = useMemo(
    () => team?.practices || [],
    [team?.practices],
  );
  const evaluationEvents: any[] = useMemo(
    () => team?.evaluationEvents || [],
    [team?.evaluationEvents],
  );
  const isKidPitch =
    typeof team?.pitchingFormat === "string" &&
    team.pitchingFormat.toLowerCase().includes("kid");
  const overrides: Record<string, string> = team?.seasonAwards || {};
  const [showCerts, setShowCerts] = useState(false);

  const nameById = useMemo(() => {
    const m: Record<string, string> = {};
    for (const p of players) m[p.id] = p.name;
    return m;
  }, [players]);

  // Pre-compute the two non-stat awards (eval growth + attendance).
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

  const improver = useMemo(() => {
    const overallOf = (g: any, p: any) =>
      currentEvaluationScore100(
        g,
        p,
        team?.teamAge,
        null,
        extraCategories,
        team?.pitchingFormat,
      ) ?? undefined;
    let best: any = null;
    let bestDelta = 0;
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
      const f = overallOf(rounds[0].grades[p.id], p);
      const l = overallOf(rounds[rounds.length - 1].grades[p.id], p);
      if (f === undefined || l === undefined) continue;
      const d = l - f;
      if (d > bestDelta) {
        bestDelta = d;
        best = p;
      }
    }
    return best
      ? { playerId: best.id, value: `+${bestDelta.toFixed(1)}` }
      : null;
  }, [
    players,
    evaluationEvents,
    team?.teamAge,
    team?.pitchingFormat,
    extraCategories,
  ]);

  const ironman = useMemo(() => {
    const maps = [
      ...games.filter((g) => g.attendance).map((g) => g.attendance),
      ...practices.filter((p) => p.attendance).map((p) => p.attendance),
    ];
    if (maps.length === 0) return null;
    const by: Record<string, { present: number; marked: number }> = {};
    for (const m of maps) {
      for (const [pid, v] of Object.entries(m)) {
        if (!by[pid]) by[pid] = { present: 0, marked: 0 };
        if (attIsPresent(v)) {
          by[pid].present++;
          by[pid].marked++;
        } else if (attIsAbsent(v)) by[pid].marked++;
      }
    }
    // Winner: most events attended among those who never missed.
    let best: string | null = null;
    let bestMarked = 0;
    for (const [pid, c] of Object.entries(by)) {
      if (
        c.marked >= Math.min(3, maps.length) &&
        c.present === c.marked &&
        c.marked > bestMarked
      ) {
        best = pid;
        bestMarked = c.marked;
      }
    }
    return best
      ? { playerId: best, value: `${bestMarked}/${bestMarked}` }
      : null;
  }, [games, practices]);

  interface Award {
    id: string;
    label: string;
    // `tiedWith`: the other players level on the winning number, so the coach
    // can see the auto pick was a tie-break and choose between them.
    auto: { playerId: string; value: string; tiedWith?: string } | null;
  }

  // The shared leader rule (utils/statLeaders.ts): a winner has to have a
  // real sample behind the number, so a roster with no stats yet has no
  // winners — and no certificates to print.
  const gamesPlayed = useMemo(() => teamGamesPlayed(games), [games]);
  const leaderBy = (
    get: (s: any) => number | undefined,
    hi: boolean,
    kind: StatDisplayKind,
    qualifier: LeaderQualifier,
  ): Award["auto"] => {
    const lead = statLeader(players, { get, hi, qualifier }, gamesPlayed);
    if (!lead) return null;
    const [first, ...rest] = lead.players;
    return {
      playerId: first.id,
      value: fmt(lead.value, kind),
      ...(rest.length ? { tiedWith: leaderNames(rest) } : {}),
    };
  };

  const awards: Award[] = useMemo(() => {
    const list: Award[] = [
      {
        id: "topHitter",
        label: "Top Hitter (OPS)",
        auto: leaderBy((s) => read(s, "ops"), true, "dec3", "pa"),
      },
      {
        id: "rbiLeader",
        label: "RBI Leader",
        auto: leaderBy((s) => read(s, "rbi"), true, "int", "count"),
      },
      {
        id: "speedster",
        label: "Speedster (SB)",
        auto: leaderBy((s) => read(s, "sb"), true, "int", "count"),
      },
      {
        id: "hustle",
        label: "Hustle (QAB%)",
        auto: leaderBy((s) => read(s, "qab"), true, "pct", "pa"),
      },
      {
        id: "ironGlove",
        label: "Golden Glove (FPCT)",
        auto: leaderBy(
          (s) => read(s, "fFpct", "fpct"),
          true,
          "dec3",
          "chances",
        ),
      },
      { id: "mostImproved", label: "Most Improved", auto: improver },
      { id: "ironman", label: "Iron Man (Attendance)", auto: ironman },
    ];
    if (isKidPitch) {
      list.splice(5, 0, {
        id: "ace",
        label: "Ace (ERA)",
        auto: leaderBy((s) => read(s, "pEra", "era"), false, "dec2", "ip"),
      });
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [players, improver, ironman, isKidPitch, gamesPlayed]);

  // Resolve each award's winner: coach override wins, else the auto nominee.
  const resolved = awards.map((a) => {
    const ov = overrides[a.id];
    let winnerId: string | null;
    if (ov === NONE) winnerId = null;
    else if (ov) winnerId = ov;
    else winnerId = a.auto?.playerId || null;
    return { ...a, winnerId, isOverridden: ov !== undefined };
  });

  const setOverride = (awardId: string, value: string) => {
    const next = { ...(team?.seasonAwards || {}) };
    if (value === "")
      delete next[awardId]; // back to auto
    else next[awardId] = value;
    updateTeam?.({ seasonAwards: next });
  };

  const winners = resolved.filter((r) => r.winnerId);

  return (
    <PageShell
      eyebrow={showCerts ? "Certificates" : "Season Awards"}
      title={`${team?.currentSeason || "Season"} Awards`}
      onBack={back}
      actions={
        <div className="flex items-center gap-2">
          {showCerts ? (
            <>
              <button
                type="button"
                onClick={() => setShowCerts(false)}
                className="tap-h px-4 py-2 text-xs font-black uppercase tracking-widest border border-line rounded-lg text-ink hover:bg-surface-2 transition-colors"
              >
                Award List
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="tap-h px-4 py-2 text-xs font-black uppercase tracking-widest text-white rounded-lg shadow-md inline-flex items-center gap-1.5"
                style={{ backgroundColor: "var(--team-primary)" }}
              >
                <Icons.Printer className="w-4 h-4" /> Print
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setShowCerts(true)}
              disabled={winners.length === 0}
              className="tap-h px-4 py-2 text-xs font-black uppercase tracking-widest text-white rounded-lg shadow-md inline-flex items-center gap-1.5 disabled:opacity-50"
              style={{ backgroundColor: "var(--team-primary)" }}
            >
              <Icons.FileText className="w-4 h-4" /> Certificates
            </button>
          )}
        </div>
      }
    >
      <div className="cc-card p-5">
        {showCerts ? (
          <div className="space-y-3">
            {winners.length === 0 ? (
              <p className="t-body text-ink-3 italic">No award winners yet.</p>
            ) : (
              winners.map((w) => (
                <div
                  key={w.id}
                  className="border-2 rounded-xl p-5 text-center"
                  style={{ borderColor: "var(--team-primary)" }}
                >
                  <div className="t-eyebrow text-ink-3">
                    Certificate of Achievement
                  </div>
                  <div
                    className="text-lg font-extrabold tracking-tight mt-1"
                    style={{ color: "var(--team-ink)" }}
                  >
                    {w.label}
                  </div>
                  <div className="text-2xl font-black text-ink mt-2">
                    {nameById[w.winnerId as string] || "—"}
                  </div>
                  <div className="text-[11px] font-bold uppercase tracking-widest text-ink-3 mt-2">
                    {team?.name || "Team"} · {team?.currentSeason || ""}
                  </div>
                </div>
              ))
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <p className="t-meta text-ink-3 mb-1">
              Winners are auto-picked from your season data. Override any award
              with the dropdown — your picks are saved.
            </p>
            {resolved.map((a) => (
              <div
                key={a.id}
                className="flex items-center gap-2 bg-surface-2 border border-line rounded-lg px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[10px] font-black uppercase tracking-widest text-ink-3">
                    {a.label}
                    {a.auto?.value ? (
                      <span className="ml-1 text-ink-3 normal-case tracking-normal">
                        · {a.auto.value}
                      </span>
                    ) : null}
                  </div>
                  <div className="text-sm font-bold text-ink truncate">
                    {a.winnerId ? nameById[a.winnerId] || "—" : "No winner"}
                    {a.isOverridden && (
                      <span className="ml-1.5 text-[9px] font-black uppercase tracking-widest text-ink-3">
                        (override)
                      </span>
                    )}
                  </div>
                  {!a.isOverridden && a.auto?.tiedWith && (
                    <div className="text-[11px] font-medium text-ink-3">
                      Tied with {a.auto.tiedWith} — pick one to settle it.
                    </div>
                  )}
                </div>
                <select
                  value={overrides[a.id] ?? ""}
                  onChange={(e) => setOverride(a.id, e.target.value)}
                  className="shrink-0 text-xs font-bold bg-surface border border-line rounded-lg px-2 py-1.5 outline-none focus:ring-2 focus:ring-[var(--team-primary)] max-w-[45%]"
                  aria-label={`Winner for ${a.label}`}
                >
                  <option value="">
                    Auto
                    {a.auto
                      ? ` (${nameById[a.auto.playerId] || "—"})`
                      : " (none)"}
                  </option>
                  {players.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                  <option value={NONE}>No winner</option>
                </select>
              </div>
            ))}
          </div>
        )}
      </div>
    </PageShell>
  );
});
