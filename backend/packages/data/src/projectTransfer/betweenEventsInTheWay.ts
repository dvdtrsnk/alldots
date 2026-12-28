// The Events that keep a move between two spaces waiting: those whose change the person's own calendar gave up, or
// cannot take before a new sign-in of its account.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { getAccountOfCalendar, resolveCalendarSyncIds } from "../calendar/sync/calendarSyncStore.js";
import { listHeldDeletionsOfSpace, listSignInAccounts } from "../calendar/sync/calendarSignInStore.js";
import { ACCOUNT_PUSH_ERROR_CODES } from "../calendar/sync/eventPushStore.js";
import { getItemById } from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { parseAddressListProperty } from "../mail/addressListParsing.js";
import type { MovedItemUser } from "./locateMovedItem.js";
import { eventsInTheWay, type EventInTheWay, type EventsInTheWay } from "./parts/eventKinds.js";

/** A change of an Event of the space that the person's source calendar did not take. */
export interface StuckPush {
  eventId: string;
  name: string | null;
  date: string | null;
  calendarItemId: string;
  /** Whether it was given up; else it waits for a sign-in. */
  givenUp: boolean;
}

const stuckRow = z.object({
  id: z.uuid(),
  name: z.string().nullable(),
  date: z.string().nullable(),
  calendar_item_id: z.uuid(),
  given_up: z.boolean(),
});

/** The stuck pushes of the Events among `itemIds` under the person's source bindings, read in the space. */
export async function listStuckPushes(
  client: PoolClient,
  userId: string,
  itemIds: readonly string[],
): Promise<StuckPush[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT i.id, i.properties ->> 'name' AS name, i.properties ->> 'date' AS date, b.calendar_item_id,
            p.status IN ('failed', 'conflict') AS given_up
       FROM bound_event_push_state p
       JOIN items i ON i.tenant_id = p.tenant_id AND i.id = p.event_item_id AND i.deleted_at IS NULL
       JOIN space_event_bindings b ON b.tenant_id = p.tenant_id AND b.user_id = $1 AND b.state = 'active'
        AND b.role IN ('sourceOfTruth', 'mirror')
        AND b.event_id::text = coalesce(i.properties ->> 'seriesId', i.id::text)
      WHERE p.tenant_id = app_tenant_default() AND p.event_item_id = ANY($2::uuid[])
        AND (p.status IN ('failed', 'conflict') OR p.last_error_code = ANY($3::text[]))`,
    [userId, itemIds, ACCOUNT_PUSH_ERROR_CODES],
  );
  return rows.map((raw) => {
    const row = stuckRow.parse(raw);
    return {
      eventId: row.id,
      name: row.name,
      date: row.date,
      calendarItemId: row.calendar_item_id,
      givenUp: row.given_up,
    };
  });
}

/**
 * The answer of the person's own tenant in scope to what the space holds: the accounts that need a sign-in, and the
 * deletions at a provider that wait for one. `names` are the Events of the space a held deletion may name.
 */
export async function judgeEventsInTheWay(
  client: PoolClient,
  spaceTenantId: string,
  stuck: readonly StuckPush[],
  names: ReadonlyMap<string, { name: string | null; date: string | null }>,
): Promise<{ inTheWay: EventsInTheWay | null; undecided: boolean }> {
  const ids = await resolveCalendarSyncIds(client);
  if (ids === null) return { inTheWay: null, undecided: false };
  const signInAccount = async (calendarItemId: string): Promise<{ account: string | null } | null> => {
    const accountItemId = await getAccountOfCalendar(client, ids, calendarItemId);
    if (accountItemId === null || (await listSignInAccounts(client, [accountItemId])).length === 0) return null;
    const account = await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
    return { account: parseAddressListProperty(account?.properties.addresses)[0] ?? null };
  };
  const notSaved: EventInTheWay[] = [];
  const signIn: EventInTheWay[] = [];
  for (const { eventId, name, date, calendarItemId, givenUp } of stuck) {
    const needed = await signInAccount(calendarItemId);
    const told = { id: eventId, name, date, account: needed?.account ?? null };
    if (givenUp) notSaved.push(told);
    else signIn.push(told);
  }
  let undecided = false;
  for (const { spaceEventId, calendarItemId } of await listHeldDeletionsOfSpace(client, spaceTenantId)) {
    const event = names.get(spaceEventId);
    if (!event) continue;
    const needed = await signInAccount(calendarItemId);
    if (needed === null) undecided = true;
    else signIn.push({ id: spaceEventId, ...event, account: needed.account });
  }
  return { inTheWay: eventsInTheWay(notSaved, signIn), undecided };
}

/** The Events among `itemIds` of the space; names of those a held deletion may be of. */
export async function readEventNames(
  client: PoolClient,
  itemIds: readonly string[],
): Promise<Map<string, { name: string | null; date: string | null }>> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT id, properties ->> 'name' AS name, properties ->> 'date' AS date FROM items
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])`,
    [itemIds],
  );
  return new Map(
    rows.map((raw) => {
      const row = stuckRow.pick({ id: true, name: true, date: true }).parse(raw);
      return [row.id, { name: row.name, date: row.date }];
    }),
  );
}

/** `spaceId` is a space the person owns; no other user's tenant is opened. */
export async function readEventsInTheWayBetween(
  pool: Pool,
  user: MovedItemUser,
  spaceId: string,
  itemIds: readonly string[],
): Promise<EventsInTheWay | null> {
  const inTenant = <T>(tenantId: string, read: (client: PoolClient) => Promise<T>): Promise<T> =>
    runInTenant(tenantId, () => withTransaction(pool, read));
  const space = await inTenant(spaceId, async (client) => ({
    stuck: await listStuckPushes(client, user.userId, itemIds),
    names: await readEventNames(client, itemIds),
  }));
  const judged = await inTenant(user.personalTenantId, (client) =>
    judgeEventsInTheWay(client, spaceId, space.stuck, space.names),
  );
  return judged.inTheWay;
}
