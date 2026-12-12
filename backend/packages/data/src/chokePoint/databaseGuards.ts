// Database-level write guards the choke point runs before mutating a database's items or relations.
import type { PoolClient } from "pg";
import { ForbiddenError, NotFoundError } from "../errors.js";
import type { DatabaseRow } from "../types.js";
import {
  databaseClosedSql,
  isAppModuleSatellite,
  lockAppModuleSwitchesOfDatabase,
} from "../appModules/closedAppModuleDatabases.js";
import { listClosedDatabaseOptionKeys } from "../appModules/closedDatabaseOptions.js";
import * as databasesStore from "./databasesStore.js";
import * as propertiesStore from "./propertiesStore.js";
import * as viewsStore from "./viewsStore.js";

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
 * Whether the database is closed (`databaseClosedSql`: one a disabled app module owns, or an inline database that
 * hangs under an item it hides); a database that does not exist is not. Takes the switch rows `FOR SHARE` in the
 * caller's transaction, after the tenant's rows are taken in the order `setAppModules` takes them
 * (`lockAppModuleSwitchesOfDatabase`), so a `PATCH /api/app-modules` that disables the app module waits for this
 * transaction and a transaction that checks the databases of several app modules cannot deadlock with it.
 */
export async function isDatabaseAppModuleClosed(client: PoolClient, databaseId: string): Promise<boolean> {
  await lockAppModuleSwitchesOfDatabase(client, databaseId);
  const { rows } = await client.query<AppModuleClosedRow>(
    `SELECT ${databaseClosedSql("d", " FOR SHARE")} AS closed FROM databases d WHERE d.id = $1`,
    [databaseId],
  );
  return rows[0]?.closed === true;
}

/**
 * Blocks a write the actor requested against a closed database (one a disabled app module owns, or an inline database
 * that hangs under an item it hides) with 403 `app_module_disabled`.
 * Callers run it for the write the actor asked for, never for the system writer or for what a hook, link rule or
 * cascade writes as a consequence, so integrity keeps holding while an app module is off.
 *
 * The switch rows are locked as `isDatabaseAppModuleClosed` does. A database that does not exist passes: the checks
 * that follow answer for it. The message names no item content.
 */
export async function assertDatabaseAppModuleOpen(client: PoolClient, databaseId: string): Promise<void> {
  if (!(await isDatabaseAppModuleClosed(client, databaseId))) return;
  throw new ForbiddenError(
    `Database ${databaseId} belongs to an app module that is switched off and cannot be written to`,
    { field: "databaseId" },
    "app_module_disabled",
  );
}

/**
 * `assertDatabaseAppModuleOpen` for a write the actor requested against a property: its database and, for a relation
 * property, the database it points into, where the paired side lives and which a change or delete of this side
 * reaches. A property that does not exist passes: the checks that follow answer for it.
 */
export async function assertPropertyAppModuleOpen(client: PoolClient, propertyId: string): Promise<void> {
  const property = await propertiesStore.getProperty(client, propertyId);
  if (!property) return;
  await assertDatabaseAppModuleOpen(client, property.databaseId);
  const target = property.type === "relation" ? property.config.targetDatabaseId : undefined;
  if (typeof target === "string") await assertDatabaseAppModuleOpen(client, target);
}

/**
 * `assertDatabaseAppModuleOpen` for a write the actor requested against the option `optionKey` of a property: refused
 * with 403 `app_module_disabled` when the option names a database of a disabled app module (the option a reader is
 * not told, `listClosedDatabaseOptionKeys`), whether or not it is stored. The switch rows are locked as
 * `assertDatabaseAppModuleOpen` locks them, and only for the one property that can name databases (the select
 * `targetDatabase` of the Inbox item types database): any other property, a select keyed like it in another database
 * included, takes no switch row. A property that does not exist passes: the checks that follow answer for it. The
 * message names no option.
 */
export async function assertPropertyOptionAppModuleOpen(
  client: PoolClient,
  propertyId: string,
  optionKey: string,
): Promise<void> {
  const property = await propertiesStore.getProperty(client, propertyId);
  if (!property) return;
  if (!(await listClosedDatabaseOptionKeys(client, property, " FOR SHARE")).has(optionKey)) return;
  throw new ForbiddenError(
    `Property ${propertyId} has an option of an app module that is switched off and cannot be written to`,
    { resource: "propertyOption", propertyId },
    "app_module_disabled",
  );
}

/**
 * `assertDatabaseAppModuleOpen` for a write the actor requested against a view. A curated view belongs to no database,
 * and a view that does not exist passes: the checks that follow answer for it.
 */
export async function assertViewAppModuleOpen(client: PoolClient, viewId: string): Promise<void> {
  const view = await viewsStore.getView(client, viewId);
  if (view?.databaseId) await assertDatabaseAppModuleOpen(client, view.databaseId);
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ItemDatabaseRow {
  database_id: string;
}

/**
 * Blocks a request that names the item `itemId` when a disabled app module hides it with 403 `app_module_disabled`:
 * the item lies in a closed database (`databaseClosedSql`: one an app module owns, or an inline database under an item
 * it hides) or is a satellite of one (`isAppModuleSatellite`, which covers a Pages subpage under what an app module
 * hides), live or trashed. An id that is no item passes: the check that follows answers for it. The switch rows are
 * taken `FOR SHARE` as `assertDatabaseAppModuleOpen` and `assertItemAppModuleOpen` take them. The message names the item
 * the request named, as `field`, and nothing else.
 */
async function assertNamedItemAppModuleOpen(client: PoolClient, itemId: string, field: string): Promise<void> {
  if (!UUID_RE.test(itemId)) return;
  const { rows } = await client.query<ItemDatabaseRow>("SELECT database_id FROM items WHERE id = $1", [itemId]);
  const databaseId = rows[0]?.database_id;
  if (databaseId === undefined) return;
  if (!(await isDatabaseAppModuleClosed(client, databaseId)) && !(await isAppModuleSatellite(client, itemId))) {
    return;
  }
  throw new ForbiddenError(
    `Item ${itemId} belongs to an app module that is switched off and cannot be written to`,
    { field },
    "app_module_disabled",
  );
}

/**
 * Blocks a write the actor requested *below* an item (a new inline database that hangs under it) when a disabled app
 * module hides that item: `assertNamedItemAppModuleOpen` for the `parentItemId` the request named. Runs for a requested
 * write, never for the system writer or for what a hook or cascade writes.
 */
export async function assertItemHostAppModuleOpen(client: PoolClient, hostItemId: string): Promise<void> {
  await assertNamedItemAppModuleOpen(client, hostItemId, "parentItemId");
}

/**
 * Blocks a membership write of a curated view that names `itemId` (add, remove or reorder) when a disabled app module
 * hides that item: `assertNamedItemAppModuleOpen` for the `itemId` the request named. A curated view has no database,
 * so the item's own database is what decides, and the message does not name it. Runs for a requested write, never for
 * the system writer.
 */
export async function assertViewMemberAppModuleOpen(client: PoolClient, itemId: string): Promise<void> {
  await assertNamedItemAppModuleOpen(client, itemId, "itemId");
}
