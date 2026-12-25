// SQL for `project_transfer_copies`: which row of a space is the copy of which row of its owner. The map stays with the
// owner, who alone may know that the two are the same.
import type { PoolClient } from "pg";
import { requireRowCount } from "./movedRows.js";

/** `database` is the inline database that keeps the trashed rows of one that moved. */
export type CopyKind = "person" | "company" | "database";

/** Gives each original an id for its copy and returns the ids by original. */
export async function insertCopies(
  client: PoolClient,
  spaceTenantId: string,
  kind: CopyKind,
  originalIds: readonly string[],
): Promise<Map<string, string>> {
  if (originalIds.length === 0) return new Map();
  const result = await client.query<{ original_id: string; copy_id: string }>(
    `INSERT INTO project_transfer_copies (space_tenant_id, kind, original_id, copy_id)
     SELECT $1, $2, original, gen_random_uuid() FROM unnest($3::uuid[]) original
     RETURNING original_id, copy_id`,
    [spaceTenantId, kind, originalIds],
  );
  requireRowCount(result, originalIds.length, "project_transfer_copies insert");
  return new Map(result.rows.map((row) => [row.original_id, row.copy_id]));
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
