// Threads without a mailbox in a tenant of its own: mail that came back with a shared project. No provider and no folder
// holds it, so its project is its place: out of its last project it goes to the trash, and purging that project erases
// it.
import type { PoolClient } from "pg";
import { z } from "zod";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import type { ItemPurgePreLockHook, ItemRestoreHook, RelationEdgeDeleteHook } from "../chokePoint/hooks.js";
import { itemDeleteWithClient, restoreItemWithClient } from "../chokePoint/itemTrash.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { getRelationDefinitionByPropertyId } from "../chokePoint/relationsStore.js";
import { SYSTEM_WRITER } from "../chokePoint/writerKind.js";
import { runAtBodyEndOnce } from "../db/pool.js";
import { listMailThreadLinks } from "../projectTransfer/personalSpaceLinksStore.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { EMAILS_MODULE_ID, THREADS_MODULE_ID } from "../seed/emailModuleKeys.js";
import { lockMailThreadMutation } from "./mailThreadMutationGuard.js";
import { isSharedMailWriter } from "./sharedMail/sharedMailWriter.js";
import { eraseItem, requireSpaceDatabaseId as requireDatabaseId } from "./sharedMail/spaceThreads.js";

/**
 * A thread of the tenant's own all of whose messages are without a mailbox. Not one a space keeps for its members,
 * which has sources and is taken out by them.
 */
const MAILBOXLESS_SQL = `NOT EXISTS (SELECT 1 FROM shared_mail_sources s
     WHERE s.tenant_id = t.tenant_id AND s.thread_id = t.id)
   AND EXISTS (SELECT 1 FROM mail_message_meta m
     WHERE m.tenant_id = t.tenant_id AND m.thread_id = t.id AND m.mailbox_item_id IS NULL)
   AND NOT EXISTS (SELECT 1 FROM mail_message_meta m
     WHERE m.tenant_id = t.tenant_id AND m.thread_id = t.id AND m.mailbox_item_id IS NOT NULL)`;

async function projectDefinitionId(client: PoolClient): Promise<string | null> {
  const threads = await getDatabaseByModuleId(client, THREADS_MODULE_ID);
  if (!threads) return null;
  const property = await getPropertyByKey(client, threads.id, "project");
  const definition = property ? await getRelationDefinitionByPropertyId(client, property.id) : null;
  return definition?.id ?? null;
}

/** The messages of these `Message-ID`s in live mailbox-less threads, with what makes a message the same one. */
export async function listMailboxlessMessages(
  client: PoolClient,
  messageIds: readonly string[],
): Promise<
  { threadId: string; threadItemId: string; messageId: string; sender: string | null; date: string | null }[]
> {
  const { rows } = await client.query(
    `SELECT t.id AS thread_id, t.item_id AS thread_item_id, held.message_id,
            held.envelope->'from'->>'address' AS sender, NULLIF(e.properties->>'date', '') AS date
       FROM mail_message_meta held
       JOIN items e ON e.tenant_id = held.tenant_id AND e.id = held.item_id
       JOIN mail_threads t ON t.tenant_id = held.tenant_id AND t.id = held.thread_id
       JOIN items i ON i.tenant_id = t.tenant_id AND i.id = t.item_id AND i.deleted_at IS NULL
      WHERE held.tenant_id = app_tenant_default() AND held.message_id = ANY($1::text[]) AND ${MAILBOXLESS_SQL}
      ORDER BY t.id`,
    [[...messageIds]],
  );
  return rows.map((raw) => {
    const row = z
      .object({
        thread_id: z.uuid(),
        thread_item_id: z.uuid(),
        message_id: z.string(),
        sender: z.string().nullable(),
        date: z.string().nullable(),
      })
      .parse(raw);
    return {
      threadId: row.thread_id,
      threadItemId: row.thread_item_id,
      messageId: row.message_id,
      sender: row.sender,
      date: row.date,
    };
  });
}

interface MailboxlessThread {
  threadItemId: string;
  emailIds: string[];
}

/**
 * Of the thread items named, the live mailbox-less ones that have no project, one of a space included, with their live
 * messages.
 */
async function listUnplaced(client: PoolClient, threadItemIds: readonly string[]): Promise<MailboxlessThread[]> {
  const definitionId = await projectDefinitionId(client);
  if (definitionId === null) return [];
  const { rows } = await client.query(
    `SELECT t.item_id, ARRAY(SELECT m.item_id FROM mail_message_meta m
         JOIN items e ON e.tenant_id = m.tenant_id AND e.id = m.item_id AND e.deleted_at IS NULL
        WHERE m.tenant_id = t.tenant_id AND m.thread_id = t.id ORDER BY m.item_id) AS emails
       FROM mail_threads t
       JOIN items i ON i.tenant_id = t.tenant_id AND i.id = t.item_id AND i.deleted_at IS NULL
      WHERE t.tenant_id = app_tenant_default() AND t.item_id = ANY($1::uuid[]) AND ${MAILBOXLESS_SQL}
        AND NOT EXISTS (SELECT 1 FROM item_relations r
              WHERE r.tenant_id = t.tenant_id AND r.relation_definition_id = $2
                AND (r.item_a = t.item_id OR r.item_b = t.item_id))
      ORDER BY t.item_id`,
    [[...threadItemIds], definitionId],
  );
  const threads = rows.map((raw) => {
    const row = z.object({ item_id: z.uuid(), emails: z.array(z.uuid()) }).parse(raw);
    return { threadItemId: row.item_id, emailIds: row.emails };
  });
  const links = await listMailThreadLinks(client, { threadItemIds: threads.map((thread) => thread.threadItemId) });
  const linkedToSpace = new Set(links.map((link) => link.threadItemId));
  return threads.filter((thread) => !linkedToSpace.has(thread.threadItemId));
}

