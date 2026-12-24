// The personal side of a provider's change of the days of a series, for a sync pass and for a push that merged it; the
// space side is `boundEventSync.ts`.
import type { PoolClient } from "pg";
import { getItemById, lockItemById } from "../../chokePoint/itemsStore.js";
import { itemDeleteWithClient } from "../../chokePoint/itemTrash.js";
import { CALENDAR_SYNC_WRITER } from "../../chokePoint/writerKind.js";
import type { createActionQueueAffinity } from "../../scheduler/actions.js";
import { getSystemTimezone } from "../../systemSettings.js";
import { assertValidTimezone } from "../../timezone.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY, EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { isDayGone, isPastEvent } from "../occurrenceReset.js";
import { enqueueCalendarCopyLookup } from "./calendarAccountSyncEnqueue.js";
import type { CalendarSyncIds } from "./calendarSyncStore.js";
import { lostOccurrenceFields, notifyOverwritten } from "./eventOverwritten.js";
import { deleteEventPushState, getEventPushState, isRestoredDayCode } from "./eventPushStore.js";
import { localEventFields } from "./remoteEventPatch.js";

/** The live occurrence items of the series with a day of their own and no remote state, in id order. */
async function listUnheldOccurrences(client: PoolClient, eventsDatabaseId: string, seriesId: string) {
  const { rows } = await client.query<{ id: string }>(
    `SELECT i.id FROM items i
      WHERE i.database_id = $1 AND i.deleted_at IS NULL AND i.properties->>$3 = $2 AND i.properties->>$4 IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM event_remote_state s WHERE s.event_item_id = i.id)
      ORDER BY i.id`,
    [eventsDatabaseId, seriesId, EVENT_SERIES_ID_PROPERTY_KEY, EVENT_OCCURRENCE_DATE_PROPERTY_KEY],
  );
  return rows.map((row) => row.id);
}

/**
 * Trashes, as the calendar sync, each live occurrence item no provider holds whose day is none of the series any more,
 * except a past one, which took place. A change of either that waited for its push is lost and told, and forgotten, and
 * the UID of the series is looked up again, for that push may have kept it from being paired; a waiting restore, whose
 * day the series may lack, goes on. `version` is the provider's of the series, `keptDays` the days whose item the
 * provider's own exceptions take next. The caller has written the series and holds its row and its calendar.
 */
export async function trashGoneDays(
  client: PoolClient,
  series: {
    ids: CalendarSyncIds;
    accountItemId: string;
    calendarItemId: string;
    eventItemId: string;
    version: string | null;
  },
  queueAffinity: ReturnType<typeof createActionQueueAffinity>,
  keptDays: ReadonlySet<string> = new Set(),
): Promise<void> {
  const { ids, accountItemId, calendarItemId, version } = series;
  const row = await getItemById(client, ids.eventsDatabaseId, series.eventItemId);
  if (row === null || row.deletedAt !== null) return;
  const tenantZone = await getSystemTimezone(client);
  assertValidTimezone(tenantZone);
  let forgotPush = false;
  for (const eventItemId of await listUnheldOccurrences(client, ids.eventsDatabaseId, series.eventItemId)) {
    const item = await lockItemById(client, ids.eventsDatabaseId, eventItemId);
    const day = item?.properties[EVENT_OCCURRENCE_DATE_PROPERTY_KEY];
    if (item === null || item.deletedAt !== null || typeof day !== "string") continue;
    if (keptDays.has(day)) continue;
    if (!(await isDayGone(client, row.properties, day))) continue;
    const push = await getEventPushState(client, eventItemId);
    if (push?.status === "pending") {
      if (isRestoredDayCode(push.lastErrorCode)) continue;
      const fields = localEventFields(item.properties, tenantZone, true);
      if (fields !== null && lostOccurrenceFields(fields, row, tenantZone, item).length > 0) {
        const target = { ids, eventItemId, calendarItemId, accountItemId };
        await notifyOverwritten(client, target, fields.name, `deleted:${version ?? ""}`);
      }
      await deleteEventPushState(client, eventItemId);
      forgotPush = true;
    }
    if (isPastEvent(item.properties, tenantZone)) continue;
    await itemDeleteWithClient(client, ids.eventsDatabaseId, eventItemId, {
      queueAffinity,
      writer: CALENDAR_SYNC_WRITER,
    });
  }
  if (forgotPush) await enqueueCalendarCopyLookup(client, series.eventItemId);
}
