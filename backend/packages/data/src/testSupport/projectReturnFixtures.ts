import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CORE_TASK_NAMES } from "@alldots/queue";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { purgeTrashedSubtreeWithClient } from "../chokePoint/itemTrash.js";
import { addViewItem } from "../chokePoint/viewItemsStore.js";
import { requireAffectedRows, withTransaction } from "../db/pool.js";
import { handleLinkJournalSharedEventsTask } from "../journal/journalSharedEventLinksJob.js";
import { handleForgetSharedProjectPlacesTask } from "../projects/sharedProjectPlacesHooks.js";
import { syncJournalEventLinks } from "../journal/journalEventLinks.js";
import { purgeExpiredTrash } from "../trash/purgeExpiredTrash.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import { startProjectShareEnd } from "../projectTransfer/startProjectShareEnd.js";
import type { ProjectTransfer } from "../projectTransfer/transferStore.js";
import { beginTenantDeletion } from "../tenancy/deleteAccount.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { handleTenantPurgeTask } from "../tenancy/tenantPurgeJob.js";
import { writePageMarkdownBlocks } from "./pageFixtures.js";
import type { FullProject } from "./projectMoveFixtures.js";
import { newShareOwner, prepareShare, runTransferStrictly, type ShareOwner } from "./projectTransferFixtures.js";

/**
 * Adds to a full project what its fixture lacks of the parked tables: an edge between two rows that stay, of a relation
 * that leaves, and a moved item picked by hand into a view that stays.
 */
export async function addParkedEdgeAndViewItem(pool: Pool, owner: ShareOwner, project: FullProject): Promise<void> {
  const { cp } = owner.world;
  await owner.world.run(async () => {
    const { plants, staying, tasks } = project;
    await cp.restoreItem(plants.databaseId, plants.rows.trashed);
    await cp.createRelation({
      relationPropertyId: plants.propertyIds.stock,
      callerItemId: plants.rows.trashed,
      targetItemId: staying.row,
    });
    await cp.softDeleteItem(plants.databaseId, plants.rows.trashed);
    const view = await cp.createView({
      databaseId: staying.databaseId,
      type: "table",
      name: "Picked by hand",
      config: { sort: [], filters: null },
    });
    await withTransaction(pool, (client) => addViewItem(client, view.id, tasks.task));
  });
}

/**
 * A past event of the owner with a person, and a task of the project that was made of it and follows its people by a
 * value link of a real rule; returns the task.
 */
export async function addTaskFollowingAnEvent(pool: Pool, owner: ShareOwner, project: FullProject): Promise<string> {
  const { cp } = owner.world;
  return owner.world.run(async () => {
    const eventsId = owner.world.databaseId("events");
    const tasksId = owner.world.databaseId("tasks");
    const event = await cp.createItem({ databaseId: eventsId, properties: { name: "Fair", date: "2019-06-01" } });
    const task = await cp.createItem({ databaseId: tasksId, properties: { name: "Follow up" } });
    const relate = async (databaseId: string, key: string, callerItemId: string, targetItemId: string) => {
      const property = await cp.getPropertyByKey(databaseId, key);
      if (!property) throw new Error(`There is no property ${key}`);
      await cp.createRelation({ relationPropertyId: property.id, callerItemId, targetItemId });
    };
    await relate(tasksId, "project", task.id, project.projects.sub);
    await relate(eventsId, "people", event.id, project.contacts.person);
    await relate(tasksId, "sourceEvents", task.id, event.id);
    const { rows } = await pool.query<{ state: string }>(
      "SELECT state FROM value_links WHERE item_id = $1 AND rule_key = 'taskPeopleFromEvent'",
      [task.id],
    );
    if (rows[0]?.state !== "on") throw new Error("The task does not follow the event");
    return task.id;
  });
}

export interface SharedProject {
  spaceId: string;
  editor: ShareOwner;
}

/** Moves the project into its space as production does and makes a second person an editor of it. */
export async function shareWithEditor(
  adminPool: Pool,
  pool: Pool,
  owner: ShareOwner,
  projectId: string,
  editor?: ShareOwner,
): Promise<SharedProject> {
  const share = await prepareShare(adminPool, pool, owner, projectId);
  await runTransferStrictly(pool, share.id);
  const member = editor ?? (await newShareOwner(adminPool, pool));
  await runInTenant(share.spaceTenantId, () =>
    withTransaction(pool, (client) => activateMembership(client, share.spaceTenantId, member.userId, "editor")),
  );
  return { spaceId: share.spaceTenantId, editor: member };
}

export function endShare(pool: Pool, owner: ShareOwner, projectId: string, trash = false): Promise<ProjectTransfer> {
  return runAsSystem("test", () => startProjectShareEnd(pool, { userId: owner.userId, projectId, trash }));
}

/** What a member of the space does, through the choke point, in a transaction of the space. */
export function asEditor<T>(shared: SharedProject, work: () => Promise<T>): Promise<T> {
  return runInSpace(shared.spaceId, { userId: shared.editor.userId, role: "editor" }, work);
}

