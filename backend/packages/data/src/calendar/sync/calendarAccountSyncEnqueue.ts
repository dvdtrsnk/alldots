import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import type { PoolClient } from "pg";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { getTenantUserId } from "../../auth/usersStore.js";
import { getUserTenantBinding } from "../../tenancy/tenantsStore.js";
import type { Queryable } from "../../db/pool.js";
import { listActiveSpaceMemberships } from "../../tenancy/membershipsStore.js";

export function calendarAccountSyncJobKey(accountItemId: string): string {
  return `calendar-account-sync:${accountItemId}`;
}

export function calendarAccountCleanupJobKey(accountItemId: string): string {
  return `calendar-account-cleanup:${accountItemId}`;
}

/**
 * One waiting pass per account: a pass queued now replaces the waiting one's time; one queued for a later `runAt`
 * keeps the time of a pass already waiting, which then serves it too.
 */
export async function enqueueCalendarAccountSync(
  client: Queryable,
  accountItemId: string,
  runAt?: Date,
): Promise<void> {
  await enqueueJob(
    client,
    CORE_TASK_NAMES.CALENDAR_ACCOUNT_SYNC,
    { accountItemId },
    {
      jobKey: calendarAccountSyncJobKey(accountItemId),
      maxAttempts: 3,
      ...(runAt === undefined ? {} : { runAt, jobKeyMode: "preserve_run_at" as const }),
    },
  );
}

/** Called in the transaction that ended the tracking of calendars, so the job exists only when that commits. */
export async function enqueueCalendarAccountCleanup(client: Queryable, accountItemId: string): Promise<void> {
  await enqueueJob(
    client,
    CORE_TASK_NAMES.CALENDAR_ACCOUNT_CLEANUP,
    { accountItemId },
    { jobKey: calendarAccountCleanupJobKey(accountItemId), maxAttempts: 3 },
  );
}

export function calendarEventPushJobKey(eventItemId: string): string {
  return `calendar-event-push:${eventItemId}`;
}

/**
 * Called in the transaction that recorded the Event's desired state; a newer change replaces the queued job. The push
 * counts its own attempts and gives up before the queue would (`MAX_EVENT_PUSH_ATTEMPTS` in `eventPushJob.ts`). A
 * job queued while another runs waits for that one's lease (`claimEventPush`); `runAt` is when it runs again then.
 */
export async function enqueueCalendarEventPush(client: Queryable, eventItemId: string, runAt?: Date): Promise<void> {
  await enqueueJob(
    client,
    CORE_TASK_NAMES.CALENDAR_EVENT_PUSH,
    { eventItemId },
    { jobKey: calendarEventPushJobKey(eventItemId), maxAttempts: 10, ...(runAt === undefined ? {} : { runAt }) },
  );
}

export function calendarBoundEventPushJobKey(eventItemId: string): string {
  return `calendar-bound-event-push:${eventItemId}`;
}

/**
 * Called in the transaction that recorded the space Event's desired state; a newer change replaces the queued job.
 * `runAt` is when a job that found another one's lease runs again.
 */
export async function enqueueCalendarBoundEventPush(
  client: Queryable,
  eventItemId: string,
  runAt?: Date,
): Promise<void> {
  await enqueueJob(
    client,
    CORE_TASK_NAMES.CALENDAR_BOUND_EVENT_PUSH,
    { eventItemId },
    { jobKey: calendarBoundEventPushJobKey(eventItemId), maxAttempts: 10, ...(runAt === undefined ? {} : { runAt }) },
  );
}

/**
 * Called in the personal tenant's scope, in the transaction that created these Events of account calendars; the job
 * pairs those that are copies of a space Event and proposes the others' merges with the space Events that look like
 * them. No Event, no job.
 */
export async function enqueueCalendarMergeProposals(
  client: Queryable,
  created: readonly { eventItemId: string }[],
): Promise<void> {
  if (created.length === 0) return;
  const eventItemIds = created.map((event) => event.eventItemId);
  await enqueueJob(client, CORE_TASK_NAMES.CALENDAR_MERGE_PROPOSALS, { eventItemIds }, { maxAttempts: 5 });
}

/** How long a copy that waits for a job of the calendar stays personal before it is looked up again. */
const COPY_LOOKUP_DELAY_MS = 3 * 60_000;

