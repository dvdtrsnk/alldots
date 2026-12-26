// What the calendar sync derives from a provider's fields: the snapshot it stores, the keys it reads, the properties of
// a new Event and the fields the provider changed since the snapshot last applied; and the other way round, the fields
// a push sends of an Event. The personal sync and the sync of a
// bound space Event share them; only the latter, whose Event other members change too, takes an Event's schedule as a
// whole.
import type { Waited } from "./boundEventDay.js";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { copiedEndDate } from "../duplicateCalendarItem.js";
import { deriveEventTimeProperties } from "../eventTime.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { EVENT_RECURRENCE_PROPERTY_KEY, rruleOfEventRecurrence } from "../eventRecurrenceRule.js";
import {
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
  EVENT_RECURRENCE_RULE_PROPERTY_KEY,
  readEventTimeZone,
  readExceptionDates,
  exclusionsAt,
} from "../syncedEventFields.js";
import type { RemoteEvent, RemoteEventFields } from "./adapter.js";
import { remoteEventFieldsSchema } from "./calendarSyncSchemas.js";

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

/** The fields a provider leaves out of an event whose details the account may not see. */
export const DETAIL_FIELD_KEYS = [
  "name",
  "place",
  "description",
  "url",
] as const satisfies readonly (keyof RemoteEventFields)[];

/**
 * What `base_snapshot` stores: the provider's fields and participants as last applied, with the invitation identity
 * (`icalUid`, `sequence`, `selfStatus`) and whether guests may invite others (`guestsCanInviteOthers`) the provider
 * reported, so a change of the account's own answer alone is a change too; and `detailsHidden` while nobody has seen the
 * event's details.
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
    | "detailsHidden"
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
    ...(event.detailsHidden === undefined ? {} : { detailsHidden: event.detailsHidden }),
  };
}

/** Whether nobody has seen the details of the event the snapshot is of. */
export function hasUnseenDetails({ baseSnapshot }: { baseSnapshot: Record<string, unknown> }): boolean {
  return baseSnapshot.detailsHidden === true;
}

const participantSchema = z.object({
  email: z.string().nullable(),
  name: z.string().nullable(),
  role: z.string().nullable(),
  status: z.string().nullable(),
});
const snapshotParticipantsSchema = z.object({
  organizer: participantSchema.nullable().catch(null),
  attendees: z.array(participantSchema).catch([]),
  icalUid: z.string().nullable().optional().catch(undefined),
  sequence: z.number().int().nullable().optional().catch(undefined),
  selfStatus: z.string().nullable().optional().catch(undefined),
  guestsCanInviteOthers: z.boolean().nullable().optional().catch(undefined),
  detailsHidden: z.literal(true).optional().catch(undefined),
});

/** What a stored snapshot holds besides the fields, which a push of the fields leaves as it is. */
export function participantsOf(
  snapshot: Record<string, unknown>,
): Pick<
  RemoteEvent,
  "organizer" | "attendees" | "icalUid" | "sequence" | "selfStatus" | "guestsCanInviteOthers" | "detailsHidden"
> {
  const { icalUid, sequence, selfStatus, guestsCanInviteOthers, detailsHidden, ...participants } =
    snapshotParticipantsSchema.parse(snapshot);
  return {
    ...participants,
    ...(icalUid === undefined ? {} : { icalUid }),
    ...(sequence === undefined ? {} : { sequence }),
    ...(selfStatus === undefined ? {} : { selfStatus }),
    ...(guestsCanInviteOthers === undefined ? {} : { guestsCanInviteOthers }),
    ...(detailsHidden === undefined ? {} : { detailsHidden }),
  };
}

/**
 * The fields of an event whose details are hidden, with the details of `known`. A series without a rule in the answer
 * keeps the known rule and excluded days, those at the start time the answer gives it.
 */
export function withKnownFields(fields: RemoteEventFields, known: RemoteEventFields): RemoteEventFields {
  const { name, place, description, url, recurrenceRule, exceptionDates, timeFrom } = known;
  const completed = { ...fields, name, place, description, url };
  if (fields.recurrenceId !== null || fields.recurrenceRule !== null || recurrenceRule === null) return completed;
  const isMoved = exceptionDates !== null && fields.timeFrom !== timeFrom;
  return {
    ...completed,
    recurrenceRule,
    exceptionDates: isMoved ? exclusionsAt(exceptionDates, timeFrom, fields.timeFrom, known.timeZone) : exceptionDates,
  };
}

/**
 * The provider's event as the sync applies it: when its details are hidden, with those of the `stored` version in their
 * place, so that they are no change of the provider. It stays `detailsHidden` only while the stored version is, or
 * without one.
 */
