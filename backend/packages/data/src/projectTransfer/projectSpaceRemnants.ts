// What the purge of a project space asks before it erases the space: whether a write reached it after its project had
// left, and if so, the move of what is left to the owner.
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import { getUserTenantBinding } from "../tenancy/tenantsStore.js";
import { logger } from "./logger.js";
import { moveSpaceBack } from "./returnMove.js";
import { listReturnedItemIds } from "./returnTake.js";
import { findReturnOfSpace } from "./transferStore.js";

/** Whether anything is left in the space in scope that its seed did not make. */
async function holdsContent(client: PoolClient): Promise<boolean> {
  if ((await listReturnedItemIds(client)).length > 0) return true;
  const { rows } = await client.query(
    "SELECT 1 FROM databases WHERE tenant_id = app_tenant_default() AND NOT system LIMIT 1",
  );
  return rows.length > 0;
}

/**
 * Whether the purge of the space may go on. A space whose project went back to an active owner and holds content again
 * is not purged in this run: the content is moved first. One of an owner who is not active waits, and one whose owner is
 * gone or being deleted is purged, as there is nobody to bring the content to. The caller runs in a system scope.
 */
export async function mayPurgeProjectSpace(pool: Pool, spaceTenantId: string): Promise<boolean> {
  const transfer = await findReturnOfSpace(pool, spaceTenantId);
  if (!transfer) return true;
  if (!(await runInTenant(spaceTenantId, () => withTransaction(pool, holdsContent)))) return true;
  const owner = await getUserTenantBinding(pool, transfer.ownerUserId);
  if (!owner || owner.status === "deleting") return true;
  logger.error({ spaceId: spaceTenantId, transferId: transfer.id }, "project_space_not_empty");
  if (owner.status === "active") await moveSpaceBack({ pool, transfer, hold: async () => {} });
  return false;
}