function calendarCopyLookupJobKey(eventItemId: string): string {
  return `calendar-copy-lookup:${eventItemId}`;
}

/**
 * Called in the personal tenant's scope, in the transaction after which the series or single Event may be paired with
 * the space Event of its UID: the job looks the UID up and pairs the copy, and proposes no merge. `later`: a job of the
 * copy is still on its way, so the lookup runs in a few minutes; it keeps the time of one that waits already, while one
 * queued for now replaces it. No job for a person who is in no space.
 */
export async function enqueueCalendarCopyLookup(
  client: PoolClient,
  eventItemId: string,
  { later = false }: { later?: boolean } = {},
): Promise<void> {
  const userId = await getTenantUserId(client);
  if (userId === null || (await listActiveSpaceMemberships(client, userId)).length === 0) return;
  await enqueueJob(
    client,
    CORE_TASK_NAMES.CALENDAR_MERGE_PROPOSALS,
    { eventItemIds: [eventItemId], pairsOnly: true },
    {
      jobKey: calendarCopyLookupJobKey(eventItemId),
      maxAttempts: 5,
      ...(later ? { runAt: new Date(Date.now() + COPY_LOOKUP_DELAY_MS), jobKeyMode: "preserve_run_at" as const } : {}),
    },
  );
}

export type SpaceEventPairingTarget = { eventId: string } | { userId: string };

export function calendarSpaceEventPairingJobKey(spaceId: string, target: SpaceEventPairingTarget): string {
  return "eventId" in target
    ? `calendar-space-event-pairing:${spaceId}:event:${target.eventId}`
    : `calendar-space-event-pairing:${spaceId}:user:${target.userId}`;
}

/**
 * Called in the space's scope, in the transaction that recorded what the job reads: the space Event's `sourceOfTruth`
 * binding or its end, the Event's restore or return, or the member's membership or its end. `{ eventId }` pairs the
 * members' copies of one space Event, `{ userId }` one member's copies of every space Event.
 */
export async function enqueueCalendarSpaceEventPairing(
  client: Queryable,
  spaceId: string,
  target: SpaceEventPairingTarget,
): Promise<void> {
  await enqueueJob(client, CORE_TASK_NAMES.CALENDAR_SPACE_EVENT_PAIRING, target, {
    jobKey: calendarSpaceEventPairingJobKey(spaceId, target),
    maxAttempts: 5,
  });
}

/** `enqueueCalendarSpaceEventPairing` as a job of the space, from a transaction of any scope. */
export async function enqueuePairingOfSpace(
  client: Queryable,
  spaceId: string,
  target: SpaceEventPairingTarget,
): Promise<void> {
  await runDetachedAsSystem("calendar-space-event-pairing", () =>
    runInTenant(spaceId, () => enqueueCalendarSpaceEventPairing(client, spaceId, target)),
  );
}

/**
 * Queues, in the user's personal tenant, the clearing of the subscribed companions they keep there for Events of a space
 * whose feed they refresh no more: they own it no longer, left it or became its viewer. Nothing for a user without a
 * tenant.
 */
export async function enqueueSharedCompanionsLeft(client: PoolClient, spaceId: string, userId: string): Promise<void> {
  const binding = await getUserTenantBinding(client, userId);
  if (binding === null) return;
  await runDetachedAsSystem("shared-companion", () =>
    runInTenant(binding.tenantId, () =>
      enqueueJob(
        client,
        CORE_TASK_NAMES.CALENDAR_SPACE_EVENT_PAIRING,
        { companionsLeft: { spaceId } },
        { jobKey: `shared-companions-left:${binding.tenantId}:${spaceId}`, maxAttempts: 5 },
      ),
    ),
  );
}

export function calendarBoundEventReplyJobKey(eventItemId: string, userId: string): string {
  return `calendar-bound-event-reply:${eventItemId}:${userId}`;
}

/**
 * Called in the space's scope, in the transaction of the member's write of their `response`; a newer write of the same
 * member and Event replaces a queued job.
 */
export async function enqueueCalendarBoundEventReply(
  client: Queryable,
  eventItemId: string,
  userId: string,
): Promise<void> {
  await enqueueJob(
    client,
    CORE_TASK_NAMES.CALENDAR_BOUND_EVENT_REPLY,
    { eventItemId, userId },
    { jobKey: calendarBoundEventReplyJobKey(eventItemId, userId), maxAttempts: 5 },
  );
}
