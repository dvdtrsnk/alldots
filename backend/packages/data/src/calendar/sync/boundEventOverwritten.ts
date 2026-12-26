// A change of a bound space Event that the member's calendar overwrote or deleted before its push reached it: what of it
// is lost, and the notification that tells the member of the calendar. The push job and the sync pass tell it alike.
import { asCalendarHasDaysElsewhere } from "../eventDaysElsewhere.js";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { getTenantUserId } from "../../auth/usersStore.js";
import { writeNotification, type BodyListEntry } from "../../notifications/notify.js";
import { getSystemTimezone } from "../../systemSettings.js";
import { assertValidTimezone } from "../../timezone.js";
import type { ItemRow } from "../../types.js";
import { copiedEndDate } from "../duplicateCalendarItem.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY, EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { EVENT_RECURRENCE_PROPERTY_KEY } from "../eventRecurrenceRule.js";
import { isCalendarDate } from "../eventValidationHook.js";
import { logger } from "../logger.js";
import {
  dayOfStart,
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
  EVENT_RECURRENCE_RULE_PROPERTY_KEY,
  exclusionsAt,
  formatLocalStart,
  isRegularEntry,
  readEventTimeZone,
  readExceptionDates,
  withinExceptionDatesLimit,
  type LocalStart,
} from "../syncedEventFields.js";
import type { RemoteEventFields } from "./adapter.js";
import { replacedValues, type ReplacedValue } from "./boundEventDay.js";
import { PRIVATE_DETAIL_KEYS } from "./boundEventPushHooks.js";
import { accountCalendarName } from "./calendarChangeNotifications.js";
import {
  getAccountOfCalendar,
  getBoundEventRemoteStateOfSpaceEvent,
  type BoundRemoteEvent,
  type CalendarSyncIds,
} from "./calendarSyncStore.js";
import { lostEventFields, type RemoteEventFieldKey } from "./eventMerge.js";
import { baseFieldsOf, localEventFields, snapshotFields, textOf, withoutDerivedEnd } from "./remoteEventPatch.js";

/** A space Event as its source's calendar is to have it. */
export interface PushedSpaceEvent {
  item: ItemRow;
  /** The space series of an occurrence item, `null` for a series or single Event or when the series is gone. */
  series: ItemRow | null;
  privateDetails: boolean;
  /** The private details the change names, which go to the calendar although the binding keeps them private. */
  detailFields: ReadonlySet<string>;
  /** The space's zone: where a timed Event without one of its own is wall clock. */
  spaceZone: string;
  /** Whether the change is the restore of a day of its series. */
  restoresDay: boolean;
  /** Of a series: its days that are in another project, which no calendar is told (`event_days_elsewhere`). */
  daysElsewhere: ReadonlySet<string>;
}

/**
 * A change of a space Event a field of which another version of the member's event replaced, or one of the member's in
 * a copy the event moved to whose field the space keeps.
 */
export interface OverwrittenChange {
  /** The calendar that holds the version. */
  calendarItemId: string;
  eventItemId: string;
  name: string | null;
  /** The version, as `overwrittenVersionOf` names it. */
  version: string;
}

/** The values of the space that a member's version replaced, which the member is told. */
export interface ReplacedNotice {
  eventItemId: string;
  name: string | null;
  values: ReplacedValue[];
}

/** What a member's version is about to write into an item of the space. */
export interface VersionWrite {
  item: ItemRow;
  patch: Record<string, unknown>;
  /** The series item of an exception, `null` of a series or single Event. */
  series: Record<string, unknown> | null;
  /** The version the member's change was made on. */
  madeOn: RemoteEventFields;
  spaceZone: string;
  /** The values a sync of this copy brought into the item. */
  brought?: Partial<RemoteEventFields> | null;
}

/** What the write `write` takes from the item and its member is to be told, `null` when it takes nothing. */
export function replacedBy({ item, patch, series, madeOn, spaceZone, brought }: VersionWrite): ReplacedNotice | null {
  const isOverride = item.properties[EVENT_SERIES_ID_PROPERTY_KEY] !== undefined;
  const before = localEventFields(item.properties, spaceZone, isOverride);
  const after = localEventFields({ ...item.properties, ...patch }, spaceZone, isOverride);
  if (before === null || after === null) return null;
  const day = boundDayOf(item.properties);
  const own = series === null || day === null ? null : localEventFields(series, spaceZone, false);
  // A timed version without a zone is in the item's.
  const zoned = madeOn.timeFrom === null ? madeOn : { ...madeOn, timeZone: madeOn.timeZone ?? before.timeZone };
  const given = own === null || day === null ? null : seriesFieldsOnDay(own, day);
  const values = replacedValues({ before, after, madeOn: zoned, given, brought: brought ?? null });
  return values.length === 0 ? null : { eventItemId: item.id, name: after.name, values };
}

