// A change of a bound space Event that the member's calendar overwrote or deleted before its push reached it: what of it
// is lost, and the notification that tells the member of the calendar. The push job and the sync pass tell it alike.
import type { PoolClient } from "pg";
import { getTenantUserId } from "../../auth/usersStore.js";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { writeNotification } from "../../notifications/notify.js";
import { assertValidTimezone } from "../../timezone.js";
import type { ItemRow } from "../../types.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { logger } from "../logger.js";
import { readEventTimeZone } from "../syncedEventFields.js";
import type { RemoteEventFields } from "./adapter.js";
import { PRIVATE_DETAIL_KEYS } from "./boundEventPushHooks.js";
import {
  getBoundEventRemoteStateOfSpaceEvent,
  type BoundRemoteEvent,
  type CalendarSyncIds,
} from "./calendarSyncStore.js";
import { lostEventFields } from "./eventMerge.js";
import { baseFieldsOf, localEventFields, snapshotFields, textOf, withoutDerivedEnd } from "./remoteEventPatch.js";

/** A space Event as its source's calendar is to have it. */
export interface PushedSpaceEvent {
  item: ItemRow;
  privateDetails: boolean;
  /** The space's zone: where a timed Event without one of its own is wall clock. */
  spaceZone: string;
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
 * private binding, its description and link as the last snapshot has them. A timed Event without a zone is sent in the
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
  const fields: RemoteEventFields = { ...local, alertMinutes: base.alertMinutes };
  if (target.privateDetails) {
    for (const key of PRIVATE_DETAIL_KEYS) assignBaseField(fields, base, key);
  }
  if (isOverride && fields.recurrenceId === null) fields.recurrenceId = base.recurrenceId;
  if (fields.timeFrom === null && readEventTimeZone(item.properties) === null) fields.timeZone = base.timeZone;
  return withoutDerivedEnd(fields, base);
}

function assignBaseField(fields: RemoteEventFields, base: RemoteEventFields, key: string): void {
  if (key === "description") fields.description = base.description;
  if (key === "url") fields.url = base.url;
}

/** Names the provider's version that deleted a change, so that the push and the pass tell its loss once. */
export function deletedVersionOf({ etag }: Pick<BoundRemoteEvent, "etag">): string {
  return `deleted:${etag ?? ""}`;
}

/**
 * Tells, in the member's tenant, that a change of `event` is lost with its remote event, which the provider deleted.
 * Nothing when the calendar no longer has a state of the Event, for it never had the change or it was told, or when
 * the change leaves the fields as the provider had them. Call it before the state is deleted, in that transaction.
 */
export async function tellCancelledChange(
  client: PoolClient,
  calendar: OverwritingCalendar,
  event: PushedSpaceEvent,
): Promise<void> {
  const { spaceId, calendarItemId } = calendar;
  const state = await getBoundEventRemoteStateOfSpaceEvent(client, spaceId, event.item.id, calendarItemId);
  const fields = state === null ? null : boundEventFields(event, state);
  if (state === null || fields === null) return;
  if (lostEventFields(baseFieldsOf(snapshotFields(state.baseSnapshot)), fields).length === 0) return;
  await notifyOverwritten(client, calendar, event.item.id, fields.name, deletedVersionOf(state));
}

/** Tells the binding member, in their personal tenant, that the provider's value replaced their change. */
export async function notifyOverwritten(
  client: PoolClient,
  { ids, calendarItemId, accountItemId, spaceId }: OverwritingCalendar,
  eventItemId: string,
  eventName: string | null,
  transitionInstance: string,
): Promise<void> {
  const userId = await getTenantUserId(client);
  if (userId === null) {
    logger.warn({ eventItemId, reason: "no_tenant_user" }, "overwritten change not notified");
    return;
  }
  const calendar = await getItemById(client, ids.calendarsDatabaseId, calendarItemId);
  const account = await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
  const calendarName =
    textOf(calendar?.properties.name) ??
    textOf(calendar?.properties.remoteName) ??
    textOf(account?.properties.name) ??
    "";
  await writeNotification(client, {
    userId,
    kind: "calendar_change_overwritten",
    titleParams: { calendar: calendarName },
    bodyKey: "calendarChange.overwritten",
    bodyParams: { event: eventName === null ? null : Array.from(eventName).slice(0, 120).join("") },
    linkHref: null,
    sourceTable: "items",
    sourceId: eventItemId,
    transitionInstance,
    payload: { eventId: eventItemId, spaceId, calendarId: calendarItemId },
  });
}
