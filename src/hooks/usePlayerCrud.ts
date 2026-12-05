import { useCallback } from "react";
import type { Firestore } from "firebase/firestore";
import { blankStats, genId, slimGame } from "../utils/helpers";
import { saveEvalRound } from "../utils/evalRounds";
import { stableStringify } from "../utils/teamEntityDocs";
import type {
  ConfirmContextValue,
  EvaluationEvent,
  Game,
  Player,
  ToastContextValue,
  Tournament,
} from "../types";
import type { TeamArrayUpdate } from "../utils/teamArrayUpdates";

// Roster/player CRUD extracted from App.tsx's TeamProvider. Pure persistence
// (add/update/remove a player) with no engine or UI-bridge coupling — writes
// through the injected updateTeamArrays (narrow per-op Firestore writes so
// concurrent edits by two coaches can't clobber each other), mirroring
// useGameCrud.
interface UsePlayerCrudArgs {
  // Ref to the freshest team (see TeamProvider.teamDataRef): callbacks
  // read it at call time so their identities survive Firestore snapshots.
  teamDataRef: React.MutableRefObject<any>;
  updateTeamArrays: (input: TeamArrayUpdate | TeamArrayUpdate[]) => void;
  toast: ToastContextValue;
  confirm: ConfirmContextValue["confirm"];
  // Subcollection handles for the removePlayer eval-grade strip — eval rounds
  // live per-author in evalRounds (finding-3.1). Optional so non-provider
  // callers (tests) can omit them; without them the grade strip is skipped.
  db?: Firestore;
  appId?: string;
  teamId?: string | null;
}

// The record a brand-new roster player starts as (addPlayer / addPlayers).
// Structural equality for the undo below ("is this field still exactly what
// the removal left?"). Key order is ignored: one side may be a Firestore
// snapshot and the other a locally spread object.
const sameValue = (a: unknown, b: unknown): boolean =>
  stableStringify(a) === stableStringify(b);

const newPlayerRecord = (form: any) => ({
  id: form.id || genId("p"),
  name: String(form.name || "").trim(),
  number: form.number || "",
  bats: form.bats || "R",
  throws: form.throws || "R",
  present: true,
  restrictions: [],
  // Catcher is just "C" in this list — a new player isn't a catcher until the
  // coach adds C to their comfortable positions.
  comfortablePositions: Array.isArray(form.comfortablePositions)
    ? form.comfortablePositions
    : [],
  stats: blankStats(),
  pitching: { recentPitches: 0, lastPitchDate: null },
  // Scheduled-absence dates (ISO yyyy-mm-dd), managed on the profile.
  absences: [],
});

