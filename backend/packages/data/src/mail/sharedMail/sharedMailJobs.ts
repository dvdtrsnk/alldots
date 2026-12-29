// The two jobs a space runs for its kept mail: `sharedMailSettle` deletes the link each removed source left in its
// member's personal tenant, takes out what only that source brought, and deletes the source; `sharedMailBytes` deletes
// files no blob names. A move between two shared projects does what the first of these does, for the conversations it
// carries, before it moves.
import type { Pool } from "pg";
import { z } from "zod";
import { currentTenantScope, runDetachedAsSystem, runInTenant, TenantScopeMissingError } from "@alldots/shared";
import { tenantBlobStorageKey } from "../../blobs/blobsStore.js";
import { withTransaction } from "../../db/pool.js";
import { deleteMailThreadLinks } from "../../projectTransfer/personalSpaceLinksStore.js";
import { getUserTenantBinding } from "../../tenancy/tenantsStore.js";
import type { BlobStorageWriter } from "../blobStorage.js";
import { logger } from "../logger.js";
import { announceMailThreadChanged } from "../mailThreadActions.js";
import { trashUnplacedAtBodyEnd } from "../mailboxlessThreads.js";
import { lockMailThreadMutation } from "../mailThreadMutationGuard.js";
import { settleRemovedSharedMailSource, type SettledSource } from "./eraseSharedMail.js";
import { listThreadEmailIds, readThreadWithAliases } from "./personalConversation.js";
import { listSharedMailSources, type SharedMailSource } from "./sharedMailStore.js";
import { lockKeptMail } from "./spaceThreads.js";

export async function handleSharedMailSettleTask(pool: Pool): Promise<void> {
  await finishSharedMailTakeOuts(pool);
}

/** Finishes the take-outs of the space in scope; with `threadItemIds`, those of the kept threads among them. */
export async function finishSharedMailTakeOuts(pool: Pool, threadItemIds?: readonly string[]): Promise<void> {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw new TenantScopeMissingError("Settling shared mail belongs to a space");
  const spaceId = scope.tenantId;
  const removed = (
    await withTransaction(pool, (client) => listSharedMailSources(client, { threadItemIds, includeRemoved: true }))
  ).filter((source) => source.removedAt !== null);
  // A source that cannot be settled stays for the retry and holds back no other.
  const failures: unknown[] = [];
  for (const source of removed) {
    try {
      await settleSource(pool, spaceId, source);
    } catch (error) {
      const errorName = error instanceof Error ? error.name : typeof error;
      logger.warn({ spaceId, userId: source.userId, errorName }, "A removed shared mail source was not settled");
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
}

async function settleSource(pool: Pool, spaceId: string, source: SharedMailSource): Promise<void> {
  const removedAt = source.removedAt;
  if (removedAt === null) return;
  // Made by a move or a sent answer: it stands for nothing in the member's tenant, and its rows name the kept messages.
  if (source.sourceThreadId === source.threadId) {
    await withTransaction(pool, async (client) => {
      await lockKeptMail(client);
      const sourceEmailIds = await listThreadEmailIds(client, source.threadId);
      await settleRemovedSharedMailSource(client, { source, sourceThreadIds: [source.threadId], sourceEmailIds });
    });
    return;
  }
  const binding = await getUserTenantBinding(pool, source.userId);
  let settled: SettledSource = { source, sourceThreadIds: [], sourceEmailIds: [] };
  // The tenant of a deleted account goes with its links.
  if (binding !== null && binding.status !== "deleting") {
    await runDetachedAsSystem("shared-project-mail", () =>
      runInTenant(binding.tenantId, () =>
        withTransaction(pool, async (client) => {
          await lockMailThreadMutation(client);
          const thread = await readThreadWithAliases(client, source.sourceThreadId);
          if (thread === null) return;
          const sourceEmailIds = await listThreadEmailIds(client, thread.threadId);
          settled = { source, sourceThreadIds: thread.ids, sourceEmailIds };
          const deleted = await deleteMailThreadLinks(client, {
            threadItemId: thread.itemId,
            spaceId,
            projectId: source.projectId,
            askedNotAfter: removedAt,
          });
          if (!deleted) return;
          announceMailThreadChanged(client, thread.threadId);
          trashUnplacedAtBodyEnd(client, [thread.itemId]);
        }),
      ),
    );
  }
  await withTransaction(pool, (client) => settleRemovedSharedMailSource(client, settled));
}

const bytesPayloadSchema = z.object({ storageKeys: z.array(z.string().min(1).max(1024)) });

export async function handleSharedMailBytesTask(
  pool: Pool,
  storage: BlobStorageWriter,
  payload: unknown,
): Promise<void> {
  const own = await withTransaction(pool, (client) => tenantBlobStorageKey(client, ""));
  for (const storageKey of bytesPayloadSchema.parse(payload).storageKeys) {
    // The blob rows of another tenant are not visible here, so only a key of this one can be shown to be unnamed.
    if (!storageKey.startsWith(own)) continue;
    const { rowCount } = await withTransaction(pool, (client) =>
      client.query("SELECT 1 FROM blobs WHERE tenant_id = app_tenant_default() AND storage_key = $1", [storageKey]),
    );
    if (rowCount !== 0) continue;
    await storage.delete(storageKey);
    // What a copy that stopped before its rename left.
    await storage.delete(`${storageKey}.part`);
  }
}