/** The `replaced` of an outcome for the write `write`, which is about to be made in this transaction. */
export async function replacedIn(
  client: PoolClient,
  write: Omit<VersionWrite, "spaceZone">,
): Promise<{ replaced?: ReplacedNotice[] }> {
  const notice = replacedBy({ ...write, spaceZone: await getSystemTimezone(client) });
  return notice === null ? {} : { replaced: [notice] };
}

const WEEKDAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

function bodyEntryOf(replaced: ReplacedValue): BodyListEntry {
  if (replaced.kind === "text") return { key: "calendarChange.value.text", params: { value: replaced.value } };
  if (replaced.kind === "rule") return { key: "calendarChange.value.rule", params: { value: replaced.value } };
  const weekday = WEEKDAY_KEYS[new Date(`${replaced.date}T00:00:00Z`).getUTCDay()];
  const paramKeys = { day: `calendarChange.weekday.${weekday}` };
  return replaced.time === null
    ? { key: "calendarChange.value.allDay", paramKeys }
    : { key: "calendarChange.value.timed", params: { time: replaced.time }, paramKeys };
}

/** The calendar of the source's member that a change was for. */
export interface OverwritingCalendar {
  ids: CalendarSyncIds;
  calendarItemId: string;
  accountItemId: string;
  spaceId: string;
}

/**
 * The Event as the member's calendar should have it: its content from the space, its personal values and, for a
 * private binding, its description and link as the last snapshot has them, unless the change names them. A timed Event without a zone is sent in the
 * space's, an all-day one with the zone the snapshot has. An end that only the Event rules gave an event the provider
 * has without one is not sent.
 */
export function boundEventFields(target: PushedSpaceEvent, state: BoundRemoteEvent): RemoteEventFields | null {
  const { item } = target;
  const isOverride = item.properties[EVENT_SERIES_ID_PROPERTY_KEY] !== undefined;
  assertValidTimezone(target.spaceZone);
  const local = localEventFields(item.properties, target.spaceZone, isOverride);
  if (local === null) return null;
  const base = baseFieldsOf(snapshotFields(state.baseSnapshot));
  const exceptionDates = asCalendarHasDaysElsewhere(local.exceptionDates, base.exceptionDates, target.daysElsewhere);
  const fields: RemoteEventFields = { ...local, exceptionDates, alertMinutes: base.alertMinutes };
  if (target.privateDetails) {
    for (const key of PRIVATE_DETAIL_KEYS) {
      if (!target.detailFields.has(key)) assignBaseField(fields, base, key);
    }
  }
  // An exception is written under the start it has, whatever the item names.
  if (isOverride && base.recurrenceId !== null) fields.recurrenceId = base.recurrenceId;
  if (fields.timeFrom === null && readEventTimeZone(item.properties) === null) fields.timeZone = base.timeZone;
  if (!isOverride) fields.exceptionDates = withKeptExclusions(fields, base);
  return withoutDerivedEnd(fields, base);
}

/**
 * The series' `exceptionDates` as they are sent: with the regular entries this copy has and the list lacks, whose days
 * came back in the space. Only the push of such a day lifts its exclusion at the provider. A rule that replaces the
 * copy's has none of them.
 */
function withKeptExclusions(fields: RemoteEventFields, base: RemoteEventFields): LocalStart[] | null {
  if (base.recurrenceRule !== fields.recurrenceRule) return fields.exceptionDates;
  const listed = fields.exceptionDates ?? [];
  const listedDays = new Set(
    listed.filter((entry) => isRegularEntry(entry, fields.timeFrom, fields.timeZone)).map(dayOfStart),
  );
  const lacking = (base.exceptionDates ?? []).filter(
    (entry) => isRegularEntry(entry, base.timeFrom, base.timeZone) && !listedDays.has(dayOfStart(entry)),
  );
  const kept = exclusionsAt(lacking, base.timeFrom, fields.timeFrom, fields.timeZone);
  return kept === null ? fields.exceptionDates : withinExceptionDatesLimit([...new Set([...listed, ...kept])]);
}

function assignBaseField(fields: RemoteEventFields, base: RemoteEventFields, key: string): void {
  if (key === "description") fields.description = base.description;
  if (key === "url") fields.url = base.url;
}

