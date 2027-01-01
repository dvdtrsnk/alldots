// SQL of `shared_health_records` and `shared_health_record_items` of a space, and of the `healthRecord` rows of
// `project_transfer_copies` in the tenant of the person a record belongs to. Only that row decides what is shown.
import type { PoolClient } from "pg";
import { z } from "zod";
import { requireAffectedRows, requireSingleRow } from "../../db/pool.js";
import { FILES_MODULE_ID } from "../../seed/tenDatabaseKeys.js";

export interface SharedRecord {
  /** The copy. */
  itemId: string;
  userId: string;
  sourceItemId: string;
  removed: boolean;
  removedProjectIds: string[];
  /** Drawn anew by every write of the row or its copy, from a sequence, so that it never repeats. */
  revision: string;
}

interface RecordRow {
  item_id: string;
  user_id: string;
  source_item_id: string;
  removed: boolean;
  removed_project_ids: string[];
  revision: string;
}

const RECORD_COLUMNS = `item_id, user_id, source_item_id,
  removed_at IS NOT NULL AS removed, removed_project_ids, revision::text AS revision`;

const toRecord = (row: RecordRow): SharedRecord => ({
  itemId: row.item_id,
  userId: row.user_id,
  sourceItemId: row.source_item_id,
  removed: row.removed,
  removedProjectIds: row.removed_project_ids,
  revision: row.revision,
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
              removed_project_ids = coalesce($4::uuid[], removed_project_ids),
              revision = nextval('shared_health_records_revision_seq')
        WHERE tenant_id = app_tenant_default() AND item_id = $1`,
      [itemId, state.suspended ?? null, state.removed ?? null, state.removedProjectIds ?? null],
    ),
    "shared_health_records state",
  );
}

/** A revision later than every one a record or a person's row has. */
export async function drawRevision(client: PoolClient): Promise<string> {
  const { rows } = await client.query<{ revision: string }>(
    "SELECT nextval('shared_health_records_revision_seq')::text AS revision",
  );
  return requireSingleRow(rows, "shared health revision").revision;
}

/** Writes a removal down for the job, of the whole record or of one project, so that it wins over what runs now. */
export async function markRemoval(client: PoolClient, itemId: string, projectId?: string): Promise<void> {
  requireAffectedRows(
    await client.query(
      `UPDATE shared_health_records
          SET removed_at = CASE WHEN $2::uuid IS NULL THEN coalesce(removed_at, now()) ELSE removed_at END,
              removed_project_ids = CASE WHEN $2::uuid IS NULL OR $2 = ANY(removed_project_ids)
                                         THEN removed_project_ids ELSE removed_project_ids || $2 END,
              revision = nextval('shared_health_records_revision_seq')
        WHERE tenant_id = app_tenant_default() AND item_id = $1`,
      [itemId, projectId ?? null],
    ),
    "shared_health_records removal",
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

const fileCopyRow = z.object({ original_id: z.uuid(), copy_id: z.uuid() });

/**
 * The file copies the records `recordItemIds` of one person brought into the space in scope, each once, with the
 * original each was made from. Subpages stand in the same table and are left out.
 */
export async function listRecordFileCopies(
  client: PoolClient,
  userId: string,
  recordItemIds: readonly string[],
): Promise<{ originalId: string; copyId: string }[]> {
  const { rows } = await client.query(
    `SELECT DISTINCT part.source_item_id AS original_id, part.item_id AS copy_id
       FROM shared_health_record_items part
       JOIN shared_health_records r ON r.tenant_id = part.tenant_id AND r.item_id = part.record_item_id
       JOIN items i ON i.tenant_id = part.tenant_id AND i.id = part.item_id AND i.deleted_at IS NULL
       JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id AND d.system AND d.owner_module_id = $3
      WHERE part.tenant_id = app_tenant_default() AND r.user_id = $1 AND r.item_id = ANY($2::uuid[])
      ORDER BY original_id, copy_id`,
    [userId, recordItemIds, FILES_MODULE_ID],
  );
  return rows.map((raw) => {
    const row = fileCopyRow.parse(raw);
    return { originalId: row.original_id, copyId: row.copy_id };
  });
}

/** The row by which a person shows one of their records in a space. */
export interface ShownRow {
  spaceTenantId: string;
  originalId: string;
  copyId: string;
  shownProjectIds: string[];
  /** Tasks of the project whose link to the record was already carried to the copy. */
  linkedTaskIds: string[];
  /** The last revision of the space whose removals are written into the row. */
  revision: string;
}

const baseSchema = z.object({ linkedTaskIds: z.array(z.uuid()).default([]) });

interface ShownDbRow {
  space_tenant_id: string;
  original_id: string;
  copy_id: string;
  shown_project_ids: string[];
  base: unknown;
  revision: string;
}

/** The `healthRecord` rows of the tenant in scope, of one space or one original when given, locked. */
export async function lockShownRows(
  client: PoolClient,
  only: { spaceTenantId?: string; originalId?: string },
): Promise<ShownRow[]> {
  const { rows } = await client.query<ShownDbRow>(
    `SELECT space_tenant_id, original_id, copy_id, shown_project_ids, base, revision::text AS revision
       FROM project_transfer_copies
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
    revision: row.revision,
  }));
}

