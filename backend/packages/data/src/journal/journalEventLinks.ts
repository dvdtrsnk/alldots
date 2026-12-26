import { collectItemLinks, parseMarkdown } from "@alldots/block-model";
import type { PoolClient } from "pg";
import { getDatabase, getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getTenantUserId } from "../auth/usersStore.js";
import { deletePointersOfEnd, insertPointerOfEnd } from "../projectTransfer/personalSpaceLinksStore.js";
import { inTenantOf } from "../projectTransfer/sharedHealthRecords/scope.js";
import { listActiveSpaceMemberships } from "../tenancy/membershipsStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import * as propertiesStore from "../chokePoint/propertiesStore.js";
import { createRelationWithClient, deleteRelationWithClient } from "../chokePoint/relationOps.js";
import type { SystemRelationWriteContext } from "../chokePoint/relationEdgeContext.js";
import * as relationsStore from "../chokePoint/relationsStore.js";
import { EVENTS_MODULE_ID, JOURNAL_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { JOURNAL_EVENT_LINKS_OWNER_PROCESS } from "./journalOwnerProcesses.js";

const JOURNAL_EVENT_LINKS_CONTEXT: SystemRelationWriteContext = { ownerProcess: JOURNAL_EVENT_LINKS_OWNER_PROCESS };

/** The live Events among `itemIds` that the shared projects of the person hold, with the space each is in. */
async function findSharedEvents(
  client: PoolClient,
  itemIds: readonly string[],
): Promise<{ spaceId: string; itemId: string }[]> {
  const userId = itemIds.length === 0 ? null : await getTenantUserId(client);
  if (userId === null) return [];
  const found: { spaceId: string; itemId: string }[] = [];
  for (const { tenantId } of await listActiveSpaceMemberships(client, userId)) {
    const rows = await inTenantOf(client, tenantId, async () => {
      const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
      if (!events) return [];
      const { rows: live } = await client.query<{ id: string }>(
        "SELECT id FROM items WHERE database_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL",
        [events.id, itemIds],
      );
      return live;
    });
    found.push(...rows.map((row) => ({ spaceId: tenantId, itemId: row.id })));
  }
  return found;
}

/** The links to Events of shared projects, which no edge can hold: one per linked Event, none for a link that left. */
async function syncSharedEventLinks(
  client: PoolClient,
  journalItemId: string,
  linkedIds: readonly string[],
  relation: { definitionId: string; sideA: boolean; databaseKey: string; relationKey: string },
): Promise<void> {
  const end = { definitionId: relation.definitionId, sideA: relation.sideA, itemId: journalItemId };
  await deletePointersOfEnd(client, end, linkedIds);
  const { rows: own } = await client.query<{ id: string }>(
    "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
    [linkedIds],
  );
  const local = new Set(own.map((row) => row.id));
  const elsewhere = linkedIds.filter((id) => !local.has(id));
  for (const event of await findSharedEvents(client, elsewhere)) {
    await insertPointerOfEnd(client, { ...relation, itemId: journalItemId }, event);
  }
}

/**
 * Keeps `events` equal to the live Events the page links to (`alldots://items/<id>`); other links are plain content.
 * Nothing is written when the sets already match. The entry row is locked before its edges are read, so two syncs
 * of one entry serialize. RLS hides other tenants' items, so a link to one creates no edge; a link to an Event of a
 * shared project of the person is kept as a pointer.
 */
export async function syncJournalEventLinks(
  client: PoolClient,
  journalItemId: string,
  markdown: string,
): Promise<void> {
  const journal = await getDatabaseByModuleId(client, JOURNAL_MODULE_ID);
  const property = journal ? await propertiesStore.getPropertyByKey(client, journal.id, "events") : null;
  const definition = property ? await relationsStore.getRelationDefinitionByPropertyId(client, property.id) : null;
  const eventsDatabaseId = property?.config.targetDatabaseId;
  if (!journal || !property || !definition || typeof eventsDatabaseId !== "string") {
    throw new Error("Journal has no 'events' relation");
  }
  const entry = await itemsStore.lockItemById(client, journal.id, journalItemId);
  if (!entry || entry.deletedAt) return;

  const linkedIds = collectItemLinks(parseMarkdown(markdown)).ids;
  const live =
    linkedIds.length === 0
      ? []
      : (
          await client.query<{ id: string }>(
            "SELECT id FROM items WHERE database_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL",
            [eventsDatabaseId, linkedIds],
          )
        ).rows.map((row) => row.id);
  const definitionSideA = definition.propertyIdA === property.id;
  const sideA = definitionSideA ? property : await propertiesStore.getProperty(client, definition.propertyIdA);
  const sideADatabase = sideA && (await getDatabase(client, sideA.databaseId));
  if (!sideA || !sideADatabase) throw new Error("Journal's 'events' relation has no first side");
  await syncSharedEventLinks(client, journalItemId, linkedIds, {
    definitionId: definition.id,
    sideA: definitionSideA,
    databaseKey: sideADatabase.key ?? sideADatabase.id,
    relationKey: sideA.key,
  });
  const wanted = new Set(live);
  const edges = await relationsStore.listRelationsForItem(client, definition.id, journalItemId);
  const current = new Set(edges.map((edge) => relationsStore.otherSide(edge, journalItemId)));

  for (const eventId of [...wanted].sort()) {
    if (current.has(eventId)) continue;
    await createRelationWithClient(
      client,
      { relationPropertyId: property.id, callerItemId: journalItemId, targetItemId: eventId },
      JOURNAL_EVENT_LINKS_CONTEXT,
    );
  }
  for (const eventId of [...current].sort()) {
    if (wanted.has(eventId)) continue;
    await deleteRelationWithClient(
      client,
      { relationPropertyId: property.id, callerItemId: journalItemId, targetItemId: eventId },
      JOURNAL_EVENT_LINKS_CONTEXT,
    );
  }
}
