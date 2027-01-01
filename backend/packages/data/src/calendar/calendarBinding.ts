// The removal of the personal items of a member that a space now holds: the pairing drops the copies it binds to a
// space Event through it.
import type { PoolClient } from "pg";
import { lockTrashedItemBefore } from "../chokePoint/itemsStore.js";
import { itemDeleteWithClient, purgeTrashedSubtreeWithClient } from "../chokePoint/itemTrash.js";
import { CALENDAR_BINDING_WRITER } from "../chokePoint/writerKind.js";
import { hasPageContentLocked } from "../docs/pageContent.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";

/**
 * Removes the items for good, in the order given (soft delete, then purge, so the trash holds nothing to restore) as
 * the `calendarBinding` writer, which records no push to a provider. A page goes with its item, so an item whose page
 * has content fails the transaction with `contentFound`. That is checked with the item held `FOR UPDATE`: a first page write
 * takes its lock on the item as it commits, and the lock an Event write takes would let it commit after the check.
 */
export async function removePersonalItems(
  client: PoolClient,
  databaseId: string,
  itemIds: readonly string[],
  contentFound: () => Error,
): Promise<void> {
  const queueAffinity = createActionQueueAffinity();
  const { rows } = await client.query<{ cutoff: Date }>("SELECT now() + interval '1 second' AS cutoff");
  const cutoff = rows[0]?.cutoff;
  if (cutoff === undefined) throw new Error("The database returned no time");
  // All are trashed before the first is purged, so that no series takes over the day of an occurrence removed with it.
  for (const itemId of itemIds) {
    await itemDeleteWithClient(client, databaseId, itemId, { queueAffinity, writer: CALENDAR_BINDING_WRITER });
  }
  for (const itemId of itemIds) {
    await lockTrashedItemBefore(client, databaseId, itemId, cutoff);
    if (await hasPageContentLocked(client, itemId)) throw contentFound();
    await purgeTrashedSubtreeWithClient(client, itemId, cutoff);
  }
}
