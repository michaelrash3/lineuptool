// Which stored evaluations are the coach's.
//
// A team has one coach, and only that coach's evaluations count. Team data
// written by older versions of the app can still hold evaluations filed by
// assistant coaches: these helpers are how that data is recognised, so it can
// be left out wherever stored data enters the app (the provider, a backup
// import) and deleted by the owner's app.
//
// Two shapes, two rules:
//   - an eval ROUND is an assistant's when its coachRole is "Assistant";
//   - a TRYOUT GRADE ENTRY is an assistant's when it belongs to someone other
//     than the coach AND is not marked "Head". An entry that is the coach's
//     own is theirs whatever it is marked, and an entry of someone else's
//     with no mark at all counts as an assistant's.

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

export const isAssistantEvalRound = (round: unknown): boolean =>
  isRecord(round) && round.coachRole === "Assistant";

// Drops assistant rounds. Returns the SAME array when there were none.
export const withoutAssistantEvalRounds = <T>(
  rounds: T[] | null | undefined,
): T[] => {
  const list = Array.isArray(rounds) ? rounds : [];
  return list.some(isAssistantEvalRound)
    ? list.filter((r) => !isAssistantEvalRound(r))
    : list;
};

// `key` is what the entry is stored under: the `${sessionId}__${evaluatorId}`
// key of the team doc's tryoutGradeEntries map, or the evaluator id a
// session's gradesByEvaluator map is keyed by. An entry stored under the
// coach's own key is the coach's even if its fields say otherwise.
export const isAssistantTryoutEntry = (
  entry: unknown,
  coachUid: string | null | undefined,
  key?: string,
): boolean => {
  if (!coachUid || !isRecord(entry)) return false;
  if (entry.coachRole === "Head") return false;
  if (entry.evaluatorId === coachUid) return false;
  if (key !== undefined && (key === coachUid || key.endsWith(`__${coachUid}`)))
    return false;
  return true;
};

// The keys of a tryoutGradeEntries map that hold assistant entries.
export const assistantTryoutEntryKeys = (
  entries: unknown,
  coachUid: string | null | undefined,
): string[] =>
  isRecord(entries)
    ? Object.keys(entries).filter((key) =>
        isAssistantTryoutEntry(entries[key], coachUid, key),
      )
    : [];

// A tryoutGradeEntries map without its assistant entries. Returns the SAME
// object when there were none.
export const withoutAssistantTryoutEntries = <T>(
  entries: T,
  coachUid: string | null | undefined,
): T => {
  const drop = assistantTryoutEntryKeys(entries, coachUid);
  if (drop.length === 0) return entries;
  const out = { ...(entries as Record<string, unknown>) };
  for (const key of drop) delete out[key];
  return out as T;
};

// Tryout sessions without the assistant grades stored inside them
// (session.gradesByEvaluator). Sessions themselves are kept. Returns the SAME
// array, and the same session objects, wherever nothing was dropped.
export const withoutAssistantSessionGrades = <T>(
  sessions: T,
  coachUid: string | null | undefined,
): T => {
  if (!Array.isArray(sessions)) return sessions;
  let changed = false;
  const out = sessions.map((session: unknown) => {
    if (!isRecord(session) || !isRecord(session.gradesByEvaluator))
      return session;
    const byEvaluator = session.gradesByEvaluator;
    const drop = Object.keys(byEvaluator).filter((key) =>
      isAssistantTryoutEntry(byEvaluator[key], coachUid, key),
    );
    if (drop.length === 0) return session;
    changed = true;
    const kept = { ...byEvaluator };
    for (const key of drop) delete kept[key];
    return { ...session, gradesByEvaluator: kept };
  });
  return (changed ? out : sessions) as T;
};
