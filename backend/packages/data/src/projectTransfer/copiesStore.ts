// SQL for `project_transfer_copies`: which row of a space is the copy of which row of its owner. The map stays with the
// owner, who alone may know that the two are the same.
import type { PoolClient } from "pg";
import { z } from "zod";
import { requireRowCount } from "./movedRows.js";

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

/** The values each copy of a person or company of the space was made with, by copy. */
export async function listCopyBases(
  client: PoolClient,
  spaceTenantId: string,
): Promise<Map<string, Record<string, unknown>>> {
  const { rows } = await client.query<{ copy_id: string; base: unknown }>(
    `SELECT copy_id, base FROM project_transfer_copies
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND base IS NOT NULL`,
    [spaceTenantId],
  );
  return new Map(rows.map((row) => [row.copy_id, baseSchema.parse(row.base)]));
}

/** The copies the space of a project has, by original. */
export async function listCopies(
  client: PoolClient,
  spaceTenantId: string,
  kind: CopyKind,
): Promise<Map<string, string>> {
  const { rows } = await client.query<{ original_id: string; copy_id: string }>(
    `SELECT original_id, copy_id FROM project_transfer_copies
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND kind = $2`,
    [spaceTenantId, kind],
  );
  return new Map(rows.map((row) => [row.original_id, row.copy_id]));
}

/** Forgets the copies of a space, once its project has come back. */
export async function deleteCopies(client: PoolClient, spaceTenantId: string): Promise<void> {
  await client.query(
    "DELETE FROM project_transfer_copies WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1",
    [spaceTenantId],
  );
}
