import type { Queryable } from "../db/pool.js";
import { closedProjectHeartbeatSql, onItemEventDatabaseIdSql } from "../scheduler/closedAppModuleHeartbeats.js";
import { appModuleClosedSql, databaseClosedSql, sqlLiteral, uuidOrNullSql } from "./closedAppModuleDatabases.js";
import { itemInClosedScopeWithSql } from "./closedItemPaths.js";

// An approval request names what its operation would change, and its description, its notification and its counts tell
// of it: "delete Soup", "archive Recipes". While the app module that owns the item or the database is off the request
// is kept and nobody is told of it; enabling the app module shows it again.
//
// What a request names is read from four places that the code which creates the request writes: the
// `resource_snapshot` (a kind and the id of the resource of that kind), the ids in `payload.canonicalInput` of a
// generic operation, the typed arguments of a heartbeat tool in `payload.args`, and the databases stored with the
// request when it was created (`database_ids`), which outlive a property or a view the approved operation deleted. The
// request of an external `/mcp` tool, of another module tool and of a mail send names nothing the gate can read, so it
// is never closed.

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
const DATABASE_SNAPSHOT_KINDS = ["database_archive"];
const PROPERTY_SNAPSHOT_KINDS = ["property_delete"];
const VIEW_SNAPSHOT_KINDS = ["view_delete"];

/** The keys of `canonicalInput` that hold an item id, a database id, a property id and a view id. */
const INPUT_ITEM_KEYS = ["itemId", "callerItemId", "targetItemId"];
const INPUT_DATABASE_KEYS = ["databaseId"];
const INPUT_PROPERTY_KEYS = ["propertyId", "relationPropertyId"];
const INPUT_VIEW_KEYS = ["viewId"];

/**
 * The heartbeat write tools (`heartbeat.create`, `heartbeat.update`, `heartbeat.setEnabled`) and the argument of each
 * that names something: the project a heartbeat is created in, the heartbeat that is changed, and the rule that may
 * fire on the items of a database. Their arguments are typed (`heartbeatWriteAgentTools.ts`).
 */
