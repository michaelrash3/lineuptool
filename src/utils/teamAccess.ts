// Who a team belongs to. A team has ONE coach, and this is the only place the
// client decides who that is — firestore.rules applies the same three cases.

// The fields of a stored team doc that decide access. `coachRoles` is not part
// of the Team type any more: it only survives on docs written before teams
// had a single coach, and is read here and nowhere else.
interface TeamAccessFields {
  ownerId?: unknown;
  members?: unknown;
  coachRoles?: unknown;
}

// Is `uid` the coach of this team?
//   - they own it; or
//   - they are listed on it AND an older version of the app recorded them as
//     a head coach there (so nobody who ran a team before is locked out); or
//   - nobody owns it yet and they are the only one listed (a team from before
//     ownership was recorded, which their app claims on its next load).
// Being listed in `members` is not enough on its own.
export const isCoachOf = (
  team: TeamAccessFields | null | undefined,
  uid: string | null | undefined,
): boolean => {
  if (!team || !uid) return false;
  if (team.ownerId === uid) return true;
  const members: unknown[] = Array.isArray(team.members) ? team.members : [];
  if (!members.includes(uid)) return false;
  const roles = team.coachRoles;
  if (
    roles &&
    typeof roles === "object" &&
    Object.prototype.hasOwnProperty.call(roles, uid) &&
    (roles as Record<string, unknown>)[uid] === "head"
  ) {
    return true;
  }
  return !team.ownerId && members.every((member) => member === uid);
};