export function withStoredDetails(event: RemoteEvent, stored: Record<string, unknown> | undefined): RemoteEvent {
  if (event.detailsHidden !== true || stored === undefined) return event;
  const { remoteId, href, etag, seriesRemoteId, sequence } = event;
  const { icalUid: storedUid, sequence: _former, ...known } = participantsOf(stored);
  const icalUid = event.icalUid ?? storedUid;
  return {
    remoteId,
    href,
    etag,
    seriesRemoteId,
    fields: withKnownFields(event.fields, baseFieldsOf(snapshotFields(stored))),
    ...known,
    ...(icalUid === undefined ? {} : { icalUid }),
    ...(sequence === undefined ? {} : { sequence }),
  };
}

/**
 * A new exception whose details are hidden, with those of `series`, the stored version of its series. It stays
 * `detailsHidden`, since they are not its own.
 */
export function withSeriesDetails(exception: RemoteEvent, series: Record<string, unknown> | undefined): RemoteEvent {
  if (exception.detailsHidden !== true) return exception;
  return { ...withStoredDetails(exception, series), detailsHidden: true };
}

/**
 * The fields the provider's version `event` is compared with to tell what the provider changed: the stored ones. While
 * nobody had seen the details of the stored version, these are no change of the provider, so the Event (`held`) keeps
 * its own:
 *
 * - a title, place, description or link that is first seen while the Event has another value than the stored version,
 *   and each of them in a copy that only follows its Event (`isObserver`) and was stored without any;
 * - a first rule while the Event repeats already, and always one of an observer's copy, whose excluded days are none
 *   either; also a rule that an answer names while it hides the rest. The excluded days of a source are a change, which
 *   the merge adds to the Event's own.
 */
export function comparedFields(
  snapshot: Record<string, unknown>,
  { fields, detailsHidden }: Pick<RemoteEvent, "fields" | "detailsHidden">,
  held: Readonly<Record<string, unknown>>,
  isObserver: boolean,
): Record<string, unknown> {
  const stored = snapshotFields(snapshot);
  if (snapshot.detailsHidden !== true) return stored;
  const compared = { ...stored };
  if (detailsHidden !== true) {
    const followsUnseen = isObserver && DETAIL_FIELD_KEYS.every((key) => textOf(stored[key]) === null);
    for (const key of DETAIL_FIELD_KEYS) {
      if (followsUnseen || textOf(held[key]) !== textOf(stored[key])) compared[key] = fields[key];
    }
  }
  const heldRule = held[EVENT_RECURRENCE_RULE_PROPERTY_KEY] ?? held[EVENT_RECURRENCE_PROPERTY_KEY] ?? null;
  if (textOf(stored.recurrenceRule) === null && (isObserver || heldRule !== null)) {
    compared.recurrenceRule = fields.recurrenceRule;
    if (isObserver) compared.exceptionDates = fields.exceptionDates;
  }
  return compared;
}

/**
 * The snapshot of a provider's exception whose day has a change here that waits for its push: `mergeBase`, what the day
 * was before that change, in place of the exception's fields, which are beside it with their ETag (`providedVersion`): a
 * pass that offers the exception from its state, as when its series was shared or a binding ended before a push merged
 * it, does not get it from the provider again. Stored without an ETag, so that the push reads the exception and merges
 * it with the change. Every snapshot stored over it is a provider's version without the mark. Of an exception whose
 * details are hidden it keeps those the series has at the provider, as any new one does.
 */
export function mergeBaseSnapshot(event: RemoteEvent, mergeBase: RemoteEventFields): Record<string, unknown> {
  const fields = event.detailsHidden === true ? withKnownFields(mergeBase, event.fields) : mergeBase;
  const provided = { fields: event.fields, etag: event.etag };
  return { ...snapshotOf({ ...event, fields }), awaitsMerge: true, provided };
}

/** A version that is left because the space cannot take it now (`leftVersionState`). */
export interface LeftVersion {
  /** What the version is compared with to tell what the member changed. */
  base: RemoteEventFields;
  /**
   * The item as it was when a version of this copy was first left, for one that no push merges: a field the item has
   * another value of by the time the space takes it was chosen later. `null` when the push of the source merges it.
   */
  itemWhenLeft: RemoteEventFields | null;
  /** What a change of the item that waited then had changed; only of a copy that follows. */
  waited?: Waited;
}

/**
 * The state of a version that is left: its merge base in place of the version, which is beside it (`providedVersion`),
 * without an ETag, so that a push reads the event and merges. A newer version replaces the one beside it.
 */
export function leftVersionState(
  event: RemoteEvent,
  { base, itemWhenLeft, waited }: LeftVersion,
  former: Readonly<Record<string, unknown>> = {},
) {
  // The record of the other copy stays with the state, which a move of the Event compares by it.
  const { pairedCopy } = former;
  const merge = mergeBaseSnapshot(event, base);
  const snapshot = pairedCopy === undefined ? merge : { ...merge, pairedCopy };
  if (itemWhenLeft === null) return { etag: null, baseSnapshot: snapshot };
  return { etag: null, baseSnapshot: { ...snapshot, itemWhenLeft, ...(waited === undefined ? {} : { waited }) } };
}

