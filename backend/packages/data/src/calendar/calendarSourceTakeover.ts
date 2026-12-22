// The late takeover of a space Event's source of truth: a binding that qualifies only after the source ended (it was
// paired later, its calendar became writable, or its member may write again) becomes the source.
import type { Pool } from "pg";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getItemById, lockItemForShare } from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import {
  listEventsAwaitingSource,
  lockSourceRows,
  takeOverEndedSource,
  type AwaitingSourceFilter,
} from "./calendarBindingStore.js";
import { logger } from "./logger.js";
import { EVENT_CANCELLED_PROPERTY_KEY } from "./syncedEventKeys.js";

/**
 * In one transaction of the space, with the Event's `sourceOfTruth` rows and then its own row held, the order a sync and
 * a repeated attach take a binding and the item in: a live, not cancelled Event that lost its source of
 * truth gets the successor that qualifies (`takeOverEndedSource`); anything else is left as it is. Call it from any
 * scope with no transaction open.
 */
export function takeOverSpaceEventSource(pool: Pool, spaceId: string, eventId: string): Promise<void> {
  return runDetachedAsSystem("calendar-source-takeover", () =>
    runInTenant(spaceId, () =>
      withTransaction(pool, async (client) => {
        const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
        if (events === null) return;
        await lockSourceRows(client, spaceId, [eventId]);
        await lockItemForShare(client, events.id, eventId);
        const event = await getItemById(client, events.id, eventId);
        if (event === null || event.deletedAt !== null || event.properties[EVENT_CANCELLED_PROPERTY_KEY] === true)
          return;
        await takeOverEndedSource(client, spaceId, eventId);
      }),
    ),
  );
}

/**
 * `takeOverSpaceEventSource` for each Event without a source that a writable observer binding of the user waits on. A
 * tenant without a user (`null`) has no bindings.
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
  for (const { spaceId, eventId } of awaiting) await takeOverSpaceEventSource(pool, spaceId, eventId);
}

/**
 * `takeOverAwaitingSources` of one space after a request's own change committed. A failure is logged and not reported
 * as the failure of that change; the member's next sync pass makes the takeover.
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