/** The original day of an occurrence item, under which the state of its series keeps what the member had on it. */
export function boundDayOf(occurrence: Record<string, unknown>): string | null {
  const start = textOf(occurrence[EVENT_RECURRENCE_ID_PROPERTY_KEY]);
  const day = occurrence[EVENT_OCCURRENCE_DATE_PROPERTY_KEY] ?? (start === null ? null : dayOfStart(start));
  return isCalendarDate(day) ? day : null;
}

/**
 * The original start of an occurrence item in the series the calendar holds as `state`: its day at the time that series
 * starts, for the start the item names can be that of the series in the calendar that was the source before. An extra
 * date keeps the start the item names: the calendar's series or the space's `exceptionDates` excludes exactly that one.
 */
export function boundStartOf(
  occurrence: Record<string, unknown>,
  state: BoundRemoteEvent,
  series: Readonly<Record<string, unknown>>,
): LocalStart | null {
  const day = boundDayOf(occurrence);
  if (day === null) return null;
  const base = baseFieldsOf(snapshotFields(state.baseSnapshot));
  const regular = formatLocalStart({ date: day, time: base.timeFrom });
  const named = textOf(occurrence[EVENT_RECURRENCE_ID_PROPERTY_KEY]);
  if (named === null || typeof occurrence[EVENT_OCCURRENCE_DATE_PROPERTY_KEY] === "string") return regular;
  if (isRegularEntry(named, base.timeFrom, base.timeZone)) return regular;
  const excluded = [
    ...(base.exceptionDates ?? []),
    ...(readExceptionDates(series[EVENT_EXCEPTION_DATES_PROPERTY_KEY]) ?? []),
  ];
  return excluded.includes(named) ? named : regular;
}

/** What the series with `fields` gives `day`. */
export function seriesFieldsOnDay(fields: RemoteEventFields, day: string): RemoteEventFields {
  const endDate = copiedEndDate({ ...fields }, day, undefined) ?? null;
  return { ...fields, date: day, endDate, recurrenceRule: null, exceptionDates: null };
}

/** One day of a series as the member's calendar should have it, and as it is there without a change of the day. */
export interface BoundDayFields {
  fields: RemoteEventFields;
  unchanged: RemoteEventFields;
}

/**
 * The fields of an occurrence item the provider has no exception for, as an exception of the series the calendar holds
 * as `state` would have them, beside those its space series gives the day. What the member keeps for themselves is the
 * snapshot's in both, so it is never a difference; for a restored day it is that of `kept`, the version its trash
 * deleted, if one was kept. `null` without a readable date.
 */
