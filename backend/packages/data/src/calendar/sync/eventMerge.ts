// The three-way merge of a synced Event whose local change met a provider change: each field against the base, the
// provider's version the last sync or push left in `base_snapshot`.
import { isDeepStrictEqual } from "node:util";
import { EVENT_RECURRENCE_PROPERTY_KEY, rruleOfEventRecurrence } from "../eventRecurrenceRule.js";
import {
  dayOfStart,
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  EVENT_RECURRENCE_RULE_PROPERTY_KEY,
  EVENT_TIME_ZONE_PROPERTY_KEY,
  exclusionsAt,
  isRegularEntry,
  readExceptionDates,
  withinExceptionDatesLimit,
  type LocalStart,
} from "../syncedEventFields.js";
import type { RemoteEventFields } from "./adapter.js";
import { movedSchedule, REMOTE_EVENT_FIELD_KEYS, SCHEDULE_GROUP_KEYS, withoutDerivedEnd } from "./remoteEventPatch.js";

export type RemoteEventFieldKey = (typeof REMOTE_EVENT_FIELD_KEYS)[number];

/** The fields that say when an Event is; the adapters write them as one group. */
export const SCHEDULE_FIELD_KEYS = [
  "date",
  "endDate",
  "timeFrom",
  "timeTo",
  "timeZone",
  "recurrenceRule",
  "exceptionDates",
] as const satisfies readonly RemoteEventFieldKey[];

export interface EventMerge {
  fields: RemoteEventFields;
  /** Fields changed on both sides to different values: the provider's value won and the local one is lost. */
  overwritten: RemoteEventFieldKey[];
}

/** A version of a series as far as its `exceptionDates` are told apart. */
interface ListedVersion {
  exceptionDates: readonly LocalStart[] | null;
  timeFrom: string | null;
  timeZone: string | null;
}

/** What an entry is compared by between versions: the day of a regular one, the start of any other. */
function keyOf(entry: LocalStart, { timeFrom, timeZone }: Omit<ListedVersion, "exceptionDates">): string {
  return isRegularEntry(entry, timeFrom, timeZone) ? dayOfStart(entry) : entry;
}

function keysOf(version: ListedVersion): Set<string> {
  return new Set((version.exceptionDates ?? []).map((entry) => keyOf(entry, version)));
}

/**
 * The provider's `exceptionDates` with the entries the local side added since `base` and without those it removed since
 * then; an entry the provider took off its list stays off. A regular entry is compared by its day and starts at
 * `timeFrom`, the merged start time; any other is compared by its start. The provider's list stands alone when its rule
 * replaces one changed here or ends the series, as its entries are not the local rule's.
 */
export function mergeExceptionDates(
  base: Readonly<Record<string, unknown>>,
  local: Pick<RemoteEventFields, "exceptionDates" | "recurrenceRule" | "timeFrom" | "timeZone">,
  remote: RemoteEventFields,
  timeFrom: string | null,
): LocalStart[] | null {
  const remoteDates = remote.exceptionDates ?? [];
  const zone = remote.timeZone;
  const provided = remote.timeFrom === timeFrom ? remoteDates : moved(remoteDates, remote.timeFrom, timeFrom, zone);
  const baseRule = base.recurrenceRule ?? null;
  const localRuleIsLost = local.recurrenceRule !== baseRule && local.recurrenceRule !== remote.recurrenceRule;
  if (remote.recurrenceRule !== baseRule && (remote.recurrenceRule === null || localRuleIsLost)) {
    return emptied(provided, remote.exceptionDates);
  }
  const baseKeys = keysOf({
    exceptionDates: readExceptionDates(base.exceptionDates),
    timeFrom: textOf(base.timeFrom),
    timeZone: textOf(base.timeZone),
  });
  const localKeys = keysOf(local);
  const remoteKeys = keysOf(remote);
  const merged = { timeFrom, timeZone: zone };
  const kept = provided.filter((start) => !baseKeys.has(keyOf(start, merged)) || localKeys.has(keyOf(start, merged)));
  const added = (local.exceptionDates ?? []).filter((entry) => {
    const key = keyOf(entry, local);
    return !baseKeys.has(key) && !remoteKeys.has(key);
  });
  if (added.length === 0 && kept.length === provided.length) {
    return emptied(provided, remote.exceptionDates);
  }
  const result = withinExceptionDatesLimit([...new Set([...kept, ...moved(added, local.timeFrom, timeFrom, zone)])]);
  return result.length === 0 ? null : result;
}

