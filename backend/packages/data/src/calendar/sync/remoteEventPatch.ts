// What the calendar sync derives from a provider's fields: the snapshot it stores, the keys it reads, the properties of
// a new Event and the fields the provider changed since the snapshot last applied. The personal sync and the sync of a
// bound space Event share them; only the latter, whose Event other members change too, takes an Event's schedule as a
// whole.
import { isDeepStrictEqual } from "node:util";
import { deriveEventTimeProperties } from "../eventTime.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import type { RemoteEvent, RemoteEventFields } from "./adapter.js";

export const REMOTE_EVENT_FIELD_KEYS = [
  "name",
  "date",
  "endDate",
  "timeFrom",
  "timeTo",
  "timeZone",
  "recurrenceRule",
  "exceptionDates",
  "recurrenceId",
  "place",
  "description",
  "url",
  "alertMinutes",
] as const satisfies readonly (keyof RemoteEventFields)[];

/**
 * What `base_snapshot` stores: the provider's fields and participants as last applied, with the invitation identity
 * (`icalUid`, `sequence`, `selfStatus`) and whether guests may invite others (`guestsCanInviteOthers`) the provider
 * reported, so a change of the account's own answer alone is a change too.
 */
export function snapshotOf(
  event: Pick<
    RemoteEvent,
    | "fields"
    | "seriesRemoteId"
    | "organizer"
    | "attendees"
    | "icalUid"
    | "sequence"
    | "selfStatus"
    | "guestsCanInviteOthers"
  >,
) {
  return {
    fields: event.fields,
    seriesRemoteId: event.seriesRemoteId,
    organizer: event.organizer,
    attendees: event.attendees,
    ...(event.icalUid === undefined ? {} : { icalUid: event.icalUid }),
    ...(event.sequence === undefined ? {} : { sequence: event.sequence }),
    ...(event.selfStatus === undefined ? {} : { selfStatus: event.selfStatus }),
    ...(event.guestsCanInviteOthers === undefined ? {} : { guestsCanInviteOthers: event.guestsCanInviteOthers }),
  };
}

export function snapshotFields(snapshot: Record<string, unknown>): Record<string, unknown> {
  const fields = snapshot.fields;
  return typeof fields === "object" && fields !== null && !Array.isArray(fields) ? { ...fields } : {};
}

/**
 * The Event's properties on create: the provider's fields without empty ones, and for an override its series and
 * original start. A master never names `seriesId` (any value there makes a row an occurrence).
 */
export function createProperties(fields: RemoteEventFields, seriesItemId: string | null): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const key of REMOTE_EVENT_FIELD_KEYS) {
    if (key === "recurrenceId" && seriesItemId === null) continue;
    if (fields[key] !== null) properties[key] = fields[key];
  }
  if (seriesItemId !== null) properties[EVENT_SERIES_ID_PROPERTY_KEY] = seriesItemId;
  return properties;
}

/** The fields the provider changed since the last applied snapshot; a local edit of any other field stays. */
export function providerChanges(
  fields: RemoteEventFields,
  base: Record<string, unknown>,
  isOverride: boolean,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const key of REMOTE_EVENT_FIELD_KEYS) {
    if (key === "recurrenceId" && !isOverride) continue;
    if (!isDeepStrictEqual(fields[key], base[key] ?? null)) patch[key] = fields[key];
  }
  return patch;
}

/** When an Event is, on the clock of its `timeZone`: a bound space Event has all of one side's or none of them. */
export const SCHEDULE_GROUP_KEYS = ["date", "endDate", "timeFrom", "timeTo"] as const;

type ScheduleFields = Pick<RemoteEventFields, (typeof SCHEDULE_GROUP_KEYS)[number]>;

/** Whether the provider moved the Event since `base`: any of the four values, or the zone to another named one. */
export function movedSchedule(fields: RemoteEventFields, base: Readonly<Record<string, unknown>>): boolean {
  return (
    SCHEDULE_GROUP_KEYS.some((key) => !isDeepStrictEqual(fields[key], base[key] ?? null)) ||
    (fields.timeZone !== null && fields.timeZone !== (base.timeZone ?? null))
  );
}

/** The end an Event with this schedule is stored with: its own, else the one the Event rules derive from the start. */
function storedEnd({ date, endDate, timeFrom, timeTo }: ScheduleFields): string | null {
  const { timeTo: end } = deriveEventTimeProperties(null, { date, endDate, timeFrom, timeTo }, undefined);
  return typeof end === "string" ? end : null;
}

/**
 * `providerChanges` of a bound space Event: a schedule the provider moved is in it whole, with the end it is stored
 * with.
 */
export function boundProviderChanges(
  fields: RemoteEventFields,
  base: Record<string, unknown>,
  isOverride: boolean,
): Record<string, unknown> {
  const patch = providerChanges(fields, base, isOverride);
  if (!movedSchedule(fields, base)) return patch;
  for (const key of SCHEDULE_GROUP_KEYS) patch[key] = fields[key];
  patch.timeTo = storedEnd(fields);
  if (fields.timeZone !== null) patch.timeZone = fields.timeZone;
  return patch;
}

/** `fields` with no end where `other` has none and the end is only the one the Event rules derived from its start. */
export function withoutDerivedEnd(fields: RemoteEventFields, other: ScheduleFields): RemoteEventFields {
  const sameStart = (["date", "endDate", "timeFrom"] as const).every((key) => fields[key] === other[key]);
  return other.timeTo === null && sameStart && fields.timeTo === storedEnd(other)
    ? { ...fields, timeTo: null }
    : fields;
}
