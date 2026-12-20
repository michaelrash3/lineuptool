// Phase 3 of docs/firestore-data-migration.md — the coach-written team-doc
// arrays (`games`, Phase 3a; `players`, Phase 3b) move to per-entry
// subcollection docs. Both lanes share every helper here; the diff is
// key-generic and only the union's sort order differs per lane.
//
// Unlike the portal lanes, these arrays are written by DOZENS of coach flows
// through two provider choke points (updateTeamArrays, persistTeam), almost
// all of which express their edit as "here is the next array". Rather than
// convert every caller, the provider keeps computing the next array against
// the assembled union and this module turns (previous union, next array) into
// the minimal set of per-doc writes: delete()s for removed entries, a
// full-entry set() for an added one, and — in updateTeamArrays, for an entry
// that already has its doc — an update() of only the top-level fields that
// changed (entityFieldPatch), so one coach's edit never reverts another
// coach's concurrent edit to a different field. Never a merge: several
// writers clear fields by OMISSION (a mapEntries that drops `health`,
// advanceSeason resetting stats), and a field patch sends those as explicit
// deletes where a merge would silently resurrect them. persistTeam (bulk
// replaces: restore, season roll) still writes full entries.
//
// The diff is value-based, not reference-based: wholesale undo restores
// (map: () => prevGames) rebuild every entry object, and a reference diff
// would rewrite every doc. stableStringify (key-order-insensitive) bounds the
// writes to entries that actually changed; a false positive is only ever a
// redundant idempotent full-entry set.

import type { DocumentData } from "firebase/firestore";

export type EntityDiff = {
  /** Entries to write as their own full doc (added or value-changed). */
  sets: Array<{ id: string } & Record<string, unknown>>;
  /** Doc ids to delete (present before, absent in the next array). */
  deletes: string[];
};

