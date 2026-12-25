// SQL of `shared_health_records` and `shared_health_record_items` of a space, and of the `healthRecord` rows of
// `project_transfer_copies` in the tenant of the person a record belongs to. Only that row decides what is shown.
import type { PoolClient } from "pg";
import { z } from "zod";
import { requireAffectedRows } from "../../db/pool.js";

export interface SharedRecord {
  /** The copy. */
  itemId: string;
  userId: string;
  sourceItemId: string;
  suspended: boolean;
  removed: boolean;
  removedProjectIds: string[];
}

interface RecordRow {
  item_id: string;
  user_id: string;
  source_item_id: string;
  suspended: boolean;
  removed: boolean;
  removed_project_ids: string[];
}

const RECORD_COLUMNS = `item_id, user_id, source_item_id, suspended_at IS NOT NULL AS suspended,
  removed_at IS NOT NULL AS removed, removed_project_ids`;

const toRecord = (row: RecordRow): SharedRecord => ({
  itemId: row.item_id,
  userId: row.user_id,
  sourceItemId: row.source_item_id,
  suspended: row.suspended,
  removed: row.removed,
  removedProjectIds: row.removed_project_ids,
});

/** Locks the row of one person's record in the space in scope. */
export async function lockRecordOfSource(
  client: PoolClient,
  userId: string,
  sourceItemId: string,
): Promise<SharedRecord | null> {
  const { rows } = await client.query<RecordRow>(
    `SELECT ${RECORD_COLUMNS} FROM shared_health_records
      WHERE tenant_id = app_tenant_default() AND user_id = $1 AND source_item_id = $2 FOR UPDATE`,
    [userId, sourceItemId],
  );
  return rows[0] ? toRecord(rows[0]) : null;
}

/** Every record of the space in scope, or those among `itemIds`, locked in copy order; `userId` narrows to one person. */
export async function lockRecords(
  client: PoolClient,
  only: { itemIds?: readonly string[]; userId?: string } = {},
): Promise<SharedRecord[]> {
  const { rows } = await client.query<RecordRow>(
    `SELECT ${RECORD_COLUMNS} FROM shared_health_records
      WHERE tenant_id = app_tenant_default() AND ($1::uuid[] IS NULL OR item_id = ANY($1::uuid[]))
        AND ($2::uuid IS NULL OR user_id = $2)
      ORDER BY item_id FOR UPDATE`,
    [only.itemIds ?? null, only.userId ?? null],
  );
  return rows.map(toRecord);
}

export async function insertRecord(
  client: PoolClient,
  record: { itemId: string; userId: string; sourceItemId: string },
): Promise<void> {
  await client.query(
    `INSERT INTO shared_health_records (item_id, user_id, source_item_id) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, user_id, source_item_id) DO NOTHING`,
    [record.itemId, record.userId, record.sourceItemId],
  );
}

export async function setRecordState(
  client: PoolClient,
  itemId: string,
  state: { suspended?: boolean; removed?: boolean; removedProjectIds?: readonly string[] },
): Promise<void> {
  requireAffectedRows(
    await client.query(
      `UPDATE shared_health_records
          SET suspended_at = CASE WHEN $2::boolean IS NULL THEN suspended_at WHEN $2 THEN coalesce(suspended_at, now()) END,
              removed_at = CASE WHEN $3::boolean IS NULL THEN removed_at WHEN $3 THEN coalesce(removed_at, now()) END,
              removed_project_ids = coalesce($4::uuid[], removed_project_ids)
        WHERE tenant_id = app_tenant_default() AND item_id = $1`,
      [itemId, state.suspended ?? null, state.removed ?? null, state.removedProjectIds ?? null],
    ),
    "shared_health_records state",
  );
}

export async function deleteRecord(client: PoolClient, itemId: string): Promise<void> {
  requireAffectedRows(
    await client.query("DELETE FROM shared_health_records WHERE tenant_id = app_tenant_default() AND item_id = $1", [
      itemId,
    ]),
    "shared_health_records delete",
  );
}

export interface PartRow {
  itemId: string;
  recordItemId: string;
  sourceItemId: string;
  sourceBlobId: string | null;
  storageKey: string | null;
}

/** The further items of the records of one person, by every record that has them. */
export async function listParts(client: PoolClient, userId: string): Promise<PartRow[]> {
  const { rows } = await client.query<{
    item_id: string;
    record_item_id: string;
    source_item_id: string;
    source_blob_id: string | null;
    storage_key: string | null;
  }>(
    `SELECT i.item_id, i.record_item_id, i.source_item_id, i.source_blob_id, i.storage_key
       FROM shared_health_record_items i
       JOIN shared_health_records r ON r.tenant_id = i.tenant_id AND r.item_id = i.record_item_id
      WHERE i.tenant_id = app_tenant_default() AND r.user_id = $1
      ORDER BY i.item_id, i.record_item_id`,
    [userId],
  );
  return rows.map((row) => ({
    itemId: row.item_id,
    recordItemId: row.record_item_id,
    sourceItemId: row.source_item_id,
    sourceBlobId: row.source_blob_id,
    storageKey: row.storage_key,
  }));
}

export async function savePart(client: PoolClient, part: PartRow): Promise<void> {
  await client.query(
    `INSERT INTO shared_health_record_items (item_id, record_item_id, source_item_id, source_blob_id, storage_key)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id, item_id, record_item_id)
       DO UPDATE SET source_blob_id = EXCLUDED.source_blob_id, storage_key = EXCLUDED.storage_key`,
    [part.itemId, part.recordItemId, part.sourceItemId, part.sourceBlobId, part.storageKey],
  );
}

