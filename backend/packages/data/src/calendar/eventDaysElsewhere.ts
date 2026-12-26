// How the `exceptionDates` of a series treat the days that are in another project (`event_days_elsewhere`): a write in
// the space keeps their entries, and what goes to a calendar or is compared with its version has them as the calendar has.
import type { ItemPreWritePreparation, ItemPreWriteTransform } from "../chokePoint/hooks.js";
import { listDaysElsewhere } from "./eventDaysElsewhereStore.js";
import { EVENT_EXCEPTION_DATES_PROPERTY_KEY, EVENT_RECURRENCE_RULE_PROPERTY_KEY } from "./syncedEventKeys.js";
import { dayOfStart, readExceptionDates, type LocalStart } from "./syncedEventFields.js";

/** `local` with the entries of the days `elsewhere` replaced by those `base`, the calendar's version, has of them. */
export function asCalendarHasDaysElsewhere(
  local: readonly LocalStart[] | null,
  base: readonly LocalStart[] | null,
  elsewhere: ReadonlySet<string>,
): LocalStart[] | null {
  if (elsewhere.size === 0) return local === null ? null : [...local];
  const isMarked = (start: LocalStart) => elsewhere.has(dayOfStart(start));
  const dates = [...(local ?? []).filter((start) => !isMarked(start)), ...(base ?? []).filter(isMarked)].sort();
  return dates.length === 0 && (base ?? null) === null ? null : dates;
}

export const daysElsewhereTransform: ItemPreWriteTransform = async ({ client, stored, patch }) => {
  if (stored === null || !Object.hasOwn(patch, EVENT_EXCEPTION_DATES_PROPERTY_KEY)) return patch;
  // A series that stops recurring has no day to leave out.
  const written = { ...stored.properties, ...patch };
  if (written.recurrence == null && written[EVENT_RECURRENCE_RULE_PROPERTY_KEY] == null) return patch;
  const elsewhere = await listDaysElsewhere(client, stored.id);
  if (elsewhere.size === 0) return patch;
  const next = readExceptionDates(patch[EVENT_EXCEPTION_DATES_PROPERTY_KEY]) ?? [];
  const named = new Set(next.map(dayOfStart));
  const kept = (readExceptionDates(stored.properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY]) ?? []).filter(
    (start) => elsewhere.has(dayOfStart(start)) && !named.has(dayOfStart(start)),
  );
  return kept.length === 0 ? patch : { ...patch, [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: [...next, ...kept].sort() };
};

export const prepareDaysElsewhere: ItemPreWritePreparation = async ({ patch }) => ({ patch, deferredKeys: [] });
