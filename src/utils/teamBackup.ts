// Client-side full-team JSON backup download.
//
// Reused by the manual "Export backup" button and, more importantly, as an
// AUTOMATIC pre-wipe snapshot before the three irreversible actions —
// advance-season, restore-backup, and delete-team — so an operation the UI
// itself labels "cannot be undone" always leaves the coach a file to restore
// from. Spark-plan constraint: there is no server/Cloud Storage, so the
// snapshot is a local file download rather than a stored version history.
import type { Firestore } from "firebase/firestore";
import { getLocalDateString } from "../constants/ui";
import type { EvaluationEvent } from "../types";
import { withoutAssistantEvalRounds } from "./coachEvaluations";
import { saveEvalRound } from "./evalRounds";
import { upsertSignupDoc, type SignupCollectionKey } from "./tryoutSignupDocs";

type SignupEntry = Parameters<typeof upsertSignupDoc>[4];

// How long the download's object URL stays alive after the click. Revoking it
// in the same tick (what this used to do) races the browser actually reading
// the blob: Safari — the iPad in the dugout — and Firefox start the download
// asynchronously, find the URL already dead, and save nothing or a 0-byte
// file. That is silent, and this file is the ONLY undo for Advance Season,
// Restore and Delete Team. A minute is far longer than any browser needs and
// the blob is a few hundred KB, so holding it costs nothing.
const REVOKE_DELAY_MS = 60_000;

