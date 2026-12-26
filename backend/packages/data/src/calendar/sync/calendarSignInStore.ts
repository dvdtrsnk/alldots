// What keeps the return of a shared project waiting for its owner's calendar accounts.
import type { Pool, PoolClient } from "pg";

type Queryable = Pool | PoolClient;

/** Those of the accounts that only a new sign-in or grant of their owner lets reach again. */
export async function listSignInAccounts(client: Queryable, accountItemIds: readonly string[]): Promise<string[]> {
  const { rows } = await client.query<{ account_item_id: string }>(
    `SELECT account_item_id FROM calendar_account_sync_state
      WHERE account_item_id = ANY($1::uuid[]) AND status IN ('needsReauthorization', 'needsConsent')`,
    [accountItemIds],
  );
  return rows.map((row) => row.account_item_id);
}

/**
 * The Events of a space the provider has no more while the deletion is held, with the calendar each was in, among the
 * bound states the tenant in scope holds.
 */
export async function listHeldDeletionsOfSpace(
  client: Queryable,
  spaceTenantId: string,
): Promise<{ spaceEventId: string; calendarItemId: string }[]> {
  const { rows } = await client.query<{ space_event_id: string; calendar_item_id: string }>(
    `SELECT space_event_id, calendar_item_id FROM bound_event_remote_state
      WHERE space_tenant_id = $1 AND base_snapshot ? 'goneSince' ORDER BY space_event_id, calendar_item_id`,
    [spaceTenantId],
  );
  return rows.map((row) => ({ spaceEventId: row.space_event_id, calendarItemId: row.calendar_item_id }));
}
