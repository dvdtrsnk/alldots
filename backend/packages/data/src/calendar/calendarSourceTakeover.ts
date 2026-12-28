// Brings the bindings of a space Event without a source of truth in line with the Event as it is now. A live Event that
// lost its source gets a successor: a binding that qualifies only after the source ended (it was paired later, its
// calendar became writable, or its member may write again). An Event that ended, because it is cancelled, trashed or
// purged, keeps no binding: a pairing that read it live can commit its binding after the ending passed, and the member's
// own copy comes back only once that binding ends.
import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getItemsByIdsInDatabaseIncludingDeleted, lockItemForShare } from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import {
  endSpaceEventBindingsById,
  listEventsAwaitingSource,
  listEventsWithSuccessor,
  lockActiveEventBindings,
  lockSourceRows,
  takeOverEndedSource,
  type AwaitingSourceFilter,
} from "./calendarBindingStore.js";
import { logger } from "./logger.js";
import { listEventsWithPendingTrash } from "./sync/boundEventPushStore.js";
import { EVENT_CANCELLED_PROPERTY_KEY } from "./syncedEventKeys.js";

/**
 * What an Event is to its bindings. `trashed` also stands for a purged one; `trashPending` is one whose trash waits for
 * its push, which ends the bindings itself.
 */
type EventStanding = "live" | "cancelled" | "trashed" | "trashPending";

/** The standing of each of the space's Events, read without a lock. */
async function readStandings(
  client: PoolClient,
  eventsDatabaseId: string,
  eventIds: readonly string[],
): Promise<(eventId: string) => EventStanding> {
  const rows = await getItemsByIdsInDatabaseIncludingDeleted(client, eventsDatabaseId, [...eventIds]);
  const items = new Map(rows.map((item) => [item.id, item]));
  const pending = await listEventsWithPendingTrash(client, eventIds);
  return (eventId) => {
    const item = items.get(eventId);
    if (item?.properties[EVENT_CANCELLED_PROPERTY_KEY] === true) return "cancelled";
    if (item !== undefined && item.deletedAt === null) return "live";
    return pending.has(eventId) ? "trashPending" : "trashed";
  };
}

/**
 * One transaction of `takeOverSpaceEventSource`; `false` when the Event changed under it and it has to run again. The
 * locks are taken in the order of the push that settles a trash: the Event's `sourceOfTruth` rows, its active bindings,
 * then the item. An ending in progress holds the first, or the second for an Event nobody attached that others follow, so
 * what it committed is read after them.
 */
async function settleEventSource(client: PoolClient, spaceId: string, eventId: string): Promise<boolean> {
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) return true;
  const readStanding = async () => (await readStandings(client, events.id, [eventId]))(eventId);
  await lockSourceRows(client, spaceId, [eventId]);
  if ((await readStanding()) === "live") {
    await lockItemForShare(client, events.id, eventId);
    // The bindings of an Event that ended meanwhile are locked before the item, so not in this transaction.
    if ((await readStanding()) !== "live") return false;
    await takeOverEndedSource(client, spaceId, eventId);
    return true;
  }
  const bindingIds = await lockActiveEventBindings(client, spaceId, eventId);
  let standing = await readStanding();
  if (standing === "trashed") {
    await lockItemForShare(client, events.id, eventId);
    standing = await readStanding();
  }
  if (standing === "live") return false;
  // The Event can still be restored, so a source it lost goes to its successor as a live one's does.
  if (standing === "trashPending") await takeOverEndedSource(client, spaceId, eventId);
  // Only the Event's return takes a cancellation back, under the `sourceOfTruth` rows, so it needs no lock of the item.
  else await endSpaceEventBindingsById(client, spaceId, bindingIds);
  return true;
}

function inSpace<T>(pool: Pool, spaceId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
  return runDetachedAsSystem("calendar-source-takeover", () => runInTenant(spaceId, () => withTransaction(pool, work)));
}

/**
 * In a transaction of the space: a live, not cancelled Event that lost its source of truth, or one whose trash waits for
 * its push, gets the successor that qualifies (`takeOverEndedSource`), and every active binding ends of an Event that is
 * cancelled, or that is trashed or purged with no push of the trash pending. Anything else is left as it is. Call it from any scope with no transaction
 * open.
 */
export async function takeOverSpaceEventSource(pool: Pool, spaceId: string, eventId: string): Promise<void> {
  while (!(await inSpace(pool, spaceId, (client) => settleEventSource(client, spaceId, eventId))));
}

/** The Events whose row no open transaction is writing, read without waiting for one. */
async function listUnwrittenEvents(
  client: PoolClient,
  eventsDatabaseId: string,
  eventIds: readonly string[],
): Promise<Set<string>> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM items WHERE database_id = $1 AND id = ANY($2::uuid[]) FOR SHARE SKIP LOCKED",
    [eventsDatabaseId, eventIds],
  );
  return new Set(rows.map((row) => row.id));
}

/**
 * The Events among `eventIds`, none with an active source, that `takeOverSpaceEventSource` has to look at under its
 * locks. A live one without a successor needs that only while its row is being written: the write can be a trash that
 * began before the user's binding was there, so nothing else ends the binding. A trash that waits for its push does,
 * for the push may be ending the bindings it found before that one.
 */
async function listEventsToSettle(client: PoolClient, spaceId: string, eventIds: readonly string[]): Promise<string[]> {
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) return [];
  const unwritten = await listUnwrittenEvents(client, events.id, eventIds);
  const standingOf = await readStandings(client, events.id, eventIds);
  const withSuccessor = await listEventsWithSuccessor(client, spaceId, eventIds);
  return eventIds.filter(
    (eventId) => standingOf(eventId) !== "live" || withSuccessor.has(eventId) || !unwritten.has(eventId),
  );
}

/**
 * `takeOverSpaceEventSource` for each Event without a source that a binding of the user follows and that needs it. Every
 * sync pass runs this, so the Events of a space are looked through in one transaction. A tenant without a user (`null`)
 * has no bindings.
 */
export async function takeOverAwaitingSources(
  pool: Pool,
  userId: string | null,
  filter: AwaitingSourceFilter,
): Promise<void> {
  if (userId === null) return;
  const awaiting = await runDetachedAsSystem("calendar-source-takeover", () =>
    withTransaction(pool, (client) => listEventsAwaitingSource(client, userId, filter)),
  );
  for (const spaceId of new Set(awaiting.map((event) => event.spaceId))) {
    const eventIds = awaiting.filter((event) => event.spaceId === spaceId).map((event) => event.eventId);
    const toSettle = await inSpace(pool, spaceId, (client) => listEventsToSettle(client, spaceId, eventIds));
    for (const eventId of toSettle) await takeOverSpaceEventSource(pool, spaceId, eventId);
  }
}

/**
 * `takeOverAwaitingSources` of one space after a request's own change committed. A failure is logged and not reported
 * as the failure of that change; the member's next sync pass makes up for it.
 */
export async function takeOverAfterCommittedChange(pool: Pool, userId: string, spaceId: string): Promise<void> {
  try {
    await takeOverAwaitingSources(pool, userId, { spaceId });
  } catch (error) {
    logger.error(
      { spaceId, userId, errorName: error instanceof Error ? error.name : typeof error },
      "Failed to take over the source of truth of space events",
    );
  }
}