/** `provided` as a list: `null` once every entry was dropped, the provider's own value when it named none. */
function emptied(provided: LocalStart[], given: LocalStart[] | null): LocalStart[] | null {
  if (provided.length > 0) return provided;
  return given === null || given.length === 0 ? given : null;
}

function moved(
  starts: readonly LocalStart[],
  from: string | null,
  to: string | null,
  zone: string | null,
): LocalStart[] {
  return exclusionsAt(starts, from, to, zone) ?? [];
}

/** What makes a write one of the days a series leaves out, or of the start time they are named by. */
const EXCEPTION_DATES_INPUT_KEYS = [
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  EVENT_RECURRENCE_RULE_PROPERTY_KEY,
  "timeFrom",
] as const;

function textOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** The rule a stored series repeats by, as an RRULE. */
function ruleOf(series: Readonly<Record<string, unknown>>): string | null {
  const recurrence = series[EVENT_RECURRENCE_PROPERTY_KEY] ?? null;
  return (
    textOf(series[EVENT_RECURRENCE_RULE_PROPERTY_KEY]) ??
    (recurrence === null ? null : rruleOfEventRecurrence(recurrence))
  );
}

/**
 * `patch`, a write of the provider's change onto the stored `series`, with its `exceptionDates` merged by day with the
 * ones the series holds, which can name days the provider has not been told of. Without them when the series holds the
 * same starts already. An `observer`'s rule is compared with its own base alone: the series has the source's rule, which
 * another provider spells its own way.
 */
