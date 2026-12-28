// The return of a space Event that the deletion of its source's copy cancelled: a copy of the same member is at the
// provider again, so the event was not cancelled. The cancellation left a record on the binding it ended
// (`EventCancellation`), by which the lookup finds the Event and which says what is not taken back here. The space
// side only: the pass then pairs the copy as an `observer`, and the late takeover makes it the source.
import type { Pool, PoolClient } from "pg";
import { seriesItemIds } from "./boundEventOccurrences.js";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { updateItemWithClient } from "../../chokePoint/itemWrites.js";
import { CALENDAR_SYNC_WRITER } from "../../chokePoint/writerKind.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { getActiveSpaceMembership } from "../../tenancy/membershipsStore.js";
import type { DatabaseRow } from "../../types.js";
import { listEventCancellations, lockSourceRows } from "../calendarBindingStore.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { isDayGone } from "../occurrenceReset.js";
import {
  dayOfStart,
  EVENT_CANCELLED_PROPERTY_KEY,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
  readExceptionDates,
} from "../syncedEventFields.js";
import type { RemoteEvent } from "./adapter.js";
import {
  listSpaceEventsByUid,
  lockSpaceEventUids,
  uidOf,
  type PairableEvent,
  type SpaceEventMatch,
} from "./boundEventPairing.js";
import { inSpaceAsMember } from "./boundEventSync.js";
import { lockLiveItem } from "./boundEventDayItems.js";
import { enqueueCalendarSpaceEventPairing } from "./calendarAccountSyncEnqueue.js";
import { filledText } from "./remoteEventPatch.js";

type Copy = Pick<PairableEvent<unknown>, "event" | "overrides">;

/**
 * Whether the series that comes back has the occurrence of a cancelled item: the copy has an exception of its start, or
 * the day by its rule, or does not leave it out while the space's series, which keeps its own rule, has it.
 */
async function hasDayOf(
  client: PoolClient,
  { event, overrides }: Copy,
  series: Record<string, unknown>,
  properties: Readonly<Record<string, unknown>>,
): Promise<boolean> {
  const start =
    filledText(properties[EVENT_RECURRENCE_ID_PROPERTY_KEY]) ??
    filledText(properties[EVENT_OCCURRENCE_DATE_PROPERTY_KEY]);
  if (start === null) return true;
  const day = dayOfStart(start);
  const isException = ({ fields: { recurrenceId } }: RemoteEvent) =>
    recurrenceId !== null && dayOfStart(recurrenceId) === day;
  if (overrides.some(isException)) return true;
  if (readExceptionDates(event.fields.exceptionDates)?.some((entry) => dayOfStart(entry) === day)) return false;
  return !(await isDayGone(client, { ...event.fields }, day)) || !(await isDayGone(client, series, day));
}

async function clearCancelled(
  client: PoolClient,
  events: DatabaseRow,
  itemId: string,
  actingUserId: string,
): Promise<void> {
  await updateItemWithClient(
    client,
    { databaseId: events.id, itemId, propertiesPatch: { [EVENT_CANCELLED_PROPERTY_KEY]: null } },
    { writer: CALENDAR_SYNC_WRITER, allowedSystemKeys: [EVENT_CANCELLED_PROPERTY_KEY], actingUserId },
  );
}

/**
 * Takes the cancellation of the Event `match` back for the member's `copy`. The Event is not `cancelled` any more, and
 * neither is an item of it but for those that were before the cancellation and for the days the copy leaves out. The
 * item of a day that was opened since has the mark of its series, so it is not among those the cancellation knew.
 * The copies of the other members are looked for again. An Event that lost the mark in an earlier run and still has no
 * source stays as it is. `false`, with nothing written, when the Event may not come back any more: it is trashed, has
 * another source, or another live Event of the space has the UID by now, or the member may not write there.
 *
 * The locks are the member's membership, the UIDs as an attach takes them, the Event's `sourceOfTruth` rows, which an
 * ending of the Event's bindings holds too, then the items, the series first.
 */
export async function returnCancelledEvent(
  pool: Pool,
  userId: string,
  { spaceId, eventId }: Pick<SpaceEventMatch, "spaceId" | "eventId">,
  copy: Copy,
): Promise<boolean> {
  const returned = await inSpaceAsMember(pool, { spaceId, userId }, async (client) => {
    const membership = await getActiveSpaceMembership(client, spaceId, userId, { lock: "share" });
    const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
    if (membership === null || membership.role === "viewer" || events === null) return false;
    const read = await getItemById(client, events.id, eventId);
    const uids = [filledText(read?.properties.icalUid), uidOf(copy.event)].flatMap((uid) => uid ?? []);
    await lockSpaceEventUids(client, spaceId, uids);
    await lockSourceRows(client, spaceId, [eventId]);
    const [record] = await listEventCancellations(client, spaceId, userId, { eventIds: [eventId], uids: [] });
    if (record === undefined) return false;
    const master = await lockLiveItem(client, events, eventId);
    if (master === null) return false;
    const live = await listSpaceEventsByUid(client, events.id, uids);
    if (live.some(({ id }) => id !== eventId)) return false;
    if (master.properties[EVENT_CANCELLED_PROPERTY_KEY] !== true) return true;
    await clearCancelled(client, events, eventId, userId);
    for (const itemId of await seriesItemIds(client, events.id, eventId)) {
      if (record.cancellation.cancelledBefore.includes(itemId)) continue;
      const item = await lockLiveItem(client, events, itemId);
      if (item?.properties[EVENT_CANCELLED_PROPERTY_KEY] !== true) continue;
      if (await hasDayOf(client, copy, master.properties, item.properties)) {
        await clearCancelled(client, events, itemId, userId);
      }
    }
    await enqueueCalendarSpaceEventPairing(client, spaceId, { eventId });
    return true;
  });
  return returned === true;
}
