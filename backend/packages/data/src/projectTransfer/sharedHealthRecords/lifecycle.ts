// What makes, ends and hands back the copies of health records apart from the job that follows an original: the move of
// a project, the request that brings a record in, the links and memberships that end, trashed subprojects and the end of
// a sharing.
import type { Pool, PoolClient } from "pg";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { requireSingleRow, spaceReadOnlyError, withTransaction } from "../../db/pool.js";
import { NotFoundError } from "../../errors.js";
import { HEALTH_RECORDS_MODULE_ID, PROJECTS_MODULE_ID, TASKS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { publishSyncReset } from "../../sync/syncChangeLog.js";
import { hasNotes } from "../copyRecord.js";
import { withinBothTenants } from "../moveBetweenOwnTenants.js";
import { readSystemSchema, requireDatabaseId, requireDefinition, type SystemSchema } from "../systemSchema.js";
import { enqueueSharedCopySync } from "../sharedCopyQueue.js";
import type { TransferRun, TransferStep } from "../transferSteps.js";
import { enqueueByteDeletion, eraseCopies, takeCopies, type ErasedBytes } from "./erase.js";
import { followHealthRecord, lockSharing } from "./follow.js";
import { readRecordOriginal } from "./readOriginal.js";
import { asHealthCopyWriter, inTenantOf } from "./scope.js";
import * as store from "./store.js";

/** The rows of the live records linked to a live project of the moving set, in the owner's tenant, before the edges go. */
export async function planSharedHealthRecords(
  client: PoolClient,
  schema: SystemSchema,
  spaceTenantId: string,
  itemIds: readonly string[],
): Promise<void> {
  const definition = requireDefinition(schema, "healthRecords.projects");
  const [record, project] = definition.side === "a" ? ["item_a", "item_b"] : ["item_b", "item_a"];
  // The names of the two columns are what is interpolated.
  const { rows } = await client.query<{ record_id: string; project_ids: string[] }>(
    `SELECT edge.${record} AS record_id, array_agg(edge.${project} ORDER BY edge.${project}) AS project_ids
       FROM item_relations edge
       JOIN items r ON r.tenant_id = edge.tenant_id AND r.id = edge.${record} AND r.deleted_at IS NULL
        AND r.database_id = $3
      WHERE edge.tenant_id = app_tenant_default() AND edge.relation_definition_id = $1 AND edge.${project} = ANY($2::uuid[])
      GROUP BY edge.${record}
      ORDER BY edge.${record}`,
    [definition.id, itemIds, requireDatabaseId(schema, HEALTH_RECORDS_MODULE_ID)],
  );
  for (const row of rows) await store.addShownProjects(client, spaceTenantId, row.record_id, row.project_ids);
}

const SETTLE_BATCH = 50;

/** Gives each record the move named its row in the space and queues the job that makes the copy, 50 at a time. */
export const shareProjectHealthRecords: TransferStep = {
  name: "shareProjectHealthRecords",
  async run(run: TransferRun) {
    const { pool, transfer, hold, progress } = run;
    const { personalTenantId, spaceTenantId, ownerUserId } = transfer;
    const shown = await runInTenant(personalTenantId, () =>
      withTransaction(pool, async (client) => (await store.lockShownRows(client, { spaceTenantId })).length),
    );
    // Most projects have no record, and the transaction over both tenants is the move's kind.
    if (shown === 0) return;
    for (;;) {
      const made = await runDetachedAsSystem("shared-health", () =>
        withinBothTenants(pool, async (client, inTenant) => {
          if ((await lockSharing(client, spaceTenantId, ownerUserId)) === null) return 0;
          const rows = await inTenant(personalTenantId, async () => {
            await hold(client);
            return store.lockShownRows(client, { spaceTenantId });
          });
          const missing = await inTenant(spaceTenantId, async () => {
            const known = new Set(
              (await store.lockRecords(client, { userId: ownerUserId })).map((r) => r.sourceItemId),
            );
            const next = rows.filter((row) => !known.has(row.originalId)).slice(0, SETTLE_BATCH);
            for (const row of next) {
              await store.insertRecord(client, {
                itemId: row.copyId,
                userId: ownerUserId,
                sourceItemId: row.originalId,
              });
            }
            return next;
          });
          await inTenant(personalTenantId, async () => {
            for (const row of missing) await enqueueSharedCopySync(client, spaceTenantId, row.originalId);
          });
          return missing.length;
        }),
      );
      if (made === 0) return;
      await progress();
    }
  },
};

export interface BringRecordInput {
  userId: string;
  personalTenantId: string;
  spaceId: string;
  projectId: string;
  itemId: string;
  dryRun: boolean;
}

export type BringRecordResult =
  { copy: { spaceId: string; itemId: string } } | { preview: { hasNotes: boolean; companies: number; files: number } };

/** Whether the item is a health record of the tenant in scope. */
export async function isHealthRecord(client: PoolClient, itemId: string): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1 FROM items i JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
      WHERE i.tenant_id = app_tenant_default() AND i.id = $1 AND d.system AND d.owner_module_id = $2`,
    [itemId, HEALTH_RECORDS_MODULE_ID],
  );
  return rows.length > 0;
}

/**
 * Shows a record of the caller's own at a project of a shared project, after their say, and makes or extends its copy at
 * once. `space_read_only` for a viewer, `NotFoundError` for a record that is not theirs or is in the trash.
 */
export async function bringHealthRecord(pool: Pool, input: BringRecordInput): Promise<BringRecordResult> {
  const { userId, personalTenantId, spaceId, projectId, itemId } = input;
  const result = await runDetachedAsSystem("shared-health", () =>
    withinBothTenants(pool, async (client, inTenant): Promise<BringRecordResult> => {
      const role = await lockSharing(client, spaceId, userId);
      if (role === null) throw new NotFoundError("Not found");
      if (role === "viewer") throw spaceReadOnlyError();
      const record = await inTenant(spaceId, () => store.lockRecordOfSource(client, userId, itemId));
      const original = await inTenant(personalTenantId, () => readRecordOriginal(client, itemId));
      if (original.state !== "live") throw new NotFoundError("Item not found", { itemId });
      if (input.dryRun) {
        return { preview: { hasNotes: hasNotes(original), companies: 0, files: original.files.length } };
      }
      const copyId = await inTenant(personalTenantId, async () => {
        const [row] = await store.lockShownRows(client, { spaceTenantId: spaceId, originalId: itemId });
        // What a removal left for the job to finish is finished here, so the job takes nothing of this step away.
        if (row && record && (record.removed || record.removedProjectIds.length > 0)) {
          const gone = record.removed ? row.shownProjectIds : record.removedProjectIds;
          await store.deleteRecordProjectLinks(client, spaceId, itemId, gone);
          row.shownProjectIds = row.shownProjectIds.filter((id) => !gone.includes(id));
          await store.saveShownRow(client, row);
        }
        const id = await store.addShownProjects(client, spaceId, itemId, [projectId]);
        await client.query(
          `INSERT INTO personal_space_links
             (database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b)
           VALUES ('healthRecords', 'projects', $1, $2, $3, $4)
           ON CONFLICT (tenant_id, item_a, item_b, database_key, relation_key) DO NOTHING`,
          [personalTenantId, itemId, spaceId, projectId],
        );
        await enqueueSharedCopySync(client, spaceId, itemId);
        return id;
      });
      await inTenant(spaceId, async () => {
        if (record && (record.removed || record.itemId !== copyId)) await store.deleteRecord(client, record.itemId);
        await store.insertRecord(client, { itemId: copyId, userId, sourceItemId: itemId });
        await store.setRecordState(client, copyId, { removed: false, removedProjectIds: [] });
      });
      return { copy: { spaceId, itemId: copyId } };
    }),
  );
  if ("copy" in result) {
    await followHealthRecord(pool, { spaceId, personalTenantId, userId, originalId: itemId });
  }
  return result;
}

/**
 * The person deletes their own link of a record to a project of a space: that project stops showing it, and with the
 * last one the copy is erased, all in this transaction.
 */
export async function removeOwnRecordLink(
  pool: Pool,
  input: { userId: string; personalTenantId: string; spaceId: string; originalId: string; projectId: string },
): Promise<void> {
  const { userId, personalTenantId, spaceId, originalId, projectId } = input;
  await runDetachedAsSystem("shared-health", () =>
    withinBothTenants(pool, async (client, inTenant) => {
      const role = await lockSharing(client, spaceId, userId);
      const record =
        role === null ? null : await inTenant(spaceId, () => store.lockRecordOfSource(client, userId, originalId));
      const row = await inTenant(personalTenantId, async () => {
        const [found] = await store.lockShownRows(client, { spaceTenantId: spaceId, originalId });
        await store.deleteRecordProjectLinks(client, spaceId, originalId, [projectId]);
        if (!found?.shownProjectIds.includes(projectId)) return null;
        found.shownProjectIds = found.shownProjectIds.filter((id) => id !== projectId);
        if (found.shownProjectIds.length === 0) await store.deleteShownRow(client, spaceId, originalId);
        else await store.saveShownRow(client, found);
        return found;
      });
      if (!row || !record) return;
      if (row.shownProjectIds.length === 0) {
        await inTenant(spaceId, async () => {
          await eraseCopies(client, [record.itemId]);
          await store.deleteRecord(client, record.itemId);
        });
        return;
      }
      await inTenant(spaceId, async () => {
        const edges = await deleteProjectEdge(client, record.itemId, projectId);
        // The projects it is still named for may all be in the trash.
        if ((await listShownAt(client, record.itemId)).length === 0) await eraseCopies(client, [record.itemId]);
        if (edges > 0) await publishSyncReset(client);
      });
      await inTenant(personalTenantId, () => enqueueSharedCopySync(client, spaceId, originalId));
    }),
  );
}

/** Returns how many edges went; there is none where no copy is made yet. */
async function deleteProjectEdge(client: PoolClient, copyId: string, projectId: string): Promise<number> {
  return asHealthCopyWriter(client, async () => {
    const deleted = await client.query(
      `DELETE FROM item_relations
        WHERE tenant_id = app_tenant_default() AND item_a = ANY($1::uuid[]) AND item_b = ANY($1::uuid[])`,
      [[copyId, projectId]],
    );
    return deleted.rowCount ?? 0;
  });
}

/** Queues the job of a record in the tenant of the person it belongs to, from a transaction of the space. */
async function queueInOwnerTenant(
  client: PoolClient,
  spaceTenantId: string,
  record: { userId: string; sourceItemId: string },
): Promise<void> {
  const { rows } = await client.query<{ tenant_id: string }>("SELECT tenant_id FROM users WHERE id = $1", [
    record.userId,
  ]);
  const personalTenantId = requireSingleRow(rows, "user personal tenant").tenant_id;
  await runDetachedAsSystem("shared-health", () =>
    runInTenant(personalTenantId, () =>
      enqueueJob(
        client,
        CORE_TASK_NAMES.SYNC_SHARED_COPY,
        { spaceId: spaceTenantId, originalId: record.sourceItemId },
        { jobKey: `shared-copy:${spaceTenantId}:${record.sourceItemId}`, jobKeyMode: "replace" },
      ),
    ),
  );
}

async function currentSpaceId(client: PoolClient): Promise<string> {
  const { rows } = await client.query<{ id: string }>("SELECT app_tenant_default() AS id");
  return requireSingleRow(rows, "tenant in scope").id;
}

/** The projects a copy has an edge to that are live. */
async function listShownAt(client: PoolClient, copyId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT p.id FROM item_relations edge
       JOIN items p ON p.tenant_id = edge.tenant_id AND p.id IN (edge.item_a, edge.item_b) AND p.id <> $1
        AND p.deleted_at IS NULL
       JOIN databases d ON d.tenant_id = p.tenant_id AND d.id = p.database_id AND d.system AND d.owner_module_id = $2
      WHERE edge.tenant_id = app_tenant_default() AND (edge.item_a = $1 OR edge.item_b = $1)`,
    [copyId, PROJECTS_MODULE_ID],
  );
  return rows.map((row) => row.id);
}

