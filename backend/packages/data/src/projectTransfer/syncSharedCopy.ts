// The job `syncSharedCopy` and the step by which a person brings one of their own people or companies into a shared
// project. Both work in the person's own tenant and in the project's space, under the space's tenant row and the
// person's membership, so the end of the sharing waits for them and finds them done.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { currentTenantScope, runDetachedAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { getTenantUserId } from "../auth/usersStore.js";
import * as databasesStore from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { spaceReadOnlyError, withTransaction } from "../db/pool.js";
import { NotFoundError } from "../errors.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { listActiveSpaceMemberships, lockActiveMembership, type MembershipRole } from "../tenancy/membershipsStore.js";
import { getSpaceProjectItemId } from "../tenancy/spaceProfilesStore.js";
import { deleteCopyRow, listFollowedOfSpace, lockCopyRows } from "./copiesStore.js";
import { followCopy, forgetPurgedParts, hasNotes, makeCopy, readOriginal, type CopyRun } from "./copyRecord.js";
import { withinBothTenants, type InTenant } from "./moveBetweenOwnTenants.js";
import { followHealthRecord } from "./sharedHealthRecords/follow.js";
import { bringHealthRecord, isHealthRecord } from "./sharedHealthRecords/lifecycle.js";
import { isShownRecord } from "./sharedHealthRecords/store.js";
import { transferStorages } from "./transferStorage.js";
import { enqueueSharedCopySync } from "./sharedCopyQueue.js";
import { isProjectSpace } from "./transferStore.js";

/**
 * The role of the person in a space that is `active`, both held to the end of the transaction; `null` otherwise. The
 * space's tenant row first, as the move back locks it first.
 */
async function lockSharing(client: PoolClient, spaceId: string, userId: string): Promise<MembershipRole | null> {
  const { rows } = await client.query(
    "SELECT 1 FROM tenants WHERE id = $1 AND kind = 'space' AND status = 'active' FOR SHARE",
    [spaceId],
  );
  if (rows.length === 0) return null;
  return (await lockActiveMembership(client, spaceId, userId))?.role ?? null;
}

const syncPayloadSchema = z.object({ spaceId: z.uuid(), originalId: z.uuid() }).strict();

/**
 * One copy of the tenant in scope takes what changed in its original. Nothing for a person who no longer writes in the
 * space, for an original that is in the trash or gone, or for a copy that is.
 */
export async function handleSyncSharedCopyTask(pool: Pool, payload: unknown): Promise<void> {
  const { spaceId, originalId } = syncPayloadSchema.parse(payload);
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw new Error("A shared copy is followed in the tenant of its original");
  const personalTenantId = scope.tenantId;
  const userId = await getTenantUserId(pool);
  if (userId === null) throw new Error("The tenant of an original has no user");
  if (await withTransaction(pool, (client) => isShownRecord(client, spaceId, originalId))) {
    await followHealthRecord(pool, { spaceId, personalTenantId, userId, originalId }, transferStorages());
    return;
  }
  await runDetachedAsSystem("shared-copy", () =>
    withinBothTenants(pool, async (client, inTenant) => {
      const role = await lockSharing(client, spaceId, userId);
      if (role !== "owner" && role !== "editor") return;
      const projectId = await readProjectId(inTenant, spaceId);
      const found = await inTenant(personalTenantId, async () => {
        // The original's row before the copy's, as `bringIntoSharedProject` takes them.
        const original = await readOriginal(client, originalId, projectId);
        return { original, row: (await lockCopyRows(client, spaceId, [originalId])).get(originalId) };
      });
      if (!found.row || !found.original) return;
      const run = { client, inTenant, personalTenantId, spaceTenantId: spaceId, projectId };
      await followCopy(run, found.original, found.row);
    }),
  );
}

/** The project a space of a project is the space of. */
async function readProjectId(inTenant: InTenant, spaceId: string): Promise<string> {
  const projectId = await inTenant(spaceId, (space) => getSpaceProjectItemId(space));
  if (projectId === null) throw new Error("A space with copies has no project");
  return projectId;
}

const memberPayloadSchema = z.object({ spaceId: z.uuid() }).strict();

