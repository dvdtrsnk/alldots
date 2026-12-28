// The personal side of an exception the provider set back to its series, for a sync pass and for a push that met it; the
// space side is `boundEventSync.ts`.
import type { PoolClient } from "pg";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { updateItemWithClient } from "../../chokePoint/itemWrites.js";
import { CALENDAR_SYNC_WRITER } from "../../chokePoint/writerKind.js";
import type { createActionQueueAffinity } from "../../scheduler/actions.js";
import { originalStartOf } from "../cancelledOccurrences.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { hasOccurrenceAt, RESET_SYSTEM_KEYS, resetPatch } from "../occurrenceReset.js";
import { dayOfStart } from "../syncedEventFields.js";
import { enqueueCalendarCopyLookup } from "./calendarAccountSyncEnqueue.js";
import { NOTIFIED_EVENT_FIELD_KEYS } from "./calendarChangeNotifications.js";
import { deleteEventRemoteStates } from "./calendarSyncStore.js";
import { deleteEventPushState } from "./eventPushStore.js";

export interface OccurrenceReset {
  /** The occurrence's fields after the reset that a change notification names. */
  fields: Record<string, unknown>;
  /** Whether a notified field changed. */
  news: boolean;
}

/**
 * Makes the exception's item the plain occurrence of its series again and forgets its remote and push state, so that a
 * new exception of the day may take the item (`adoptLocalOccurrence`); a push it no longer waits for may have kept the
 * series from being paired, so its UID is looked up again. `null`, with nothing written, when the item or
 * its series is gone or the series here does not have the occurrence. The caller holds the item's calendar.
 */
export async function resetPersonalOccurrence(
  client: PoolClient,
  eventsDatabaseId: string,
  eventItemId: string,
  queueAffinity: ReturnType<typeof createActionQueueAffinity>,
): Promise<OccurrenceReset | null> {
  const item = await getItemById(client, eventsDatabaseId, eventItemId);
  const seriesId = item?.properties[EVENT_SERIES_ID_PROPERTY_KEY];
  if (item === null || item.deletedAt !== null || typeof seriesId !== "string") return null;
  const series = await getItemById(client, eventsDatabaseId, seriesId);
  if (series === null || series.deletedAt !== null) return null;
  const start = originalStartOf(item.properties, series.properties);
  if (start === null || !(await hasOccurrenceAt(client, series.properties, start))) return null;
  const patch = resetPatch(item.properties, series.properties, dayOfStart(start));
  await deleteEventRemoteStates(client, [eventItemId]);
  if ((await deleteEventPushState(client, eventItemId)) > 0) await enqueueCalendarCopyLookup(client, seriesId);
  const reset = await updateItemWithClient(
    client,
    { databaseId: eventsDatabaseId, itemId: eventItemId, propertiesPatch: patch },
    { writer: CALENDAR_SYNC_WRITER, allowedSystemKeys: RESET_SYSTEM_KEYS, queueAffinity },
  );
  const { name, date, timeFrom } = reset.properties;
  return {
    fields: { name: name ?? null, date, timeFrom: timeFrom ?? null },
    news: NOTIFIED_EVENT_FIELD_KEYS.some((key) => Object.hasOwn(patch, key)),
  };
}
