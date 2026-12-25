import type { Pool } from "pg";
import { z } from "zod";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runInTenant } from "@alldots/shared";
import type { CalendarSyncAdapterRegistry, RemoteEvent } from "../calendar/sync/adapter.js";
import { attachEventToSpace } from "../calendar/calendarBinding.js";
import { handleCalendarMergeProposalsTask } from "../calendar/calendarMergeProposalsJob.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { handleCalendarBoundEventReplyTask } from "../calendar/sync/boundEventReplyJob.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { handleCalendarSpaceEventPairingTask } from "../calendar/sync/spaceEventPairingJob.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { storeCredential } from "../credentials/externalCredentialsStore.js";
import { requireAffectedRows, withTransaction } from "../db/pool.js";
import { ensureMailAccountSyncState } from "../mail/mailAccountSyncStateStore.js";
import { writeMailboxAddresses } from "../mail/mailboxAddresses.js";
import { FakeCalendarProvider, remoteFields } from "./fakeCalendarSyncAdapter.js";

export { FakeCalendarProvider, remoteFields };

/** An event of the fake provider's calendar `work`, as the provider lists it. */
export function remoteEvent(
  remoteId: string,
  fields: Parameters<typeof remoteFields>[0],
  extra: Partial<RemoteEvent> = {},
): RemoteEvent {
  return {
    remoteId,
    href: `/cal/work/${remoteId}.ics`,
    etag: `"${remoteId}-1"`,
    seriesRemoteId: null,
    fields: remoteFields(fields),
    organizer: null,
    attendees: [],
    icalUid: `${remoteId}@provider.example`,
    sequence: 3,
    ...extra,
  };
}

/** The event as a provider sends it to an account that may not see its details, without the rule of a series. */
export function hiddenEvent(event: RemoteEvent): RemoteEvent {
  return {
    ...event,
    etag: `"${event.remoteId}-hidden"`,
    fields: {
      ...event.fields,
      name: null,
      place: null,
      description: null,
      url: null,
      recurrenceRule: null,
      exceptionDates: null,
    },
    organizer: null,
    attendees: [],
    detailsHidden: true,
  };
}

/** One account decides a held deletion with its third pass. */
const MAX_DECIDING_PASSES = 5;

/** One sync pass of the account, as the worker runs it, against the fake provider; `batches` sets how it applies. */
export async function runAccountSyncPass(
  pool: Pool,
  tenantId: string,
  accountItemId: string,
  fake: Pick<FakeCalendarProvider, "registry">,
  batches: { batchEvents?: number; afterBatch?: (batch: number) => Promise<void> } = {},
): Promise<void> {
  const result = await runInTenant(tenantId, () =>
    handleCalendarAccountSyncTask(pool, { accountItemId }, { adapters: fake.registry(), ...batches }),
  );
  if (result?.kind !== "applied") throw new Error(`The sync pass did not apply: ${result?.kind ?? "no result"}`);
}

/** The copies of space Events whose deletion the tenant's accounts hold, by their remote ids. */
export async function listHeldCopies(adminPool: Pool, tenantId: string): Promise<string[]> {
  const { rows } = await adminPool.query(
    `SELECT remote_id FROM bound_event_remote_state
      WHERE tenant_id = $1 AND base_snapshot ? 'goneSince' ORDER BY remote_id`,
    [tenantId],
  );
  return z
    .array(z.object({ remote_id: z.string() }))
    .parse(rows)
    .map((row) => row.remote_id);
}

/** Runs passes of a member's only account until it holds no deletion any more. */
export async function runPassesUntilDecided(
  adminPool: Pool,
  pool: Pool,
  person: { tenantId: string; accountId: string; fake: Pick<FakeCalendarProvider, "registry"> },
): Promise<void> {
  for (let passes = 0; passes < MAX_DECIDING_PASSES; passes += 1) {
    await runAccountSyncPass(pool, person.tenantId, person.accountId, person.fake);
    if ((await listHeldCopies(adminPool, person.tenantId)).length === 0) return;
  }
  throw new Error("The account's passes did not decide its held deletions");
}

/** The provider as a pass sees it that is not told of deletions; `afterFetch` runs once the calendar `work` answered. */
export function withoutDeletions(
  fake: FakeCalendarProvider,
  afterFetch?: () => Promise<unknown>,
): CalendarSyncAdapterRegistry {
  const adapter = fake.adapter();
  return {
    imap: () => ({
      ...adapter,
      fetchChanges: async (calendar, ...args) => {
        const changes = await adapter.fetchChanges(calendar, ...args);
        if (calendar.remoteId === "work") await afterFetch?.();
        return { ...changes, deletions: [] };
      },
    }),
  };
}

