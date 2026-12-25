// Taking conversations out of a space. In one transaction every message no other member's live source holds is erased
// with its thread, past the trash: items, metadata, bodies, search rows, edges and blobs; the files of the freed blobs
// are deleted by the job the commit queues. A Files item a member saved from an attachment is a file of the project.
import type { PoolClient } from "pg";
import { deleteBlobIfUnreferenced } from "../../blobs/blobsStore.js";
import { EMAILS_MODULE_ID, THREADS_MODULE_ID } from "../../seed/emailModuleKeys.js";
import { touchMailThreads } from "../mailThreadChanges.js";
import { enqueueSharedMailBytes, enqueueSharedMailSettle } from "./sharedMailQueue.js";
import {
  deleteRemovedSharedMailSource,
  deleteSharedMailContributions,
  listSharedMailContributions,
  listSharedMailSources,
  markSharedMailSourceRemoved,
  type SharedMailSource,
} from "./sharedMailStore.js";
import { asSharedMailWriter } from "./sharedMailWriter.js";
import { eraseItem, lockKeptMail, requireSpaceDatabaseId, syncKeptThreadProjects } from "./spaceThreads.js";

async function listThreadEmailIds(client: PoolClient, threadId: string): Promise<string[]> {
  const { rows } = await client.query<{ item_id: string }>(
    "SELECT item_id FROM mail_message_meta WHERE tenant_id = app_tenant_default() AND thread_id = $1",
    [threadId],
  );
  return rows.map((row) => row.item_id);
}

async function eraseMessages(client: PoolClient, emailIds: readonly string[]): Promise<void> {
  const { rows } = await client.query<{ blob_id: string }>(
    `SELECT DISTINCT blob_id FROM mail_attachments
      WHERE tenant_id = app_tenant_default() AND message_item_id = ANY($1::uuid[]) AND blob_id IS NOT NULL`,
    [[...emailIds]],
  );
  const emailsDatabaseId = await requireSpaceDatabaseId(client, EMAILS_MODULE_ID);
  for (const emailId of emailIds) await eraseItem(client, emailsDatabaseId, emailId);
  const keys: string[] = [];
  for (const { blob_id: blobId } of rows) {
    const key = await deleteBlobIfUnreferenced(client, blobId);
    if (key !== null) keys.push(key);
  }
  await enqueueSharedMailBytes(client, keys);
}

/**
 * Removes the named live sources and erases what only they held. The caller holds the kept-mail locks and the source
 * rows. A removed source stays until the settle job, queued here, has deleted its member's link.
 */
export async function eraseSharedMailSources(client: PoolClient, sources: readonly SharedMailSource[]): Promise<void> {
  if (sources.length === 0) return;
  await asSharedMailWriter(async () => {
    for (const source of sources) await markSharedMailSourceRemoved(client, source);
    const threadIds = [...new Set(sources.map((source) => source.threadId))];
    for (const threadId of threadIds) {
      const { rows } = await client.query<{ item_id: string }>(
        "SELECT item_id FROM mail_threads WHERE tenant_id = app_tenant_default() AND id = $1 FOR UPDATE",
        [threadId],
      );
      const threadItemId = rows[0]?.item_id;
      if (threadItemId === undefined) continue;
      const emailIds = await listThreadEmailIds(client, threadId);
      const live = await listSharedMailSources(client, { threadId });
      const keepers = new Set(live.map((source) => source.userId));
      for (const userId of new Set(sources.map((source) => source.userId))) {
        if (!keepers.has(userId)) await deleteSharedMailContributions(client, userId, emailIds);
      }
      const held = new Set((await listSharedMailContributions(client, emailIds)).map((row) => row.emailId));
      const doomed = live.length === 0 ? emailIds : emailIds.filter((emailId) => !held.has(emailId));
      touchMailThreads(client, [threadId]);
      await eraseMessages(client, doomed);
      if (live.length > 0) {
        await syncKeptThreadProjects(client, threadId);
        continue;
      }
      const gone = await client.query("DELETE FROM mail_threads WHERE tenant_id = app_tenant_default() AND id = $1", [
        threadId,
      ]);
      // Zero rows is expected: the purge of a thread's last message has removed the row already.
      if (gone.rowCount === null) throw new Error("Deleting a kept mail thread answered no row count");
      await eraseItem(client, await requireSpaceDatabaseId(client, THREADS_MODULE_ID), threadItemId);
    }
    await enqueueSharedMailSettle(client);
  });
}

/**
 * Takes out all that the users of a deleted account added to the space in scope, and leaves no row that names them:
 * their links go with their own tenants.
 */
export async function eraseSharedMailOfUsers(client: PoolClient, userIds: readonly string[]): Promise<void> {
  const added: SharedMailSource[] = [];
  for (const userId of userIds) added.push(...(await listSharedMailSources(client, { userId, includeRemoved: true })));
  if (added.length === 0) return;
  await lockKeptMail(client);
  for (const userId of userIds) {
    await eraseSharedMailSources(client, await listSharedMailSources(client, { userId, lock: true }));
    for (const source of await listSharedMailSources(client, { userId, includeRemoved: true })) {
      await deleteRemovedSharedMailSource(client, source);
    }
  }
}
