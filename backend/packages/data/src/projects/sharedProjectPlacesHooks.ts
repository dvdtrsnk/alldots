// The end of a place: with its membership, with its space, and with its project. The rows are in the personal tenants of
// the members, written here from the transaction that ends what they hang on.
import type { PoolClient } from "pg";
import type { ItemPurgeHook } from "../chokePoint/hooks.js";
import { inTenantOf } from "../projectTransfer/sharedHealthRecords/scope.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { deleteSharedProjectPlace, deleteSharedProjectPlacesOfSpace } from "./sharedProjectPlacesStore.js";

/** The personal tenants of the users with a membership of the space, in any state or in `active` alone. */
async function personalTenantsOfMembers(
  client: PoolClient,
  spaceId: string,
  options: { activeOnly: boolean },
  userId?: string,
): Promise<string[]> {
  const { rows } = await client.query<{ tenant_id: string }>(
    `SELECT u.tenant_id FROM users u
      WHERE ($3::uuid IS NOT NULL AND u.id = $3)
         OR ($3::uuid IS NULL AND EXISTS (SELECT 1 FROM tenant_memberships m
               WHERE m.tenant_id = $1 AND m.user_id = u.id AND (NOT $2 OR m.state = 'active')))
      ORDER BY u.tenant_id`,
    [spaceId, options.activeOnly, userId ?? null],
  );
  return rows.map((row) => row.tenant_id);
}

export async function forgetPlacesOfMember(client: PoolClient, spaceId: string, userId: string): Promise<void> {
  for (const tenantId of await personalTenantsOfMembers(client, spaceId, { activeOnly: false }, userId)) {
    await inTenantOf(client, tenantId, () => deleteSharedProjectPlacesOfSpace(client, spaceId));
  }
}

/** For the purge of a space, before its memberships are deleted. */
export async function forgetPlacesOfSpace(client: PoolClient, spaceId: string): Promise<void> {
  for (const tenantId of await personalTenantsOfMembers(client, spaceId, { activeOnly: false })) {
    await inTenantOf(client, tenantId, () => deleteSharedProjectPlacesOfSpace(client, spaceId));
  }
}

/** A purged project of a shared project takes the members' places of it along. */
export const sharedProjectPlacePurgeHook: ItemPurgeHook = async ({ client, database, item }) => {
  if (!database.system || database.ownerModuleId !== PROJECTS_MODULE_ID) return;
  const { rows } = await client.query<{ id: string }>("SELECT app_tenant_default() AS id");
  const spaceId = rows[0]?.id;
  if (spaceId === undefined) throw new Error("A project is purged in no tenant");
  // None in a personal tenant, whose user is its only member.
  for (const tenantId of await personalTenantsOfMembers(client, spaceId, { activeOnly: true })) {
    if (tenantId === spaceId) continue;
    await inTenantOf(client, tenantId, () => deleteSharedProjectPlace(client, item.id));
  }
};
