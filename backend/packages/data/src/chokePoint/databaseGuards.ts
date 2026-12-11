// Database-level write guards the choke point runs before mutating a database's items or relations.
import type { PoolClient } from "pg";
import { ForbiddenError, NotFoundError } from "../errors.js";
import type { DatabaseRow } from "../types.js";
import {
  databaseClosedSql,
  isAppModuleSatellite,
  lockAppModuleSwitchesOfDatabase,
} from "../appModules/closedAppModuleDatabases.js";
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
 * Blocks a write the actor requested against a closed database (one a disabled app module owns, or an inline database
 * that hangs under an item it hides) with 403 `app_module_disabled`.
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
    `SELECT ${databaseClosedSql("d", " FOR SHARE")} AS closed FROM databases d WHERE d.id = $1`,
    [databaseId],
  );
  if (rows[0]?.closed !== true) return;
  throw new ForbiddenError(
    `Database ${databaseId} belongs to an app module that is switched off and cannot be written to`,
    { field: "databaseId" },
    "app_module_disabled",
  );
}

/**
 * Blocks a write the actor requested against an item that is a satellite of a disabled app module (the system project
 * of a closed database, a Files or Inbox item whose live links all lead to closed databases, or a Pages subpage under
 * what it hides) with 403 `app_module_disabled`. The same callers run it as run `assertDatabaseAppModuleOpen`, and it
 * never runs for the system writer or for what a hook, link rule or cascade writes.
 *
 * For an item that can be a satellite (it lies in Projects, Files, Inbox or Pages) `isAppModuleSatellite` first takes
 * the switch rows `FOR SHARE` in `module_key` order, as `assertDatabaseAppModuleOpen` takes them, so a
 * `PATCH /api/app-modules` that disables the app module waits for this transaction and one that committed first is
 * seen. An item that does not exist passes: the checks that follow answer for it. The message names no item content.
 */
export async function assertItemAppModuleOpen(client: PoolClient, itemId: string): Promise<void> {
  if (!(await isAppModuleSatellite(client, itemId))) return;
  throw new ForbiddenError(
    `Item ${itemId} belongs to an app module that is switched off and cannot be written to`,
    { field: "itemId" },
    "app_module_disabled",
  );
}
