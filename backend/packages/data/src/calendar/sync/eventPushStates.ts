// What a push leaves in this tenant besides the provider's copy: the one owner of the remote event it wrote, and the
// day a restored exception stands for.
import type { PoolClient } from "pg";
import { getTenantUserId } from "../../auth/usersStore.js";
import { getItemById, lockItemById } from "../../chokePoint/itemsStore.js";
import { itemDeleteWithClient } from "../../chokePoint/itemTrash.js";
import { updateItemWithClient } from "../../chokePoint/itemWrites.js";
import { CALENDAR_SYNC_WRITER } from "../../chokePoint/writerKind.js";
import { createActionQueueAffinity } from "../../scheduler/actions.js";
import { endMemberBindings } from "../calendarBindingStore.js";
import { isRegularStartOf } from "../cancelledOccurrences.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { dayOfStart } from "../syncedEventFields.js";
import { enqueueCalendarAccountSync } from "./calendarAccountSyncEnqueue.js";
import {
  deleteEventRemoteStates,
  findEventByRemoteId,
  upsertEventRemoteState,
  type CalendarSyncIds,
  clearCalendarCursor,
  deleteBoundEventRemoteStatesOfSeries,
  listBoundEventRemoteStates,
  releaseCalendarSyncPass,
} from "./calendarSyncStore.js";
import { getEventPushState } from "./eventPushStore.js";

/** The personal Event a push stores for. */
interface OwnerEvent {
  ids: CalendarSyncIds;
  eventItemId: string;
}

/**
 * Stores what a push wrote as the state of its personal Event, which alone owns the remote event from then on: a
 * personal Event the sync made for it (a pass that read the provider between the write and this store) is removed, and
 * a binding such a pass made of it ends. `false`, with nothing written, when a personal Event with a change of its own
 * holds it.
 */
export async function storeOwnedEvent(
  client: PoolClient,
  { ids, eventItemId }: OwnerEvent,
  accountItemId: string,
  state: Parameters<typeof upsertEventRemoteState>[1],
): Promise<boolean> {
  const duplicate = await findEventByRemoteId(client, state.calendarItemId, state.remoteId);
  if (duplicate !== null && duplicate !== eventItemId) {
    await lockItemById(client, ids.eventsDatabaseId, duplicate);
    if ((await getEventPushState(client, duplicate)) !== null) return false;
    await deleteEventRemoteStates(client, [duplicate]);
    await itemDeleteWithClient(client, ids.eventsDatabaseId, duplicate, {
      queueAffinity: createActionQueueAffinity(),
      writer: CALENDAR_SYNC_WRITER,
    });
  }
  await endBindingOfOwnEvent(client, accountItemId, state.calendarItemId, state.remoteId);
  await upsertEventRemoteState(client, state);
  return true;
}

/**
 * Ends the member's binding of the remote event and removes its bound states and those of its exceptions. When an
 * exception's went, the next pass has to read it again: the calendar loses its cursor, a running pass its claim.
 */
async function endBindingOfOwnEvent(
  client: PoolClient,
  accountItemId: string,
  calendarItemId: string,
  remoteId: string,
): Promise<void> {
  const bound = await listBoundEventRemoteStates(client, [calendarItemId], [remoteId]);
  const userId = await getTenantUserId(client);
  if (userId !== null && bound.length > 0) {
    await endMemberBindings(
      client,
      userId,
      bound.map((row) => ({ spaceId: row.spaceTenantId, eventId: row.spaceEventId, calendarItemId })),
    );
  }
  const removed = await deleteBoundEventRemoteStatesOfSeries(client, calendarItemId, remoteId);
  if (removed === bound.length) return;
  await clearCalendarCursor(client, calendarItemId);
  await releaseCalendarSyncPass(client, accountItemId);
  await enqueueCalendarAccountSync(client, accountItemId);
}

/**
 * Stores, on a restored exception that came as the provider's own and so has no `occurrenceDate`, the day whose regular
 * occurrence it stands for: what an attach of the series takes off its list by. The start it names tells that only until
 * the series gets another start time.
 */
export async function keepRestoredDay(
  client: PoolClient,
  { ids, eventItemId }: OwnerEvent,
  seriesEventId: string,
  recurrenceId: string | null,
): Promise<void> {
  const item = await getItemById(client, ids.eventsDatabaseId, eventItemId);
  const master = await getItemById(client, ids.eventsDatabaseId, seriesEventId);
  if (item === null || item.deletedAt !== null || master === null || recurrenceId === null) return;
  if (item.properties[EVENT_OCCURRENCE_DATE_PROPERTY_KEY] != null) return;
  if (!isRegularStartOf(master.properties, recurrenceId)) return;
  await updateItemWithClient(
    client,
    {
      databaseId: ids.eventsDatabaseId,
      itemId: eventItemId,
      propertiesPatch: { [EVENT_OCCURRENCE_DATE_PROPERTY_KEY]: dayOfStart(recurrenceId) },
    },
    { writer: CALENDAR_SYNC_WRITER, allowedSystemKeys: [EVENT_OCCURRENCE_DATE_PROPERTY_KEY] },
  );
}
