// What the deletion of a member's copy of a series master or single Event does to the space Event: nothing yet, its source
// moves or ends, or the Event is cancelled for everybody. The space side only, in the transaction of one bound change
// (`boundEventSync.ts`), which holds the member's membership and the rows of the Event's sources.
import { getEventCalendarFacts } from "../eventCalendarFactsStore.js";
import { listDaysElsewhere } from "../eventDaysElsewhereStore.js";
import type { PoolClient } from "pg";
import { seriesItemIds } from "./boundEventOccurrences.js";
import { getItemById, lockItemById } from "../../chokePoint/itemsStore.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { EVENT_CANCELLED_PROPERTY_KEY } from "../syncedEventFields.js";
import { isDayGone, isPastEvent } from "../occurrenceReset.js";
import { getSystemTimezone } from "../../systemSettings.js";
import type { DatabaseRow, ItemRow } from "../../types.js";
import {
  endAllEventBindings,
  endEventSource,
  endSpaceEventBindingsById,
  getSpaceEventBindingById,
  isSourceRole,
  listEventBindings,
  lockActiveEventBindings,
  moveSourceToOwnCopy,
  recordEventCancellation,
  type SpaceEventBinding,
} from "../calendarBindingStore.js";
import type { PushedSpaceEvent } from "./boundEventOverwritten.js";
import { listWaitingBoundEventPushes, recordBoundEventPushCancelled } from "./boundEventPushStore.js";
import {
  cancelItem,
  type BoundChange,
  type BoundChangeOptions,
  type BoundSpaceOutcome,
  type LiveBoundEvent,
  type BoundBinding,
} from "./boundEventSync.js";
import { liveItem, pendingPushTo } from "./boundEventDayItems.js";
import { enqueueCalendarBoundEventPush, enqueueCalendarSpaceEventPairing } from "./calendarAccountSyncEnqueue.js";
import { filledText } from "./remoteEventPatch.js";

/**
 * The provider deleted the series master or single Event of a `sourceOfTruth` binding: marks the space Event and the
 * occurrence items of the series `cancelled` and ends every binding of the Event. The Events stay. Answers those with a
 * change that waited for its push to the source, which is lost: the push is queued to tell it. The ended binding of the
 * source keeps which items were `cancelled` before, for the return of the Event with the member's copy
 * (`boundEventReturn.ts`).
 */
async function cancelEvent(
  client: PoolClient,
  eventsDatabaseId: string,
  { row, binding }: LiveBoundEvent,
  source: SpaceEventBinding,
): Promise<PushedSpaceEvent[]> {
  const spaceZone = await getSystemTimezone(client);
  const lost: PushedSpaceEvent[] = [];
  const cancelledBefore: string[] = [];
  const daysElsewhere = await listDaysElsewhere(client, row.spaceEventId);
  const cancel = async (itemId: string, series: ItemRow | null): Promise<void> => {
    const cancelled = await cancelItem(client, eventsDatabaseId, itemId, binding.userId);
    if (cancelled === null) return;
    const { item, newly } = cancelled;
    if (!newly) cancelledBefore.push(itemId);
    const change = await recordBoundEventPushCancelled(client, itemId, source.id);
    if (change === null) return;
    await enqueueCalendarBoundEventPush(client, itemId);
    lost.push({ item, series, privateDetails: source.privateDetails, spaceZone, daysElsewhere, ...change });
  };
  // The occurrence items are listed with the series row held, which the creation of one takes.
  await cancel(row.spaceEventId, null);
  const series = await getItemById(client, eventsDatabaseId, row.spaceEventId);
  for (const itemId of await seriesItemIds(client, eventsDatabaseId, row.spaceEventId)) await cancel(itemId, series);
  await endAllEventBindings(client, binding.spaceId, binding.masterEventId);
  await recordEventCancellation(client, binding.spaceId, source.id, {
    icalUid: filledText(row.baseSnapshot.icalUid),
    cancelledBefore,
  });
  return lost;
}

/** Queues the pushes that wait under the binding, which ended: they settle as for an Event that lost its source. */
async function queueWaitingPushes(client: PoolClient, masterEventId: string, bindingId: string): Promise<void> {
  for (const { eventItemId } of await listWaitingBoundEventPushes(client, masterEventId, bindingId)) {
    await enqueueCalendarBoundEventPush(client, eventItemId);
  }
}

/**
 * The provider deleted the member's copy of a series master or single Event. Seen through the `sourceOfTruth`, the
 * member's other writable copy that is bound to the Event becomes the source: they moved it between their own
 * calendars, and `carryMove` brings what they changed on the way. With no such copy `decideDeletion` tells: the
 * deletion is held, it cancels the Event, or only the source's binding ends, as when its calendar goes away. Only then
 * may another member's copy take over, as before that it would hide a cancellation. Seen through any other binding, only
 * that binding ends.
 *
 * The caller holds the memberships and the Event's `sourceOfTruth` rows (`lockEventSource`). For a cancellation the
 * other active bindings come next, before any item: a member's sync holds its binding while it waits for the item.
 */