export function withMergedExceptionDates(
  patch: Readonly<Record<string, unknown>>,
  series: Readonly<Record<string, unknown>>,
  provider: { base: Readonly<Record<string, unknown>>; fields: RemoteEventFields; isObserver: boolean },
): Record<string, unknown> {
  if (!EXCEPTION_DATES_INPUT_KEYS.some((key) => Object.hasOwn(patch, key))) return { ...patch };
  const { base, fields, isObserver } = provider;
  const held = readExceptionDates(series[EVENT_EXCEPTION_DATES_PROPERTY_KEY]);
  const merged = mergeExceptionDates(
    base,
    {
      exceptionDates: held,
      recurrenceRule: isObserver ? textOf(base.recurrenceRule) : ruleOf(series),
      timeFrom: textOf(series.timeFrom),
      timeZone: textOf(series[EVENT_TIME_ZONE_PROPERTY_KEY]),
    },
    fields,
    textOf(Object.hasOwn(patch, "timeFrom") ? patch.timeFrom : series.timeFrom),
  );
  const written: Record<string, unknown> = { ...patch, [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: merged };
  if (isDeepStrictEqual(new Set(held ?? []), new Set(merged ?? []))) delete written[EVENT_EXCEPTION_DATES_PROPERTY_KEY];
  return written;
}

/**
 * A field the provider left as in `base` keeps the local value; a field changed only at the provider takes its
 * value; a field changed on both sides takes the provider's value. A base without a field counts it as `null`.
 * `exceptionDates` are merged day by day (`mergeExceptionDates`), so they are never overwritten.
 */
export function mergeEventFields(
  base: Readonly<Record<string, unknown>>,
  local: RemoteEventFields,
  remote: RemoteEventFields,
): EventMerge {
  const { fields, overwritten } = mergeEachField(base, local, remote);
  return {
    fields: { ...fields, exceptionDates: mergeExceptionDates(base, local, remote, fields.timeFrom) },
    overwritten,
  };
}

/** The merge of every field but `exceptionDates`, which are left the provider's. */
function mergeEachField(
  base: Readonly<Record<string, unknown>>,
  local: RemoteEventFields,
  remote: RemoteEventFields,
): EventMerge {
  const fields: RemoteEventFields = { ...remote };
  const overwritten: RemoteEventFieldKey[] = [];
  for (const key of REMOTE_EVENT_FIELD_KEYS) {
    if (key === "exceptionDates") continue;
    const baseValue = base[key] ?? null;
    const remoteChanged = !isDeepStrictEqual(remote[key], baseValue);
    const localChanged = !isDeepStrictEqual(local[key], baseValue);
    if (!remoteChanged) {
      assignField(fields, key, local[key]);
    } else if (localChanged && !isDeepStrictEqual(local[key], remote[key])) {
      overwritten.push(key);
    }
  }
  return { fields, overwritten };
}

/**
 * `mergeEventFields` of a bound space Event, whose schedule is merged as one value: when the provider moved the Event
 * (`movedSchedule`), its four values stand, with its zone when it names one, and what the local side changed among them
 * is overwritten. A local end that the Event rules derived from the start is no change, and neither is another local
 * zone, which no member can set.
 */
export function mergeBoundEventFields(
  base: Readonly<Record<string, unknown>>,
  local: RemoteEventFields,
  remote: RemoteEventFields,
): EventMerge {
  const merge = mergeEventFields(base, local, remote);
  if (!movedSchedule(remote, base)) return merge;
  const compared = withoutDerivedEnd(local, remote);
  const lost: RemoteEventFieldKey[] = SCHEDULE_GROUP_KEYS.filter(
    (key) => !isDeepStrictEqual(local[key], base[key] ?? null) && !isDeepStrictEqual(compared[key], remote[key]),
  );
  for (const key of SCHEDULE_GROUP_KEYS) assignField(merge.fields, key, remote[key]);
  if (remote.timeZone !== null) merge.fields.timeZone = remote.timeZone;
  merge.fields.exceptionDates = mergeExceptionDates(base, local, remote, merge.fields.timeFrom);
  const isSchedule = (key: RemoteEventFieldKey): boolean =>
    key === "timeZone" || SCHEDULE_GROUP_KEYS.some((scheduled) => scheduled === key);
  return { fields: merge.fields, overwritten: [...merge.overwritten.filter((key) => !isSchedule(key)), ...lost] };
}

function assignField<K extends RemoteEventFieldKey>(fields: RemoteEventFields, key: K, value: RemoteEventFields[K]) {
  fields[key] = value;
}

/** The fields whose value differs between the two versions. */
export function changedEventFields(from: RemoteEventFields, to: RemoteEventFields): RemoteEventFieldKey[] {
  return REMOTE_EVENT_FIELD_KEYS.filter((key) => !isDeepStrictEqual(from[key], to[key]));
}

/**
 * Whether the space keeps another value of a field than `provided`, the version of the member's that a move leaves as it
 * is: `taken` has what the move takes of it, and `local` what the space has. The times and the zone are one field. The
 * days a series leaves out are merged by day, and what only the member sees is never sent over theirs.
 */
export function keepsOtherValue(
  provided: RemoteEventFields,
  {
    taken,
    local: held,
    privateDetails,
  }: { taken: RemoteEventFields; local: RemoteEventFields; privateDetails: boolean },
): boolean {
  const local = withoutDerivedEnd(held, provided);
  const hasOther = (version: RemoteEventFields, keys: readonly RemoteEventFieldKey[]): boolean =>
    keys.some((key) => !isDeepStrictEqual(version[key], provided[key]));
  const hasZones = [provided, taken, local].every(({ timeFrom, timeZone }) => timeFrom === null || timeZone !== null);
  const fields: RemoteEventFieldKey[][] = [
    ["name"],
    ["place"],
    ["recurrenceRule"],
    [...SCHEDULE_GROUP_KEYS, ...(hasZones && provided.timeFrom !== null ? (["timeZone"] as const) : [])],
    ...(privateDetails ? [] : ([["description"], ["url"]] satisfies RemoteEventFieldKey[][])),
  ];
  return fields.some((keys) => hasOther(taken, keys) && hasOther(local, keys));
}

/**
 * What of a change is lost with the version `base` it was made on: the fields it changed, none when that is the zone
 * alone, which a push gives an Event without one and which is no change of the member's.
 */
export function lostEventFields(base: RemoteEventFields, fields: RemoteEventFields): RemoteEventFieldKey[] {
  const changed = changedEventFields(base, fields);
  return changed.some((key) => key !== "timeZone") ? changed : [];
}
