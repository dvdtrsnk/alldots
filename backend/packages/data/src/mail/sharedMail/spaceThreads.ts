// The threads of the mail a space keeps: finding the copy of a message, creating and merging space threads, and the
// `Threads.project` edges that follow the sources. Callers run in the space and hold its trash purge lock, then its
// mail-thread guard.
import type { PoolClient } from "pg";
import { requireAffectedRows } from "../../db/pool.js";
import { z } from "zod";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { itemDeleteWithClient, purgeTrashedSubtreeWithClient, lockTrashPurge } from "../../chokePoint/itemTrash.js";
import { getPropertyByKey } from "../../chokePoint/propertiesStore.js";
import {
  createRelationWithClient,
  deleteRelationWithClient,
  transferMailThreadRelationsWithClient,
} from "../../chokePoint/relationOps.js";
import { getRelationDefinitionByPropertyId, listRelationsForItem } from "../../chokePoint/relationsStore.js";
import { createActionQueueAffinity } from "../../scheduler/actions.js";
import { THREADS_MODULE_ID } from "../../seed/emailModuleKeys.js";
import { PROJECTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { SYSTEM_WRITER } from "../../chokePoint/writerKind.js";
import { createMailThread, getMailThreadItemId } from "../mailMessageMetaStore.js";
import { touchMailThreads } from "../mailThreadChanges.js";
import { lockMailThreadMutation } from "../mailThreadMutationGuard.js";
import { listSharedMailSources, moveSharedMailSource } from "./sharedMailStore.js";

export async function requireSpaceDatabaseId(client: PoolClient, moduleId: string): Promise<string> {
  const database = await getDatabaseByModuleId(client, moduleId);
  if (!database) throw new Error(`The space has no ${moduleId} database`);
  return database.id;
}

/**
 * Taken first by every transaction that writes the kept mail: the purge lock, since an erasure and a merge purge
 * items, then the mail-thread guard, since no unique key covers a message without a mailbox.
 */
export async function lockKeptMail(client: PoolClient): Promise<void> {
  await lockTrashPurge(client);
  await lockMailThreadMutation(client);
}

/** What makes a message the same one in two mailboxes. */
export interface MessageIdentity {
  messageId: string;
  senderAddress: string | null;
  date: string | null;
}

export async function findKeptMessage(
  client: PoolClient,
  identity: MessageIdentity,
): Promise<{ emailId: string; threadId: string; contentState: "full" | "index" } | null> {
  const { rows } = await client.query(
    `SELECT m.item_id, m.thread_id, m.content_state FROM mail_message_meta m
       JOIN items i ON i.tenant_id = m.tenant_id AND i.id = m.item_id AND i.deleted_at IS NULL
      WHERE m.tenant_id = app_tenant_default() AND m.message_id = $1 AND m.thread_id IS NOT NULL
        AND lower(btrim(m.envelope->'from'->>'address')) IS NOT DISTINCT FROM lower(btrim($2::text))
        AND NULLIF(i.properties->>'date', '') IS NOT DISTINCT FROM $3
      ORDER BY m.ingested_at, m.item_id LIMIT 1`,
    [identity.messageId, identity.senderAddress, identity.date],
  );
  if (rows[0] === undefined) return null;
  const row = z
    .object({ item_id: z.uuid(), thread_id: z.uuid(), content_state: z.enum(["full", "index"]) })
    .parse(rows[0]);
  return { emailId: row.item_id, threadId: row.thread_id, contentState: row.content_state };
}

export async function createKeptThread(client: PoolClient, subject: string): Promise<string> {
  return (await createMailThread(client, subject)).id;
}

/** The kept thread of the id, or of the one it was merged into; `null` when there is none. */
export async function resolveKeptThreadId(client: PoolClient, id: string): Promise<string | null> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT t.id FROM mail_threads t
      WHERE t.tenant_id = app_tenant_default()
        AND (t.id = $1 OR t.item_id = $1 OR t.id IN (
          SELECT to_thread_id FROM mail_thread_aliases
           WHERE tenant_id = app_tenant_default() AND from_thread_id = $1))
      LIMIT 1`,
    [id],
  );
  return rows[0]?.id ?? null;
}

/** Makes the thread's `Threads.project` edges the projects of its live sources. */
export async function syncKeptThreadProjects(client: PoolClient, threadId: string): Promise<void> {
  const threadItemId = await getMailThreadItemId(client, threadId);
  const threadsDatabaseId = await requireSpaceDatabaseId(client, THREADS_MODULE_ID);
  const property = await getPropertyByKey(client, threadsDatabaseId, "project");
  const definition = property ? await getRelationDefinitionByPropertyId(client, property.id) : null;
  if (!property || !definition) throw new Error("Threads.project is not seeded");
  const projectsDatabaseId = await requireSpaceDatabaseId(client, PROJECTS_MODULE_ID);
  const sources = await listSharedMailSources(client, { threadId });
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items WHERE tenant_id = app_tenant_default() AND database_id = $1 AND id = ANY($2::uuid[])
        AND deleted_at IS NULL`,
    [projectsDatabaseId, sources.map((source) => source.projectId)],
  );
  const wanted = new Set(rows.map((row) => row.id));
  const linked = new Set(
    (await listRelationsForItem(client, definition.id, threadItemId)).map((edge) =>
      edge.itemA === threadItemId ? edge.itemB : edge.itemA,
    ),
  );
  for (const projectId of wanted) {
    if (linked.has(projectId)) continue;
    await createRelationWithClient(client, {
      relationPropertyId: property.id,
      callerItemId: threadItemId,
      targetItemId: projectId,
    });
  }
  for (const projectId of linked) {
    if (wanted.has(projectId)) continue;
    await deleteRelationWithClient(client, {
      relationPropertyId: property.id,
      callerItemId: threadItemId,
      targetItemId: projectId,
    });
  }
}

