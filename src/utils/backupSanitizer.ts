// Sanitizes a parsed backup JSON before it replaces the team doc. The restore
// path writes the file's contents verbatim, which made it the one real-world
// vector for undated/malformed finance entries (audit finding 3.4) — every
// in-app entry constructor defaults to today, but a hand-edited or older
// backup can carry anything.

import { genId } from "./id";
import { isValidIsoDate } from "./dates";
import {
  withoutAssistantSessionGrades,
  withoutAssistantTryoutEntries,
} from "./coachEvaluations";

// A restore replaces team CONTENT, never who the team belongs to: restoring a
// stale ownerId/members could lock the coach out or trip the rules-layer
// ownership guards mid-write. coachRoles, joinCode and lastJoin are fields
// only older backup files carry; a team no longer has them.
const ACL_KEYS = [
  "ownerId",
  "members",
  "coachRoles",
  "joinCode",
  "lastJoin",
] as const;

// Legacy array keys retired by the subcollection migration
// (docs/firestore-data-migration.md). Backups predate that or carry the
// assembled UNION (teamData composes subcollection docs into these keys before
// export), so a restore would write them back onto the team doc — and the
// rules ratchet forbids re-creating a dropped key, which would fail the ENTIRE
// restore with permission-denied on any team whose arrays were already
// dropped. Restore was never how this data comes back anyway: the
// subcollections are the source of truth and a team-doc merge does not touch
// them, so writing the stale team-doc copy could only mislead (or, pre-drop,
// resurrect deleted entries through the union read).
//
// `games` and `players` are DELIBERATELY absent despite having moved to
// subcollections in the same migration (Phases 3a/3b). They are the two lanes
// persistTeam ROUTES: an array on either key is lifted out of the team-doc
// merge and diffed into per-doc writes, so a restore neither trips the ratchet
// nor writes a stale copy — it actually restores the schedule and the roster,
// which is most of what a backup is FOR. Stripping them here would silently
// turn "restore my team" into "restore everything except my team".
const RETIRED_ARRAY_KEYS = [
  "tryoutSignups",
  "interestSignups",
  "playerInfoSubmissions",
  "availabilitySubmissions",
  "evaluationEvents",
] as const;

// Keys that publish something OUTSIDE the team doc, or point at a sibling doc
// that only exists for the value the team holds NOW. A backup is a file: it
// gets e-mailed around, left in Downloads, restored months later.
// Restoring these verbatim would
//   - re-open a calendar subscription link the coach had turned off
//     (calendarFeedToken — the token IS the link's only secret), or swap the
//     live one for a retired one, breaking every family's subscription;
//   - point the parent-form links back at a share id that was rotated away
//     precisely because the old link had leaked (tryoutShareId and the
//     per-date slugs), while orphaning the portalLinks doc of the current one;
//   - silently re-open (or close) tryout registration (tryoutsOpen /
//     tryoutsPhase) for a season the coach is not looking at.
// So a restore keeps whatever the team has for these today. tryoutDates (the
// schedule itself) is content and still restores.
const PUBLIC_LINK_KEYS = [
  "calendarFeedToken",
  "tryoutShareId",
  "tryoutDateSlug",
  "tryoutDateLinks",
  "tryoutDateBySlug",
  "tryoutDateSlugs",
  "tryoutsOpen",
  "tryoutsPhase",
] as const;

// Finance arrays whose entries carry a date + amount. sponsorships' date is
// optional, so only a PRESENT-but-invalid one is repaired there.
const FINANCE_ENTRY_KEYS = [
  "payments",
  "incomes",
  "expenses",
  "sponsorships",
] as const;

// `coachUid` is the coach of the team being restored INTO. Tryout grades in
// the file that are not that coach's (older files can hold assistant coaches'
// grades — see coachEvaluations.ts) are left out of the restore.
export const sanitizeBackup = (
  data: Record<string, unknown>,
  todayIso: string,
  coachUid: string | null | undefined,
): { data: Record<string, unknown>; repairedFinanceDates: number } => {
  const out: Record<string, unknown> = { ...data };
  for (const k of ACL_KEYS) delete out[k];
  for (const k of RETIRED_ARRAY_KEYS) delete out[k];
  for (const k of PUBLIC_LINK_KEYS) delete out[k];
  // When THIS team was last backed up, not when the one in the file was.
  delete out.lastBackupAt;
  if ("tryoutGradeEntries" in out)
    out.tryoutGradeEntries = withoutAssistantTryoutEntries(
      out.tryoutGradeEntries,
      coachUid,
    );
  if ("tryoutSessions" in out)
    out.tryoutSessions = withoutAssistantSessionGrades(
      out.tryoutSessions,
      coachUid,
    );

  let repaired = 0;
  const finances = out.finances;
  if (finances && typeof finances === "object" && !Array.isArray(finances)) {
    const fin: Record<string, unknown> = {
      ...(finances as Record<string, unknown>),
    };
    for (const key of FINANCE_ENTRY_KEYS) {
      const arr = fin[key];
      if (!Array.isArray(arr)) continue;
      fin[key] = arr.map((entry) => {
        if (!entry || typeof entry !== "object") return entry;
        const e = { ...(entry as Record<string, unknown>) };
        if (!e.id) e.id = genId("fin");
        const amount = Number(e.amount);
        e.amount = Number.isFinite(amount) ? amount : 0;
        if (key !== "sponsorships" || e.date != null) {
          // Datetime strings trim to their date; anything still invalid
          // becomes today and is counted. Money records are never dropped —
          // totals, charts, and ledger ordering just agree again.
          const coerced = String(e.date ?? "").slice(0, 10);
          if (isValidIsoDate(coerced)) {
            if (coerced !== e.date) e.date = coerced;
          } else {
            e.date = todayIso;
            repaired += 1;
          }
        }
        return e;
      });
    }
    out.finances = fin;
  }
  return { data: out, repairedFinanceDates: repaired };
};