const HEARTBEAT_PROJECT_TOOLS = ["heartbeat.create"];
const HEARTBEAT_ID_TOOLS = ["heartbeat.update", "heartbeat.setEnabled"];
const HEARTBEAT_RULE_TOOLS = ["heartbeat.create", "heartbeat.update"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The ids `record` holds under `keys`, those that are UUIDs; a value of another shape names nothing. */
function uuidsOf(record: unknown, keys: readonly string[]): string[] {
  if (!isRecord(record)) return [];
  return keys.flatMap((key) => {
    const value = record[key];
    return typeof value === "string" && UUID_SHAPE.test(value) ? [value] : [];
  });
}

interface NamedResources {
  items: string[];
  databases: string[];
  properties: string[];
  views: string[];
}

/** What a request names that a `databases` row owns: read from its snapshot and the ids of its generic operation. */
function resourcesNamedBy(request: {
  payload: unknown;
  resourceSnapshot: { kind: string; resourceId: string };
}): NamedResources {
  const { kind, resourceId } = request.resourceSnapshot;
  const snapshot = (kinds: readonly string[]) =>
    kinds.includes(kind) && UUID_SHAPE.test(resourceId) ? [resourceId] : [];
  const input = isRecord(request.payload) ? request.payload.canonicalInput : undefined;
  return {
    items: [...snapshot(ITEM_SNAPSHOT_KINDS), ...uuidsOf(input, INPUT_ITEM_KEYS)],
    databases: [...snapshot(DATABASE_SNAPSHOT_KINDS), ...uuidsOf(input, INPUT_DATABASE_KEYS)],
    properties: [...snapshot(PROPERTY_SNAPSHOT_KINDS), ...uuidsOf(input, INPUT_PROPERTY_KEYS)],
    views: [...snapshot(VIEW_SNAPSHOT_KINDS), ...uuidsOf(input, INPUT_VIEW_KEYS)],
  };
}

interface DatabaseIdRow {
  id: string;
}

/**
 * The ids of the databases a request names, to be stored with it (`approval_requests.database_ids`): the database of
 * each item, property and view its operation names, the database it archives, and the database a relation property
 * among them points into. Read when the request is created, while what it names still exists, so that the request
 * stays closed after the operation deleted the property or the view, or the item was purged.
 */
export async function listDatabaseIdsNamedByApprovalRequest(
  client: Queryable,
  request: { payload: unknown; resourceSnapshot: { kind: string; resourceId: string } },
): Promise<string[]> {
  const named = resourcesNamedBy(request);
  if (named.items.length + named.databases.length + named.properties.length + named.views.length === 0) return [];
  const { rows } = await client.query<DatabaseIdRow>(
    `SELECT DISTINCT named.id FROM (
       SELECT i.database_id AS id FROM items i WHERE i.id = ANY($1::uuid[])
       UNION ALL SELECT d.id FROM databases d WHERE d.id = ANY($2::uuid[])
       UNION ALL SELECT p.database_id FROM properties p WHERE p.id = ANY($3::uuid[])
       UNION ALL SELECT ${uuidOrNullSql("(p.config ->> 'targetDatabaseId')")} FROM properties p
                  WHERE p.id = ANY($3::uuid[]) AND p.type = 'relation'
       UNION ALL SELECT v.database_id FROM views v WHERE v.id = ANY($4::uuid[])
     ) named WHERE named.id IS NOT NULL`,
    [named.items, named.databases, named.properties, named.views],
  );
  return rows.map((row) => row.id);
}

/**
 * A boolean SQL expression: true when the `approval_requests` row aliased `requestAlias` names an item that a disabled
 * app module hides (the scope `itemInClosedScopeWithSql` decides: an item of a database a disabled app module owns, an
 * item under one, a satellite or an item under a satellite), a closed database (`databaseClosedSql`: a database it
 * archives, or the database of an item, property or view it names, or one a relation property it names points into:
 * `database_ids`, kept after the property or the view is deleted; or the database the rule of a heartbeat tool names,
 * or the rule of the heartbeat that tool changes), or the project of a heartbeat that tool changes when a disabled app
 * module owns a database of it (`closedProjectHeartbeatSql`). A request that names none of them, or a snapshot or input
 * that holds no id, is never closed. A trashed item still closes it; a purged item closes it by its database, not by
 * the walk above it. A request decided before is closed the same way as one that is pending.
 *
 * It binds no parameter, so it is spliced into a statement whatever its parameters are. `requestAlias` is a table alias
 * written by the caller (`ar`, or `approval_requests` itself), never taken from a request. Reads the switches without a
 * lock, as the listings do; `decideApprovalRequest` takes them `FOR SHARE` first.
 *
 * The named databases are tested by one `databaseClosedSql`: it is large, and this expression is spliced into every
 * notification query.
 */
export function approvalRequestClosedSql(requestAlias: string): string {
  const snapshotId = (kinds: readonly string[]) =>
    uuidOrNullSql(
      `(CASE WHEN ${requestAlias}.resource_snapshot ->> 'kind' IN (${kinds.map(sqlLiteral).join(", ")})
         THEN ${requestAlias}.resource_snapshot ->> 'resourceId' END)`,
    );
  const inputIds = (keys: readonly string[]) =>
    keys.map((key) => uuidOrNullSql(`(${requestAlias}.payload -> 'canonicalInput' ->> ${sqlLiteral(key)})`));
  const toolArgs = (tools: readonly string[]) =>
    `${requestAlias}.payload ->> 'moduleToolName' IN (${tools.map(sqlLiteral).join(", ")})`;
  const toolArgId = (tools: readonly string[], key: string) =>
    uuidOrNullSql(`(CASE WHEN ${toolArgs(tools)} THEN ${requestAlias}.payload -> 'args' ->> ${sqlLiteral(key)} END)`);
  const namedItemIds = [
    snapshotId(ITEM_SNAPSHOT_KINDS),
    ...inputIds(INPUT_ITEM_KEYS),
    toolArgId(HEARTBEAT_PROJECT_TOOLS, "projectItemId"),
  ].join(", ");
  const rule = `(CASE WHEN ${toolArgs(HEARTBEAT_RULE_TOOLS)} AND jsonb_typeof(${requestAlias}.payload -> 'args' -> 'rule') = 'object'
                   THEN ${requestAlias}.payload -> 'args' -> 'rule' END)`;

  // The named items are looked up first, in a subquery that `OFFSET 0` keeps whole. Under row-level security Postgres 16
  // does not take the list as the index condition of `named_item.id IN (...)`: it reads the payload again for every item
  // of the tenant. Merged into the outer query, the lookup can come after the test of whether an item is hidden, which
  // then runs for every item of the tenant.
  const itemHidden = itemInClosedScopeWithSql("named_item", appModuleClosedSql("named_item_database", ""));
  const storedHeartbeatId = toolArgId(HEARTBEAT_ID_TOOLS, "heartbeatId");
  // Every database the request names is tested by one `databaseClosedSql`, which is large: the stored ones, the one the
  // rule of a heartbeat tool names, and the one the rule of the heartbeat that tool changes names.
  return `(
    EXISTS (SELECT 1 FROM (SELECT item.id, item.database_id, item.properties
                             FROM unnest(ARRAY[${namedItemIds}]::uuid[]) AS named(id)
                             JOIN items item ON item.id = named.id
                            WHERE item.tenant_id = ${requestAlias}.tenant_id
                           OFFSET 0) named_item
              JOIN databases named_item_database ON named_item_database.id = named_item.database_id
             WHERE ${itemHidden})
    OR EXISTS (SELECT 1 FROM databases named_database
                WHERE (named_database.id = ANY(${requestAlias}.database_ids)
                       OR named_database.id::text = ${onItemEventDatabaseIdSql(rule)}
                       OR named_database.id::text IN (
                            SELECT ${onItemEventDatabaseIdSql("stored_heartbeat.rule")} FROM project_heartbeats stored_heartbeat
                             WHERE stored_heartbeat.tenant_id = ${requestAlias}.tenant_id
                               AND stored_heartbeat.id = ${storedHeartbeatId}))
                  AND ${databaseClosedSql("named_database", "")})
    OR EXISTS (SELECT 1 FROM project_heartbeats named_heartbeat
                WHERE named_heartbeat.tenant_id = ${requestAlias}.tenant_id
                  AND named_heartbeat.id = ${storedHeartbeatId}
                  AND ${closedProjectHeartbeatSql("named_heartbeat")})
  )`;
}