export const usePlayerCrud = ({
  teamDataRef,
  updateTeamArrays,
  toast,
  confirm,
  db,
  appId,
  teamId,
}: UsePlayerCrudArgs) => {
  const addPlayer = useCallback(
    (form: any) => {
      const newPlayer = newPlayerRecord(form);
      updateTeamArrays({ op: "append", key: "players", entries: [newPlayer] });
      return newPlayer.id;
    },
    [updateTeamArrays],
  );

  // Several players in ONE write (a pasted roster). Same new-player shape as
  // addPlayer.
  const addPlayers = useCallback(
    (forms: Array<{ name: string; number?: string }>) => {
      const entries = (forms || [])
        .filter((f) => f && String(f.name || "").trim())
        .map(newPlayerRecord);
      if (entries.length === 0) return 0;
      updateTeamArrays({ op: "append", key: "players", entries });
      return entries.length;
    },
    [updateTeamArrays],
  );

  // Add a tournament sub (guest player). Same players array as everyone else
  // — the isSub flag plus the tournament attachment are what keep them off
  // the season roster and out of every season-long readout. Deliberately
  // skips the roster cap and the roster lock: a borrowed weekend arm is not
  // a roster add, which is the whole point of the flow.
  const addSubPlayer = useCallback(
    (
      tournamentId: string,
      form: {
        name?: string;
        number?: string;
        bats?: string;
        throws?: string;
        comfortablePositions?: string[];
        primaryPosition?: string;
      },
    ): string | null => {
      const name = String(form.name ?? "").trim();
      if (!name || !tournamentId) {
        toast.push({
          kind: "warn",
          title: "Missing info",
          message: "A sub needs a name and a tournament to play in.",
        });
        return null;
      }
      const id = genId("p");
      const newPlayer: Player = {
        id,
        name,
        number: form.number || "",
        bats: form.bats || "R",
        throws: form.throws || "R",
        present: true,
        restrictions: [],
        comfortablePositions: Array.isArray(form.comfortablePositions)
          ? form.comfortablePositions
          : [],
        primaryPosition: form.primaryPosition || "",
        stats: blankStats(),
        pitching: { recentPitches: 0, lastPitchDate: null },
        absences: [],
        isSub: true,
        subTournamentIds: [tournamentId],
      };
      updateTeamArrays({ op: "append", key: "players", entries: [newPlayer] });
      return id;
    },
    [updateTeamArrays, toast],
  );

  const updatePlayer = useCallback(
    (id: any, updates: any) => {
      updateTeamArrays({
        op: "mapEntries",
        key: "players",
        map: (items: Player[]) =>
          items.map((p) => (p.id === id ? { ...p, ...updates } : p)),
      });
    },
    [updateTeamArrays],
  );

  const updatePlayerNested = useCallback(
    (id: any, key: any, updates: any) => {
      updateTeamArrays({
        op: "mapEntries",
        key: "players",
        map: (items: Player[]) =>
          items.map((p) =>
            p.id === id
              ? { ...p, [key]: { ...((p as any)[key] || {}), ...updates } }
              : p,
          ),
      });
    },
    [updateTeamArrays],
  );

  // `copy` lets a caller restate the confirm for a non-roster removal (the
  // tournament-sub flow) — the cascade below is identical either way, so the
  // wording is the only thing that differs.
  const removePlayer = useCallback(
    async (
      id: any,
      copy?: { title?: string; message?: string; confirmLabel?: string },
    ) => {
      const ok = await confirm({
        title: copy?.title || "Remove player?",
        message:
          copy?.message ||
          "Removes them from the roster, lineups, attendance, and eval grades. You can undo right after.",
        confirmLabel: copy?.confirmLabel || "Remove",
        danger: true,
      });
      if (!ok) return;

      // Remember the pre-delete shapes for Undo. A mistap here cascades
      // through games / batting orders / attendance / pitch counts / eval
      // grades — a partial restore (just the roster row) would still leave
      // the player absent from the rest, so Undo has to put all of them back.
      // They are a REFERENCE for what this removal took out, never something
      // Undo writes back whole (see the Undo handler).
      const prevPlayers = teamDataRef.current.players;
      const prevGames = teamDataRef.current.games || [];
      const prevEvents = teamDataRef.current.evaluationEvents || [];
      const prevTournaments: Tournament[] =
        teamDataRef.current.tournaments || [];
      const removedPlayer = prevPlayers.find((p: any) => p.id === id);
      // Tournament pitch plans reference players by id — a removed player
      // must leave every plan too, or the entry lingers invisibly (the plan
      // panel filters unknown ids rather than rendering them).
      const touchesTournaments = prevTournaments.some((t) =>
        Object.values(t.pitchPlan || {}).some((entries) =>
          (entries || []).some((e) => e.playerId === id),
        ),
      );
      const stripFromTournament = (t: Tournament): Tournament => {
        if (!t.pitchPlan) return t;
        const pitchPlan: NonNullable<Tournament["pitchPlan"]> = {};
        let changed = false;
        for (const [gameId, entries] of Object.entries(t.pitchPlan)) {
          const kept = (entries || []).filter((e) => e.playerId !== id);
          if (kept.length !== (entries || []).length) changed = true;
          if (kept.length > 0) pitchPlan[gameId] = kept;
        }
        if (!changed) return t;
        if (Object.keys(pitchPlan).length === 0) {
          const { pitchPlan: _drop, ...rest } = t;
          return rest;
        }
        return { ...t, pitchPlan };
      };

      // Strip the player out of every shape that holds player references.
      const stripFromInning = (inning: any) => {
        if (!inning || typeof inning !== "object") return inning;
        const out: Record<string, any> = {};
        for (const pos in inning) {
          if (pos === "BENCH") {
            out.BENCH = (inning.BENCH || []).filter(
              (p: any) => p && p.id !== id,
            );
          } else {
            const slot = inning[pos];
            out[pos] = slot && slot.id === id ? null : slot;
          }
        }
        return out;
      };

      const stripFromGame = (g: any) => {
        const next = { ...g };
        if (Array.isArray(g.lineup))
          next.lineup = g.lineup.map(stripFromInning);
        if (Array.isArray(g.originalLineup))
          next.originalLineup = g.originalLineup.map(stripFromInning);
        if (Array.isArray(g.battingLineup))
          next.battingLineup = g.battingLineup.filter(
            (p: any) => p && p.id !== id,
          );
        if (g.attendance && id in g.attendance) {
          const { [id]: _dropAtt, ...rest } = g.attendance;
          next.attendance = rest;
        }
        if (g.pitchCounts && id in g.pitchCounts) {
          const { [id]: _dropPc, ...rest } = g.pitchCounts;
          next.pitchCounts = rest;
        }
        // Standalone week-planner plans live on the game itself
        // (game.pitchPlan) — strip the removed player there too, mirroring the
        // tournament pitchPlan strip below, or their plan entry lingers
        // invisibly and keeps folding into cross-game rest math. null (not
        // absent) is the "plan cleared" write shape. prevGames above carries
        // the pre-strip plan, which is what Undo puts back.
        if (Array.isArray(g.pitchPlan)) {
          const kept = g.pitchPlan.filter((e: any) => e?.playerId !== id);
          if (kept.length !== g.pitchPlan.length)
            next.pitchPlan = kept.length > 0 ? kept : null;
        }
        return next;
      };

      const stripFromEvent = (ev: any) => {
        if (!ev?.grades || !(id in ev.grades)) return ev;
        const { [id]: _dropG, ...rest } = ev.grades;
        return { ...ev, grades: rest };
      };

      // One op list → one merged updateDoc, so the roster row and every
      // reference to it disappear atomically. Eval grades live per-doc in the
      // evalRounds subcollection — never in this shared-doc write (writing
      // teamDataRef.current.evaluationEvents back would resurrect scoped rounds onto the
      // team doc and recreate the dropped legacy field, which the rules now
      // reject).
      updateTeamArrays([
        { op: "removeById", key: "players", id },
        {
          op: "mapEntries",
          key: "games",
          map: (items: Game[]) => items.map(stripFromGame),
        },
        ...(touchesTournaments
          ? [
              {
                op: "mapEntries",
                key: "tournaments",
                map: (items: Tournament[]) => items.map(stripFromTournament),
              } as const,
            ]
          : []),
      ]);
      if (db && appId && teamId) {
        // Per-doc grade strip, best-effort hygiene: the rules let the head
        // update any round but an assistant only their own, so a failure here
        // (assistant removing a player graded by someone else) is swallowed —
        // the orphaned grades are keyed by a now-unused player id and never
        // surface anywhere.
        for (const ev of prevEvents as EvaluationEvent[]) {
          const stripped = stripFromEvent(ev);
          if (stripped !== ev) {
            void saveEvalRound(db, appId, teamId, stripped).catch(() => {});
          }
        }
      }

      toast.push({
        kind: "success",
        title: "Player removed",
        message: removedPlayer
          ? `${removedPlayer.name} removed. Tap Undo to restore.`
          : "Tap Undo to restore.",
        duration: 10000,
        action: {
          label: "Undo",
          // Undo puts back WHAT THIS REMOVAL TOOK OUT, onto the team as it is
          // when the coach taps it — never the pre-delete arrays. It used to
          // write those back whole, and the toast stays up for ten seconds:
          // a player another coach added in that window was deleted (absent
          // from the snapshot reads as "removed"), a score entered since was
          // reverted, a game added since was dropped. So, per entity:
          //   - the roster row is re-added if it is still gone;
          //   - in each game that still exists, a field the removal changed
          //     goes back to its pre-delete value ONLY while it still holds
          //     exactly what the removal left (nobody has edited it since),
          //     and the player's own attendance / pitch-count entry is
          //     re-added on its own — never the whole map;
          //   - tournament pitch plans and eval grades the same way.
          // Anything created, deleted or edited since is left alone.
          onClick: () => {
            const now = teamDataRef.current || {};
            const nowGames: Game[] = now.games || [];
            const ops: TeamArrayUpdate[] = [];

            if (
              removedPlayer &&
              !(now.players || []).some((p: Player) => p.id === id)
            ) {
              ops.push({
                op: "append",
                key: "players",
                entries: [removedPlayer as Player],
              });
            }

            const gameBefore = new Map<string, any>(
              (prevGames as Game[]).map((g) => [g.id, g]),
            );
            const restoreInGame = (g: any) => {
              const before = gameBefore.get(g.id);
              if (!before) return g; // added since: never touched
              const stripped = stripFromGame(before);
              // "Still what the removal left" is judged in the STORED shape:
              // games are slimmed on their way to Firestore, so the copy on
              // screen now may spell a lineup slot differently from the
              // pre-delete object this closure captured.
              const left = slimGame(stripped) as Record<string, unknown>;
              const held = slimGame(g) as Record<string, unknown>;
              let next = g;
              for (const field of [
                "lineup",
                "originalLineup",
                "battingLineup",
                "pitchPlan",
              ]) {
                // Not changed by the removal, or changed again since.
                if (sameValue(stripped[field], before[field])) continue;
                if (!sameValue(held[field], left[field])) continue;
                next = { ...next, [field]: before[field] };
              }
              for (const field of ["attendance", "pitchCounts"]) {
                const had = before[field];
                if (!had || !(id in had)) continue;
                const current = g[field] || {};
                if (id in current) continue;
                next = { ...next, [field]: { ...current, [id]: had[id] } };
              }
              return next;
            };
            if (nowGames.some((g) => restoreInGame(g) !== g)) {
              ops.push({
                op: "mapEntries",
                key: "games",
                map: (items: Game[]) => items.map(restoreInGame),
              });
            }

            if (touchesTournaments) {
              const tournamentBefore = new Map(
                prevTournaments.map((t) => [t.id, t]),
              );
              const liveGameIds = new Set(nowGames.map((g) => g.id));
              const restoreInTournament = (t: Tournament): Tournament => {
                const before = tournamentBefore.get(t.id);
                if (!before?.pitchPlan) return t;
                const pitchPlan = { ...(t.pitchPlan || {}) };
                let changed = false;
                for (const [gameId, entries] of Object.entries(
                  before.pitchPlan,
                )) {
                  const all = entries || [];
                  const without = all.filter((e) => e.playerId !== id);
                  if (without.length === all.length) continue;
                  // The game was deleted since, or its plan re-made.
                  if (!liveGameIds.has(gameId)) continue;
                  if (!sameValue(t.pitchPlan?.[gameId] || [], without))
                    continue;
                  pitchPlan[gameId] = all;
                  changed = true;
                }
                return changed ? { ...t, pitchPlan } : t;
              };
              const nowTournaments: Tournament[] = now.tournaments || [];
              if (nowTournaments.some((t) => restoreInTournament(t) !== t)) {
                ops.push({
                  op: "mapEntries",
                  key: "tournaments",
                  map: (items: Tournament[]) => items.map(restoreInTournament),
                });
              }
            }

            if (ops.length > 0) updateTeamArrays(ops);

            if (db && appId && teamId) {
              // Put the player's grades back per-doc (same permission scope
              // as the strip above — best-effort for non-authored rounds):
              // onto the round AS IT IS NOW, so grades entered for other
              // players since the removal are kept. A round deleted since
              // stays deleted.
              const nowEvents: EvaluationEvent[] = now.evaluationEvents || [];
              for (const ev of prevEvents as EvaluationEvent[]) {
                if (!ev?.grades || !(id in ev.grades)) continue;
                const current = nowEvents.find((e) => e.id === ev.id);
                if (!current) continue;
                if (current.grades && id in current.grades) continue;
                void saveEvalRound(db, appId, teamId, {
                  ...current,
                  grades: { ...(current.grades || {}), [id]: ev.grades[id] },
                }).catch(() => {});
              }
            }
          },
        },
      } as any);
    },
    [teamDataRef, updateTeamArrays, toast, confirm, db, appId, teamId],
  );

  // Bring a sub the team has used before into another tournament. Reusing the
  // record is the whole point: stats and — critically — the pitching log live
  // on the player, so minting a second row for the same kid would hand the
  // rest rules a fresh arm and under-count a real workload across weekends.
  // Idempotent, so a double-tap can't duplicate the attachment.
  const addSubToTournament = useCallback(
    (id: string, tournamentId: string) => {
      if (!id || !tournamentId) return;
      const player = (teamDataRef.current.players || []).find(
        (p: Player) => p.id === id,
      );
      if (!player) return;
      const current = Array.isArray(player.subTournamentIds)
        ? player.subTournamentIds
        : [];
      if (current.includes(tournamentId)) return;
      updateTeamArrays({
        op: "mapEntries",
        key: "players",
        map: (items: Player[]) =>
          items.map((p) =>
            p.id === id
              ? {
                  ...p,
                  // Re-flag defensively: a record that lost isSub somehow
                  // would otherwise be silently promoted onto the roster.
                  isSub: true,
                  subTournamentIds: [
                    ...(Array.isArray(p.subTournamentIds)
                      ? p.subTournamentIds
                      : []),
                    tournamentId,
                  ],
                }
              : p,
          ),
      });
      toast.push({
        kind: "success",
        title: `${player.name} added`,
        message: "Their stats and pitch count carry over from before.",
      });
    },
    [teamDataRef, updateTeamArrays, toast],
  );

  // Drop a sub from one tournament. Still attached elsewhere -> just detach;
  // otherwise fall through to the full removePlayer cascade so the guest
  // leaves the lineups, attendance and pitch plans they were written into
  // rather than lingering as an unreachable row.
  const removeSubFromTournament = useCallback(
    async (id: string, tournamentId: string) => {
      const player = (teamDataRef.current.players || []).find(
        (p: Player) => p.id === id,
      );
      const remaining = (
        Array.isArray(player?.subTournamentIds) ? player.subTournamentIds : []
      ).filter((t: string) => t !== tournamentId);
      if (remaining.length > 0) {
        updateTeamArrays({
          op: "mapEntries",
          key: "players",
          map: (items: Player[]) =>
            items.map((p) =>
              p.id === id ? { ...p, subTournamentIds: remaining } : p,
            ),
        });
        return;
      }
      // Last tournament: this is a real delete, and it takes their stats and
      // pitching log with it. Say so — a coach who only wants them off this
      // weekend has no other tournament to detach from, so the confirm is the
      // only place that distinction can be made.
      await removePlayer(id, {
        title: "Remove this sub?",
        message:
          "This was their only tournament, so their record goes too — stats, pitch count and all. They leave this weekend's attendance, lineups and pitch plan. Nothing on your season roster changes, and you can undo right after.",
        confirmLabel: "Remove sub",
      });
    },
    [teamDataRef, updateTeamArrays, removePlayer],
  );

  return {
    addPlayer,
    addPlayers,
    addSubPlayer,
    addSubToTournament,
    updatePlayer,
    updatePlayerNested,
    removePlayer,
    removeSubFromTournament,
  };
};
