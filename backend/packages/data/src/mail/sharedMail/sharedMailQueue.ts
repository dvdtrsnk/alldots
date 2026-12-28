// The jobs of the mail a space keeps. Payloads carry ids and storage keys, never a message's content.
import type { Pool, PoolClient } from "pg";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { currentTenantScope, TenantScopeMissingError } from "@alldots/shared";
import { tenantLane } from "../../tenancy/tenantLane.js";

const SHARE_LANE = "shared-mail";

/** The delays of a fetch that failed; a later sync of the account queues the thread again. */
const SHARE_MAX_ATTEMPTS = 8;

/** Longer than a request that is adding the thread can still run. */
const SHARE_RECHECK_DELAY_MS = 5 * 60_000;

const BYTES_MAX_ATTEMPTS = 25;

function scopedTenantId(): string {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw new TenantScopeMissingError("A shared mail job belongs to a tenant");
  return scope.tenantId;
}

/** In a personal tenant: brings the space's copy of the thread up to date. A waiting job of the pair is replaced. */
export async function enqueueShareMailThread(
  client: Pool | PoolClient,
  payload: { spaceId: string; threadId: string },
): Promise<void> {
  await enqueueJob(client, CORE_TASK_NAMES.SHARE_MAIL_THREAD, payload, {
    jobKey: `share-mail:${scopedTenantId()}:${payload.spaceId}:${payload.threadId}`,
    queueName: tenantLane(SHARE_LANE),
    maxAttempts: SHARE_MAX_ATTEMPTS,
  });
}

/** The same job once more, after the requests under way are over. It replaces no job that is due now. */
export async function enqueueShareMailThreadRecheck(
  client: PoolClient,
  payload: { spaceId: string; threadId: string },
): Promise<void> {
  await enqueueJob(client, CORE_TASK_NAMES.SHARE_MAIL_THREAD, payload, {
    jobKey: `share-mail-recheck:${scopedTenantId()}:${payload.spaceId}:${payload.threadId}`,
    queueName: tenantLane(SHARE_LANE),
    maxAttempts: SHARE_MAX_ATTEMPTS,
    runAt: new Date(Date.now() + SHARE_RECHECK_DELAY_MS),
  });
}

/** In a space: unlinks the removed sources in their members' tenants and deletes them. */
export async function enqueueSharedMailSettle(client: PoolClient): Promise<void> {
  await enqueueJob(
    client,
    CORE_TASK_NAMES.SHARED_MAIL_SETTLE,
    {},
    { jobKey: `shared-mail-settle:${scopedTenantId()}` },
  );
}

/**
 * In a space: deletes the files at `storageKeys` that no blob row names by `runAt`, repeated until it succeeds. A
 * copy queues it before it writes a file, so a run that dies in between leaves none behind.
 */
export async function enqueueSharedMailBytes(
  client: Pool | PoolClient,
  storageKeys: readonly string[],
  runAt?: Date,
): Promise<void> {
  if (storageKeys.length === 0) return;
  await enqueueJob(
    client,
    CORE_TASK_NAMES.SHARED_MAIL_BYTES,
    { storageKeys: [...storageKeys] },
    { maxAttempts: BYTES_MAX_ATTEMPTS, runAt },
  );
}

export async function enqueueShareMailReply(
  client: PoolClient,
  reply: { spaceId: string; emailId: string; draftItemId: string },
): Promise<void> {
  await enqueueJob(client, CORE_TASK_NAMES.SHARE_MAIL_REPLY, reply, {
    jobKey: `share-mail-reply:${reply.draftItemId}`,
    maxAttempts: 8,
  });
}
