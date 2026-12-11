import type { PoolClient } from "pg";
import type { Queryable } from "../db/pool.js";
import type { PropertyRow } from "../types.js";
import { INBOX_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { FILES_MODULE_ID, PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { APP_MODULES } from "./appModuleCatalog.js";

/**
 * `" FOR SHARE"` makes the expression lock the switch row it reads until the transaction ends, so a `PATCH` that
 * disables the app module waits for the transaction that read it as enabled. `""` reads without a lock.
 */
export type AppModuleSwitchLock = "" | " FOR SHARE";

/** Only catalog and module constants reach this, never a request value, so doubling the quote is all the quoting needed. */
export function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * A boolean SQL expression: true when the database aliased `databaseAlias` is *closed*, i.e. its `owner_module_id`
 * belongs to a catalog app module whose `tenant_app_modules` row is absent or off. A database of no app module is
 * never closed. Both arguments are module constants, never values.
 */
export function appModuleClosedSql(databaseAlias: string, lock: AppModuleSwitchLock): string {
  const branches = APP_MODULES.map(
    ({ key, databaseModuleIds }) =>
      `WHEN ${databaseAlias}.owner_module_id IN (${databaseModuleIds.map(sqlLiteral).join(", ")})
        THEN NOT COALESCE((SELECT m.enabled FROM tenant_app_modules m
          WHERE m.tenant_id = ${databaseAlias}.tenant_id AND m.module_key = ${sqlLiteral(key)}${lock}), false)`,
  );
  return `(CASE ${branches.join("\n        ")} ELSE false END)`;
}

/**
 * Locks `FOR SHARE`, in `module_key` order, every switch row of the tenant that owns `databaseId`, when an app module
 * owns that database. `setAppModules` takes the rows it changes `FOR UPDATE` in the same order, so a transaction that
 * checks the databases of several app modules one after the other, in whatever order the call names them, cannot wait
 * on a `PATCH` that names several keys in a cycle. A database of no app module locks nothing. Catalog constants and
 * one bound id only.
 */
export async function lockAppModuleSwitchesOfDatabase(client: PoolClient, databaseId: string): Promise<void> {
  const ownerModuleIds = APP_MODULES.flatMap(({ databaseModuleIds }) => databaseModuleIds).map(sqlLiteral);
  await client.query(
    `SELECT m.module_key FROM tenant_app_modules m
      WHERE m.tenant_id = (SELECT d.tenant_id FROM databases d
                            WHERE d.id = $1 AND d.owner_module_id IN (${ownerModuleIds.join(", ")}))
      ORDER BY m.module_key FOR SHARE`,
    [databaseId],
  );
}

interface DatabaseIdRow {
  id: string;
}

/**
 * Locks `FOR SHARE`, in `module_key` order and in one statement, every switch row of the tenant, and holds them until the
 * transaction ends, as `lockAppModuleSwitchesOfDatabase` does for the rows of one database's tenant. A write that must
 * not land on a closed target calls it before the statement that decides: a `PATCH /api/app-modules` that disables the
 * app module waits for the transaction, and a transaction that starts after the `PATCH` committed sees the switch off.
 * The locking expression alone would take each row as the scan of `databases` reaches a database of its app module, in
 * no order, and could wait on a `PATCH` naming several keys in a cycle.
 */
export async function lockAppModuleSwitches(client: Queryable): Promise<void> {
  // The tenant is the connection's: row-level security leaves the rows of one tenant, and a pool that sees several
  // takes them tenant by tenant, in the same key order within each.
  await client.query("SELECT m.module_key FROM tenant_app_modules m ORDER BY m.tenant_id, m.module_key FOR SHARE");
}

/**
 * The ids of the tenant's closed databases, archived ones included. With `" FOR SHARE"` it first locks every switch
 * row of the tenant (`lockAppModuleSwitches`) and only then reads.
 */
export async function listClosedAppModuleDatabaseIds(
  client: PoolClient,
  { lock }: { lock: AppModuleSwitchLock },
): Promise<ReadonlySet<string>> {
  if (lock === " FOR SHARE") await lockAppModuleSwitches(client);
  const { rows } = await client.query<DatabaseIdRow>(
    `SELECT d.id FROM databases d WHERE ${appModuleClosedSql("d", lock)}`,
  );
  return new Set(rows.map((row) => row.id));
}

/**
 * A relation property of an open database whose target database is closed. Such a property does not exist for a
 * reader the closed databases are hidden from: it is left out of schemas and item values.
 */
export function pointsIntoClosedDatabase(
  property: Pick<PropertyRow, "type" | "config">,
  closedDatabaseIds: ReadonlySet<string>,
): boolean {
  const target = property.config.targetDatabaseId;
  return property.type === "relation" && typeof target === "string" && closedDatabaseIds.has(target);
}

/**
 * What a reader the closed databases are hidden from may list: `properties` without the relation properties that
 * `pointsIntoClosedDatabase`. Not locked, as the other listings: the point check guards the data.
 */
export async function leaveOutClosedRelationProperties<T extends Pick<PropertyRow, "type" | "config">>(
  client: PoolClient,
  properties: T[],
): Promise<T[]> {
  if (!properties.some((property) => property.type === "relation")) return properties;
  const closedDatabaseIds = await listClosedAppModuleDatabaseIds(client, { lock: "" });
  return closedDatabaseIds.size === 0
    ? properties
    : properties.filter((property) => !pointsIntoClosedDatabase(property, closedDatabaseIds));
}

/** The system databases whose items hide with an app module when every live link of one leads to a closed database. */
const LINK_ONLY_SATELLITE_MODULE_IDS: readonly string[] = [FILES_MODULE_ID, INBOX_MODULE_ID];

/**
 * A boolean SQL expression: true when the item `ref` is a *satellite* of a disabled app module, an item of an open
 * database that exists only for it. That is the system project that owns a closed database
 * (`databases.owner_project_item_id`), or an item of the Files or Inbox database with at least one live relation edge
 * whose every live edge leads to a live item of a closed database. An edge is live while the item at its other end is
 * not trashed. The rule is not transitive: one live edge to an item of an open database keeps the item visible, and an
 * item without live edges is visible.
 *
 * `ref` holds column expressions written by the caller (`items.id`, `i.database_id`), never values. Binds its own value
 * into `params`, which already holds every earlier one. Reads the switches without a lock, as the listings it filters
 * do; the point reads and the write guard hold them (`isAppModuleSatellite`).
 */
export function appModuleSatelliteHiddenSql(params: unknown[], ref: { itemId: string; databaseId: string }): string {
  params.push(LINK_ONLY_SATELLITE_MODULE_IDS);
  const linkOnlyModules = `$${params.length}`;
  return `(EXISTS (SELECT 1 FROM databases sat_owned_db
              WHERE sat_owned_db.owner_project_item_id = ${ref.itemId} AND ${appModuleClosedSql("sat_owned_db", "")})
    OR (${ref.databaseId} IN (SELECT sat_scope_db.id FROM databases sat_scope_db
                               WHERE sat_scope_db.system AND sat_scope_db.owner_module_id = ANY(${linkOnlyModules}::text[]))
        AND COALESCE((SELECT bool_and(${appModuleClosedSql("sat_other_db", "")})
                        FROM item_relations sat_edge
                        JOIN items sat_other ON sat_other.id = CASE WHEN sat_edge.item_a = ${ref.itemId}
                                                                    THEN sat_edge.item_b ELSE sat_edge.item_a END
                                            AND sat_other.deleted_at IS NULL
                        JOIN databases sat_other_db ON sat_other_db.id = sat_other.database_id
                       WHERE sat_edge.item_a = ${ref.itemId} OR sat_edge.item_b = ${ref.itemId}), false)))`;
}

/**
 * The SQL that `build` returns, with each parameter it bound into the list it was given written in as a literal. For a
 * fragment that is spliced into a statement whose parameters are fixed, such as the condition of a notification, built
 * from the builders that bind their module ids (`appModuleSatelliteHiddenSql`, `itemUnderAppModuleSatelliteSql`). Only a
 * list of module ids, which is all they bind, is written in; any other value throws.
 */
export function withoutBoundParameters(build: (params: unknown[]) => string): string {
  const params: unknown[] = [];
  return build(params).replace(/\$(\d+)/g, (_match, position: string) => {
    const value = params[Number(position) - 1];
    if (!Array.isArray(value) || !value.every((entry): entry is string => typeof entry === "string")) {
      throw new Error(`The parameter $${position} is not a list of module ids, so it cannot be written into the SQL`);
    }
    return `ARRAY[${value.map(sqlLiteral).join(", ")}]`;
  });
}

interface ItemIdRow {
  id: string;
}

/** The ids among `itemIds` of items that are satellites of a disabled app module (`appModuleSatelliteHiddenSql`). */
export async function listAppModuleSatelliteIds(
  client: PoolClient,
  itemIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (itemIds.length === 0) return new Set();
  const params: unknown[] = [itemIds];
  const hidden = appModuleSatelliteHiddenSql(params, { itemId: "i.id", databaseId: "i.database_id" });
  const { rows } = await client.query<ItemIdRow>(
    `SELECT i.id FROM items i WHERE i.id = ANY($1::uuid[]) AND ${hidden}`,
    params,
  );
  return new Set(rows.map((row) => row.id));
}

/**
 * Whether the item is a satellite of a disabled app module; an item that does not exist is not. For the point reads and
 * the write guard, so it first takes the switch rows `FOR SHARE` as `lockAppModuleSwitchesOfItem` says, which makes a
 * `PATCH /api/app-modules` that disables the app module wait for the transaction that decided "not a satellite", and a
 * transaction that starts after the `PATCH` committed see the switch off. The listings read the switches without a
 * lock (`appModuleSatelliteHiddenSql`).
 */
export async function isAppModuleSatellite(client: PoolClient, itemId: string): Promise<boolean> {
  await lockAppModuleSwitchesOfItem(client, itemId);
  const params: unknown[] = [itemId];
  const hidden = appModuleSatelliteHiddenSql(params, { itemId: "i.id", databaseId: "i.database_id" });
  const { rows } = await client.query<ItemIdRow>(`SELECT i.id FROM items i WHERE i.id = $1 AND ${hidden}`, params);
  return rows.length > 0;
}

/**
 * Locks `FOR SHARE`, in `module_key` order, every switch row of the tenant that owns `itemId`, when the item can be a
 * satellite: it lies in the Projects, Files or Inbox database. `lockAppModuleSwitchesOfDatabase` takes them the same
 * way for a database an app module owns. An item of another database locks nothing. Catalog constants and one bound
 * id only.
 */
async function lockAppModuleSwitchesOfItem(client: PoolClient, itemId: string): Promise<void> {
  await client.query(
    `SELECT m.module_key FROM tenant_app_modules m
      WHERE m.tenant_id = (SELECT d.tenant_id FROM items i JOIN databases d ON d.id = i.database_id
                            WHERE i.id = $1 AND d.system AND d.owner_module_id = ANY($2::text[]))
      ORDER BY m.module_key FOR SHARE`,
    [itemId, [PROJECTS_MODULE_ID, ...LINK_ONLY_SATELLITE_MODULE_IDS]],
  );
}