const unlinked = new WeakMap<PoolClient, Set<string>>();
const UNLINKED_WORK = Symbol("trash mailbox-less threads without a project");

async function trashUnplaced(client: PoolClient): Promise<void> {
  const threadItemIds = [...(unlinked.get(client) ?? [])];
  unlinked.delete(client);
  const options = { queueAffinity: createActionQueueAffinity(), writer: SYSTEM_WRITER };
  // Most edges belong to no thread without a mailbox, which needs no lock. The list that is acted on is read under it.
  if ((await listUnplaced(client, threadItemIds)).length === 0) return;
  await lockMailThreadMutation(client);
  const unplaced = await listUnplaced(client, threadItemIds);
  const emailsDatabaseId = await requireDatabaseId(client, EMAILS_MODULE_ID);
  const threadsDatabaseId = await requireDatabaseId(client, THREADS_MODULE_ID);
  for (const thread of unplaced) {
    for (const emailId of thread.emailIds) await itemDeleteWithClient(client, emailsDatabaseId, emailId, options);
    await itemDeleteWithClient(client, threadsDatabaseId, thread.threadItemId, options);
  }
}

/**
 * These threads may have lost their last project, by an edge or a link to a space. A mailbox-less one that did goes to
 * the trash, judged when the transaction's body has ended, so that replacing the project trashes nothing.
 */
export function trashUnplacedAtBodyEnd(client: PoolClient, itemIds: readonly string[]): void {
  let threadItemIds = unlinked.get(client);
  if (!threadItemIds) {
    threadItemIds = new Set();
    unlinked.set(client, threadItemIds);
  }
  for (const itemId of itemIds) threadItemIds.add(itemId);
  runAtBodyEndOnce(client, UNLINKED_WORK, trashUnplaced);
}

/**
 * A `Threads.project` edge went away. A space keeps its mail by its sources instead.
 */
export const mailboxlessThreadEdgeDeleteHook: RelationEdgeDeleteHook = async (context) => {
  const { client, edgeContext, callerItemId, targetItemId } = context;
  if (isSharedMailWriter()) return;
  const definitionId = await projectDefinitionId(client);
  if (definitionId === null || edgeContext.reldef.id !== definitionId) return;
  // Which of the two is the thread is settled by the query over `mail_threads`.
  trashUnplacedAtBodyEnd(client, [callerItemId, targetItemId]);
};

/** Purging a project erases the mailbox-less threads that were in no other one. */
export const mailboxlessProjectPurgePreLockHook: ItemPurgePreLockHook = async ({ client, itemId }) => {
  const definitionId = await projectDefinitionId(client);
  if (definitionId === null) return;
  const { rows } = await client.query<{ item_id: string }>(
    `SELECT t.item_id FROM item_relations r
       JOIN mail_threads t ON t.tenant_id = r.tenant_id AND t.item_id IN (r.item_a, r.item_b)
      WHERE r.tenant_id = app_tenant_default() AND r.relation_definition_id = $1 AND (r.item_a = $2 OR r.item_b = $2)
        AND ${MAILBOXLESS_SQL}`,
    [definitionId, itemId],
  );
  if (rows.length === 0) return;
  runAtBodyEndOnce(client, Symbol(`erase the mail of project ${itemId}`), async () => {
    await lockMailThreadMutation(client);
    const unplaced = await listUnplaced(
      client,
      rows.map((row) => row.item_id),
    );
    if (unplaced.length === 0) return;
    const emailsDatabaseId = await requireDatabaseId(client, EMAILS_MODULE_ID);
    const threadsDatabaseId = await requireDatabaseId(client, THREADS_MODULE_ID);
    for (const thread of unplaced) {
      for (const emailId of thread.emailIds) await eraseItem(client, emailsDatabaseId, emailId);
      await eraseItem(client, threadsDatabaseId, thread.threadItemId);
    }
  });
};

/** A restored thread without a mailbox gets back the messages that went to the trash with it. */
export const mailboxlessThreadRestoreHook: ItemRestoreHook = async (context) => {
  const { client, database, item } = context;
  if (!database.system || database.ownerModuleId !== THREADS_MODULE_ID) return;
  const { rows } = await client.query<{ id: string }>(
    `SELECT m.item_id AS id FROM mail_threads t
       JOIN mail_message_meta m ON m.tenant_id = t.tenant_id AND m.thread_id = t.id
       JOIN items e ON e.tenant_id = m.tenant_id AND e.id = m.item_id AND e.deleted_at = $2::timestamptz
      WHERE t.tenant_id = app_tenant_default() AND t.item_id = $1 AND ${MAILBOXLESS_SQL}
      ORDER BY m.item_id`,
    [item.id, context.deletedAtExact],
  );
  if (rows.length === 0) return;
  const emailsDatabaseId = await requireDatabaseId(client, EMAILS_MODULE_ID);
  for (const { id } of rows) {
    await restoreItemWithClient(client, emailsDatabaseId, id, context.queueAffinity, context.actingUserId, {
      writerKind: context.writerKind,
      ...(context.agentRunId === undefined ? {} : { agentRunId: context.agentRunId }),
    });
  }
};