export function boundDayFields(
  event: PushedSpaceEvent,
  state: BoundRemoteEvent,
  kept: RemoteEventFields | null = null,
): BoundDayFields | null {
  const { item, series } = event;
  const start = series === null ? null : boundStartOf(item.properties, state, series.properties);
  if (series === null || start === null) return null;
  const day = dayOfStart(start);
  const own = kept === null ? {} : { description: kept.description, url: kept.url, alertMinutes: kept.alertMinutes };
  const onDay = { ...seriesFieldsOnDay(baseFieldsOf(snapshotFields(state.baseSnapshot)), day), ...own };
  const given: Record<string, unknown> = {
    ...series.properties,
    date: day,
    endDate: copiedEndDate(series.properties, day, undefined) ?? null,
    [EVENT_SERIES_ID_PROPERTY_KEY]: series.id,
    [EVENT_RECURRENCE_PROPERTY_KEY]: null,
    [EVENT_RECURRENCE_RULE_PROPERTY_KEY]: null,
    [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: null,
  };
  const dayState = { ...state, baseSnapshot: { fields: onDay } };
  const fields = boundEventFields(event, dayState);
  const unchanged = boundEventFields({ ...event, item: { ...item, properties: given } }, dayState);
  if (fields === null || unchanged === null) return null;
  return { fields: { ...fields, recurrenceId: start }, unchanged: { ...unchanged, recurrenceId: start } };
}

/** Names the provider's version that won over a change. */
export function overwrittenVersionOf({ etag }: { etag: string | null }): string {
  return `overwritten:${etag ?? ""}`;
}

/** Names the provider's version that deleted a change, so that the push and the pass tell its loss once. */
export function deletedVersionOf({ etag }: Pick<BoundRemoteEvent, "etag">): string {
  return `deleted:${etag ?? ""}`;
}

/** What a state has once the run that stopped before it was stored is taken into account, `null` without the exception. */
export type StoredRead = (state: BoundRemoteEvent, event: PushedSpaceEvent) => BoundRemoteEvent | null;

/**
 * Tells, in the member's tenant, that a change of `event` is lost with its remote event, which the provider deleted, or
 * with its day, which the provider took off the series. Nothing when the calendar no longer has a state of the Event or,
 * for a day it has no exception for, of its series, for it never had the change or it was told, or when the change
 * leaves the fields as the provider had them, unless it restored the day. Call it before the state is deleted, in that
 * transaction. Returns the lost fields. `read` tells what the provider had by a run that stopped.
 */
export async function tellCancelledChange(
  client: PoolClient,
  calendar: OverwritingCalendar,
  event: PushedSpaceEvent,
  read: StoredRead,
): Promise<RemoteEventFieldKey[]> {
  const { spaceId, calendarItemId } = calendar;
  const { item, series } = event;
  const named = await getBoundEventRemoteStateOfSpaceEvent(client, spaceId, item.id, calendarItemId);
  const own = named === null ? null : read(named, event);
  const state =
    own ??
    (series === null ? null : await getBoundEventRemoteStateOfSpaceEvent(client, spaceId, series.id, calendarItemId));
  if (state === null) return [];
  const day = own === null ? boundDayFields(event, state) : null;
  const fields = own === null ? day?.fields : boundEventFields(event, own);
  if (fields == null) return [];
  const lost = lostEventFields(day?.unchanged ?? baseFieldsOf(snapshotFields(state.baseSnapshot)), fields);
  if (lost.length > 0 || event.restoresDay) {
    await notifyOverwritten(client, calendar, item.id, fields.name, deletedVersionOf(state));
  }
  return lost;
}

/** Whether the member is told of a waiting change that is lost with the exception of `state`, as `tellCancelledChange` is. */
export function isLossTold(event: PushedSpaceEvent, state: BoundRemoteEvent): boolean {
  const fields = boundEventFields(event, state);
  if (fields === null) return false;
  return event.restoresDay || lostEventFields(baseFieldsOf(snapshotFields(state.baseSnapshot)), fields).length > 0;
}

/**
 * Tells what the deletion of a bound event in `calendar` took of the waiting changes: the `lost` ones, before the
 * calendar's states are deleted, and those that a move to the member's other calendar lists as overwritten.
 */
export async function settleDeletedChanges(
  client: PoolClient,
  calendar: OverwritingCalendar,
  {
    lost = [],
    overwritten = [],
    replaced = [],
  }: {
    lost?: readonly PushedSpaceEvent[];
    overwritten?: readonly OverwrittenChange[];
    replaced?: readonly ReplacedNotice[];
  },
  read: StoredRead,
): Promise<void> {
  await notifyReplaced(client, calendar, replaced);
  for (const event of lost) await tellCancelledChange(client, calendar, event, read);
  for (const { calendarItemId, eventItemId, name, version } of overwritten) {
    // The other calendar may be of another account of the member.
    const accountItemId = await getAccountOfCalendar(client, calendar.ids, calendarItemId);
    if (accountItemId === null) continue;
    await notifyOverwritten(client, { ...calendar, calendarItemId, accountItemId }, eventItemId, name, version);
  }
}

/** Tells the member what their versions replaced. A new name each, as a state without an ETag names no version. */
export async function notifyReplaced(
  client: PoolClient,
  calendar: OverwritingCalendar,
  replaced: readonly ReplacedNotice[],
): Promise<void> {
  for (const { eventItemId, name, values } of replaced) {
    await notifyOverwritten(client, calendar, eventItemId, name, `replaced:${randomUUID()}`, values);
  }
}

/** Tells the binding member, in their personal tenant, that another value replaced their change. */
export async function notifyOverwritten(
  client: PoolClient,
  { ids, calendarItemId, accountItemId, spaceId }: OverwritingCalendar,
  eventItemId: string,
  eventName: string | null,
  transitionInstance: string,
  values: readonly ReplacedValue[] = [],
): Promise<void> {
  const userId = await getTenantUserId(client);
  if (userId === null) {
    logger.warn({ eventItemId, reason: "no_tenant_user" }, "overwritten change not notified");
    return;
  }
  await writeNotification(client, {
    userId,
    kind: "calendar_change_overwritten",
    titleParams: { calendar: await accountCalendarName(client, { ids, calendarItemId, accountItemId }) },
    bodyKey: values.length === 0 ? "calendarChange.overwritten" : "calendarChange.replaced",
    bodyParams: { event: eventName === null ? null : Array.from(eventName).slice(0, 120).join("") },
    ...(values.length === 0 ? {} : { bodyListParams: { values: values.map(bodyEntryOf) } }),
    linkHref: null,
    sourceTable: "items",
    sourceId: eventItemId,
    transitionInstance,
    payload: { eventId: eventItemId, spaceId, calendarId: calendarItemId },
  });
}