/**
 * Makes the row, or adds the projects to the one there is. `consent` names the item the space has
 * for the record, and says whether the projects replace what the row showed.
 */
export async function addShownProjects(
  client: PoolClient,
  spaceTenantId: string,
  originalId: string,
  projectIds: readonly string[],
  consent?: { copyId: string; replace: boolean },
): Promise<void> {
  const result = await client.query(
    `INSERT INTO project_transfer_copies (space_tenant_id, kind, original_id, copy_id, base, shown_project_ids)
     VALUES ($1, 'healthRecord', $2, coalesce($4::uuid, gen_random_uuid()), '{}'::jsonb, $3::uuid[])
     ON CONFLICT (tenant_id, space_tenant_id, original_id) DO UPDATE
        SET copy_id = coalesce($4::uuid, project_transfer_copies.copy_id),
            shown_project_ids = CASE WHEN $5 THEN EXCLUDED.shown_project_ids ELSE (SELECT array_agg(DISTINCT id ORDER BY id)
              FROM unnest(project_transfer_copies.shown_project_ids || EXCLUDED.shown_project_ids) AS id) END
      WHERE project_transfer_copies.kind = 'healthRecord'`,
    [spaceTenantId, originalId, [...projectIds].sort(), consent?.copyId ?? null, consent?.replace ?? false],
  );
  if (result.rowCount !== 1) throw new Error("A health record has a copy of another kind");
}

export async function saveShownRow(
  client: PoolClient,
  row: Pick<ShownRow, "spaceTenantId" | "originalId" | "shownProjectIds" | "linkedTaskIds" | "revision">,
): Promise<void> {
  requireAffectedRows(
    await client.query(
      `UPDATE project_transfer_copies SET shown_project_ids = $3::uuid[], base = $4::jsonb, revision = $5::bigint
        WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND original_id = $2 AND kind = 'healthRecord'`,
      [
        row.spaceTenantId,
        row.originalId,
        row.shownProjectIds,
        JSON.stringify({ linkedTaskIds: row.linkedTaskIds }),
        row.revision,
      ],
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

/** The tasks or files of the space the person linked to their record. */
export async function listLinkedIds(
  client: PoolClient,
  spaceTenantId: string,
  originalId: string,
  databaseKey: "tasks" | "files",
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT item_a AS id FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND database_key = $3 AND relation_key = 'healthRecords'
        AND item_a_tenant_id = $1 AND item_b = $2
      ORDER BY item_a`,
    [spaceTenantId, originalId, databaseKey],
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
