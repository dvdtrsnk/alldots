import type { PoolClient } from "pg";
import type { Queryable } from "../db/pool.js";
import type { PropertyRow } from "../types.js";
import { INBOX_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { PAGES_MODULE_ID } from "../seed/pagesModuleKey.js";
import { FILES_MODULE_ID, PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { APP_MODULES, APP_MODULES_WITH_DATABASES } from "./appModuleCatalog.js";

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
 * A boolean SQL expression: true when the database aliased `databaseAlias` is owned by a disabled app module, i.e. its
 * `owner_module_id` belongs to a catalog app module whose `tenant_app_modules` row is absent or off. A database of no
 * app module is never true here, and an app module that owns no database closes nothing. What hangs under such a
 * database is not (`databaseClosedSql` adds it). Both arguments are module constants, never values.
 *
 * The switch is read by one subquery, not one per app module: statements repeat this expression, and Postgres plans each
 * subquery of each repetition.
 */
export function appModuleClosedSql(databaseAlias: string, lock: AppModuleSwitchLock): string {
  const moduleIds = APP_MODULES_WITH_DATABASES.flatMap(({ databaseModuleIds }) => databaseModuleIds);
  const keyBranches = APP_MODULES_WITH_DATABASES.map(
    ({ key, databaseModuleIds }) =>
      `WHEN ${databaseAlias}.owner_module_id IN (${databaseModuleIds.map(sqlLiteral).join(", ")}) THEN ${sqlLiteral(key)}`,
  );
  return `(CASE WHEN ${databaseAlias}.owner_module_id IN (${moduleIds.map(sqlLiteral).join(", ")})
        THEN NOT COALESCE((SELECT m.enabled FROM tenant_app_modules m
          WHERE m.tenant_id = ${databaseAlias}.tenant_id
            AND m.module_key = CASE ${keyBranches.join(" ")} END${lock}), false)
        ELSE false END)`;
}

// Some items of an open database exist only because of an item above them: a Pages subpage hangs under its host item
// (the `parentItemId` property), and an item of an inline database hangs under the item that owns the database
// (`databases.parent_item_id`). Such an object belongs to whatever its host belongs to. A host is hidden when it lies in
// a database a disabled app module owns, hangs under one, is a satellite, or hangs under a satellite; whatever hangs
// under a hidden host is hidden with it, however deep. This is the walk `getItemPath` and `assertReaderItemPathAccess`
// make, in SQL. The tests of a host below read the switches without a lock: a caller that decides a write takes them
// `FOR SHARE` first (`lockAppModuleSwitchesOfDatabase`, `isAppModuleSatellite`, `listClosedAppModuleDatabaseIds`).

/** The longest chain of pages and inline databases the walk follows; a longer one is cut there. */
const MAX_ITEM_PATH_LENGTH = 1000;

/**
 * The UUID the text `expression` holds, or NULL when it is NULL or not a UUID (never fails the cast). `expression`
 * is SQL written by this code, never taken from a request.
 */
export function uuidOrNullSql(expression: string): string {
  return `CASE WHEN ${expression} ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN ${expression}::uuid END`;
}

/**
 * The item id a `parentItemId` property names, or NULL when absent or not a UUID (never fails the cast). `expression`
 * is SQL written by this code, never taken from a request.
 */
export function parentItemIdSql(expression: string): string {
  return uuidOrNullSql(`(${expression} ->> 'parentItemId')`);
}

/**
 * The `WITH RECURSIVE walk(id, database_id, properties, depth, seen)` clause that lists the item aliased `itemAlias`
 * at depth 0 and every item above it, one row each: the host of a Pages subpage, the item that owns the inline
 * database an item lies in, and so on up. The walk goes up through trashed items like live ones and stops at an item
 * with nothing above it, a missing ancestor or a cycle. `itemAlias` is a table alias written by the caller (`i`),
 * never a request value.
 *
 * The id of the item above is computed in a subquery that `OFFSET 0` keeps from being merged into the join: under
 * row-level security the expression itself is no index condition, and each step would read every item of the tenant.
 */
function itemAncestorWalkSql(itemAlias: string): string {
  return `WITH RECURSIVE walk(id, database_id, properties, depth, seen) AS (
      SELECT ${itemAlias}.id, ${itemAlias}.database_id, ${itemAlias}.properties, 0, ARRAY[${itemAlias}.id]
      UNION ALL
      SELECT above.id, above.database_id, above.properties, walked.depth + 1, walked.seen || above.id
        FROM walk walked
        JOIN databases walked_database ON walked_database.id = walked.database_id
       CROSS JOIN LATERAL (SELECT CASE
               WHEN walked_database.system AND walked_database.owner_module_id = ${sqlLiteral(PAGES_MODULE_ID)}
               THEN ${parentItemIdSql("walked.properties")}
               ELSE walked_database.parent_item_id
             END AS id OFFSET 0) parent
        JOIN items above ON above.id = parent.id
       WHERE walked.depth < ${MAX_ITEM_PATH_LENGTH} AND above.id <> ALL(walked.seen)
    )`;
}

/**
 * A boolean SQL expression: true when a database *above* the item aliased `itemAlias` is owned by a disabled app module
 * (`appModuleClosedSql`), which makes the item closed although its own database is open. The item's own database is
 * not tested here. The walk goes up through trashed items like live ones, stops at an item with nothing above it, a
 * missing ancestor or a cycle. `itemAlias` is a table alias written by the caller (`i`), never a request value.
 */
export function itemUnderClosedDatabaseSql(itemAlias: string): string {
  return `EXISTS (
    ${itemAncestorWalkSql(itemAlias)}
    SELECT 1 FROM walk
      JOIN databases walk_database ON walk_database.id = walk.database_id
     WHERE walk.depth > 0 AND ${appModuleClosedSql("walk_database", "")}
  )`;
}

/**
 * A boolean SQL expression: true when the project with id `projectIdSql` is the system project of a database a disabled
 * app module owns (`databases.owner_project_item_id`), which makes the project a satellite of the app module.
 * `projectIdSql` is SQL written by the caller (a column expression), never a request value. A NULL or unknown id is not
 * such a project. The switches are read without a lock.
 */
export function projectOwnsClosedDatabaseSql(projectIdSql: string): string {
  return `EXISTS (SELECT 1 FROM databases owned_db
              WHERE owned_db.owner_project_item_id = ${projectIdSql} AND ${appModuleClosedSql("owned_db", "")})`;
}

/** The system databases whose items hide with an app module when every live link of one leads to a closed database. */
const LINK_ONLY_SATELLITE_MODULE_IDS: readonly string[] = [FILES_MODULE_ID, INBOX_MODULE_ID];

/** The two column expressions that name an item in a statement, written by the caller, never request values. */
export interface ItemColumns {
  itemId: string;
  databaseId: string;
}

/**
 * A boolean SQL expression: true when the item `ref` exists for a disabled app module alone: the system project that
 * owns a database of one (`databases.owner_project_item_id`), or an item of the Files or Inbox database with at least
 * one live relation edge whose every live edge leads to a live item that lies in a database a disabled app module
 * owns or under one: an item of such a database, an item of an inline database that hangs under an item of it, a
 * Pages subpage of such an item, however deep (`itemUnderClosedDatabaseSql`). An edge is live while the item at its
 * other end is not trashed. The rule is not transitive: one live edge to an item of an open database keeps the item
 * visible, and so does an edge to an item that is hidden only because it is a satellite or hangs under one (that
 * would make the rule recurse into itself), and an item without live edges is visible. What hangs under such an item
 * is not covered here (`itemUnderAppModuleSatelliteSql`, `appModuleSatelliteHiddenSql`). `ref` holds column
 * expressions written by the caller (`items.id`, `i.database_id`), never values.
 */
export function satelliteOfClosedDatabaseSql(ref: ItemColumns): string {
  const linkOnlyModules = `ARRAY[${LINK_ONLY_SATELLITE_MODULE_IDS.map(sqlLiteral).join(", ")}]::text[]`;
  return `(${projectOwnsClosedDatabaseSql(ref.itemId)}
    OR (${ref.databaseId} IN (SELECT sat_scope_db.id FROM databases sat_scope_db
                               WHERE sat_scope_db.system AND sat_scope_db.owner_module_id = ANY(${linkOnlyModules}))
        AND COALESCE((SELECT bool_and(${appModuleClosedSql("sat_other_db", "")}
                                      OR (${someAppModuleDatabaseClosedSql()} AND ${itemUnderClosedDatabaseSql("sat_other")}))
                        FROM item_relations sat_edge
                        JOIN items sat_other ON sat_other.id = CASE WHEN sat_edge.item_a = ${ref.itemId}
                                                                    THEN sat_edge.item_b ELSE sat_edge.item_a END
                                            AND sat_other.deleted_at IS NULL
                        JOIN databases sat_other_db ON sat_other_db.id = sat_other.database_id
                       WHERE sat_edge.item_a = ${ref.itemId} OR sat_edge.item_b = ${ref.itemId}), false)))`;
}

/**
 * A boolean SQL expression: true when an item *above* the item aliased `itemAlias` is a satellite of a disabled app
 * module (`satelliteOfClosedDatabaseSql`), which hides the item with it although neither its own database nor a
 * database above it is owned by one: a Pages subpage hosted by the system project of a closed database or by a Files
 * item linked only to a closed one, however deep, and an item of an inline database that such an item owns. The item
 * itself is not tested here. The walk is that of `itemUnderClosedDatabaseSql`. `itemAlias` is a table alias written by
 * the caller (`i`), never a request value.
 */
export function itemUnderAppModuleSatelliteSql(itemAlias: string): string {
  const satellite = satelliteOfClosedDatabaseSql({ itemId: "walk.id", databaseId: "walk.database_id" });
  return `EXISTS (
    ${itemAncestorWalkSql(itemAlias)}
    SELECT 1 FROM walk WHERE walk.depth > 0 AND ${satellite}
  )`;
}

/**
 * A boolean SQL expression, uncorrelated so a statement evaluates it once: true when some database of the tenant is
 * owned by a disabled app module. Nothing can hang under a hidden item while none is, because a satellite exists only
 * for one, so a test that needs the walk asks this first.
 */
function someAppModuleDatabaseClosedSql(): string {
  return `EXISTS (SELECT 1 FROM databases any_closed_db WHERE ${appModuleClosedSql("any_closed_db", "")})`;
}

/**
 * A boolean SQL expression: true when the database aliased `databaseAlias` is an inline database that hangs under an
 * item a disabled app module hides: its owner item (`databases.parent_item_id`) lies in a database a disabled app module
 * owns, under one, is a satellite, or lies under a satellite. Such a database belongs to its owner item as the items
 * of an inline database do (`itemUnderClosedDatabaseSql`), live or archived. A database without an owner item is not
 * tested. `databaseAlias` is a table alias written by the caller, never a request value.
 */
export function databaseUnderClosedHostSql(databaseAlias: string): string {
  return `EXISTS (
    SELECT 1 FROM items host JOIN databases host_database ON host_database.id = host.database_id
     WHERE host.id = ${databaseAlias}.parent_item_id
       AND (${appModuleClosedSql("host_database", "")} OR ${itemUnderClosedDatabaseSql("host")}
            OR ${satelliteOfClosedDatabaseSql({ itemId: "host.id", databaseId: "host.database_id" })}
            OR ${itemUnderAppModuleSatelliteSql("host")})
  )`;
}

/**
 * A boolean SQL expression: true when the database aliased `databaseAlias` is *closed*: a disabled app module owns it
 * (`appModuleClosedSql`) or it is an inline database that hangs under an item one hides
 * (`databaseUnderClosedHostSql`). A closed database is `none` for every reader. `lock` also locks the switch rows the
 * owner test reads; the host test reads them without a lock, so a caller that decides a write takes the tenant's rows
 * first (`lockAppModuleSwitchesOfDatabase`). `databaseAlias` is a table alias written by the caller, and both arguments
 * are module constants, never values.
 */
export function databaseClosedSql(databaseAlias: string, lock: AppModuleSwitchLock): string {
  return `(${appModuleClosedSql(databaseAlias, lock)}
    OR (${databaseAlias}.parent_item_id IS NOT NULL AND ${someAppModuleDatabaseClosedSql()}
        AND ${databaseUnderClosedHostSql(databaseAlias)}))`;
}

/**
 * A boolean SQL expression: true when the item `ref` is a Pages subpage that hangs under a host a disabled app module
 * hides: a host that lies in a database it owns or under one, a satellite, or a host under a satellite. An item of an
 * inline database is not tested: its database is closed (`databaseClosedSql`) and every read of it asks that first.
 */
function pageUnderHiddenHostSql(ref: ItemColumns): string {
  return `(${ref.databaseId} IN (SELECT pages_db.id FROM databases pages_db
                                  WHERE pages_db.system AND pages_db.owner_module_id = ${sqlLiteral(PAGES_MODULE_ID)})
    AND ${someAppModuleDatabaseClosedSql()}
    AND EXISTS (SELECT 1 FROM items page_item
                 WHERE page_item.id = ${ref.itemId}
                   AND (${itemUnderClosedDatabaseSql("page_item")} OR ${itemUnderAppModuleSatelliteSql("page_item")})))`;
}

/**
 * A boolean SQL expression: true when the item `ref` is a *satellite* of a disabled app module, an item of an open
 * database that exists only for it, and is hidden with it. That is what `satelliteOfClosedDatabaseSql` says (the system
 * project that owns a closed database, a Files or Inbox item that only closed databases link to) and a Pages subpage
 * that hangs under a hidden host (`pageUnderHiddenHostSql`).
 *
 * `ref` holds column expressions written by the caller (`items.id`, `i.database_id`), never values. Reads the switches
 * without a lock, as the listings it filters do; the point reads and the write guard hold them (`isAppModuleSatellite`).
 */
export function appModuleSatelliteHiddenSql(ref: ItemColumns): string {
  return `(${satelliteOfClosedDatabaseSql(ref)} OR ${pageUnderHiddenHostSql(ref)})`;
}

/**
 * Locks `FOR SHARE`, in `module_key` order, every switch row of the tenant that owns `databaseId`, when an app module
 * owns that database or it is an inline database (one that can hang under an item an app module hides).
 * `setAppModules` takes the rows it changes `FOR UPDATE` in the same order, so a transaction that checks the databases
 * of several app modules one after the other, in whatever order the call names them, cannot wait on a `PATCH` that
 * names several keys in a cycle. Any other database locks nothing. Catalog constants and one bound id only.
 */
export async function lockAppModuleSwitchesOfDatabase(client: PoolClient, databaseId: string): Promise<void> {
  const ownerModuleIds = APP_MODULES.flatMap(({ databaseModuleIds }) => databaseModuleIds).map(sqlLiteral);
  await client.query(
    `SELECT m.module_key FROM tenant_app_modules m
      WHERE m.tenant_id = (SELECT d.tenant_id FROM databases d
                            WHERE d.id = $1
                              AND (d.owner_module_id IN (${ownerModuleIds.join(", ")}) OR d.parent_item_id IS NOT NULL))
      ORDER BY m.module_key FOR SHARE`,
    [databaseId],
  );
}

/**
 * Locks `FOR SHARE`, in `module_key` order and in one statement, every switch row of the tenant, and holds them until the
 * transaction ends, as `lockAppModuleSwitchesOfDatabase` does for the rows of one database's tenant. A write that must
 * not land on a closed target calls it before the statement that decides, and so does a caller whose answer reaches the
 * person and depends on which app modules are on although no database names the app module (the upload dedup, the Inbox
 * step that files an attachment, the decision of an approval request): a `PATCH /api/app-modules` that disables the app
 * module waits for the transaction, and a transaction that starts after the `PATCH` committed sees the switch off. The
 * locking expression alone would take each row as the scan of `databases` reaches a database of its app module, in no
 * order, and could wait on a `PATCH` naming several keys in a cycle.
 */
export async function lockAppModuleSwitches(client: Queryable): Promise<void> {
  // The tenant is the connection's: row-level security leaves the rows of one tenant, and a pool that sees several
  // takes them tenant by tenant, in the same key order within each.
  await client.query("SELECT m.module_key FROM tenant_app_modules m ORDER BY m.tenant_id, m.module_key FOR SHARE");
}

interface DatabaseIdRow {
  id: string;
}

/**
 * The ids of the tenant's closed databases (`databaseClosedSql`), archived ones included. With `" FOR SHARE"` it first
 * locks every switch row of the tenant (`lockAppModuleSwitches`) and only then reads.
 */
export async function listClosedAppModuleDatabaseIds(
  client: PoolClient,
  { lock }: { lock: AppModuleSwitchLock },
): Promise<ReadonlySet<string>> {
  if (lock === " FOR SHARE") await lockAppModuleSwitches(client);
  const { rows } = await client.query<DatabaseIdRow>(
    `SELECT d.id FROM databases d WHERE ${databaseClosedSql("d", lock)}`,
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

interface ItemIdRow {
  id: string;
}

/** The ids among `itemIds` of items that are satellites of a disabled app module (`appModuleSatelliteHiddenSql`). */
export async function listAppModuleSatelliteIds(
  client: PoolClient,
  itemIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (itemIds.length === 0) return new Set();
  const hidden = appModuleSatelliteHiddenSql({ itemId: "i.id", databaseId: "i.database_id" });
  const { rows } = await client.query<ItemIdRow>(
    `SELECT i.id FROM items i WHERE i.id = ANY($1::uuid[]) AND ${hidden}`,
    [itemIds],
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
  const hidden = appModuleSatelliteHiddenSql({ itemId: "i.id", databaseId: "i.database_id" });
  const { rows } = await client.query<ItemIdRow>(`SELECT i.id FROM items i WHERE i.id = $1 AND ${hidden}`, [itemId]);
  return rows.length > 0;
}

/**
 * Locks `FOR SHARE`, in `module_key` order, every switch row of the tenant that owns `itemId`, when the item can be a
 * satellite: it lies in the Projects, Files, Inbox or Pages database. `lockAppModuleSwitchesOfDatabase` takes them the
 * same way for a database an app module owns. An item of another database locks nothing. Catalog constants and one
 * bound id only.
 */
async function lockAppModuleSwitchesOfItem(client: PoolClient, itemId: string): Promise<void> {
  await client.query(
    `SELECT m.module_key FROM tenant_app_modules m
      WHERE m.tenant_id = (SELECT d.tenant_id FROM items i JOIN databases d ON d.id = i.database_id
                            WHERE i.id = $1 AND d.system AND d.owner_module_id = ANY($2::text[]))
      ORDER BY m.module_key FOR SHARE`,
    [itemId, [PROJECTS_MODULE_ID, PAGES_MODULE_ID, ...LINK_ONLY_SATELLITE_MODULE_IDS]],
  );
}