/** Past the trash: the soft delete tells the devices, the purge leaves nothing behind. */
export async function eraseItem(client: PoolClient, databaseId: string, itemId: string): Promise<void> {
  await itemDeleteWithClient(client, databaseId, itemId, {
    queueAffinity: createActionQueueAffinity(),
    writer: SYSTEM_WRITER,
  });
  // The row was trashed in this transaction, before the cutoff.
  await purgeTrashedSubtreeWithClient(client, itemId, new Date(Date.now() + 24 * 60 * 60 * 1000));
}

/** Moves messages, sources, tasks and saved files of `loserThreadId` into `winnerThreadId` and erases the loser. */
export async function mergeKeptThreads(
  client: PoolClient,
  loserThreadId: string,
  winnerThreadId: string,
): Promise<void> {
  const { rows } = await client.query<{ id: string; item_id: string }>(
    `SELECT id, item_id FROM mail_threads WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])
      ORDER BY id FOR UPDATE`,
    [[loserThreadId, winnerThreadId]],
  );
  const loserItemId = rows.find((row) => row.id === loserThreadId)?.item_id;
  const winnerItemId = rows.find((row) => row.id === winnerThreadId)?.item_id;
  if (!loserItemId || !winnerItemId) throw new Error("Invalid merge of kept mail threads");
  touchMailThreads(client, [loserThreadId, winnerThreadId]);
  const rehomed = await client.query(
    "UPDATE mail_message_meta SET thread_id = $2 WHERE tenant_id = app_tenant_default() AND thread_id = $1",
    [loserThreadId, winnerThreadId],
  );
  // A thread whose copy has not run yet holds no message.
  if (rehomed.rowCount === null) throw new Error("Moving the messages of a merged thread answered no row count");
  for (const source of await listSharedMailSources(client, {
    threadId: loserThreadId,
    includeRemoved: true,
    lock: true,
  })) {
    // A source a move made names its own kept thread, and goes on naming it.
    const sourceThreadId = source.sourceThreadId === loserThreadId ? winnerThreadId : source.sourceThreadId;
    await moveSharedMailSource(client, source, { threadId: winnerThreadId, sourceThreadId });
  }
  // A thread nothing was merged into has no alias.
  const aliases = await client.query(
    `UPDATE mail_thread_aliases SET to_thread_id = $2
      WHERE tenant_id = app_tenant_default() AND to_thread_id = $1`,
    [loserThreadId, winnerThreadId],
  );
  if (aliases.rowCount === null) throw new Error("Repointing thread aliases answered no row count");
  await client.query(
    `INSERT INTO mail_thread_aliases (from_thread_id, to_thread_id) VALUES ($1, $2)
     ON CONFLICT (tenant_id, from_thread_id) DO UPDATE SET to_thread_id = EXCLUDED.to_thread_id`,
    [loserThreadId, winnerThreadId],
  );
  const threadsDatabaseId = await requireSpaceDatabaseId(client, THREADS_MODULE_ID);
  await transferMailThreadRelationsWithClient(client, threadsDatabaseId, loserItemId, winnerItemId);
  const gone = await client.query("DELETE FROM mail_threads WHERE tenant_id = app_tenant_default() AND id = $1", [
    loserThreadId,
  ]);
  requireAffectedRows(gone, "merged kept thread delete");
  await eraseItem(client, threadsDatabaseId, loserItemId);
  await syncKeptThreadProjects(client, winnerThreadId);
}
