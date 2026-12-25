// The locks by which a write to a project waits for a move of it between tenants, and then finds it gone.
import type { PoolClient } from "pg";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { NotFoundError } from "../errors.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";

/**
 * For a writer of a project's instructions, heartbeats or tool grants, before it locks a row of theirs: holds the live
 * project of the tenant in scope `FOR SHARE` to the end of the transaction. A project that is missing, trashed or was
 * moved while the lock was awaited is `NotFoundError`.
 */
export async function holdLiveProject(client: PoolClient, projectItemId: string): Promise<void> {
  const projects = await getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
  if (!projects) throw new Error("The tenant has no Projects database");
  const { rows } = await client.query(
    `SELECT 1 FROM items
      WHERE tenant_id = app_tenant_default() AND database_id = $1 AND id = $2 AND deleted_at IS NULL
        FOR SHARE`,
    [projects.id, projectItemId],
  );
  if (rows.length === 0) throw new NotFoundError("Project not found");
}

/**
 * For a writer that starts a run of a project: holds the project `FOR KEY SHARE` to the end of the transaction. A
 * project that a move took while the lock was awaited is `NotFoundError`; an id that named no item before is left alone.
 */
export async function holdProjectOfRun(client: PoolClient, projectItemId: string): Promise<void> {
  const sql = "SELECT 1 FROM items WHERE tenant_id = app_tenant_default() AND id = $1";
  if ((await client.query(sql, [projectItemId])).rows.length === 0) return;
  if ((await client.query(`${sql} FOR KEY SHARE`, [projectItemId])).rows.length === 0) {
    throw new NotFoundError("Project not found");
  }
}

/** Waits for a move that holds the project and keeps the project from a later one; a missing project is left alone. */
export async function awaitProjectMove(client: PoolClient, projectItemId: string): Promise<void> {
  await client.query("SELECT 1 FROM items WHERE tenant_id = app_tenant_default() AND id = $1 FOR KEY SHARE", [
    projectItemId,
  ]);
}
