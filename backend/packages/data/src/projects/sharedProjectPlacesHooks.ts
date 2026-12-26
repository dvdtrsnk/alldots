// The end of a place: with its membership, with its space, and with its project. The rows are in the personal tenants of
// the members, so the transaction that ends what they hang on queues a job in each of those tenants.
import type { Pool, PoolClient } from "pg";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { z } from "zod";
import { getTenantUserId } from "../auth/usersStore.js";
import type { ItemPurgeHook } from "../chokePoint/hooks.js";
import { withTransaction } from "../db/pool.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { lockActiveMembership } from "../tenancy/membershipsStore.js";
import { deleteSharedProjectPlace, deleteSharedProjectPlacesOfSpace } from "./sharedProjectPlacesStore.js";

const payloadSchema = z.object({ spaceId: z.uuid(), projectId: z.uuid().optional() });

/**
 * Queues the job in the personal tenants of the users with a membership of the space, in any state or in `active`
 * alone, or of the one user named. The tenant in scope is left out.
 */
async function queueForMembers(
  client: PoolClient,
  payload: z.infer<typeof payloadSchema>,
  options: { activeOnly: boolean; userId?: string },
): Promise<void> {
  const { rows } = await client.query<{ tenant_id: string }>(
    `SELECT u.tenant_id FROM users u
      WHERE u.tenant_id <> $1
        AND (u.id = $3::uuid
         OR ($3::uuid IS NULL AND EXISTS (SELECT 1 FROM tenant_memberships m
               WHERE m.tenant_id = $1 AND m.user_id = u.id AND (NOT $2 OR m.state = 'active'))))
      ORDER BY u.tenant_id`,
    [payload.spaceId, options.activeOnly, options.userId ?? null],
  );
  for (const { tenant_id: tenantId } of rows) {
    // A job runs in the tenant of the scope that queued it, and the caller's is another one.
    await runDetachedAsSystem("shared-project-places", () =>
      runInTenant(tenantId, () =>
        enqueueJob(client, CORE_TASK_NAMES.FORGET_SHARED_PROJECT_PLACES, payload, {
          jobKey: `forget-shared-places:${tenantId}:${payload.spaceId}:${payload.projectId ?? ""}`,
        }),
      ),
    );
  }
}

export async function forgetPlacesOfMember(client: PoolClient, spaceId: string, userId: string): Promise<void> {
  await queueForMembers(client, { spaceId }, { activeOnly: false, userId });
}

/** For the purge of a space, before its memberships are deleted. */
export async function forgetPlacesOfSpace(client: PoolClient, spaceId: string): Promise<void> {
  await queueForMembers(client, { spaceId }, { activeOnly: false });
}

/** A purged project of a shared project takes the members' places of it along. */
export const sharedProjectPlacePurgeHook: ItemPurgeHook = async ({ client, database, item }) => {
  if (!database.system || database.ownerModuleId !== PROJECTS_MODULE_ID) return;
  const { rows } = await client.query<{ id: string }>("SELECT app_tenant_default() AS id");
  const spaceId = rows[0]?.id;
  if (spaceId === undefined) throw new Error("A project is purged in no tenant");
  // None in a personal tenant, whose user is its only member.
  await queueForMembers(client, { spaceId, projectId: item.id }, { activeOnly: true });
};

/**
 * Runs in the member's personal tenant. Takes away the row of a purged project, or, without a project, the rows of a
 * space the member has no active membership of.
 */
export async function handleForgetSharedProjectPlacesTask(pool: Pool, payload: unknown): Promise<void> {
  const { spaceId, projectId } = payloadSchema.parse(payload);
  await withTransaction(pool, async (client) => {
    if (projectId !== undefined) {
      await deleteSharedProjectPlace(client, projectId);
      return;
    }
    const userId = await getTenantUserId(client);
    if (userId !== null && (await lockActiveMembership(client, spaceId, userId)) !== null) return;
    await deleteSharedProjectPlacesOfSpace(client, spaceId);
  });
}
