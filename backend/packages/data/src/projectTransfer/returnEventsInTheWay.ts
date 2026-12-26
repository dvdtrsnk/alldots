// The Events that keep a return waiting: those whose deletion at the provider is held while the account of the owner
// that would decide it needs a new sign-in.
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { getAccountOfCalendar, resolveCalendarSyncIds } from "../calendar/sync/calendarSyncStore.js";
import { listHeldDeletionsOfSpace, listSignInAccounts } from "../calendar/sync/calendarSignInStore.js";
import { getItemById, getItemsByIds } from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { parseAddressListProperty } from "../mail/addressListParsing.js";
import { eventsInTheWay, type EventInTheWay, type EventsInTheWay } from "./parts/eventKinds.js";
import type { ProjectTransfer } from "./transferStore.js";

export async function readReturnEventsInTheWay(pool: Pool, transfer: ProjectTransfer): Promise<EventsInTheWay | null> {
  const held = await runInTenant(transfer.personalTenantId, () =>
    withTransaction(pool, (client) => readHeldOfSignInAccounts(client, transfer.spaceTenantId)),
  );
  if (held.size === 0) return null;
  const events = await runInTenant(transfer.spaceTenantId, () =>
    withTransaction(pool, (client) => getItemsByIds(client, [...held.keys()])),
  );
  return eventsInTheWay(
    [],
    events.map((event): EventInTheWay => {
      const { name, date } = event.properties;
      return {
        id: event.id,
        name: typeof name === "string" && name !== "" ? name : null,
        date: typeof date === "string" ? date : null,
        account: held.get(event.id) ?? null,
      };
    }),
  );
}

/** The held Events whose account needs a sign-in, by id, each with the account's address. */
async function readHeldOfSignInAccounts(
  client: PoolClient,
  spaceTenantId: string,
): Promise<Map<string, string | null>> {
  const ids = await resolveCalendarSyncIds(client);
  if (ids === null) return new Map();
  const held = new Map<string, string | null>();
  for (const { spaceEventId, calendarItemId } of await listHeldDeletionsOfSpace(client, spaceTenantId)) {
    const accountItemId = await getAccountOfCalendar(client, ids, calendarItemId);
    if (accountItemId === null || (await listSignInAccounts(client, [accountItemId])).length === 0) continue;
    const account = await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
    held.set(spaceEventId, parseAddressListProperty(account?.properties.addresses)[0] ?? null);
  }
  return held;
}
