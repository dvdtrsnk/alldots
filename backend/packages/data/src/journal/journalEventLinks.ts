import { collectItemLinks, parseMarkdown } from "@alldots/block-model";
import type { PoolClient } from "pg";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { getDatabase, getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getTenantUserId } from "../auth/usersStore.js";
import { deletePointersOfEnd, listPointerTargets } from "../projectTransfer/personalSpaceLinksStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import * as propertiesStore from "../chokePoint/propertiesStore.js";
import { createRelationWithClient, deleteRelationWithClient } from "../chokePoint/relationOps.js";
import type { SystemRelationWriteContext } from "../chokePoint/relationEdgeContext.js";
import * as relationsStore from "../chokePoint/relationsStore.js";
import { JOURNAL_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { JOURNAL_EVENT_LINKS_OWNER_PROCESS } from "./journalOwnerProcesses.js";

const JOURNAL_EVENT_LINKS_CONTEXT: SystemRelationWriteContext = { ownerProcess: JOURNAL_EVENT_LINKS_OWNER_PROCESS };

/**
 * The links to Events of shared projects, which no edge can hold, have one pointer each. The pointer of a link that
 * left is deleted here. A link to an item the tenant does not hold and has no pointer is looked up by a job, since
 * the spaces are read in transactions of their own.
 */
async function syncSharedEventLinks(
  client: PoolClient,
  journalItemId: string,
  linkedIds: readonly string[],
  end: { definitionId: string; sideA: boolean },
): Promise<void> {
  const pointerEnd = { ...end, itemId: journalItemId };
  await deletePointersOfEnd(client, pointerEnd, linkedIds);
  if (linkedIds.length === 0 || (await getTenantUserId(client)) === null) return;
  const elsewhere = await listItemsElsewhere(client, linkedIds);
  if (elsewhere.length === 0) return;
  const pointed = new Set(await listPointerTargets(client, pointerEnd));
  if (elsewhere.every((id) => pointed.has(id.toLowerCase()))) return;
  await enqueueJob(
    client,
    CORE_TASK_NAMES.LINK_JOURNAL_SHARED_EVENTS,
    { journalItemId },
    { jobKey: `journal-shared-events:${journalItemId}` },
  );
}

/** Which of `ids` name no item of the tenant in scope. */
export async function listItemsElsewhere(client: PoolClient, ids: readonly string[]): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
    [ids],
  );
  const local = new Set(rows.map((row) => row.id));
  return ids.filter((id) => !local.has(id.toLowerCase()));
}

/** The `events` relation of the Journal, and its ends as a pointer names them. */
export async function readJournalEventRelation(client: PoolClient) {
  const journal = await getDatabaseByModuleId(client, JOURNAL_MODULE_ID);
  const property = journal ? await propertiesStore.getPropertyByKey(client, journal.id, "events") : null;
  const definition = property ? await relationsStore.getRelationDefinitionByPropertyId(client, property.id) : null;
  const eventsDatabaseId = property?.config.targetDatabaseId;
  if (!journal || !property || !definition || typeof eventsDatabaseId !== "string") {
    throw new Error("Journal has no 'events' relation");
  }
  const sideA = definition.propertyIdA === property.id;
  const first = sideA ? property : await propertiesStore.getProperty(client, definition.propertyIdA);
  const firstDatabase = first && (await getDatabase(client, first.databaseId));
  if (!first || !firstDatabase) throw new Error("Journal's 'events' relation has no first side");
  return {
    journal,
    property,
    definition,
    eventsDatabaseId,
    pointer: {
      definitionId: definition.id,
      sideA,
      databaseKey: firstDatabase.key ?? firstDatabase.id,
      relationKey: first.key,
    },
  };
}

/** The item ids a page links to (`alldots://items/<id>`). */
export function pageLinkIds(markdown: string): readonly string[] {
  return collectItemLinks(parseMarkdown(markdown)).ids;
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
  const { journal, property, definition, eventsDatabaseId, pointer } = await readJournalEventRelation(client);
  const entry = await itemsStore.lockItemById(client, journal.id, journalItemId);
  if (!entry || entry.deletedAt) return;

  const linkedIds = pageLinkIds(markdown);
  const live =
    linkedIds.length === 0
      ? []
      : (
          await client.query<{ id: string }>(
            "SELECT id FROM items WHERE database_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL",
            [eventsDatabaseId, linkedIds],
          )
        ).rows.map((row) => row.id);
  await syncSharedEventLinks(client, journalItemId, linkedIds, pointer);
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
