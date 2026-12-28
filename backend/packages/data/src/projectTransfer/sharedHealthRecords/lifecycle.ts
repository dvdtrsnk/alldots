// What makes, ends and hands back the copies of health records apart from the job that follows an original: the move of
// a project, the request that brings a record in, the links and memberships that end, trashed subprojects and the end of
// a sharing.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { requireSingleRow, withTransaction } from "../../db/pool.js";
import { NotFoundError } from "../../errors.js";
import { HEALTH_RECORDS_MODULE_ID, PROJECTS_MODULE_ID, TASKS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { publishSyncReset } from "../../sync/syncChangeLog.js";
import { hasNotes } from "../copyRecord.js";
import { deleteRecordProjectLinks, insertPersonalSpaceLinkIfAbsent } from "../personalSpaceLinksStore.js";
import { enqueueSharedCopySync } from "../sharedCopyQueue.js";
import { readSystemSchema, requireDatabaseId, requireDefinition, type SystemSchema } from "../systemSchema.js";
import { transferStorages, type TransferStorages } from "../transferStorage.js";
import { deleteRecordBytes } from "./bytesJob.js";
import type { TransferRun, TransferStep } from "../transferSteps.js";
import { enqueueByteDeletion, eraseCopies, takeCopies, type ErasedBytes } from "./erase.js";
import { followHealthRecord, hasCopy, lockSharing, requireEditor, requireSharing } from "./follow.js";
import { readRecordOriginal } from "./readOriginal.js";
import { asHealthCopyWriter, inOwnTransaction } from "./scope.js";
import * as store from "./store.js";

/** The live records linked to a project of the moving set, each with those projects, in the owner's tenant. */
export async function listProjectHealthRecords(
  client: PoolClient,
  schema: SystemSchema,
  itemIds: readonly string[],
): Promise<{ record_id: string; project_ids: string[] }[]> {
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
  return rows;
}

/** The rows of the records that are copied, written in the owner's tenant before the edges go. */
export async function planSharedHealthRecords(
  client: PoolClient,
  schema: SystemSchema,
  spaceTenantId: string,
  itemIds: readonly string[],
): Promise<void> {
  const rows = await listProjectHealthRecords(client, schema, itemIds);
  for (const row of rows) await store.addShownProjects(client, spaceTenantId, row.record_id, row.project_ids);
}

const SETTLE_BATCH = 50;

/**
 * Gives each record the person shows in the space its row there, where it has none, and queues the job that makes or
 * extends the copy, 50 at a time.
 */
export const shareProjectHealthRecords: TransferStep = {
  name: "shareProjectHealthRecords",
  async run(run: TransferRun) {
    const { pool, transfer, hold, progress } = run;
    const { personalTenantId, spaceTenantId, ownerUserId } = transfer;
    const rows = await inOwnTransaction(pool, personalTenantId, (client) =>
      store.lockShownRows(client, { spaceTenantId }),
    );
    // Most projects have no record, and the space is not entered for them.
    for (let from = 0; from < rows.length; from += SETTLE_BATCH) {
      await inOwnTransaction(pool, spaceTenantId, async (client) => {
        // The step is not done while a shown record has no row, so it fails and is run again.
        await requireSharing(client, spaceTenantId, ownerUserId);
        await hold(client);
        for (const row of rows.slice(from, from + SETTLE_BATCH)) {
          const record = { userId: ownerUserId, sourceItemId: row.originalId };
          await store.insertRecord(client, { itemId: row.copyId, ...record });
          await queueInOwnerTenant(client, spaceTenantId, record);
        }
      });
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
  await inOwnTransaction(pool, spaceId, async (client) => requireEditor(await lockSharing(client, spaceId, userId)));
  const original = await inOwnTransaction(pool, personalTenantId, (client) => readRecordOriginal(client, itemId));
  if (original.state !== "live") throw new NotFoundError("Item not found", { itemId });
  if (input.dryRun) {
    return { preview: { hasNotes: hasNotes(original), companies: 0, files: original.files.length } };
  }
  const ref = { spaceId, personalTenantId, userId, originalId: itemId };
  const copyId = await followHealthRecord(pool, ref, transferStorages(), projectId);
  // The project or the original may have gone while the copy was made.
  if (copyId === null || !(await inOwnTransaction(pool, spaceId, (client) => hasCopy(client, copyId)))) {
    throw new NotFoundError("Item not found", { itemId });
  }
  return { copy: { spaceId, itemId: copyId } };
}

/**
 * The person deletes their own link of a record to a project of a space. The space's transaction comes first: the project
 * stops showing the record, with the last one the copy is erased, and the removal is written down with the job. The run
 * of the job that follows at once takes it to the person's tenant.
 */
export async function removeOwnRecordLink(
  pool: Pool,
  input: { userId: string; personalTenantId: string; spaceId: string; originalId: string; projectId: string },
): Promise<void> {
  const { userId, personalTenantId, spaceId, originalId, projectId } = input;
  const unshow = async (client: PoolClient) => {
    const [row] = await store.lockShownRows(client, { spaceTenantId: spaceId, originalId });
    await deleteRecordProjectLinks(client, spaceId, originalId, [projectId]);
    if (!row?.shownProjectIds.includes(projectId)) return;
    row.shownProjectIds = row.shownProjectIds.filter((id) => id !== projectId);
    if (row.shownProjectIds.length === 0) await store.deleteShownRow(client, spaceId, originalId);
    else await store.saveShownRow(client, row);
  };
  const copyId = await inOwnTransaction(pool, personalTenantId, async (client) => {
    const [found] = await store.lockShownRows(client, { spaceTenantId: spaceId, originalId });
    if (found?.shownProjectIds.includes(projectId)) return found.copyId;
    // A link only for the person: nothing of the space hangs on it.
    await unshow(client);
    return null;
  });
  if (copyId === null) return;
  await inOwnTransaction(pool, spaceId, async (client) => {
    // Where the space takes nothing, the link stays with the copy that has it.
    await requireSharing(client, spaceId, userId);
    // Between the move and the settle step there is no row yet to write the removal on.
    await store.insertRecord(client, { itemId: copyId, userId, sourceItemId: originalId });
    const record = await store.lockRecordOfSource(client, userId, originalId);
    if (!record) throw new Error("The row of a health record is missing");
    await store.markRemoval(client, record.itemId, projectId);
    const edges = await deleteProjectEdge(client, record.itemId, projectId);
    // The projects it is still named for may all be in the trash.
    if ((await listShownAt(client, record.itemId)).length === 0) await eraseCopies(client, [record.itemId]);
    if (edges > 0) await publishSyncReset(client);
    await queueInOwnerTenant(client, spaceId, record);
  });
  await followHealthRecord(pool, { spaceId, personalTenantId, userId, originalId });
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
    runInTenant(personalTenantId, () => enqueueSharedCopySync(client, spaceTenantId, record.sourceItemId)),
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
  await store.markRemoval(client, copyId, projectId);
  if ((await listShownAt(client, copyId)).length === 0) await eraseCopies(client, [copyId]);
  await queueInOwnerTenant(client, await currentSpaceId(client), record);
}

/**
 * Erases every copy of the space in scope that no live project shows any more, after a subproject was trashed, purged or
 * moved out, and queues each one's job. The rows stay, so a restored project shows the record again.
 */
export async function settleSharedHealthRecords(client: PoolClient): Promise<void> {
  const unshown: store.SharedRecord[] = [];
  for (const record of await store.lockRecords(client)) {
    if ((await listShownAt(client, record.itemId)).length === 0) unshown.push(record);
  }
  if (unshown.length === 0) return;
  await eraseCopies(
    client,
    unshown.map((record) => record.itemId),
  );
  const spaceId = await currentSpaceId(client);
  for (const record of unshown) {
    await store.setRecordState(client, record.itemId, {});
    await queueInOwnerTenant(client, spaceId, record);
  }
}

/** A project of the space in scope is back: each record's job looks again at where it is shown. */
export async function queueSharedHealthRecords(client: PoolClient): Promise<void> {
  const records = await store.lockRecords(client);
  if (records.length === 0) return;
  const spaceId = await currentSpaceId(client);
  for (const record of records) await queueInOwnerTenant(client, spaceId, record);
}

/**
 * The membership of `userId` ends. In a transaction of the space their copies are erased at once and their own tenant
 * follows by the job. The deletion of an account ends it from the person's tenant, which queues the erasure instead; the
 * move back, which ends it from the owner's tenant, has erased every copy before.
 */
export async function eraseRecordsOfMember(client: PoolClient, spaceId: string, userId: string): Promise<void> {
  const scopeId = await currentSpaceId(client);
  if (scopeId !== spaceId) {
    const { rows } = await client.query(
      `SELECT 1 FROM users u JOIN tenant_memberships m ON m.user_id = u.id AND m.tenant_id = $2
        WHERE u.id = $1 AND u.tenant_id = $3 AND m.role <> 'owner'`,
      [userId, spaceId, scopeId],
    );
    if (rows.length > 0) await queueAccountErasure(client, spaceId, userId);
    return;
  }
  const records = await store.lockRecords(client, { userId });
  await eraseCopies(
    client,
    records.map((record) => record.itemId),
  );
  for (const record of records) {
    await store.markRemoval(client, record.itemId);
    await queueInOwnerTenant(client, spaceId, record);
  }
}

/** Queues, in the transaction that deletes an account, the job that erases the person's copies from one space. */
export async function queueAccountErasure(client: PoolClient, spaceId: string, userId: string): Promise<void> {
  await runDetachedAsSystem("shared-health", () =>
    runInTenant(spaceId, () =>
      enqueueJob(
        client,
        CORE_TASK_NAMES.ERASE_SHARED_HEALTH_OF_ACCOUNT,
        { userId },
        { jobKey: `shared-health-account:${spaceId}:${userId}`, jobKeyMode: "replace" },
      ),
    ),
  );
}

const accountSchema = z.object({ userId: z.uuid() }).strict();

/** The job of one space: nothing of the health records of a deleted account stays in it. */
export async function handleEraseSharedHealthOfAccountTask(pool: Pool, payload: unknown): Promise<void> {
  const { userId } = accountSchema.parse(payload);
  await withTransaction(pool, (client) => eraseHealthOfDeletedAccount(client, userId));
}

/**
 * Erases what is left of a deleted account's records in the space in scope, for the job and for the purge. The bytes go
 * in this transaction, so that neither ends while one of them is left.
 */
export async function eraseHealthOfDeletedAccount(
  client: PoolClient,
  userId: string,
  storages: TransferStorages = transferStorages(),
): Promise<void> {
  const records = await store.lockRecords(client, { userId });
  if (records.length === 0) return;
  const bytes = await takeCopies(
    client,
    records.map((record) => record.itemId),
  );
  for (const record of records) await store.deleteRecord(client, record.itemId);
  await deleteRecordBytes(client, bytes, storages);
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
    await insertPersonalSpaceLinkIfAbsent(client, {
      databaseKey: "tasks",
      relationKey: "healthRecords",
      itemATenantId: spaceTenantId,
      itemA: link.taskId,
      itemBTenantId: personalTenantId,
      itemB: link.recordId,
    });
  }
  await enqueueByteDeletion(client, ended.bytes);
  for (const record of ended.others) await queueInOwnerTenant(client, spaceTenantId, record);
}

/** What projects that leave a space which goes on take from the copies of health records shown at them. */
export interface LeftHealthRecords {
  /** The copies of the person's own records and of their files, with the item of theirs each stands for. */
  originals: Map<string, string>;
  /** The edges between a leaving item and such a copy, as edges to the original. */
  edges: { id: string; definitionId: string; itemA: string; itemB: string; metadata: string }[];
  /** The leaving projects each record of the person was shown at. */
  own: { originalId: string; projectIds: string[] }[];
  others: { userId: string; sourceItemId: string }[];
}

/**
 * Ends the showing of every record at the projects of `projectIds`, in the space in scope, while their items are still
 * there. A copy that no other live project shows is erased. Somebody else's record is told the removal, which takes
 * their link too; the person's own keeps its link and returns it in `edges`, with those of the other leaving items.
 */
export async function takeHealthRecordsOfProjects(
  client: PoolClient,
  ownerUserId: string,
  leaving: { itemIds: readonly string[]; projectIds: readonly string[] },
): Promise<LeftHealthRecords> {
  const records = await store.lockRecords(client);
  const own = records.filter((record) => record.userId === ownerUserId);
  const originals = new Map([
    ...own.map((record) => [record.itemId, record.sourceItemId] as const),
    ...(await store.listParts(client, ownerUserId)).map((part) => [part.itemId, part.sourceItemId] as const),
  ]);
  // Before a copy goes, whose edges go with it.
  const { rows } = await client.query<{
    id: string;
    relation_definition_id: string;
    item_a: string;
    item_b: string;
    metadata: string;
  }>(
    `SELECT id, relation_definition_id, item_a, item_b, metadata::text AS metadata FROM item_relations
      WHERE tenant_id = app_tenant_default()
        AND ((item_a = ANY($1::uuid[]) AND item_b = ANY($2::uuid[])) OR (item_b = ANY($1::uuid[]) AND item_a = ANY($2::uuid[])))`,
    [leaving.itemIds, [...originals.keys()]],
  );
  const edges = rows.map((row) => ({
    id: row.id,
    definitionId: row.relation_definition_id,
    itemA: originals.get(row.item_a) ?? row.item_a,
    itemB: originals.get(row.item_b) ?? row.item_b,
    metadata: row.metadata,
  }));

  const projectIds = new Set(leaving.projectIds);
  const left: LeftHealthRecords = { originals, edges, own: [], others: [] };
  for (const record of records) {
    const shown = (await listShownAt(client, record.itemId)).filter((id) => projectIds.has(id));
    if (shown.length === 0) continue;
    const mine = record.userId === ownerUserId;
    for (const projectId of shown) {
      if (!mine) await store.markRemoval(client, record.itemId, projectId);
      await deleteProjectEdge(client, record.itemId, projectId);
    }
    if (mine) left.own.push({ originalId: record.sourceItemId, projectIds: shown });
    else left.others.push(record);
    if ((await listShownAt(client, record.itemId)).length > 0) continue;
    await eraseCopies(client, [record.itemId]);
    if (mine) await store.deleteRecord(client, record.itemId);
    else await store.setRecordState(client, record.itemId, {});
  }
  return left;
}

/**
 * The second half, in the person's tenant: their records stop being shown at the projects that left, and the job of every
 * other record follows the removal.
 */
export async function handBackLeftHealthRecords(
  client: PoolClient,
  spaceTenantId: string,
  left: LeftHealthRecords,
): Promise<void> {
  for (const { originalId, projectIds } of left.own) {
    const [row] = await store.lockShownRows(client, { spaceTenantId, originalId });
    if (!row) continue;
    row.shownProjectIds = row.shownProjectIds.filter((id) => !projectIds.includes(id));
    if (row.shownProjectIds.length === 0) await store.deleteShownRow(client, spaceTenantId, originalId);
    else await store.saveShownRow(client, row);
  }
  for (const record of left.others) await queueInOwnerTenant(client, spaceTenantId, record);
}