/** Queues every copy the returning member of the tenant in scope brought into the space. */
export async function handleSyncSharedCopiesOfMemberTask(pool: Pool, payload: unknown): Promise<void> {
  const { spaceId } = memberPayloadSchema.parse(payload);
  await withTransaction(pool, async (client) => {
    for (const originalId of await listFollowedOfSpace(client, spaceId)) {
      await enqueueSharedCopySync(client, spaceId, originalId);
    }
  });
}

export interface BringIntoProjectInput {
  userId: string;
  /** A live project of a shared project, its root or one below. */
  projectId: string;
  /** A person, company or health record of the user's own tenant. */
  itemId: string;
  dryRun: boolean;
}

export type BringIntoProjectResult =
  | { copy: { spaceId: string; itemId: string } }
  /** `files` for a health record, the only original with files of its own to show. */
  | { preview: { hasNotes: boolean; companies: number; files?: number } };

/**
 * Copies a person, company or health record of the caller's own into a shared project, complete, and answers the copy there is when
 * there is one. `NotFoundError` for a project the user has no place in or an item that is not theirs,
 * `space_read_only` for a viewer.
 */
export async function bringIntoSharedProject(
  pool: Pool,
  personalTenantId: string,
  input: BringIntoProjectInput,
): Promise<BringIntoProjectResult> {
  return runDetachedAsSystem("shared-copy", async () => {
    const spaceId = await findSpaceOfProject(pool, input.userId, input.projectId);
    const isRecord = await runInTenant(personalTenantId, () =>
      withTransaction(pool, (client) => isHealthRecord(client, input.itemId)),
    );
    if (isRecord) return bringHealthRecord(pool, { ...input, personalTenantId, spaceId });
    return withinBothTenants(pool, async (client, inTenant): Promise<BringIntoProjectResult> => {
      const role = await lockSharing(client, spaceId, input.userId);
      if (role === null) throw new NotFoundError("Not found");
      if (role === "viewer") throw spaceReadOnlyError();
      const projectId = await readProjectId(inTenant, spaceId);
      const run: CopyRun = { client, inTenant, personalTenantId, spaceTenantId: spaceId, projectId };
      const found = await inTenant(personalTenantId, async () => {
        // Two requests at once, or one beside the job, go one after the other.
        await client.query(
          "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = $1 AND deleted_at IS NULL FOR UPDATE",
          [input.itemId],
        );
        const original = await readOriginal(client, input.itemId, projectId);
        if (!original) throw new NotFoundError("Item not found", { itemId: input.itemId });
        return { original, row: (await lockCopyRows(client, spaceId, [original.id])).get(original.id) };
      });
      const { original, row } = found;
      if (input.dryRun) {
        const companies = original.companies.filter((company) => company.live).length;
        return { preview: { hasNotes: hasNotes(original), companies } };
      }
      if (row) {
        const exists = await inTenant(spaceId, async () => {
          const { rows } = await client.query(
            "SELECT 1 FROM items WHERE tenant_id = app_tenant_default() AND id = $1",
            [row.copyId],
          );
          return rows.length > 0;
        });
        if (exists) return { copy: { spaceId, itemId: row.copyId } };
        await inTenant(personalTenantId, () => deleteCopyRow(client, spaceId, original.id));
        await forgetPurgedParts(run, original);
      }
      return { copy: { spaceId, itemId: await makeCopy(run, original) } };
    });
  });
}

/** The space of the user whose Projects hold the live project. */
async function findSpaceOfProject(pool: Pool, userId: string, projectId: string): Promise<string> {
  for (const { tenantId, role } of await listActiveSpaceMemberships(pool, userId)) {
    const found = await runInSpace(tenantId, { userId, role }, () =>
      withTransaction(pool, async (client) => {
        if (!(await isProjectSpace(client, tenantId))) return false;
        const projects = await databasesStore.getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
        if (!projects) return false;
        const project = await itemsStore.getItemById(client, projects.id, projectId);
        return project !== null && !project.deletedAt;
      }),
    );
    if (found) return tenantId;
  }
  throw new NotFoundError("Project not found", { projectId });
}