// `label` distinguishes an on-demand export ("backup") from an automatic
// pre-action safety copy ("snapshot") in the downloaded filename. Returns
// whether the browser was handed the file; whether the coach then kept it is
// not something a page can know.
export const downloadTeamBackup = (
  teamData: unknown,
  teamId: string | null | undefined,
  label: "backup" | "snapshot" = "backup",
): boolean => {
  // Best-effort and non-throwing: outside a real browser (SSR, jsdom tests)
  // Blob-URL creation isn't available, and a failed safety snapshot must never
  // abort the destructive action the caller already confirmed.
  if (
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return false;
  }
  const blob = new Blob([JSON.stringify(teamData, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `lineup-${label}-${teamId ?? "team"}-${getLocalDateString()}.json`;
  // In the document for the click: some browsers ignore a click on a detached
  // anchor (older Firefox, some in-app webviews).
  a.style.display = "none";
  document.body?.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
  return true;
};

/* ============================================================================
   Restoring the per-entry lanes
   ============================================================================
   A backup file carries the WHOLE team as the app showed it, including the
   lanes that live in their own subcollections rather than on the team doc:
   the four family-submission lanes and the evaluation rounds. A restore used
   to strip those (backupSanitizer — they can never be written back onto the
   team doc) and then stop, so the two things Advance Season actually destroys
   — every tryout signup and every evaluation round — were the two things the
   "download this first so you can undo it" file could not bring back.

   This restores them through the same per-doc writers every other flow uses.
   Deliberately MISSING-ONLY: an entry is written only when no doc with its id
   exists today. Nothing is overwritten and nothing is deleted, so restoring a
   stale file can never replace a newer signup or later grades — the
   worst it can do is bring back something that was deleted on purpose.

   Split in two so the decision is a pure function: planBackupLaneRestore
   decides WHAT to write from (file, what exists now, who is asking), and
   runBackupLaneRestore writes it. */

export const BACKUP_SIGNUP_LANES = [
  "tryoutSignups",
  "interestSignups",
  "playerInfoSubmissions",
  "availabilitySubmissions",
] as const satisfies readonly SignupCollectionKey[];

export type BackupSignupLane = (typeof BACKUP_SIGNUP_LANES)[number];
export type BackupLane = BackupSignupLane | "evaluationEvents";

type Entry = { id: string } & Record<string, unknown>;

// What exists for the team RIGHT NOW, per lane — or null when that is not
// known for sure (the lane has not been confirmed by the server). An unknown
// lane is skipped whole: "missing" cannot be told from "not delivered yet",
// and guessing wrong would overwrite live entries with the file's copy.
export interface BackupLaneCurrent {
  signups: Record<BackupSignupLane, ReadonlyArray<{ id?: string }> | null>;
  evalRounds: ReadonlyArray<{ id?: string }> | null;
}

export interface BackupLanePlan {
  signups: Record<BackupSignupLane, Entry[]>;
  evalRounds: Entry[];
  /** Rounds in the file stamped with a different account than the coach's.
   *  The rules let a coach create only rounds stamped with their OWN uid, and
   *  re-stamping would falsify who gave the grades — so these are counted
   *  and reported, never written. */
  otherAccountRounds: number;
  /** Lanes the file had entries for but whose current contents were unknown. */
  unknownLanes: BackupLane[];
}

export interface BackupLaneResult {
  restored: Record<BackupLane, number>;
  failed: number;
}

// A value that can be a Firestore doc id. Backups are hand-editable files.
const isUsableDocId = (id: unknown): id is string =>
  typeof id === "string" &&
  id.length > 0 &&
  id.length <= 200 &&
  !id.includes("/") &&
  id !== "." &&
  id !== ".." &&
  !/^__.*__$/.test(id);

const entriesOf = (value: unknown): Entry[] =>
  (Array.isArray(value) ? value : []).filter(
    (e): e is Entry =>
      !!e &&
      typeof e === "object" &&
      !Array.isArray(e) &&
      isUsableDocId((e as { id?: unknown }).id),
  );

const idsOf = (list: ReadonlyArray<{ id?: string }>): Set<string> =>
  new Set(list.map((e) => e?.id).filter((id): id is string => !!id));

// De-duplicated by id (first wins), minus anything already present.
const missingFrom = (inFile: Entry[], present: Set<string>): Entry[] => {
  const seen = new Set<string>();
  return inFile.filter((e) => {
    if (present.has(e.id) || seen.has(e.id)) return false;
    seen.add(e.id);
    return true;
  });
};

export const planBackupLaneRestore = (
  backup: Record<string, unknown>,
  current: BackupLaneCurrent,
  uid: string,
): BackupLanePlan => {
  const plan: BackupLanePlan = {
    signups: {
      tryoutSignups: [],
      interestSignups: [],
      playerInfoSubmissions: [],
      availabilitySubmissions: [],
    },
    evalRounds: [],
    otherAccountRounds: 0,
    unknownLanes: [],
  };
  for (const lane of BACKUP_SIGNUP_LANES) {
    const inFile = entriesOf(backup[lane]);
    if (inFile.length === 0) continue;
    const now = current.signups[lane];
    if (!now) {
      plan.unknownLanes.push(lane);
      continue;
    }
    plan.signups[lane] = missingFrom(inFile, idsOf(now));
  }
  // Rounds an assistant coach filed (older files can hold them) are not part
  // of a team and are left out before anything is planned or counted.
  const rounds = withoutAssistantEvalRounds(entriesOf(backup.evaluationEvents));
  if (rounds.length > 0) {
    if (!current.evalRounds) {
      plan.unknownLanes.push("evaluationEvents");
    } else {
      const missing = missingFrom(rounds, idsOf(current.evalRounds));
      plan.evalRounds = missing.filter((r) => r.evaluatorId === uid);
      plan.otherAccountRounds = missing.length - plan.evalRounds.length;
    }
  }
  return plan;
};

export const backupLanePlanIsEmpty = (plan: BackupLanePlan): boolean =>
  plan.evalRounds.length === 0 &&
  plan.otherAccountRounds === 0 &&
  plan.unknownLanes.length === 0 &&
  BACKUP_SIGNUP_LANES.every((lane) => plan.signups[lane].length === 0);

// Write the plan. Every entry is its own doc write and they are independent,
// so one rejection never costs the rest; failures are counted, not thrown.
export const runBackupLaneRestore = async (
  db: Firestore,
  appId: string,
  teamId: string,
  plan: BackupLanePlan,
): Promise<BackupLaneResult> => {
  const result: BackupLaneResult = {
    restored: {
      tryoutSignups: 0,
      interestSignups: 0,
      playerInfoSubmissions: 0,
      availabilitySubmissions: 0,
      evaluationEvents: 0,
    },
    failed: 0,
  };
  const tally = (lane: BackupLane, write: Promise<void>) =>
    write.then(
      () => {
        result.restored[lane] += 1;
      },
      () => {
        result.failed += 1;
      },
    );
  const writes: Promise<void>[] = [];
  for (const lane of BACKUP_SIGNUP_LANES) {
    for (const entry of plan.signups[lane]) {
      writes.push(
        tally(
          lane,
          upsertSignupDoc(db, appId, teamId, lane, entry as SignupEntry),
        ),
      );
    }
  }
  for (const round of plan.evalRounds) {
    writes.push(
      tally(
        "evaluationEvents",
        saveEvalRound(db, appId, teamId, round as unknown as EvaluationEvent),
      ),
    );
  }
  await Promise.all(writes);
  return result;
};

const LANE_NOUN: Record<BackupLane, [string, string]> = {
  tryoutSignups: ["tryout signup", "tryout signups"],
  interestSignups: ["interest signup", "interest signups"],
  playerInfoSubmissions: ["player info form", "player info forms"],
  availabilitySubmissions: ["availability response", "availability responses"],
  evaluationEvents: ["evaluation round", "evaluation rounds"],
};

const count = (n: number, lane: BackupLane): string =>
  `${n} ${LANE_NOUN[lane][n === 1 ? 0 : 1]}`;

const joinList = (parts: string[]): string =>
  parts.length <= 1
    ? parts.join("")
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;

// The plain-language account of what a lane restore did AND did not do, for
// the coach. `ok` is false when something the file held is still missing, so
// the caller can pick the toast's tone. Null when there is nothing to say.
export const describeBackupLaneRestore = (
  plan: BackupLanePlan,
  result: BackupLaneResult,
): { message: string; ok: boolean } | null => {
  const lanes: BackupLane[] = [...BACKUP_SIGNUP_LANES, "evaluationEvents"];
  const sentences: string[] = [];
  const restored = lanes
    .filter((lane) => result.restored[lane] > 0)
    .map((lane) => count(result.restored[lane], lane));
  if (restored.length > 0) {
    sentences.push(`Brought back ${joinList(restored)}.`);
  }
  if (result.failed > 0) {
    sentences.push(
      `${result.failed} ${result.failed === 1 ? "entry" : "entries"} could not be saved — check your connection and restore the same file again; only what is still missing gets written.`,
    );
  }
  if (plan.otherAccountRounds > 0) {
    sentences.push(
      `Not restored: ${count(plan.otherAccountRounds, "evaluationEvents")} entered from a different account. Evaluations can only be saved by the account that entered them.`,
    );
  }
  if (plan.unknownLanes.length > 0) {
    sentences.push(
      `Not restored: ${joinList(plan.unknownLanes.map((lane) => LANE_NOUN[lane][1]))}. This device couldn't confirm what the team already has, so nothing was written there — try the restore again once you're online.`,
    );
  }
  if (sentences.length === 0) return null;
  return {
    message: sentences.join(" "),
    ok:
      result.failed === 0 &&
      plan.otherAccountRounds === 0 &&
      plan.unknownLanes.length === 0,
  };
};
