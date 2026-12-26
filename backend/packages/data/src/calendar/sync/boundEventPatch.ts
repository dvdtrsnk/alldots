// What a sync writes to the item of a day of a bound series, computed from the item, its series and the provider's
// exception, and what it takes away again when the exception is gone. Nothing here reads or writes the database.
import { isDeepStrictEqual } from "node:util";
import type { ItemRow } from "../../types.js";
import { copiedEndDate } from "../duplicateCalendarItem.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { resetPatch } from "../occurrenceReset.js";
import { dayOfStart, EVENT_CANCELLED_PROPERTY_KEY, EVENT_RECURRENCE_ID_PROPERTY_KEY } from "../syncedEventFields.js";
import type { RemoteEvent, RemoteEventFields } from "./adapter.js";
import {
  asMergeBase,
  dayBaseOf,
  fieldsOfDayBase,
  isPlainDay,
  takenFields,
  type DayBase,
  type DayInSpace,
  type DayVersion,
} from "./boundEventDay.js";
import { DAY_FIELDS, keysOf, type DayField } from "./boundEventDayFields.js";
import type { BoundRemoteEvent } from "./calendarSyncStore.js";
import {
  awaitsMerge,
  DETAIL_FIELD_KEYS,
  boundProviderChanges,
  baseFieldsOf,
  providedVersion,
  REMOTE_EVENT_FIELD_KEYS,
  seriesFieldsOn,
  snapshotFields,
} from "./remoteEventPatch.js";

/** What the source's exception clears on an item it takes: the item's own day and an earlier cancellation. */
export const CLEARED_BY_EXCEPTION_KEYS = [EVENT_CANCELLED_PROPERTY_KEY, EVENT_OCCURRENCE_DATE_PROPERTY_KEY] as const;

/** The member's own values, which are personal in a space, and what a private binding never writes there. */
const PERSONAL_FIELD_KEYS = ["alertMinutes"] as const;
const PRIVATE_DETAIL_KEYS = ["description", "url"] as const;

export function dropUnshared(properties: Record<string, unknown>, privateDetails: boolean): void {
  for (const key of PERSONAL_FIELD_KEYS) delete properties[key];
  if (privateDetails) for (const key of PRIVATE_DETAIL_KEYS) delete properties[key];
}

export function dropHeld(patch: Record<string, unknown>, current: Record<string, unknown>): void {
  for (const key of Object.keys(patch)) {
    if (isDeepStrictEqual(current[key] ?? null, patch[key])) delete patch[key];
  }
}

/**
 * What `current`, the item the space holds for the day, takes of the exception with `fields`: those named by `taken`, or
 * all of them; the details nobody has seen of it never are.
 */
export function exceptionContentPatch(
  { fields, detailsHidden }: DayVersion,
  current: Record<string, unknown>,
  privateDetails: boolean,
  taken: ReadonlySet<DayField> | null = null,
): Record<string, unknown> {
  const patch = boundProviderChanges(fields, current, false);
  if (detailsHidden === true) for (const key of DETAIL_FIELD_KEYS) delete patch[key];
  dropUnshared(patch, privateDetails);
  if (taken !== null) {
    const keys = new Set<string>([...taken].flatMap(keysOf));
    for (const key of Object.keys(patch)) if (!keys.has(key)) delete patch[key];
  }
  dropHeld(patch, current);
  return patch;
}

/** What marks `current` as the source's exception that stands for `recurrenceId`, live and with no day of its own. */
export function exceptionMarks(recurrenceId: string | null, current: Record<string, unknown>): Record<string, unknown> {
  const marks: Record<string, unknown> = { [EVENT_RECURRENCE_ID_PROPERTY_KEY]: recurrenceId };
  for (const key of CLEARED_BY_EXCEPTION_KEYS) marks[key] = null;
  dropHeld(marks, current);
  return marks;
}

/**
 * What makes `current` the source's exception with the fields `taken` of it. Without any of its content the item is
 * marked only when the version is new to the space (`isNew`), which also ends an earlier cancellation.
 */
export function exceptionPatch(
  version: DayVersion,
  current: Record<string, unknown>,
  { privateDetails, taken, isNew }: { privateDetails: boolean; taken: ReadonlySet<DayField>; isNew: boolean },
): Record<string, unknown> {
  const content = exceptionContentPatch(version, current, privateDetails, taken);
  if (!isNew && Object.keys(content).length === 0) return {};
  return { ...content, ...exceptionMarks(version.fields.recurrenceId, current) };
}

