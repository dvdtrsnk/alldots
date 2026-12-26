// The job `syncSharedCopy` and the step by which a person brings one of their own people or companies into a shared
// project. A run offers in the person's own tenant, writes in the project's space as that person, and confirms in their
// tenant again: each transaction sees one tenant.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { currentTenantScope, runDetachedAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { getTenantUserId } from "../auth/usersStore.js";
import * as databasesStore from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { spaceReadOnlyError, transactionMemberRole, withTransaction } from "../db/pool.js";
import { NotFoundError } from "../errors.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { listActiveSpaceMemberships, type MembershipRole } from "../tenancy/membershipsStore.js";
import { getSpaceProjectItemId } from "../tenancy/spaceProfilesStore.js";
import { listFollowedOfSpace, lockCopyRows } from "./copiesStore.js";
import { COMPANY_EDGES_KEY } from "./copyRecordKeys.js";
import { confirmCopies, hasNotes, offerCopies, readOriginal, writeCopies } from "./copyRecord.js";
import { followHealthRecord } from "./sharedHealthRecords/follow.js";
import { bringHealthRecord, isHealthRecord } from "./sharedHealthRecords/lifecycle.js";
import { isShownRecord } from "./sharedHealthRecords/store.js";
import { transferStorages } from "./transferStorage.js";
import { enqueueSharedCopySync } from "./sharedCopyQueue.js";
import { isProjectSpace } from "./transferStore.js";

/** The two tenants of a run and the person whose originals it follows. */
interface Sharing {
  pool: Pool;
  personalTenantId: string;
  spaceId: string;
  userId: string;
  role: MembershipRole;
  /**
   * The project of the space, by which what another project wrote into an original is left out; with none, whatever a
   * return wrote is.
   */
  projectId: string | null;
}

/**
 * A managed transaction of the person's own tenant. They go one after the other: each locks copy rows in an order of its
 * own, and two persons of one tenant can share a company.
 */
function inPersonal<T>(sharing: Sharing, work: (client: PoolClient) => Promise<T>): Promise<T> {
  return runDetachedAsSystem("shared-copy", () =>
    runInTenant(sharing.personalTenantId, () =>
      withTransaction(sharing.pool, async (client) => {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('sharedCopyRows:' || app_tenant_default()::text, 0))",
        );
        return work(client);
      }),
    ),
  );
}

/**
 * A managed transaction of the space as the person, whose membership it holds; `null`, with nothing run, when they no
 * longer write there.
 */
function inSpace<T>(sharing: Sharing, work: (client: PoolClient) => Promise<T>): Promise<{ result: T } | null> {
  const { pool, spaceId, userId, role } = sharing;
  return runDetachedAsSystem("shared-copy", () =>
    runInSpace(spaceId, { userId, role }, () =>
      withTransaction(pool, async (client) => {
        const held = transactionMemberRole(client);
        if (held === null || held === "viewer") return null;
        // Read again after the wait for the membership: a sharing that ended meanwhile left the space inactive.
        const { rows } = await client.query(
          "SELECT 1 FROM tenants WHERE id = $1 AND kind = 'space' AND status = 'active'",
          [spaceId],
        );
        if (rows.length === 0) return null;
        // Two runs of one space write one after the other.
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('sharedCopy:' || $1::text, 0))", [spaceId]);
        return { result: await work(client) };
      }),
    ),
  );
}

/**
 * Which of the originals have a row whose copy is not in the space, or `"refused"` when the person no longer writes
 * there and so cannot tell.
 */
async function findGoneCopies(sharing: Sharing, originalIds: readonly string[]): Promise<Set<string> | "refused"> {
  if (originalIds.length === 0) return new Set();
  const rows = await inPersonal(sharing, (client) => lockCopyRows(client, sharing.spaceId, originalIds));
  // A copy with an offer may still be on its way into the space.
  const copyIds = [...rows.values()].filter((row) => row.offer === null).map((row) => row.copyId);
  const found = await inSpace(sharing, async (client) => {
    const { rows: items } = await client.query<{ id: string }>(
      "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
      [copyIds],
    );
    return new Set(items.map((item) => item.id));
  });
  if (!found) return "refused";
  return new Set(copyIds.filter((id) => !found.result.has(id)));
}

/** Rounds of one run: finishing what another run offered in between, then taking the present values. */
const MAX_ROUNDS = 4;

/**
 * Finishes what an earlier run left unconfirmed and then takes the present values. Returns the copy's id; `null` when
 * there is nothing to take it from or into, `"refused"` when the person no longer writes in the space.
 */
