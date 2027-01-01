// Taking conversations out of a space. In one transaction every message no other member's live source holds is erased
// with its thread, past the trash: items, metadata, bodies, search rows, edges and blobs; the files of the freed blobs
// are deleted by the job the commit queues. What a member added from one of several threads of theirs is taken out by
// the settle job, which can read which messages the thread holds. A Files item a member saved from an attachment is a file of the project.
import type { PoolClient } from "pg";
import { deleteBlobIfUnreferenced } from "../../blobs/blobsStore.js";
import { EMAILS_MODULE_ID, THREADS_MODULE_ID } from "../../seed/emailModuleKeys.js";
import { touchMailThreads } from "../mailThreadChanges.js";
import { listThreadEmailIds } from "./personalConversation.js";
import { enqueueSharedMailBytes, enqueueSharedMailSettle } from "./sharedMailQueue.js";
import {
  deleteRemovedSharedMailSource,
  deleteSharedMailContributions,
  deleteSharedMailContributionsOfSources,
  listSharedMailContributions,
  listSharedMailSources,
  markSharedMailSourceRemoved,
  type SharedMailSource,
} from "./sharedMailStore.js";
import { asSharedMailWriter } from "./sharedMailWriter.js";
import { eraseItem, lockKeptMail, requireSpaceDatabaseId, syncKeptThreadProjects } from "./spaceThreads.js";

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

/** A removed source with what its thread holds in the member's own tenant. */
export interface SettledSource {
  source: SharedMailSource;
  /** The source thread's id and every id merged into it. */
  sourceThreadIds: readonly string[];
  sourceEmailIds: readonly string[];
}

/**
 * Takes out what the member added from the thread of a removed source and from no other of theirs, and deletes the
 * source. Nothing changes once the source is not the removal `settled` names. Throws, with nothing written, while that
 * cannot be done yet: the source was moved, or a thread with a live source would be left without a message.
 */
export async function settleRemovedSharedMailSource(client: PoolClient, settled: SettledSource): Promise<void> {
  const { source } = settled;
  await lockKeptMail(client);
  const theirs = await listSharedMailSources(client, { userId: source.userId, includeRemoved: true, lock: true });
  const removals = theirs.filter((other) => other.removedAt === source.removedAt);
  const current = removals.find(
    (other) =>
      other.threadId === source.threadId &&
      other.sourceThreadId === source.sourceThreadId &&
      other.projectId === source.projectId,
  );
  if (current === undefined) {
    // A merge or a move of a project took the row elsewhere, where the next run reads it.
    if (removals.length > 0) throw new Error("A removed shared mail source moved while it was settled");
    return;
  }
  const addedStill = theirs.some(
    (other) =>
      other.removedAt === null &&
      other.threadId === source.threadId &&
      settled.sourceThreadIds.includes(other.sourceThreadId),
  );
  if (!addedStill) await eraseContributionsOfThread(client, settled);
  await deleteRemovedSharedMailSource(client, source);
}

async function eraseContributionsOfThread(client: PoolClient, settled: SettledSource): Promise<void> {
  const { threadId, userId } = settled.source;
  await client.query("SELECT 1 FROM mail_threads WHERE tenant_id = app_tenant_default() AND id = $1 FOR UPDATE", [
    threadId,
  ]);
  const emailIds = await listThreadEmailIds(client, threadId);
  await asSharedMailWriter(async () => {
    const unheldBy = await deleteSharedMailContributionsOfSources(client, userId, emailIds, settled.sourceEmailIds);
    if (unheldBy.length === 0) return;
    const held = new Set((await listSharedMailContributions(client, unheldBy)).map((row) => row.emailId));
    const doomed = unheldBy.filter((emailId) => !held.has(emailId));
    // A live source whose conversation is not copied yet keeps the thread, which has to hold a message.
    if (doomed.length === emailIds.length && (await listSharedMailSources(client, { threadId })).length > 0) {
      throw new Error("The rest of a kept conversation is not copied yet");
    }
    touchMailThreads(client, [threadId]);
    await eraseMessages(client, doomed);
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
