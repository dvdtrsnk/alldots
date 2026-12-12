import type { PoolClient } from "pg";
import type { PropertyRow } from "../types.js";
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
 * The ids of the tenant's closed databases, archived ones included. With `" FOR SHARE"` it first locks every switch
 * row of the tenant, in `module_key` order and in one statement, as `lockAppModuleSwitchesOfDatabase` does, and only
 * then reads. The locking expression alone would take each row as the scan of `databases` reaches a database of its
 * app module, in no order, and could wait on a `PATCH` naming several keys in a cycle.
 */
export async function listClosedAppModuleDatabaseIds(
  client: PoolClient,
  { lock }: { lock: AppModuleSwitchLock },
): Promise<ReadonlySet<string>> {
  if (lock === " FOR SHARE") {
    // The tenant is the connection's: row-level security leaves the rows of one tenant, and a pool that sees several
    // takes them tenant by tenant, in the same key order within each.
    await client.query("SELECT m.module_key FROM tenant_app_modules m ORDER BY m.tenant_id, m.module_key FOR SHARE");
  }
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