export async function deletePart(client: PoolClient, itemId: string, recordItemId: string): Promise<void> {
  requireAffectedRows(
    await client.query(
      `DELETE FROM shared_health_record_items
        WHERE tenant_id = app_tenant_default() AND item_id = $1 AND record_item_id = $2`,
      [itemId, recordItemId],
    ),
    "shared_health_record_items delete",
  );
}

/** The row by which a person shows one of their records in a space. */
export interface ShownRow {
  spaceTenantId: string;
  originalId: string;
  copyId: string;
  shownProjectIds: string[];
  /** Tasks of the project whose link to the record was already carried to the copy. */
  linkedTaskIds: string[];
}

const baseSchema = z.object({ linkedTaskIds: z.array(z.uuid()).default([]) });

interface ShownDbRow {
  space_tenant_id: string;
  original_id: string;
  copy_id: string;
  shown_project_ids: string[];
  base: unknown;
}

/** The `healthRecord` rows of the tenant in scope, of one space or one original when given, locked. */
export async function lockShownRows(
  client: PoolClient,
  only: { spaceTenantId?: string; originalId?: string },
): Promise<ShownRow[]> {
  const { rows } = await client.query<ShownDbRow>(
    `SELECT space_tenant_id, original_id, copy_id, shown_project_ids, base FROM project_transfer_copies
      WHERE tenant_id = app_tenant_default() AND kind = 'healthRecord'
        AND ($1::uuid IS NULL OR space_tenant_id = $1) AND ($2::uuid IS NULL OR original_id = $2)
      ORDER BY space_tenant_id, original_id FOR UPDATE`,
    [only.spaceTenantId ?? null, only.originalId ?? null],
  );
  return rows.map((row) => ({
    spaceTenantId: row.space_tenant_id,
    originalId: row.original_id,
    copyId: row.copy_id,
    shownProjectIds: row.shown_project_ids,
    linkedTaskIds: baseSchema.parse(row.base ?? {}).linkedTaskIds,
  }));
}

/** Makes the row, or adds the projects to the one there is; returns the copy's id. */
export async function addShownProjects(
  client: PoolClient,
  spaceTenantId: string,
  originalId: string,
  projectIds: readonly string[],
): Promise<string> {
  const { rows } = await client.query<{ copy_id: string }>(
    `INSERT INTO project_transfer_copies (space_tenant_id, kind, original_id, copy_id, base, shown_project_ids)
     VALUES ($1, 'healthRecord', $2, gen_random_uuid(), '{}'::jsonb, $3::uuid[])
     ON CONFLICT (tenant_id, space_tenant_id, original_id) DO UPDATE
        SET shown_project_ids = (SELECT array_agg(DISTINCT id ORDER BY id)
              FROM unnest(project_transfer_copies.shown_project_ids || EXCLUDED.shown_project_ids) AS id)
      WHERE project_transfer_copies.kind = 'healthRecord'
     RETURNING copy_id`,
    [spaceTenantId, originalId, [...projectIds].sort()],
  );
  const row = rows[0];
  if (!row) throw new Error("A health record has a copy of another kind");
  return row.copy_id;
}

export async function saveShownRow(
  client: PoolClient,
  row: Pick<ShownRow, "spaceTenantId" | "originalId" | "shownProjectIds" | "linkedTaskIds">,
): Promise<void> {
  requireAffectedRows(
    await client.query(
      `UPDATE project_transfer_copies SET shown_project_ids = $3::uuid[], base = $4::jsonb
        WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND original_id = $2 AND kind = 'healthRecord'`,
      [row.spaceTenantId, row.originalId, row.shownProjectIds, JSON.stringify({ linkedTaskIds: row.linkedTaskIds })],
    ),
    "project_transfer_copies shown projects",
  );
}

export async function deleteShownRow(client: PoolClient, spaceTenantId: string, originalId: string): Promise<void> {
  requireAffectedRows(
    await client.query(
      `DELETE FROM project_transfer_copies
        WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND original_id = $2 AND kind = 'healthRecord'`,
      [spaceTenantId, originalId],
    ),
    "project_transfer_copies delete",
  );
}

/** Deletes the person's own links of the record to projects of the space, to all of them without `projectIds`. */
export async function deleteRecordProjectLinks(
  client: PoolClient,
  spaceTenantId: string,
  originalId: string,
  projectIds?: readonly string[],
): Promise<number> {
  const deleted = await client.query(
    `DELETE FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND database_key = 'healthRecords' AND relation_key = 'projects'
        AND item_a = $1 AND item_b_tenant_id = $2 AND ($3::uuid[] IS NULL OR item_b = ANY($3::uuid[]))`,
    [originalId, spaceTenantId, projectIds ?? null],
  );
  return deleted.rowCount ?? 0;
}

/** The tasks of the space the person linked to their record. */
export async function listLinkedTaskIds(
  client: PoolClient,
  spaceTenantId: string,
  originalId: string,
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT item_a AS id FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND database_key = 'tasks' AND relation_key = 'healthRecords'
        AND item_a_tenant_id = $1 AND item_b = $2
      ORDER BY item_a`,
    [spaceTenantId, originalId],
  );
  return rows.map((row) => row.id);
}

/** Whether the tenant in scope shows the item to the space as a health record. */
export async function isShownRecord(client: PoolClient, spaceTenantId: string, originalId: string): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1 FROM project_transfer_copies
      WHERE tenant_id = app_tenant_default() AND kind = 'healthRecord' AND space_tenant_id = $1 AND original_id = $2`,
    [spaceTenantId, originalId],
  );
  return rows.length > 0;
}