/**
 * Somebody deleted the edge between a copy and a project of the space in scope: the project stops showing the record,
 * and the copy is erased when no live project is left. The person's link to it goes with the job, and the rows with the
 * last project the person's row names.
 */
export async function removeRecordFromProject(client: PoolClient, copyId: string, projectId: string): Promise<void> {
  const [record] = await store.lockRecords(client, { itemIds: [copyId] });
  if (!record) return;
  const removed = [...new Set([...record.removedProjectIds, projectId])];
  await store.setRecordState(client, copyId, { removedProjectIds: removed });
  if ((await listShownAt(client, copyId)).length === 0) await eraseCopies(client, [copyId]);
  await queueInOwnerTenant(client, await currentSpaceId(client), record);
}

/**
 * Erases every copy of the space in scope that no live project shows any more, after a subproject was trashed, purged or
 * moved out. The rows stay, so a restored project shows the record again.
 */
export async function settleSharedHealthRecords(client: PoolClient): Promise<void> {
  const unshown: string[] = [];
  for (const record of await store.lockRecords(client)) {
    if ((await listShownAt(client, record.itemId)).length === 0) unshown.push(record.itemId);
  }
  await eraseCopies(client, unshown);
}

/** A project of the space in scope is back: each record's job looks again at where it is shown. */
export async function queueSharedHealthRecords(client: PoolClient): Promise<void> {
  const records = await store.lockRecords(client);
  if (records.length === 0) return;
  const spaceId = await currentSpaceId(client);
  for (const record of records) await queueInOwnerTenant(client, spaceId, record);
}