const waitedSchema = z.object({ groups: z.array(z.string()), source: remoteEventFieldsSchema.partial().nullable() });

/** `LeftVersion.waited` of a state, `null` for one that has none. */
export function waitedOf({ baseSnapshot }: { baseSnapshot: Record<string, unknown> }): Waited | null {
  const { success, data } = waitedSchema.safeParse(baseSnapshot.waited);
  return success ? data : null;
}

/** `LeftVersion.itemWhenLeft` of a state that every pass offers to the space again; `null` for any other. */
export function itemWhenLeftOf({ baseSnapshot }: { baseSnapshot: Record<string, unknown> }): RemoteEventFields | null {
  const { success, data } = remoteEventFieldsSchema.safeParse(baseSnapshot.itemWhenLeft);
  return success ? data : null;
}

const providedSchema = z.object({
  fields: remoteEventFieldsSchema,
  etag: z.string().nullable(),
  /** An Event rule refused the version, as it would in the member's own calendar. */
  isRefused: z.literal(true).optional(),
});

/** What the provider sent of an event that waits for its merge; `null` for any other state. */
export function providedVersion({
  baseSnapshot,
}: {
  baseSnapshot: Record<string, unknown>;
}): Pick<RemoteEvent, "fields" | "etag"> | null {
  const { success, data } = providedSchema.safeParse(baseSnapshot.provided);
  return success ? { fields: data.fields, etag: data.etag } : null;
}

/** `providedVersion` for the member's own calendar: a refused one stays out, so that the last valid version is there. */
export function validProvidedVersion(state: {
  baseSnapshot: Record<string, unknown>;
}): Pick<RemoteEvent, "fields" | "etag"> | null {
  const { success, data } = providedSchema.safeParse(state.baseSnapshot.provided);
  return success && data.isRefused === true ? null : providedVersion(state);
}

/** Whether no push has merged the provider's exception since the state was stored with a `mergeBaseSnapshot`. */
export function awaitsMerge({ baseSnapshot }: { baseSnapshot: Record<string, unknown> }): boolean {
  return baseSnapshot.awaitsMerge === true;
}

/**
 * The snapshot of a provider's exception that the space does not have as the member does: their copy followed the space
 * series when a pass read it, or the space gave the day up. The state names the member's own tenant and the space series,
 * and every pass offers it again, until the space has the day, the exception is gone or the binding ended. The mark is no
 * part of the provider's version.
 */
export function heldBackSnapshot(snapshot: Record<string, unknown>): Record<string, unknown> {
  return { ...snapshot, heldBack: true };
}

export function isHeldBack({ baseSnapshot }: { baseSnapshot: Record<string, unknown> }): boolean {
  return baseSnapshot.heldBack === true;
}

/**
 * The snapshot of an exception that a push sent as the restore of its day. Until the item is marked as sent it can still
 * be cancelled, and the exception is then the space's own and no version of the member's. A version that a pass stores
 * has no mark. The mark is no part of the provider's version.
 */
export function withSentRestore(snapshot: Record<string, unknown>): Record<string, unknown> {
  return { ...snapshot, sentRestore: true };
}

/**
 * The snapshot of an exception that a pass read for the first time and has not offered to the space yet: it stores the
 * state before, so that what the space records of the exception has a nonce. A run that finds the mark after a stop takes
 * the exception for one it reads for the first time. The mark is no part of the provider's version.
 */
export function unofferedSnapshot(snapshot: Record<string, unknown>): Record<string, unknown> {
  return { ...snapshot, unoffered: true };
}

export function isUnoffered({ baseSnapshot }: { baseSnapshot: Record<string, unknown> }): boolean {
  return baseSnapshot.unoffered === true;
}

