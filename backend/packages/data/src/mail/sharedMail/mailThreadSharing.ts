// After a commit that changed a thread of a personal tenant, its copy in each linked space is brought up to date.
import type { PoolClient } from "pg";
import { listMailThreadLinks } from "../../projectTransfer/personalSpaceLinksStore.js";
import { enqueueShareMailThread } from "./sharedMailQueue.js";

/** Queues `shareMailThread` for each space the thread has a link to, in the caller's transaction. */
export async function queueMailThreadSharing(client: PoolClient, threadId: string): Promise<void> {
  const { rows } = await client.query<{ item_id: string }>(
    "SELECT item_id FROM mail_threads WHERE tenant_id = app_tenant_default() AND id = $1 AND item_id IS NOT NULL",
    [threadId],
  );
  if (rows[0] === undefined) return;
  const links = await listMailThreadLinks(client, { threadItemIds: [rows[0].item_id] });
  for (const spaceId of new Set(links.map((link) => link.spaceId))) {
    await enqueueShareMailThread(client, { spaceId, threadId });
  }
}

/** After a successful sync of the account: a linked thread with a text only at the provider is tried again. */
export async function queueMailboxThreadSharing(client: PoolClient, mailboxItemId: string): Promise<void> {
  const links = await listMailThreadLinks(client, {});
  if (links.length === 0) return;
  const { rows } = await client.query<{ id: string; item_id: string }>(
    `SELECT t.id, t.item_id FROM mail_threads t
      WHERE t.tenant_id = app_tenant_default() AND t.item_id = ANY($1::uuid[])
        AND EXISTS (SELECT 1 FROM mail_message_meta m
                     WHERE m.tenant_id = t.tenant_id AND m.thread_id = t.id AND m.mailbox_item_id = $2
                       AND m.content_state = 'index')`,
    [links.map((link) => link.threadItemId), mailboxItemId],
  );
  for (const thread of rows) {
    for (const link of links.filter((link) => link.threadItemId === thread.item_id)) {
      await enqueueShareMailThread(client, { spaceId: link.spaceId, threadId: thread.id });
    }
  }
}
