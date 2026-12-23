import type { Pool } from "pg";
import { z } from "zod";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runInTenant } from "@alldots/shared";
import type { RemoteEvent } from "../calendar/sync/adapter.js";
import { handleCalendarMergeProposalsTask } from "../calendar/calendarMergeProposalsJob.js";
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

/** One sync pass of the account, as the worker runs it, against the fake provider; `batches` sets how it applies. */
export async function runAccountSyncPass(
  pool: Pool,
  tenantId: string,
  accountItemId: string,
  fake: FakeCalendarProvider,
  batches: { batchEvents?: number; afterBatch?: (batch: number) => Promise<void> } = {},
): Promise<void> {
  const result = await runInTenant(tenantId, () =>
    handleCalendarAccountSyncTask(pool, { accountItemId }, { adapters: fake.registry(), ...batches }),
  );
  if (result?.kind !== "applied") throw new Error(`The sync pass did not apply: ${result?.kind ?? "no result"}`);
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

/** Runs the tenant's queued jobs of a task as the worker runs them; each leaves the queue. Answers how many ran. */
async function runQueuedJobs(
  adminPool: Pool,
  taskName: string,
  tenantId: string,
  handle: (payload: unknown) => Promise<void>,
): Promise<number> {
  const jobs = await queuedJobs(adminPool, taskName, tenantId);
  for (const job of jobs) {
    await runInTenant(tenantId, () => handle(job.payload.payload));
    const removed = await adminPool.query("DELETE FROM graphile_worker._private_jobs WHERE id = $1", [job.id]);
    requireAffectedRows(removed, "queued job removal");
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
  fake: FakeCalendarProvider,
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