/** The provider as a pass sees it that lists nothing; it answers for an event it is asked for, unless `answers` is false. */
export function listingNothing(
  fake: FakeCalendarProvider,
  { answers = true }: { answers?: boolean } = {},
): CalendarSyncAdapterRegistry {
  const adapter = fake.adapter();
  return {
    imap: () => ({
      ...adapter,
      fetchChanges: async (...args) => ({
        ...(await adapter.fetchChanges(...args)),
        full: false,
        upserts: [],
        deletions: [],
      }),
      getEvent: async (...args) => {
        if (!answers) throw new Error("The provider does not answer");
        return adapter.getEvent(...args);
      },
    }),
  };
}

const queuedJobRow = z.object({
  id: z.string(),
  max_attempts: z.number(),
  payload: z.object({ tenantId: z.uuid(), payload: z.record(z.string(), z.unknown()) }),
});

/** The jobs of a task the tenant has queued, oldest first. */
async function queuedJobs(adminPool: Pool, taskName: string, tenantId: string) {
  const { rows } = await adminPool.query(
    `SELECT jobs.id::text AS id, jobs.max_attempts, jobs.payload FROM graphile_worker._private_jobs jobs
       JOIN graphile_worker._private_tasks tasks ON tasks.id = jobs.task_id
      WHERE tasks.identifier = $1 AND jobs.payload->>'tenantId' = $2 ORDER BY jobs.id`,
    [taskName, tenantId],
  );
  return z.array(queuedJobRow).parse(rows);
}

/**
 * Runs the tenant's queued jobs of a task as the worker runs them; each leaves the queue first, so a job of the same key
 * that it queues stays. Answers how many ran.
 */
async function runQueuedJobs(
  adminPool: Pool,
  taskName: string,
  tenantId: string,
  handle: (payload: unknown) => Promise<void>,
): Promise<number> {
  const jobs = await queuedJobs(adminPool, taskName, tenantId);
  for (const job of jobs) {
    const removed = await adminPool.query("DELETE FROM graphile_worker._private_jobs WHERE id = $1", [job.id]);
    requireAffectedRows(removed, "queued job removal");
    await runInTenant(tenantId, () => handle(job.payload.payload));
  }
  return jobs.length;
}

/** The `calendarMergeProposals` jobs the tenant has queued, oldest first. */
export const queuedMergeProposalJobs = (adminPool: Pool, tenantId: string) =>
  queuedJobs(adminPool, CORE_TASK_NAMES.CALENDAR_MERGE_PROPOSALS, tenantId);

export const runQueuedMergeProposalJobs = (adminPool: Pool, pool: Pool, tenantId: string): Promise<number> =>
  runQueuedJobs(adminPool, CORE_TASK_NAMES.CALENDAR_MERGE_PROPOSALS, tenantId, (payload) =>
    handleCalendarMergeProposalsTask(pool, payload),
  );

/** Passes that wait for an account of the tenant: the accounts' item ids, oldest first. */
export async function queuedAccountSyncs(adminPool: Pool, tenantId: string): Promise<string[]> {
  const jobs = await queuedJobs(adminPool, CORE_TASK_NAMES.CALENDAR_ACCOUNT_SYNC, tenantId);
  return jobs.map(({ payload }) => z.object({ accountItemId: z.uuid() }).parse(payload.payload).accountItemId);
}

/** Runs the queued passes of the tenant as the worker runs them, each account against its own provider. */
export const runQueuedAccountSyncs = (
  adminPool: Pool,
  pool: Pool,
  tenantId: string,
  adapters: CalendarSyncAdapterRegistry,
): Promise<number> =>
  runQueuedJobs(adminPool, CORE_TASK_NAMES.CALENDAR_ACCOUNT_SYNC, tenantId, async (payload) => {
    await handleCalendarAccountSyncTask(pool, payload, { adapters });
  });

/** Runs the queued pushes of the space's Events, each against the provider of the account it goes to. */
export const runQueuedBoundEventPushes = (
  adminPool: Pool,
  pool: Pool,
  spaceId: string,
  adapters: CalendarSyncAdapterRegistry,
): Promise<number> =>
  runQueuedJobs(adminPool, CORE_TASK_NAMES.CALENDAR_BOUND_EVENT_PUSH, spaceId, async (payload) => {
    await handleCalendarBoundEventPushTask(pool, payload, { adapters });
  });

