// SQL for `moved_create_keys`: the create keys of items that left the tenant. A device that repeats a create at the old
// address is answered with the item it made, not with a second one.
import type { PoolClient } from "pg";
import { NotFoundError } from "../errors.js";
import { logRekeyed } from "./logger.js";

/**
 * Keeps the create keys of `itemIds`, which are about to leave with their items for `spaceTenantId`. A key names the
 * item it made last.
 */
export async function keepMovedCreateKeys(
  client: PoolClient,
  itemIds: readonly string[],
  spaceTenantId: string,
): Promise<void> {
  await client.query(
    `INSERT INTO moved_create_keys (key, item_id, space_tenant_id)
     SELECT key, item_id, $2 FROM idempotency_keys WHERE tenant_id = app_tenant_default() AND item_id = ANY($1::uuid[])
     ON CONFLICT (tenant_id, key) DO UPDATE
       SET item_id = EXCLUDED.item_id, space_tenant_id = EXCLUDED.space_tenant_id, created_at = now()`,
    [itemIds, spaceTenantId],
  );
}

/** Forgets the keys of items that are back from the space; returns how many there were. */
export async function deleteMovedCreateKeys(client: PoolClient, spaceTenantId: string): Promise<number> {
  const result = await client.query(
    "DELETE FROM moved_create_keys WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1",
    [spaceTenantId],
  );
  return result.rowCount ?? 0;
}

/** A keyed create named an item it had made and that has left the tenant. */
export class MovedCreateError extends NotFoundError {
  constructor(
    readonly itemId: string,
    readonly spaceTenantId: string,
  ) {
    super("Not found");
    this.name = "MovedCreateError";
  }
}

/** Throws `MovedCreateError` for a key whose item left the tenant; a new statement, so it sees a move just committed. */
export async function assertCreateKeyNotMoved(client: Pick<PoolClient, "query">, key: string): Promise<void> {
  const { rows } = await client.query<{ item_id: string; space_tenant_id: string }>(
    "SELECT item_id, space_tenant_id FROM moved_create_keys WHERE tenant_id = app_tenant_default() AND key = $1",
    [key],
  );
  const moved = rows[0];
  if (moved) throw new MovedCreateError(moved.item_id, moved.space_tenant_id);
}

/** The items that left for one space are asked for in the other they moved to. */
export async function rekeyMovedCreateKeys(
  client: PoolClient,
  itemIds: readonly string[],
  fromSpaceId: string,
  toSpaceId: string,
): Promise<void> {
  const rekeyed = await client.query(
    `UPDATE moved_create_keys SET space_tenant_id = $3
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $2 AND item_id = ANY($1::uuid[])`,
    [itemIds, fromSpaceId, toSpaceId],
  );
  logRekeyed(rekeyed.rowCount, "moved_create_keys", toSpaceId);
}
