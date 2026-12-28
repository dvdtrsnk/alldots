// SQL for `project_transfer_copies`: which row of a space is the copy of which row of its owner. The map stays with the
// owner, who alone may know that the two are the same.
import type { PoolClient } from "pg";
import { z } from "zod";
import { requireAffectedRows } from "../db/pool.js";
import { requireRowCount } from "./movedRows.js";
import { logger } from "./logger.js";

const baseSchema = z.record(z.string(), z.unknown());

/** `database` is the inline database that keeps the trashed rows of one that moved. */
export type CopyKind = "person" | "company" | "database" | "file" | "page";

export interface Original {
  id: string;
  /** The values the copy of a person or company is made with, as JSON text; `null` for a database. */
  base: string | null;
}

/** Gives each original an id for its copy and returns the ids by original. */
export async function insertCopies(
  client: PoolClient,
  spaceTenantId: string,
  kind: CopyKind,
  originals: readonly Original[],
): Promise<Map<string, string>> {
  if (originals.length === 0) return new Map();
  const result = await client.query<{ original_id: string; copy_id: string }>(
    `INSERT INTO project_transfer_copies (space_tenant_id, kind, original_id, copy_id, base)
     SELECT $1, $2, original.id, gen_random_uuid(), original.base::jsonb
       FROM unnest($3::uuid[], $4::text[]) AS original (id, base)
     RETURNING original_id, copy_id`,
    [spaceTenantId, kind, originals.map((original) => original.id), originals.map((original) => original.base)],
  );
  requireRowCount(result, originals.length, "project_transfer_copies insert");
  return new Map(result.rows.map((row) => [row.original_id, row.copy_id]));
}

/** What a copy was last taken from, and what is being written into it. */
export interface CopyValues {
  base: Record<string, unknown> | null;
  offer: Record<string, unknown> | null;
}

/** The values of each copy of the space that has any, by copy. */
export async function listCopyValues(client: PoolClient, spaceTenantId: string): Promise<Map<string, CopyValues>> {
  const { rows } = await client.query<{ copy_id: string; base: unknown; offer: unknown }>(
    `SELECT copy_id, base, offer FROM project_transfer_copies
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND (base IS NOT NULL OR offer IS NOT NULL)`,
    [spaceTenantId],
  );
  return new Map(rows.map((row) => [row.copy_id, { base: nullable(row.base), offer: nullable(row.offer) }]));
}

function nullable(value: unknown): Record<string, unknown> | null {
  return value === null ? null : baseSchema.parse(value);
}

/**
 * The copies the space of a project has, by original. `confirmed` leaves out those that may not be in the space yet:
 * with an offer and no base.
 */
export async function listCopies(
  client: PoolClient,
  spaceTenantId: string,
  kind: CopyKind,
  { confirmed = false }: { confirmed?: boolean } = {},
): Promise<Map<string, string>> {
  const { rows } = await client.query<{ original_id: string; copy_id: string }>(
    `SELECT original_id, copy_id FROM project_transfer_copies
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND kind = $2
        AND NOT ($3 AND base IS NULL AND offer IS NOT NULL)`,
    [spaceTenantId, kind, confirmed],
  );
  return new Map(rows.map((row) => [row.original_id, row.copy_id]));
}

/**
 * Forgets the copies of `kinds` a space no longer has, so that they are made anew. One with an offer and no base is still
 * being made and stays. Other kinds belong to their own writers.
 */
export async function forgetGoneCopies(
  client: PoolClient,
  spaceTenantId: string,
  presentCopyIds: ReadonlySet<string>,
  kinds: readonly CopyKind[],
): Promise<void> {
  const { rowCount } = await client.query(
    `DELETE FROM project_transfer_copies
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND kind = ANY($3::text[])
        AND NOT (base IS NULL AND offer IS NOT NULL) AND copy_id <> ALL($2::uuid[])`,
    [spaceTenantId, [...presentCopyIds], kinds],
  );
  if (rowCount) logger.info({ spaceTenantId, copies: rowCount }, "Forgot the copies the space no longer has");
}