export interface SpaceWorld {
  cp: ReturnType<typeof createChokePoint>;
  databaseId(moduleId: string): string;
  query<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T>;
}

/** The space as the editor sees it. */
export async function spaceWorld(pool: Pool, shared: SharedProject): Promise<SpaceWorld> {
  const cp = createChokePoint(pool);
  const databases = await asEditor(shared, () => cp.listDatabases());
  return {
    cp,
    databaseId(moduleId) {
      const found = databases.find((database) => database.ownerModuleId === moduleId);
      if (!found) throw new Error(`The space has no database of ${moduleId}`);
      return found.id;
    },
    transaction: (fn) => asEditor(shared, () => withTransaction(pool, fn)),
    async query<T extends Record<string, unknown>>(sql: string, params: unknown[] = []) {
      return asEditor(shared, async () => (await pool.query<T>(sql, params)).rows);
    },
  };
}

/** Purges a trashed item of the tenant in scope as the trash job does once its retention is over. */
export async function purgeTrashedItem(pool: Pool, itemId: string): Promise<void> {
  await withTransaction(pool, (client) => purgeTrashedSubtreeWithClient(client, itemId, new Date(Date.now() + 60_000)));
}

export async function purgeDeletedTenants(pool: Pool): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "alldots-return-purge-"));
  await handleTenantPurgeTask(pool, { files: join(root, "files"), mailAttachments: join(root, "mail") });
}

/** How many rows of the tenant each table of the choke point holds. */
export async function rowCounts(adminPool: Pool, tenantId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of ["items", "databases", "properties", "relation_definitions", "item_relations", "views"]) {
    // The names of this list are what is interpolated.
    const { rows } = await adminPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`,
      [tenantId],
    );
    counts[table] = rows[0]?.n ?? 0;
  }
  return counts;
}

/** The returned pages of an item of the tenant, in the order they were made. */
export async function returnedPagesOf(adminPool: Pool, tenantId: string, itemId: string): Promise<string[]> {
  const { rows } = await adminPool.query<{ page_id: string }>(
    "SELECT page_id FROM project_returned_pages WHERE tenant_id = $1 AND item_id = $2 ORDER BY created_at, page_id",
    [tenantId, itemId],
  );
  return rows.map((row) => row.page_id);
}

const sharedProjectJob = z.object({ id: z.string(), task: z.string(), payload: z.unknown() });

/**
 * Runs the tenant's queued jobs that clean up its places of shared projects and write its diary links to their events,
 * as the worker runs them. Answers how many ran.
 */
export async function runQueuedSharedProjectJobs(adminPool: Pool, pool: Pool, tenantId: string): Promise<number> {
  const handlers = new Map<string, (pool: Pool, payload: unknown) => Promise<void>>([
    [CORE_TASK_NAMES.FORGET_SHARED_PROJECT_PLACES, handleForgetSharedProjectPlacesTask],
    [CORE_TASK_NAMES.LINK_JOURNAL_SHARED_EVENTS, handleLinkJournalSharedEventsTask],
  ]);
  const { rows } = await adminPool.query(
    `SELECT j.id::text AS id, t.identifier AS task, j.payload -> 'payload' AS payload
       FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id = j.task_id
      WHERE t.identifier = ANY($1::text[]) AND j.payload ->> 'tenantId' = $2 ORDER BY j.id`,
    [[...handlers.keys()], tenantId],
  );
  const jobs = z.array(sharedProjectJob).parse(rows);
  for (const job of jobs) {
    const handle = handlers.get(job.task);
    if (!handle) throw new Error(`No handler for ${job.task}`);
    requireAffectedRows(
      await adminPool.query("DELETE FROM graphile_worker._private_jobs WHERE id = $1", [job.id]),
      "queued job removal",
    );
    await runInTenant(tenantId, () => handle(pool, job.payload));
  }
  return jobs.length;
}

/** Writes a diary page that links to the items and syncs its `events`, as the page's text job does. */
export async function writeDiaryLinks(pool: Pool, entryId: string, itemIds: readonly string[]): Promise<void> {
  const markdown = itemIds.map((id) => `[Event](alldots://items/${id})`).join("\n\n");
  await writePageMarkdownBlocks(pool, entryId, markdown);
  await withTransaction(pool, (client) => syncJournalEventLinks(client, entryId, markdown));
}

/** Purges everything in the trash of a space, however recently it was put there. */
export async function purgeSpaceTrash(pool: Pool, spaceId: string): Promise<void> {
  const storage = new LocalFsBlobStorageWriter(await mkdtemp(join(tmpdir(), "alldots-space-trash-")));
  await runInTenant(spaceId, () => purgeExpiredTrash(pool, storage, -1));
}

/** Deletes a space and purges it, its memberships still in place when the purge begins. */
export async function purgeSpace(pool: Pool, spaceId: string): Promise<void> {
  await runInTenant(spaceId, () => withTransaction(pool, (client) => beginTenantDeletion(client, spaceId)));
  await purgeDeletedTenants(pool);
}
