// The fields a day of a bound series is decided by, one at a time. Apart from `boundEventDay.ts`, which decides, because the
// store of the pushes checks its rows against them as it loads and that module reaches the store.
import type { RemoteEventFields } from "./adapter.js";
import { DETAIL_FIELD_KEYS, SCHEDULE_GROUP_KEYS } from "./remoteEventPatch.js";

export const DAY_FIELDS = [...DETAIL_FIELD_KEYS, "schedule"] as const;
/** What a person or a calendar changes of a day as one: a text, or when the day's event is. */
export type DayField = (typeof DAY_FIELDS)[number];

/** The keys of a provider's fields that make up `field`. */
export function keysOf(field: DayField): readonly (keyof RemoteEventFields)[] {
  return field === "schedule" ? [...SCHEDULE_GROUP_KEYS, "timeZone"] : [field];
}
