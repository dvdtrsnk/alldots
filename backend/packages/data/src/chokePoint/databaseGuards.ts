// Database-level write guards the choke point runs before mutating a database's items or relations.
import type { PoolClient } from "pg";
import { ForbiddenError, NotFoundError } from "../errors.js";
import type { DatabaseRow } from "../types.js";
import { appModuleClosedSql, lockAppModuleSwitchesOfDatabase } from "../appModules/closedAppModuleDatabases.js";
import * as databasesStore from "./databasesStore.js";

/**
 * Blocks every item/relation mutation against an archived database with 403 `database_archived`;
 * reads and restoring the database are unaffected. Item creation uses
 * `assertDatabaseWritableForCreate` instead for its idempotent-replay carve-out.
 */
export async function assertDatabaseNotArchived(client: PoolClient, databaseId: string): Promise<DatabaseRow> {
  const database = await databasesStore.getDatabase(client, databaseId);
  if (!database) throw new NotFoundError(`Database ${databaseId} not found`);
  if (database.archivedAt) {
    throw new ForbiddenError(
      `Database ${databaseId} is archived and cannot be written to`,
      { field: "databaseId" },
      "database_archived",
    );
  }
  return database;
}

interface AppModuleClosedRow {
  closed: boolean;
}

/**
 * Blocks a write the actor requested against a database of a disabled app module with 403 `app_module_disabled`.
 * Callers run it for the write the actor asked for, never for the system writer or for what a hook, link rule or
 * cascade writes as a consequence, so integrity keeps holding while an app module is off.
 *
 * The switch rows are read `FOR SHARE` in the caller's transaction, after the tenant's rows are taken in the order
 * `setAppModules` takes them, so a `PATCH /api/app-modules` that disables the app module waits for this transaction
 * and a transaction that checks the databases of several app modules cannot deadlock with it. A database that does
 * not exist passes: the checks that follow answer for it. The message names no item content.
 */
export async function assertDatabaseAppModuleOpen(client: PoolClient, databaseId: string): Promise<void> {
  await lockAppModuleSwitchesOfDatabase(client, databaseId);
  const { rows } = await client.query<AppModuleClosedRow>(
    `SELECT ${appModuleClosedSql("d", " FOR SHARE")} AS closed FROM databases d WHERE d.id = $1`,
    [databaseId],
  );
  if (rows[0]?.closed !== true) return;
  throw new ForbiddenError(
    `Database ${databaseId} belongs to an app module that is switched off and cannot be written to`,
    { field: "databaseId" },
    "app_module_disabled",
  );
}