// JSON.stringify with recursively sorted object keys, so two structurally
// equal entries compare equal regardless of key insertion order (a Firestore
// snapshot's data and a locally spread `{...g, ...patch}` need not agree on
// order). undefined-valued keys are dropped, matching what scrubUndefined
// does to the stored shape.
export const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "undefined";
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`);
  return `{${entries.join(",")}}`;
};

// Diff two id-keyed entry lists into per-doc writes. Entries without an id
// are ignored defensively (nothing addressable to write). Order changes alone
// produce NO writes — stored order is not authoritative post-migration; the
// union's deterministic sort is (see gameUnionOrder below).
export const diffEntityArrays = (
  prev: Array<{ id?: string }> | null | undefined,
  next: Array<{ id?: string }> | null | undefined,
): EntityDiff => {
  const prevById = new Map<string, Record<string, unknown>>();
  for (const e of Array.isArray(prev) ? prev : []) {
    if (e && e.id) prevById.set(e.id, e as Record<string, unknown>);
  }
  const sets: EntityDiff["sets"] = [];
  const nextIds = new Set<string>();
  for (const e of Array.isArray(next) ? next : []) {
    if (!e || !e.id) continue;
    nextIds.add(e.id);
    const before = prevById.get(e.id);
    if (!before || stableStringify(before) !== stableStringify(e)) {
      sets.push(e as EntityDiff["sets"][number]);
    }
  }
  const deletes = [...prevById.keys()].filter((id) => !nextIds.has(id));
  return { sets, deletes };
};

const isPlainMap = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

// An entry key that can ride a dotted update path as-is. Firestore splits a
// string path on "." and rejects ~ * / [ ] outright, so a key holding any of
// those would either address the wrong field or fail the whole write. Every
// id this app mints (genId, Firestore auto-ids, the GameChanger-derived ids)
// is inside this set; anything else simply takes the whole-field write.
const NESTED_KEY_OK = /^[A-Za-z0-9_-]+$/;

// The per-entry patch for ONE keyed-map field, as dotted paths — or null when
// the caller should write the whole field instead.
const keyedMapEntryPatch = (
  field: string,
  before: unknown,
  next: unknown,
  deleteField: () => unknown,
): Record<string, unknown> | null => {
  // Nothing stored (or not a map): there is no entry to preserve, and an
  // update path under a missing parent is not worth reasoning about.
  if (!isPlainMap(before) || !isPlainMap(next)) return null;
  const keys = new Set([...Object.keys(before), ...Object.keys(next)]);
  for (const key of keys) if (!NESTED_KEY_OK.test(key)) return null;
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const b = before[key];
    const n = next[key];
    if (n === undefined) {
      if (b !== undefined) out[`${field}.${key}`] = deleteField();
    } else if (stableStringify(b) !== stableStringify(n)) {
      out[`${field}.${key}`] = n;
    }
  }
  return out;
};

// The TOP-LEVEL fields that differ between an entry's previous and next value:
// changed or added keys carry their new value, removed keys a delete sentinel.
// Used to UPDATE an existing per-entry doc instead of replacing it whole — a
// full-entry set() from a device whose copy was seconds stale (or offline)
// silently reverted whatever another device had just changed in a DIFFERENT
// field of the same game or player (the live score vs. a lineup swap; a stats
// import vs. a profile edit). Omission still clears a field (it becomes an
// explicit delete), so "clear by omission" writers keep working. Returns null
// when nothing changed.
//
// `keyedMapFields` goes ONE level deeper for the fields named in it — maps
// keyed by player id whose writers all hold the whole map (a game's
// `attendance`). At the top level such a field is one value, so a coach
// marking Ada absent rewrote every other kid's entry from their own copy and
// silently undid whatever had just been tapped on another device. For these fields the
// patch carries a dotted path per entry that actually changed
// ("attendance.p1"), and a delete per entry that vanished. It falls back to
// the whole-field write whenever a nested path would not be safe or
// meaningful: the stored value is not a map yet, the next value is not a map,
// or an entry key is not a plain id (see NESTED_KEY_OK).
export const entityFieldPatch = (
  prev: Record<string, unknown> | null | undefined,
  next: Record<string, unknown>,
  deleteField: () => unknown,
  keyedMapFields: readonly string[] = [],
): Record<string, unknown> | null => {
  const before = prev || {};
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(next)) {
    if (k === "id" || v === undefined) continue;
    if (stableStringify(before[k]) === stableStringify(v)) continue;
    const nested = keyedMapFields.includes(k)
      ? keyedMapEntryPatch(k, before[k], v, deleteField)
      : null;
    if (nested) Object.assign(patch, nested);
    else patch[k] = v;
  }
  for (const k of Object.keys(before)) {
    if (k === "id") continue;
    if (before[k] !== undefined && (!(k in next) || next[k] === undefined))
      patch[k] = deleteField();
  }
  return Object.keys(patch).length > 0 ? patch : null;
};

// Assemble a union from streamed subcollection docs + the legacy team-doc
// array, ordered by `cmp`. The subcollection doc WINS an id conflict — a coach
// edit is a subdoc-only write, so the legacy twin goes stale the moment one
// lands — and the doc id is authoritative over any stale `id` in the doc data.
const assembleEntities = <T extends { id?: string }>(
  docs: Array<{ id: string; data: DocumentData }> | null | undefined,
  legacyEntries: T[] | null | undefined,
  cmp: (a: T, b: T) => number,
): T[] => {
  const subDocs = Array.isArray(docs) ? docs : [];
  const subIds = new Set(subDocs.map((d) => d.id));
  const unmigrated = (Array.isArray(legacyEntries) ? legacyEntries : []).filter(
    (e) => e && !(e.id && subIds.has(e.id)),
  );
  return [
    ...subDocs.map((d) => ({ ...(d.data as object), id: d.id }) as T),
    ...unmigrated,
  ].sort(cmp);
};

// Deterministic union order for games. Stored array order used to define
// same-date doubleheader order (every display sort is a stable date-only
// comparator); subcollection docs are unordered, so the union pins intra-day
// order by start time, then id — the tournamentPitching gameOrderKey
// precedent. Legacy games without startUtc tie-break by id: deterministic
// across devices, which is what the seeded-lineup engine needs.
export const gameUnionOrder = (
  a: { date?: string; startUtc?: string | null; id?: string },
  b: { date?: string; startUtc?: string | null; id?: string },
): number => {
  const ad = String(a?.date || "");
  const bd = String(b?.date || "");
  if (ad !== bd) return ad < bd ? -1 : 1;
  const at = String(a?.startUtc || "");
  const bt = String(b?.startUtc || "");
  if (at !== bt) {
    // A game WITH a start time sorts before one without on the same date —
    // scheduled-time order beats unknown-time order.
    if (!at) return 1;
    if (!bt) return -1;
    return at < bt ? -1 : 1;
  }
  const ai = String(a?.id || "");
  const bi = String(b?.id || "");
  return ai < bi ? -1 : ai > bi ? 1 : 0;
};

// Assemble the games union, sorted by gameUnionOrder.
export const assembleGames = <T extends { id?: string }>(
  docs: Array<{ id: string; data: DocumentData }> | null | undefined,
  legacyEntries: T[] | null | undefined,
): T[] => assembleEntities(docs, legacyEntries, gameUnionOrder);

// Deterministic union order for players (Phase 3b). Stored roster order was
// never user-controlled — there is no roster reorder UI, batting order is
// GENERATED (lineupEngine/battingOrder) and the depth chart keeps its own
// per-position lists — so nothing semantic is lost by pinning an order here.
// What IS needed is (a) determinism across devices, because the union feeds
// the seeded lineup engine, and (b) an order that doesn't visibly reshuffle
// rosters, because a few surfaces render the array as-is.
//
// So this mirrors the Roster tab's own comparator — jersey number ascending,
// un-numbered players last, then name — which is the order coaches already
// see. Two deliberate divergences make it total and device-independent where
// the display comparator only had to be reasonable:
//   - plain < / > on name, never localeCompare: collation is locale- and
//     ICU-version-dependent, so two devices could disagree on the
//     order and seed the engine differently for the same roster;
//   - an id tie-break, so same-number same-name players never compare 0 (an
//     unstable order between snapshots would reshuffle the roster mid-session
//     and re-seed the engine).
// `number` is `string | number` on Player; String() before parseInt keeps
// both shapes on the same path.
export const playerUnionOrder = (
  a: { number?: string | number; name?: string; id?: string },
  b: { number?: string | number; name?: string; id?: string },
): number => {
  const an = parseInt(String(a?.number ?? ""), 10);
  const bn = parseInt(String(b?.number ?? ""), 10);
  const aHas = !Number.isNaN(an);
  const bHas = !Number.isNaN(bn);
  if (aHas !== bHas) return aHas ? -1 : 1;
  if (aHas && bHas && an !== bn) return an - bn;
  const anm = String(a?.name || "");
  const bnm = String(b?.name || "");
  if (anm !== bnm) return anm < bnm ? -1 : 1;
  const ai = String(a?.id || "");
  const bi = String(b?.id || "");
  return ai < bi ? -1 : ai > bi ? 1 : 0;
};

// Assemble the players union, sorted by playerUnionOrder.
export const assemblePlayers = <T extends { id?: string }>(
  docs: Array<{ id: string; data: DocumentData }> | null | undefined,
  legacyEntries: T[] | null | undefined,
): T[] => assembleEntities(docs, legacyEntries, playerUnionOrder);
