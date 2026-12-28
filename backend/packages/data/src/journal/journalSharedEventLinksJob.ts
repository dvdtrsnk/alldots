// The pointers from a diary entry to the Events of shared projects its page links to. The job runs in the person's
// personal tenant and reads each space in a transaction of its own.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { getTenantUserId } from "../auth/usersStore.js";
import { inSharedSpace } from "../calendar/sharedEventMailSpace.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { insertPointerOfEnd } from "../projectTransfer/personalSpaceLinksStore.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { listActiveSpaceMemberships, lockActiveMembership } from "../tenancy/membershipsStore.js";
import { readPageMarkdown } from "../docs/pageMarkdown.js";
import { listItemsElsewhere, pageLinkIds, readJournalEventRelation } from "./journalEventLinks.js";

const payloadSchema = z.object({ journalItemId: z.uuid() });

/** The links of the live entry's page to items the tenant does not hold; the entry is locked. */
async function lockLinksElsewhere(client: PoolClient, journalItemId: string): Promise<string[]> {
  const { journal } = await readJournalEventRelation(client);
  const entry = await itemsStore.lockItemById(client, journal.id, journalItemId);
  if (!entry || entry.deletedAt) return [];
  const { markdown } = await readPageMarkdown(client, journalItemId);
  return listItemsElsewhere(client, pageLinkIds(markdown));
}

export async function handleLinkJournalSharedEventsTask(pool: Pool, payload: unknown): Promise<void> {
  const { journalItemId } = payloadSchema.parse(payload);
  const read = await withTransaction(pool, async (client) => ({
    userId: await getTenantUserId(client),
    linkedIds: await lockLinksElsewhere(client, journalItemId),
  }));
  const { userId, linkedIds } = read;
  if (userId === null || linkedIds.length === 0) return;

  const spaces = await withTransaction(pool, (client) => listActiveSpaceMemberships(client, userId));
  const events: { spaceId: string; itemId: string }[] = [];
  for (const { tenantId } of spaces) {
    const found = await inSharedSpace(pool, tenantId, userId, async (client) => {
      const database = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
      if (!database) return [];
      const { rows } = await client.query<{ id: string }>(
        "SELECT id FROM items WHERE database_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL",
        [database.id, linkedIds],
      );
      return rows;
    });
    events.push(...(found ?? []).map((row) => ({ spaceId: tenantId, itemId: row.id })));
  }
  if (events.length === 0) return;

  await withTransaction(pool, async (client) => {
    // Read again under the entry's lock: a link can have left the page since the spaces were read.
    const linked = new Set((await lockLinksElsewhere(client, journalItemId)).map((id) => id.toLowerCase()));
    const { pointer } = await readJournalEventRelation(client);
    for (const event of events) {
      if (!linked.has(event.itemId)) continue;
      if ((await lockActiveMembership(client, event.spaceId, userId)) === null) continue;
      await insertPointerOfEnd(client, { ...pointer, itemId: journalItemId }, event);
    }
  });
}