/** The membership of `userId` ends: their copies are erased in this transaction, their own tenant follows by the job. */
export async function eraseRecordsOfMember(client: PoolClient, spaceId: string, userId: string): Promise<void> {
  await inTenantOf(client, spaceId, async () => {
    const records = await store.lockRecords(client, { userId });
    await eraseCopies(
      client,
      records.map((record) => record.itemId),
    );
    for (const record of records) {
      await store.setRecordState(client, record.itemId, { removed: true });
      await queueInOwnerTenant(client, spaceId, record);
    }
  });
}

/** An erased account leaves no row that names a record of theirs. */
export async function forgetRecordsOfAccount(client: PoolClient, spaceId: string, userId: string): Promise<void> {
  await inTenantOf(client, spaceId, async () => {
    for (const record of await store.lockRecords(client, { userId })) await store.deleteRecord(client, record.itemId);
  });
}

/** What the end of a sharing hands on from the space to the owner's tenant. */
export interface EndedHealthRecords {
  bytes: ErasedBytes;
  /** Tasks linked to a copy of one of the owner's records. */
  taskLinks: { taskId: string; recordId: string }[];
  /** Every item of a copy of the owner's, with the item of theirs it was. */
  owners: { copyId: string; originalId: string; file: boolean }[];
  /** The records of other members, whose own rows the job deletes. */
  others: { userId: string; sourceItemId: string }[];
}