/** Whether `fields`, those of an exception, are another version than the one `row` holds. */
export function isNewVersion(
  { fields, detailsHidden }: DayVersion,
  row: Pick<BoundRemoteEvent, "baseSnapshot">,
): boolean {
  const stored = lastFieldsOf(row);
  // An exception that hides its details has those of its series, as that is now and was then.
  const compared = REMOTE_EVENT_FIELD_KEYS.filter(
    (key) => detailsHidden !== true || !DETAIL_FIELD_KEYS.some((detail) => detail === key),
  );
  return compared.some((key) => !isDeepStrictEqual(fields[key], stored[key]));
}

/** What a new item of the day of an exception has: what the member changed, else what the space's series gives the day. */
export function contentOfNewItem(
  event: RemoteEvent,
  { fields, base }: { fields: RemoteEventFields; base: DayBase },
  series: Record<string, unknown>,
  { privateDetails }: Pick<DayInSpace, "privateDetails">,
): RemoteEventFields {
  const { recurrenceId } = fields;
  if (recurrenceId === null) return privateDetails ? { ...fields, description: null, url: null } : fields;
  const day = dayOfStart(recurrenceId);
  const taken = takenFields(event, { kind: "new", base }, { item: {}, series, privateDetails });
  const given = seriesFieldsOn(day, series, fields, { privateDetails: false, floating: false });
  const content: Record<string, unknown> = { ...given };
  for (const key of [...taken].flatMap(keysOf)) content[key] = fields[key];
  return baseFieldsOf(content);
}

/** The content of an occurrence item that its push sends or, for `cancelled`, that a provider's exception clears. */
const OCCURRENCE_CONTENT_KEYS = [
  "name",
  "date",
  "endDate",
  "timeFrom",
  "timeTo",
  "timeZone",
  "place",
  "description",
  "url",
  EVENT_CANCELLED_PROPERTY_KEY,
] as const;

/**
 * Whether an occurrence item no provider holds has only what its series gives that day. Such an item follows a change
 * of the series, which records a push for it too, but holds no member's change that push would have to carry.
 */
export function hasOnlySeriesContent(
  occurrence: Record<string, unknown>,
  series: Record<string, unknown>,
  privateDetails: boolean,
): boolean {
  const day = occurrence[EVENT_OCCURRENCE_DATE_PROPERTY_KEY];
  if (typeof day !== "string") return false;
  const given: Record<string, unknown> = { ...series, date: day, endDate: copiedEndDate(series, day, undefined) };
  const own: Record<string, unknown> = {};
  for (const key of OCCURRENCE_CONTENT_KEYS) own[key] = occurrence[key] ?? null;
  dropUnshared(own, privateDetails);
  dropHeld(own, given);
  return Object.keys(own).length === 0;
}

/** What the item has when a state comes to name it, for the base of the day. */
export function besideOf(day: DayInSpace): "series" | "content" {
  return isPlainDay(day) ? "series" : "content";
}

/** The fields of the version stored last. The snapshot of one that is left to a merge has those it is merged against. */
export function lastFieldsOf(row: Pick<BoundRemoteEvent, "baseSnapshot">): RemoteEventFields {
  return providedVersion(row)?.fields ?? baseFieldsOf(snapshotFields(row.baseSnapshot));
}

/**
 * What the next version `version` of a state is compared with to tell what the member changed: the merge base of one
 * that waits for its merge, the base of a day that is not settled, else the stored version.
 */
export function comparedBaseOf(state: Pick<BoundRemoteEvent, "baseSnapshot">, version: RemoteEventFields) {
  if (awaitsMerge(state)) return baseFieldsOf(snapshotFields(state.baseSnapshot));
  const dayBase = dayBaseOf(state);
  return dayBase === null ? lastFieldsOf(state) : asMergeBase(fieldsOfDayBase(dayBase), version);
}

/** An exception's item that becomes an occurrence of the series on `day` again. */
export interface SetBackDay {
  item: ItemRow;
  series: ItemRow;
  day: string;
  /** The fields that get the content of the series, `null` for every one; the others stay as the space has them. */
  givenBack: ReadonlySet<DayField> | null;
}

/** What makes the item an occurrence of its series again. What only the member has stays theirs. */
export function setBackPatch(
  { item, series, day, givenBack }: SetBackDay,
  privateDetails: boolean,
): Record<string, unknown> {
  const kept: string[] = [...PERSONAL_FIELD_KEYS, "travelMinutes", ...(privateDetails ? PRIVATE_DETAIL_KEYS : [])];
  if (givenBack !== null) kept.push(...DAY_FIELDS.filter((field) => !givenBack.has(field)).flatMap(keysOf));
  return resetPatch(item.properties, series.properties, day, kept);
}
