// The read of the collections related to one record: per database, how many live records connect to
// it and the filter that selects them. Nothing here writes.
import type { PoolClient } from "pg";
import {
  assertReaderDatabaseAccess,
  listUnreadableDatabaseIds,
  type DatabaseReader,
} from "../agentGrants/agentDatabaseAccess.js";
import { appModuleSatelliteHiddenSql, isAppModuleSatellite } from "../appModules/closedAppModuleDatabases.js";
import { compareCollections, type CollectionMetadataResolver } from "../manifest/collectionMetadata.js";
import { getProjectTreeDefinitionId, projectSubtreeIdsSql } from "../projects/projectTree.js";
import { THREADS_MODULE_ID } from "../seed/emailModuleKeys.js";
import { COMPANIES_MODULE_ID, PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { DatabaseRow } from "../types.js";
import { compileFilterNode } from "../views/filterCompiler.js";
import { buildFilterProperties } from "../views/filterProperties.js";
import type { FilterNode } from "../views/filterTree.js";
import * as databasesStore from "./databasesStore.js";
import * as itemsStore from "./itemsStore.js";
import * as propertiesStore from "./propertiesStore.js";
import { relatedRowContributorsFor, type RelatedCollectionRow } from "./relatedContributors.js";
import { companyRoutes, projectRoutes, type RelatedRoute, type RelatedRoutes } from "./relatedRoutes.js";

/** What the read needs of the manifests; a resolver that declares no related order declares none. */
export type RelatedResolver = Pick<CollectionMetadataResolver, "resolve" | "relatedOrder">;

export interface RelatedReadOptions {
  /** Whether a project's rows reach the projects below it. Only a project reads differently; false when absent. */
  includeSubprojects?: boolean;
}

interface DirectCollectionRow {
  database_id: string;
  count: number;
  property_keys: string[];
}

/**
 * Records connected through every relation property pointing at the viewed record's database,
 * counted once per database. Side A reads `item_b` from `item_a`, side B the reverse, so a
 * one-directional relation is found from its target side too. A relation with no property on the
 * other side cannot be selected by that database's filter and gives no row. Trashed records do not
 * count; the caller drops archived databases. `liveCondition` adds a condition on the counted record, aliased `live`.
 *
 * `$3` is the Projects tree relation definition when the viewed record is a project, else null. The property
 * on its side A (`subprojects`) is left out: read from a project it finds the project's parent, which is never a
 * related row. `isViewed` is the condition that an edge end is the viewed record: the record itself, or, for a project
 * read through its subtree, the project or any live project below it.
 */
const directCollectionsSql = (liveCondition: string, isViewed: (column: string) => string): string => `
  WITH pointing AS (
    SELECT p.database_id, p.key, rd.id AS definition_id, (rd.property_id_a = p.id) AS is_side_a
    FROM properties p
    JOIN relation_definitions rd ON rd.property_id_a = p.id OR rd.property_id_b = p.id
    WHERE p.type = 'relation' AND p.config ->> 'targetDatabaseId' = $1::text
      AND ($3::uuid IS NULL OR NOT (rd.id = $3::uuid AND rd.property_id_a = p.id))
  ),
  hits AS (
    SELECT pointing.database_id, pointing.key, edge.item_a AS item_id
    FROM pointing
    JOIN item_relations edge ON edge.relation_definition_id = pointing.definition_id AND ${isViewed("edge.item_b")}
    WHERE pointing.is_side_a
    UNION ALL
    SELECT pointing.database_id, pointing.key, edge.item_b AS item_id
    FROM pointing
    JOIN item_relations edge ON edge.relation_definition_id = pointing.definition_id AND ${isViewed("edge.item_a")}
    WHERE NOT pointing.is_side_a
  )
  SELECT hits.database_id::text AS database_id,
         count(DISTINCT hits.item_id)::int AS count,
         array_agg(DISTINCT hits.key ORDER BY hits.key) AS property_keys
  FROM hits
  JOIN items live ON live.database_id = hits.database_id AND live.id = hits.item_id AND live.deleted_at IS NULL
    ${liveCondition}
  GROUP BY hits.database_id`;

/** The viewed record is exactly the edge end. */
const isViewedItself = (column: string): string => `${column} = $2::uuid`;

/**
 * The viewed project, or a live project below it, is the edge end; one uncorrelated walk, evaluated once. For a reader
 * the end is also not a satellite of a disabled app module, which a stored tree may hold although the guard refuses to
 * write one: the reader reads an edge to a satellite as one that does not exist, as the filter
 * `relation_in_project_subtree` does for the row, so the count and what the row selects stay equal.
 */
const isViewedOrBelow =
  (hideSatellites: boolean) =>
  (column: string): string =>
    `${column} = ANY(ARRAY(${projectSubtreeIdsSql(3, 2)}))${
      hideSatellites
        ? ` AND EXISTS (SELECT 1 FROM items sat_end
             WHERE sat_end.tenant_id = app_tenant_default() AND sat_end.id = ${column}
               AND NOT ${appModuleSatelliteHiddenSql({ itemId: "sat_end.id", databaseId: "sat_end.database_id" })})`
        : ""
    }`;

/** Selects the records whose relation holds the viewed record, or, with `subtree`, a project of its subtree. */
function directFilter(propertyKeys: readonly string[], itemId: string, subtree: boolean): FilterNode {
  const nodes: FilterNode[] = propertyKeys.map((property) =>
    subtree
      ? { type: "relation_in_project_subtree", property, value: itemId }
      : { type: "relation_contains", property, value: itemId },
  );
  return nodes.length === 1 ? nodes[0]! : { type: "or", nodes };
}

/**
 * Counted by the statement `item.count` runs. For a reader the route's relation conditions ignore the edges to a
 * satellite of a disabled app module, as its relation reads do. No satellite is itself counted: a route selects Tasks,
 * Events, Files, Health records and Transcripts by an edge to a Project or a Company, which a Files item of only
 * closed databases does not have.
 */
async function countSelected(
  client: PoolClient,
  databaseId: string,
  filter: FilterNode,
  reader: DatabaseReader | undefined,
): Promise<number> {
  const properties = await buildFilterProperties(
    client,
    await propertiesStore.listPropertiesByDatabase(client, databaseId),
  );
  const { count } = await itemsStore.countItemsGrouped(client, databaseId, {
    buildFilterSql: (params) =>
      compileFilterNode(filter, properties, params, undefined, undefined, reader !== undefined),
  });
  return count;
}

function routesOf(viewed: DatabaseRow, itemId: string, includeSubprojects: boolean): RelatedRoutes {
  if (viewed.key === COMPANIES_MODULE_ID) return companyRoutes(itemId);
  if (viewed.key === PROJECTS_MODULE_ID) return projectRoutes(itemId, includeSubprojects);
  return new Map();
}

/**
 * User-created databases, client-visible system databases and Threads are listable; every other
 * system database is internal. Threads is not client-visible but the manifests' related orders list it.
 */
function isListable(database: DatabaseRow, resolver: RelatedResolver): boolean {
  return database.key === THREADS_MODULE_ID || resolver.resolve(database).clientVisible;
}

/** Declared `order` first, then other system databases by display order, then user databases by name. */
function compareRows(
  a: { database: DatabaseRow },
  b: { database: DatabaseRow },
  order: readonly string[],
  resolver: RelatedResolver,
): number {
  const rank = (database: DatabaseRow): number => {
    const listed = database.key === null ? -1 : order.indexOf(database.key);
    if (listed >= 0) return listed;
    return database.system ? order.length : order.length + 1;
  };
  const rankDifference = rank(a.database) - rank(b.database);
  if (rankDifference !== 0) return rankDifference;
  const orderable = (database: DatabaseRow) => {
    const { switcherOrder, overviewOrder } = resolver.resolve(database);
    return { id: database.id, name: database.name ?? database.key ?? database.id, switcherOrder, overviewOrder };
  };
  return compareCollections(orderable(a.database), orderable(b.database));
}

/**
 * The collections related to `itemId`, ordered as `compareRows` describes and never including a
 * database the declaration omits. Empty, archived and internal collections are left out, and for a
 * `reader` the databases it may not read. The reader also needs `read` on the viewed record's database
 * (and, for an agent, on the sensitive databases the record is linked to when its database inherits
 * sensitivity), else `forbidden`; for the person, who is refused closed app-module databases only, the refusal is
 * the `NotFoundError` of an item that does not exist. A reader's counts leave out the satellites of a disabled app
 * module, and the record itself is `null` when it is one.
 *
 * A database with a route (`relatedRoutes.ts`) is counted by the route's filter, unless the reader may not read it:
 * its route is then not counted and its key is not ranked in the declared order. Threads has no filter;
 * a client opens it by the record's id. Contributor rows (`relatedContributors.ts`) replace the row of
 * their database.
 *
 * A project has one Projects row, its subprojects: the live direct children, or with `includeSubprojects` every live
 * project below it. Its parent is never a related row. With `includeSubprojects` every other row counts, and its
 * filter selects, the records related to the project or to a live project below it, each once
 * (`relation_in_project_subtree`); a trashed project and what lies below it count nothing. Without it, which is how a
 * caller that wants what the project itself holds reads (the delete impact), a row holds the records related to the
 * project alone. Any other record is read the same either way.
 *
 * `null` when the item does not exist, is trashed, or belongs to another tenant, indistinguishably.
 */
export async function listRelatedWithClient(
  client: PoolClient,
  itemId: string,
  resolver: RelatedResolver,
  reader?: DatabaseReader,
  options: RelatedReadOptions = {},
): Promise<RelatedCollectionRow[] | null> {
  const [item] = await itemsStore.getItemsByIds(client, [itemId]);
  if (!item) return null;
  if (reader !== undefined) {
    await assertReaderDatabaseAccess(client, reader, item.databaseId, "read", undefined, item.id);
    if (await isAppModuleSatellite(client, item.id)) return null;
  }
  const viewed = await databasesStore.getDatabase(client, item.databaseId);
  if (!viewed) throw new Error(`The database ${item.databaseId} of item ${item.id} is missing`);
  const databases = await databasesStore.listAllDatabases(client);
  const databasesById = new Map(databases.map((database) => [database.id, database]));

  const rows = new Map<string, RelatedCollectionRow>();
  const isProject = viewed.key === PROJECTS_MODULE_ID;
  const subtree = isProject && options.includeSubprojects === true;
  const treeDefinitionId = isProject ? await getProjectTreeDefinitionId(client) : null;
  const directParams: unknown[] = [viewed.id, item.id, treeDefinitionId];
  const hideSatellites =
    reader === undefined
      ? ""
      : `AND NOT ${appModuleSatelliteHiddenSql({ itemId: "live.id", databaseId: "live.database_id" })}`;
  const { rows: direct } = await client.query<DirectCollectionRow>(
    directCollectionsSql(hideSatellites, subtree ? isViewedOrBelow(reader !== undefined) : isViewedItself),
    directParams,
  );
  for (const row of direct) {
    const database = databasesById.get(row.database_id);
    if (!database) continue;
    rows.set(database.id, {
      databaseKey: database.key,
      databaseId: database.id,
      count: row.count,
      via: "direct",
      filter: directFilter(row.property_keys, item.id, subtree),
    });
  }

  const unreadable = reader !== undefined ? await listUnreadableDatabaseIds(client, reader) : new Set<string>();

  const routes = routesOf(viewed, item.id, subtree);
  for (const [databaseKey, route] of routes) {
    const database = databases.find((candidate) => candidate.key === databaseKey);
    if (!database || unreadable.has(database.id)) continue;
    await applyRoute(client, rows, database, route, reader);
  }

  if (viewed.key !== null) {
    for (const contributor of relatedRowContributorsFor(viewed.key)) {
      const row = await contributor({ client, itemId: item.id, databaseId: viewed.id, databaseKey: viewed.key });
      if (row !== null) rows.set(row.databaseId, row);
    }
  }

  const declaredOrder = resolver.relatedOrder?.(viewed);
  const unreadableKeys = new Set(
    databases.flatMap((database) => (database.key !== null && unreadable.has(database.id) ? [database.key] : [])),
  );
  const order = (declaredOrder?.order ?? []).filter((key) => !unreadableKeys.has(key));
  const omitted = new Set(declaredOrder?.omit ?? []);
  const listed = [...rows.values()].flatMap((row) => {
    const database = databasesById.get(row.databaseId);
    if (!database || row.count <= 0 || unreadable.has(database.id)) return [];
    if (database.key !== null && omitted.has(database.key)) return [];
    if (!isListable(database, resolver)) return [];
    return [{ database, row }];
  });
  listed.sort((a, b) => compareRows(a, b, order, resolver));
  return listed.map(({ database, row }) => ({
    ...row,
    filter: database.key === THREADS_MODULE_ID ? null : row.filter,
  }));
}

/** Drops the row when the route selects nothing. */
async function applyRoute(
  client: PoolClient,
  rows: Map<string, RelatedCollectionRow>,
  database: DatabaseRow,
  route: RelatedRoute,
  reader: DatabaseReader | undefined,
): Promise<void> {
  const count = await countSelected(client, database.id, route.filter, reader);
  if (count === 0) {
    rows.delete(database.id);
    return;
  }
  rows.set(database.id, {
    databaseKey: database.key,
    databaseId: database.id,
    count,
    via: route.via,
    filter: route.filter,
  });
}