/** Forgets those among the copies of a space that left it and are their originals again. */
export async function deleteCopiesById(
  client: PoolClient,
  spaceTenantId: string,
  copyIds: readonly string[],
): Promise<void> {
  const result = await client.query(
    `DELETE FROM project_transfer_copies
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND copy_id = ANY($2::uuid[])`,
    [spaceTenantId, copyIds],
  );
  if (result.rowCount !== copyIds.length) {
    throw new Error(`Expected to forget ${copyIds.length} copies, forgot ${result.rowCount ?? "none"}`);
  }
}

/** Forgets the copies of a space, once its project has come back. */
export async function deleteCopies(client: PoolClient, spaceTenantId: string): Promise<void> {
  await client.query(
    "DELETE FROM project_transfer_copies WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1",
    [spaceTenantId],
  );
}

/** The row of one original: its copy in the space and, of a person or company, the values it is followed from. */
export interface CopyRow extends CopyValues {
  kind: CopyKind;
  copyId: string;
}

/** Records a copy that is about to be made under `copyId`. */
export async function recordCopy(
  client: PoolClient,
  spaceTenantId: string,
  copy: { kind: CopyKind; originalId: string; copyId: string; offer: Record<string, unknown> },
): Promise<void> {
  requireRowCount(
    await client.query(
      `INSERT INTO project_transfer_copies (space_tenant_id, kind, original_id, copy_id, offer)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [spaceTenantId, copy.kind, copy.originalId, copy.copyId, JSON.stringify(copy.offer)],
    ),
    1,
    "project_transfer_copies insert",
  );
}

/** Locks the rows of the originals in the space, so two writers of one copy go one after the other. */
export async function lockCopyRows(
  client: PoolClient,
  spaceTenantId: string,
  originalIds: readonly string[],
): Promise<Map<string, CopyRow>> {
  const { rows } = await client.query<{
    kind: CopyKind;
    original_id: string;
    copy_id: string;
    base: unknown;
    offer: unknown;
  }>(
    `SELECT kind, original_id, copy_id, base, offer FROM project_transfer_copies
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND original_id = ANY($2::uuid[])
      ORDER BY original_id FOR UPDATE`,
    [spaceTenantId, originalIds],
  );
  return new Map(
    rows.map((row) => [
      row.original_id,
      { kind: row.kind, copyId: row.copy_id, base: nullable(row.base), offer: nullable(row.offer) },
    ]),
  );
}

/** Writes the offer of a row the caller holds locked. */
export async function saveCopyOffer(
  client: PoolClient,
  spaceTenantId: string,
  originalId: string,
  offer: Record<string, unknown>,
): Promise<void> {
  requireAffectedRows(
    await client.query(
      `UPDATE project_transfer_copies SET offer = $3::jsonb
        WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND original_id = $2`,
      [spaceTenantId, originalId, JSON.stringify(offer)],
    ),
    "project_transfer_copies offer",
  );
}

/** Writes over the base of a row the caller holds locked. */
export async function saveCopyBase(
  client: PoolClient,
  spaceTenantId: string,
  originalId: string,
  base: Record<string, unknown>,
): Promise<void> {
  requireAffectedRows(
    await client.query(
      `UPDATE project_transfer_copies SET base = $3::jsonb
        WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND original_id = $2`,
      [spaceTenantId, originalId, JSON.stringify(base)],
    ),
    "project_transfer_copies base",
  );
}

/**
 * Records that `offer` reached the space: the new base, and no offer. A row that is gone, or has another offer by now,
 * is left as it is, which `false` says.
 */
export async function confirmCopyOffer(
  client: PoolClient,
  spaceTenantId: string,
  originalId: string,
  offer: Record<string, unknown>,
  base: Record<string, unknown> | null,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE project_transfer_copies SET base = $4::jsonb, offer = NULL
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND original_id = $2 AND offer = $3::jsonb`,
    [spaceTenantId, originalId, JSON.stringify(offer), base === null ? null : JSON.stringify(base)],
  );
  return result.rowCount === 1;
}

/** Forgets a copy that `offer` was going to make and that was not made. */
export async function withdrawCopyOffer(
  client: PoolClient,
  spaceTenantId: string,
  originalId: string,
  offer: Record<string, unknown>,
): Promise<boolean> {
  const result = await client.query(
    `DELETE FROM project_transfer_copies
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND original_id = $2 AND offer = $3::jsonb`,
    [spaceTenantId, originalId, JSON.stringify(offer)],
  );
  return result.rowCount === 1;
}

/** Forgets one copy that is gone, so it can be made again. */
export async function deleteCopyRow(client: PoolClient, spaceTenantId: string, originalId: string): Promise<void> {
  requireAffectedRows(
    await client.query(
      `DELETE FROM project_transfer_copies
        WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND original_id = $2`,
      [spaceTenantId, originalId],
    ),
    "project_transfer_copies delete",
  );
}

/**
 * The people and companies whose copies show what one of `itemIds` holds: the item itself, or the person or company it
 * is a subpage of. Read in the tenant of the originals; a space has no rows.
 */
export async function listFollowedOriginals(
  client: PoolClient,
  itemIds: readonly string[],
): Promise<{ spaceTenantId: string; originalId: string }[]> {
  const { rows } = await client.query<{ space_tenant_id: string; original_id: string }>(
    `WITH RECURSIVE above (id) AS (
       SELECT unnest($1::uuid[])
       UNION
       SELECT lower(i.properties ->> 'parentItemId')::uuid
         FROM above JOIN items i ON i.tenant_id = app_tenant_default() AND i.id = above.id
        WHERE lower(i.properties ->> 'parentItemId')
                ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     ), linked (id) AS (
       SELECT id FROM above
       UNION
       SELECT CASE WHEN e.item_a = above.id THEN e.item_b ELSE e.item_a END
         FROM above JOIN item_relations e
           ON e.tenant_id = app_tenant_default() AND (e.item_a = above.id OR e.item_b = above.id)
     )
     SELECT c.space_tenant_id, c.original_id FROM project_transfer_copies c
      WHERE c.tenant_id = app_tenant_default()
        AND ((c.kind IN ('person', 'company') AND c.original_id IN (SELECT id FROM above))
          OR (c.kind = 'healthRecord' AND c.original_id IN (SELECT id FROM linked)))
      ORDER BY 1, 2`,
    [itemIds],
  );
  return rows.map((row) => ({ spaceTenantId: row.space_tenant_id, originalId: row.original_id }));
}

/** Whether the tenant in scope has a person, company or health record followed anywhere. */
export async function hasFollowedOriginals(client: PoolClient): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1 FROM project_transfer_copies
      WHERE tenant_id = app_tenant_default() AND kind IN ('person', 'company', 'healthRecord') LIMIT 1`,
  );
  return rows.length > 0;
}

/** The people and companies the tenant in scope has copies of in the space. */
export async function listFollowedOfSpace(client: PoolClient, spaceTenantId: string): Promise<string[]> {
  const { rows } = await client.query<{ original_id: string }>(
    `SELECT original_id FROM project_transfer_copies
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND kind IN ('person', 'company')
      ORDER BY original_id`,
    [spaceTenantId],
  );
  return rows.map((row) => row.original_id);
}

/**
 * Ties the rows of the files, pages and databases among what moves to the space it moves to. A file or page that space
 * has a copy of already loses its row: it arrives as an item of its own.
 */
export async function rekeyCopies(
  client: PoolClient,
  fromSpaceId: string,
  toSpaceId: string,
  moved: { itemIds: readonly string[]; databaseIds: readonly string[] },
): Promise<void> {
  const ofMoved = `c.tenant_id = app_tenant_default() AND c.space_tenant_id = $1
    AND ((c.kind IN ('file', 'page') AND c.copy_id = ANY($3::uuid[]))
      OR (c.kind = 'database' AND c.original_id = ANY($4::uuid[])))`;
  const params = [fromSpaceId, toSpaceId, moved.itemIds, moved.databaseIds];
  const superseded = await client.query(
    `DELETE FROM project_transfer_copies c WHERE ${ofMoved}
        AND EXISTS (SELECT 1 FROM project_transfer_copies o WHERE o.tenant_id = c.tenant_id
                      AND o.space_tenant_id = $2 AND o.original_id = c.original_id)`,
    params,
  );
  if (superseded.rowCount)
    logger.info({ spaceTenantId: fromSpaceId, copies: superseded.rowCount }, "Dropped copies the target has");
  await client.query(`UPDATE project_transfer_copies c SET space_tenant_id = $2 WHERE ${ofMoved}`, params);
}