async function syncCopy(
  sharing: Sharing,
  originalId: string,
  { create, gone }: { create: boolean; gone: ReadonlySet<string> },
): Promise<{ copyId: string } | "refused" | null> {
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const plan = await inPersonal(sharing, async (client) => {
      const offered = await offerCopies(client, {
        spaceTenantId: sharing.spaceId,
        originalId,
        projectId: sharing.projectId,
        create,
        gone,
      });
      // A request that stops after this is finished by the job.
      if (offered && create) await enqueueSharedCopySync(client, sharing.spaceId, originalId);
      return offered;
    });
    if (!plan) return null;
    const written = await inSpace(sharing, (client) => writeCopies(client, plan));
    if (!written) return "refused";
    await inPersonal(sharing, (client) => confirmCopies(client, sharing.spaceId, written.result));
    if (plan.fresh) return { copyId: plan.main.copyId };
  }
  throw new Error("Other runs kept offering the copy of a shared project");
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
  const userId = await getTenantUserId(pool);
  if (userId === null) throw new Error("The tenant of an original has no user");
  if (await withTransaction(pool, (client) => isShownRecord(client, spaceId, originalId))) {
    await followHealthRecord(
      pool,
      { spaceId, personalTenantId: scope.tenantId, userId, originalId },
      transferStorages(),
    );
    return;
  }
  const memberships = await runDetachedAsSystem("shared-copy", () => listActiveSpaceMemberships(pool, userId));
  const role = memberships.find((membership) => membership.tenantId === spaceId)?.role;
  if (role !== "owner" && role !== "editor") return;
  const projectId = await runDetachedAsSystem("shared-copy", () =>
    runInSpace(spaceId, { userId, role }, () => withTransaction(pool, (client) => getSpaceProjectItemId(client))),
  );
  const sharing: Sharing = { pool, personalTenantId: scope.tenantId, spaceId, userId, role, projectId };

  const unlinked = await inPersonal(sharing, async (client) => {
    // The original's row before the copy's, as every writer of a copy takes them.
    const original = await readOriginal(client, originalId, projectId);
    const row = (await lockCopyRows(client, spaceId, [originalId])).get(originalId);
    if (!row || !original) return null;
    const taken = z.record(z.string(), z.unknown()).parse(row.base?.[COMPANY_EDGES_KEY] ?? {});
    return original.companies.filter((company) => company.live && !Object.hasOwn(taken, company.id));
  });
  if (!unlinked) return;
  // A company about to be linked whose copy was purged is made anew.
  const gone = await findGoneCopies(
    sharing,
    unlinked.map((company) => company.id),
  );
  if (gone === "refused") return;
  await syncCopy(sharing, originalId, { create: false, gone });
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
 * Copies a person, company or health record of the caller's own into a shared project, complete, and answers the copy
 * there is when there is one, for a person or company in the trash too. `NotFoundError` for a project the user has no
 * place in or an item that is not theirs, `space_read_only` for a viewer.
 */
export async function bringIntoSharedProject(
  pool: Pool,
  personalTenantId: string,
  input: BringIntoProjectInput,
): Promise<BringIntoProjectResult> {
  const { spaceId, role, projectId } = await runDetachedAsSystem("shared-copy", () =>
    findSpaceOfProject(pool, input.userId, input.projectId),
  );
  const isRecord = await runDetachedAsSystem("shared-copy", () =>
    runInTenant(personalTenantId, () => withTransaction(pool, (client) => isHealthRecord(client, input.itemId))),
  );
  if (isRecord) return bringHealthRecord(pool, { ...input, personalTenantId, spaceId });
  if (role === "viewer") throw spaceReadOnlyError();
  const sharing: Sharing = { pool, personalTenantId, spaceId, userId: input.userId, role, projectId };
  const notFound = () => new NotFoundError("Item not found", { itemId: input.itemId });

  // The subpage rows are read with the copy's row, so that they are those of this copy.
  const { original, row, subpages } = await inPersonal(sharing, async (client) => {
    const found = await readOriginal(client, input.itemId, projectId);
    if (!found) throw notFound();
    const ids = found.pages.slice(1).map((page) => page.itemId);
    const rows = await lockCopyRows(client, spaceId, [found.id, ...ids]);
    const own = rows.get(found.id);
    rows.delete(found.id);
    return { original: found, row: own, subpages: [...rows.values()] };
  });
  if (input.dryRun) {
    const companies = original.companies.filter((company) => company.live).length;
    return { preview: { hasNotes: hasNotes(original), companies } };
  }

  // An offer left on a copy that was made is finished first, so that the check below can tell whether it is there.
  if (row && row.base !== null && row.offer !== null) {
    const finished = await syncCopy(sharing, original.id, { create: false, gone: new Set() });
    if (finished === "refused") throw spaceReadOnlyError();
  }
  let gone: ReadonlySet<string> = new Set();
  if (row && row.base !== null) {
    const own = await findGoneCopies(sharing, [original.id]);
    if (own === "refused") throw spaceReadOnlyError();
    if (!own.has(row.copyId)) return { copy: { spaceId, itemId: row.copyId } };
    // Made anew: the copied subpages were under the old copy, and a company whose copy was purged too comes again.
    const companies = original.companies.map((company) => company.id);
    const parts = subpages.map((subpage) => subpage.copyId);
    const goneCompanies = await findGoneCopies(sharing, companies);
    if (goneCompanies === "refused") throw spaceReadOnlyError();
    gone = new Set([row.copyId, ...parts, ...goneCompanies]);
  }
  const synced = await syncCopy(sharing, original.id, { create: true, gone });
  if (synced === "refused") throw spaceReadOnlyError();
  if (synced === null) throw notFound();
  return { copy: { spaceId, itemId: synced.copyId } };
}

/** The space of the user whose Projects hold the live project, and their role there. */
async function findSpaceOfProject(
  pool: Pool,
  userId: string,
  projectId: string,
): Promise<{ spaceId: string; role: MembershipRole; projectId: string | null }> {
  for (const { tenantId, role } of await listActiveSpaceMemberships(pool, userId)) {
    const found = await runInSpace(tenantId, { userId, role }, () =>
      withTransaction(pool, async (client) => {
        if (!(await isProjectSpace(client, tenantId))) return null;
        const projects = await databasesStore.getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
        if (!projects) return null;
        const project = await itemsStore.getItemById(client, projects.id, projectId);
        return project !== null && !project.deletedAt ? { projectId: await getSpaceProjectItemId(client) } : null;
      }),
    );
    if (found) return { spaceId: tenantId, role, ...found };
  }
  throw new NotFoundError("Project not found", { projectId });
}