/** Whether the state still holds the version with which a push restored the day (`withSentRestore`). */
export function isSentRestore({ baseSnapshot }: { baseSnapshot: Record<string, unknown> }): boolean {
  return baseSnapshot.sentRestore === true;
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

/** An Event's properties or a provider's fields, read for when the Event is. */
type Scheduled = Readonly<Partial<Record<(typeof SCHEDULE_GROUP_KEYS)[number] | "timeZone", unknown>>>;

/**
 * Whether two versions of an Event are at the same time. An end that only one names and that the Event rules derive from
 * the start is no difference, and neither is a zone only one names.
 */
export function isSameSchedule(one: Scheduled, other: Scheduled): boolean {
  const [a, b] = [scheduleOf(one), scheduleOf(other)];
  const isSameZone = a.timeZone === null || b.timeZone === null || a.timeZone === b.timeZone;
  return isSameZone && a.date === b.date && a.endDate === b.endDate && a.timeFrom === b.timeFrom && a.end === b.end;
}

/** When the Event is, in the shape `isSameSchedule` compares: with the end it is stored with. */
export function scheduleOf(event: Scheduled) {
  const [date, endDate, timeFrom, timeTo, timeZone] = [
    textOf(event.date),
    textOf(event.endDate),
    textOf(event.timeFrom),
    textOf(event.timeTo),
    textOf(event.timeZone),
  ];
  const end = date === null ? timeTo : storedEnd({ date, endDate, timeFrom, timeTo });
  return { date, endDate, timeFrom, end, timeZone };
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

/**
 * A timed exception without a zone is wall clock in the zone of its series, which the space series names although the
 * provider does not: the space's own zone may be another.
 */
export function inSeriesZone(fields: RemoteEventFields, series: Record<string, unknown>): RemoteEventFields {
  if (fields.timeFrom === null || fields.timeZone !== null) return fields;
  return { ...fields, timeZone: readEventTimeZone(series) ?? null };
}

/** A title, place, description or link as an Event keeps it: a blank one is none. */
export function filledText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * What an occurrence of the series is on `day` before any change of its own, in the shape of the provider's exception
 * with `fields`. What the space does not hold of it is the exception's, which makes it no change; neither is the
 * series' zone when the exception is `floating`, timed without a zone at the provider.
 */
export function seriesFieldsOn(
  day: string,
  series: Record<string, unknown>,
  fields: RemoteEventFields,
  { privateDetails, floating }: { privateDetails: boolean; floating: boolean },
): RemoteEventFields {
  const given: RemoteEventFields = {
    ...fields,
    name: filledText(series.name),
    date: day,
    endDate: copiedEndDate(series, day, undefined) ?? null,
    timeFrom: filledText(series.timeFrom),
    timeTo: filledText(series.timeTo),
    timeZone: floating ? null : (readEventTimeZone(series) ?? fields.timeZone),
    place: filledText(series.place),
    ...(privateDetails ? {} : { description: filledText(series.description), url: filledText(series.url) }),
  };
  return withoutDerivedEnd(given, fields);
}

export function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * The Event as the provider should have it. A timed Event without a zone of its own is sent in the tenant's zone,
 * the zone its times are wall clock in; a `recurrence` rule is sent as its RRULE. `null` without a readable date.
 */
export function localEventFields(
  properties: Record<string, unknown>,
  tenantZone: string,
  isOverride: boolean,
): RemoteEventFields | null {
  const date = textOf(properties.date);
  if (date === null) return null;
  const timeFrom = textOf(properties.timeFrom);
  const zone = readEventTimeZone(properties);
  const rawRule = textOf(properties[EVENT_RECURRENCE_RULE_PROPERTY_KEY]);
  const recurrence = properties[EVENT_RECURRENCE_PROPERTY_KEY];
  const alertMinutes = properties.alertMinutes;
  return {
    name: textOf(properties.name),
    date,
    endDate: textOf(properties.endDate),
    timeFrom,
    timeTo: textOf(properties.timeTo),
    timeZone: zone ?? (timeFrom !== null ? tenantZone : null),
    recurrenceRule:
      rawRule ??
      (recurrence === undefined || recurrence === null || isOverride ? null : rruleOfEventRecurrence(recurrence)),
    exceptionDates: readExceptionDates(properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY]),
    recurrenceId: isOverride ? textOf(properties[EVENT_RECURRENCE_ID_PROPERTY_KEY]) : null,
    place: textOf(properties.place),
    description: textOf(properties.description),
    url: textOf(properties.url),
    alertMinutes: typeof alertMinutes === "number" && Number.isInteger(alertMinutes) ? alertMinutes : null,
  };
}

/** The base's fields with every missing one `null`, held to the fields' contract the sync stores them by. */
export function baseFieldsOf(base: Record<string, unknown>): RemoteEventFields {
  const parsed = remoteEventFieldsSchema.safeParse(
    Object.fromEntries(REMOTE_EVENT_FIELD_KEYS.map((key) => [key, base[key] ?? null])),
  );
  if (!parsed.success) throw new Error("The Event's stored base snapshot has invalid fields");
  return parsed.data;
}

/**
 * The ETag stored with the content of `remote`, an answer of `getEvent`, or with what a push merged with it: `etag`, that
 * of the version read or written, unless it also stands for overrides that nobody read. Then the one of `former`, the
 * state stored before, stays, so the write of a day without a stored version is refused until a pass has read the
 * resource.
 */
export function mergedEtagOf(
  remote: Pick<RemoteEvent, "hasUnreadOverrides">,
  former: { etag: string | null },
  etag: string | null,
): string | null {
  return remote.hasUnreadOverrides === true ? former.etag : etag;
}