/** One registry for several accounts, which opens for each the adapter of its own provider. */
export function adaptersOf(
  accounts: readonly { accountId: string; fake: Pick<FakeCalendarProvider, "registry"> }[],
): CalendarSyncAdapterRegistry {
  return {
    imap: (account) => {
      const open = accounts.find(({ accountId }) => accountId === account.accountItemId)?.fake.registry().imap;
      if (open === undefined) throw new Error("The account has no provider in this test");
      return open(account);
    },
  };
}

/** The `calendarSpaceEventPairing` jobs of the space. */
export const runQueuedPairingJobs = (adminPool: Pool, pool: Pool, spaceId: string): Promise<number> =>
  runQueuedJobs(adminPool, CORE_TASK_NAMES.CALENDAR_SPACE_EVENT_PAIRING, spaceId, (payload) =>
    handleCalendarSpaceEventPairingTask(pool, payload),
  );

/**
 * Creates an internet account in the user's personal tenant, turns its Calendars on and runs the first sync pass, so
 * the provider's calendars and events exist as account calendars and synced Events. Returns the account's item id.
 */
export async function syncAccountCalendars(
  pool: Pool,
  tenantId: string,
  userId: string,
  fake: Pick<FakeCalendarProvider, "registry">,
): Promise<string> {
  const chokePoint = createChokePoint(pool);
  const mailboxes = await runInTenant(tenantId, () =>
    withTransaction(pool, (client) => getDatabaseByModuleId(client, "mailboxes")),
  );
  if (!mailboxes) throw new Error("The tenant has no Mailboxes database");
  const accountId = await runInTenant(tenantId, () =>
    withTransaction(pool, async (client) => {
      const mailbox = await chokePoint.createItem({
        databaseId: mailboxes.id,
        properties: { name: "Work", provider: "generic", mailEnabled: true, calendarsEnabled: false },
      });
      await writeMailboxAddresses(client, {
        mailboxesDatabaseId: mailboxes.id,
        mailboxItemId: mailbox.id,
        address: "me@example.test",
      });
      await storeCredential(client, { itemId: mailbox.id, credentialType: "plain_password", plaintext: "s3cret" });
      await ensureMailAccountSyncState(client, { itemId: mailbox.id, syncMode: "imap" });
      return mailbox.id;
    }),
  );
  await runInTenant(tenantId, () =>
    chokePoint.updateItem(
      { databaseId: mailboxes.id, itemId: accountId, propertiesPatch: { calendarsEnabled: true } },
      userId,
      userId,
      { writerKind: "user" },
    ),
  );
  await runAccountSyncPass(pool, tenantId, accountId, fake);
  return accountId;
}

/** The personal Event of the tenant's synced remote event. */
export async function syncedEventId(adminPool: Pool, tenantId: string, remoteId: string): Promise<string> {
  const { rows } = await adminPool.query(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [tenantId, remoteId],
  );
  return z.object({ id: z.uuid() }).parse(rows[0]).id;
}

/** Attaches the user's synced remote event to the space, as the request does; answers the space Event. */
export async function attachSyncedEvent(
  adminPool: Pool,
  pool: Pool,
  person: { tenantId: string; userId: string },
  remoteId: string,
  spaceId: string,
): Promise<string> {
  const attached = await attachEventToSpace(pool, {
    userId: person.userId,
    eventId: await syncedEventId(adminPool, person.tenantId, remoteId),
    spaceId,
    projectId: null,
    privateDetails: false,
  });
  return attached.eventId;
}

/** The `calendarBoundEventPush` job as the worker runs it in the tenant, against the fake provider. */
export const runBoundEventPush = (pool: Pool, tenantId: string, payload: unknown, fake: FakeCalendarProvider) =>
  runInTenant(tenantId, () => handleCalendarBoundEventPushTask(pool, payload, { adapters: fake.registry() }));

/** The `calendarBoundEventReply` job as the worker runs it in the tenant, against the fake provider. */
export const runBoundEventReply = (pool: Pool, tenantId: string, payload: unknown, fake: FakeCalendarProvider) =>
  runInTenant(tenantId, () => handleCalendarBoundEventReplyTask(pool, payload, { adapters: fake.registry() }));
