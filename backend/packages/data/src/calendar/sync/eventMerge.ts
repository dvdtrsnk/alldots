// The three-way merge of a synced Event whose local change met a provider change: each field against the base, the
// provider's version the last sync or push left in `base_snapshot`.
import { isDeepStrictEqual } from "node:util";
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

/**
 * A field the provider left as in `base` keeps the local value; a field changed only at the provider takes its
 * value; a field changed on both sides takes the provider's value. A base without a field counts it as `null`.
 */
export function mergeEventFields(
  base: Readonly<Record<string, unknown>>,
  local: RemoteEventFields,
  remote: RemoteEventFields,
): EventMerge {
  const fields: RemoteEventFields = { ...remote };
  const overwritten: RemoteEventFieldKey[] = [];
  for (const key of REMOTE_EVENT_FIELD_KEYS) {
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
