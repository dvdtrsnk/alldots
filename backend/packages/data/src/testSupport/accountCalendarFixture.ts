import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import type { RemoteEvent } from "../calendar/sync/adapter.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { storeCredential } from "../credentials/externalCredentialsStore.js";
import { withTransaction } from "../db/pool.js";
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

/** One sync pass of the account, as the worker runs it, against the fake provider. */
export async function runAccountSyncPass(
  pool: Pool,
  tenantId: string,
  accountItemId: string,
  fake: FakeCalendarProvider,
): Promise<void> {
  const result = await runInTenant(tenantId, () =>
    handleCalendarAccountSyncTask(pool, { accountItemId }, { adapters: fake.registry() }),
  );
  if (result?.kind !== "applied") throw new Error(`The sync pass did not apply: ${result?.kind ?? "no result"}`);
}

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