export async function applyMasterDeletion(
  client: PoolClient,
  events: DatabaseRow,
  { live }: Extract<BoundChange, { kind: "cancel" }>,
  { carryMove, decideDeletion }: BoundChangeOptions,
): Promise<BoundSpaceOutcome> {
  const { binding, row } = live;
  const { spaceId, masterEventId } = binding;
  const current = await getSpaceEventBindingById(client, spaceId, binding.bindingId);
  if (current?.state !== "active" || current.userId !== binding.userId) return { kind: "ended" };
  if (!isSourceRole(current.role)) {
    await endSpaceEventBindingsById(client, spaceId, [current.id]);
    return { kind: "applied", spaceEventId: row.spaceEventId };
  }
  const successor = await moveSourceToOwnCopy(client, spaceId, masterEventId, current);
  // While another member still has a copy, the deletion of a mirror, or of any source of a locked Event, says nothing
  // of the meeting.
  if (
    successor === null &&
    (current.role === "mirror" || (await getEventCalendarFacts(client, spaceId, masterEventId))?.lock != null) &&
    (await listEventBindings(client, spaceId, masterEventId)).some(
      (other) => other.state === "active" && other.id !== current.id,
    )
  ) {
    await endEventSource(client, spaceId, masterEventId, current.id);
    await enqueueCalendarSpaceEventPairing(client, spaceId, { eventId: masterEventId });
    return { kind: "applied", spaceEventId: row.spaceEventId };
  }
  if (successor === null) {
    const master = await getItemById(client, events.id, masterEventId);
    const decision = (await decideDeletion?.(filledText(master?.properties.icalUid))) ?? "hold";
    if (decision === "hold") return { kind: "held" };
    if (decision === "endSource") {
      await endEventSource(client, spaceId, masterEventId, current.id);
      await queueWaitingPushes(client, masterEventId, current.id);
      await enqueueCalendarSpaceEventPairing(client, spaceId, { eventId: masterEventId });
      return { kind: "applied", spaceEventId: row.spaceEventId };
    }
    await lockActiveEventBindings(client, spaceId, masterEventId);
    const lost = await cancelEvent(client, events.id, live, current);
    // The trash of a day waited too; `lost` are the changes.
    await queueWaitingPushes(client, masterEventId, current.id);
    return { kind: "applied", spaceEventId: row.spaceEventId, lost };
  }
  // Only a source of truth has changes of the member's own to carry: nothing is written because a mirror moved.
  const moved =
    current.role === "sourceOfTruth"
      ? await carryMove?.(client, { events, binding, source: current, successor })
      : undefined;
  return { kind: "applied", spaceEventId: row.spaceEventId, movedTo: successor.calendarItemId, ...moved };
}

/**
 * The provider changed the days of the series, which the caller holds and has written: marks each live occurrence item
 * no provider holds `cancelled` when its day is none of the series any more, except a past one, which took place.
 * A change of it that waited for its push is lost, and that push tells it. A waiting restore, whose day the series may lack, goes on. `keptDays` are the days
 * the provider has an exception of, whether its item took anything of it or not.
 */
export async function cancelGoneDays(
  client: PoolClient,
  eventsDatabaseId: string,
  { masterEventId, userId }: BoundBinding,
  { source, keptDays }: { source: SpaceEventBinding | null; keptDays: ReadonlySet<string> | undefined },
): Promise<void> {
  const series = await liveItem(client, eventsDatabaseId, masterEventId);
  if (series === null) return;
  const spaceZone = await getSystemTimezone(client);
  for (const itemId of await seriesItemIds(client, eventsDatabaseId, masterEventId)) {
    const item = await lockItemById(client, eventsDatabaseId, itemId);
    const day = item?.properties[EVENT_OCCURRENCE_DATE_PROPERTY_KEY];
    if (item === null || typeof day !== "string" || item.properties[EVENT_CANCELLED_PROPERTY_KEY] === true) continue;
    if (keptDays?.has(day) || isPastEvent(item.properties, spaceZone)) continue;
    if (!(await isDayGone(client, series.properties, day))) continue;
    const pending = await pendingPushTo(client, source, itemId);
    if (pending?.restoresDay && !pending.isEnded) continue;
    await cancelItem(client, eventsDatabaseId, itemId, userId);
    if (source === null || (await recordBoundEventPushCancelled(client, itemId, source.id)) === null) continue;
    await enqueueCalendarBoundEventPush(client, itemId);
  }
}
