import {
  appModuleClosedSql,
  appModuleSatelliteHiddenSql,
  sqlLiteral,
  withoutBoundParameters,
} from "./closedAppModuleDatabases.js";
import { itemUnderAppModuleSatelliteSql, itemUnderClosedDatabaseSql, uuidOrNullSql } from "./closedItemPaths.js";

// An approval request names what its operation would change, and its description, its notification and its counts tell
// of it: "delete Soup", "archive Recipes". While the app module that owns the item or the database is off the request
// is kept and nobody is told of it; enabling the app module shows it again.
//
// What a request names is read from two places that both the gateway writes: the `resource_snapshot` (a kind and the id
// of the resource of that kind) and, for a generic operation, the ids in `payload.canonicalInput`.

/** The `resource_snapshot` kinds whose `resourceId` is an item (`ResourceSnapshotKind`). */
const ITEM_SNAPSHOT_KINDS = [
  "item_delete",
  "item_patch",
  "link_unlink",
  "relation_put",
  "relation_set",
  "page_replace",
  "page_convert",
];

/** The keys of `canonicalInput` that hold an item id, a database id, a property id and a view id. */
const INPUT_ITEM_KEYS = ["itemId", "callerItemId", "targetItemId"];
const INPUT_DATABASE_KEYS = ["databaseId"];
const INPUT_PROPERTY_KEYS = ["propertyId"];
const INPUT_VIEW_KEYS = ["viewId"];

/**
 * A boolean SQL expression: true when the `approval_requests` row aliased `requestAlias` names an item that a disabled
 * app module hides (an item of a closed database, an item under one, a satellite or an item under a satellite: the
 * scope `itemInClosedScopeSql` decides), a closed database, or a property or a view of one. A request that names none of
 * them, or a snapshot or input that holds no id, is never closed. A trashed item still closes it; an item that was
 * purged is no row to find, so it does not.
 *
 * It binds no parameter, so it is spliced into a statement whatever its parameters are. `requestAlias` is a table alias
 * written by the caller (`ar`, or `approval_requests` itself), never taken from a request. Reads the switches without a
 * lock, as the listings do.
 */
export function approvalRequestClosedSql(requestAlias: string): string {
  const snapshotId = (kinds: readonly string[]) =>
    uuidOrNullSql(
      `(CASE WHEN ${requestAlias}.resource_snapshot ->> 'kind' IN (${kinds.map(sqlLiteral).join(", ")})
         THEN ${requestAlias}.resource_snapshot ->> 'resourceId' END)`,
    );
  const inputIds = (keys: readonly string[]) =>
    keys.map((key) => uuidOrNullSql(`(${requestAlias}.payload -> 'canonicalInput' ->> ${sqlLiteral(key)})`));
  const named = (kinds: readonly string[], keys: readonly string[]) =>
    [snapshotId(kinds), ...inputIds(keys)].join(", ");

  const itemHidden = withoutBoundParameters(
    (params) => `(${appModuleClosedSql("named_item_database", "")}
      OR ${itemUnderClosedDatabaseSql("named_item")}
      OR ${appModuleSatelliteHiddenSql(params, { itemId: "named_item.id", databaseId: "named_item.database_id" })}
      OR ${itemUnderAppModuleSatelliteSql(params, "named_item")})`,
  );
  return `(
    EXISTS (SELECT 1 FROM items named_item
              JOIN databases named_item_database ON named_item_database.id = named_item.database_id
             WHERE named_item.tenant_id = ${requestAlias}.tenant_id
               AND named_item.id IN (${named(ITEM_SNAPSHOT_KINDS, INPUT_ITEM_KEYS)})
               AND ${itemHidden})
    OR EXISTS (SELECT 1 FROM databases named_database
                WHERE named_database.tenant_id = ${requestAlias}.tenant_id
                  AND named_database.id IN (${named(["database_archive"], INPUT_DATABASE_KEYS)})
                  AND ${appModuleClosedSql("named_database", "")})
    OR EXISTS (SELECT 1 FROM properties named_property
                 JOIN databases property_database ON property_database.id = named_property.database_id
                WHERE named_property.tenant_id = ${requestAlias}.tenant_id
                  AND named_property.id IN (${named(["property_delete"], INPUT_PROPERTY_KEYS)})
                  AND ${appModuleClosedSql("property_database", "")})
    OR EXISTS (SELECT 1 FROM views named_view
                 JOIN databases view_database ON view_database.id = named_view.database_id
                WHERE named_view.tenant_id = ${requestAlias}.tenant_id
                  AND named_view.id IN (${named(["view_delete"], INPUT_VIEW_KEYS)})
                  AND ${appModuleClosedSql("view_database", "")})
  )`;
}