/** Erases every copy of the space in scope before its content goes back, so none comes to the project's owner. */
export async function endSharedHealthRecords(client: PoolClient, ownerUserId: string): Promise<EndedHealthRecords> {
  const records = await store.lockRecords(client);
  const own = records.filter((record) => record.userId === ownerUserId);
  const schema = records.length === 0 ? null : await readSystemSchema(client);
  const taskLinks: EndedHealthRecords["taskLinks"] = [];
  if (schema) {
    const tasksId = requireDatabaseId(schema, TASKS_MODULE_ID);
    for (const record of own) {
      const { rows } = await client.query<{ id: string }>(
        `SELECT t.id FROM item_relations edge
           JOIN items t ON t.tenant_id = edge.tenant_id AND t.id IN (edge.item_a, edge.item_b) AND t.id <> $1
          WHERE edge.tenant_id = app_tenant_default() AND (edge.item_a = $1 OR edge.item_b = $1) AND t.database_id = $2`,
        [record.itemId, tasksId],
      );
      taskLinks.push(...rows.map((row) => ({ taskId: row.id, recordId: record.sourceItemId })));
    }
  }
  const parts = await store.listParts(client, ownerUserId);
  const owners = [
    ...own.map((record) => ({ copyId: record.itemId, originalId: record.sourceItemId, file: false })),
    ...parts.map((part) => ({
      copyId: part.itemId,
      originalId: part.sourceItemId,
      file: part.storageKey !== null,
    })),
  ];
  const bytes = await takeCopies(
    client,
    records.map((record) => record.itemId),
  );
  for (const record of records) await store.deleteRecord(client, record.itemId);
  return { bytes, taskLinks, owners, others: records.filter((record) => record.userId !== ownerUserId) };
}

/** The second half of the end, in the owner's tenant: the tasks become the person's own links before pointers turn to edges. */
export async function handBackHealthRecords(
  client: PoolClient,
  spaceTenantId: string,
  personalTenantId: string,
  ended: EndedHealthRecords,
): Promise<void> {
  for (const link of ended.taskLinks) {
    await client.query(
      `INSERT INTO personal_space_links (database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b)
       VALUES ('tasks', 'healthRecords', $1, $2, $3, $4)
       ON CONFLICT (tenant_id, item_a, item_b, database_key, relation_key) DO NOTHING`,
      [spaceTenantId, link.taskId, personalTenantId, link.recordId],
    );
  }
  await enqueueByteDeletion(client, ended.bytes);
  for (const record of ended.others) await queueInOwnerTenant(client, spaceTenantId, record);
}
