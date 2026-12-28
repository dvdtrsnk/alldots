// A change of a person's own Event that their account calendar overwrote or deleted before its push reached it: what of
// one day of a series is lost, and the notification that tells it. The push job and the sync pass tell it alike.
import type { PoolClient } from "pg";
import { getTenantUserId } from "../../auth/usersStore.js";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { writeNotification } from "../../notifications/notify.js";
import type { ItemRow } from "../../types.js";
import { occurrenceDayOf } from "../cancelledOccurrences.js";
import { copiedEndDate } from "../duplicateCalendarItem.js";
import { logger } from "../logger.js";
import type { RemoteEventFields } from "./adapter.js";
import type { CalendarSyncIds } from "./calendarSyncStore.js";
import { lostEventFields, type RemoteEventFieldKey } from "./eventMerge.js";
import { localEventFields, REMOTE_EVENT_FIELD_KEYS, textOf } from "./remoteEventPatch.js";

/** What the series gives `day`, as fields that are sent, and `null` for a series that cannot be sent. */
export function seriesDayFields(
  series: Pick<ItemRow, "properties">,
  day: string,
  tenantZone: string,
  exception: Pick<RemoteEventFields, "recurrenceId" | "exceptionDates">,
): RemoteEventFields | null {
  const content = localEventFields(series.properties, tenantZone, true);
  if (content === null) return null;
  const { recurrenceId, exceptionDates } = exception;
  const endDate = copiedEndDate(series.properties, day, undefined) ?? null;
  return { ...content, date: day, endDate, recurrenceRule: null, recurrenceId, exceptionDates };
}

/** What the occurrence, sent as `fields`, changed of the content its series gives the day; everything without a series. */
export function lostOccurrenceFields(
  fields: RemoteEventFields,
  series: Pick<ItemRow, "properties"> | null,
  tenantZone: string,
  { properties }: ItemRow,
): RemoteEventFieldKey[] {
  const day = series === null ? null : occurrenceDayOf(properties);
  const content = series === null || day === null ? null : seriesDayFields(series, day, tenantZone, fields);
  return content === null ? [...REMOTE_EVENT_FIELD_KEYS] : lostEventFields(content, fields);
}

/** Tells the person that the provider's version, named by `transitionInstance`, replaced their change of the Event. */
export async function notifyOverwritten(
  client: PoolClient,
  target: { ids: CalendarSyncIds; eventItemId: string; calendarItemId: string; accountItemId: string },
  eventName: string | null,
  transitionInstance: string,
): Promise<void> {
  const { ids, eventItemId, calendarItemId, accountItemId } = target;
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
    linkHref: `?page=event&id=${eventItemId}`,
    sourceTable: "items",
    sourceId: eventItemId,
    transitionInstance,
    payload: { eventId: eventItemId, calendarId: calendarItemId },
  });
}
