// The column keys a return gave anew, said wherever a followed write names a column: the relation of its path, the
// relations of a new item and the configuration of a view. The values of an item are renamed with the values
// (`adaptItemValues`).
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { getItemsByIdsIncludingDeleted } from "../chokePoint/itemsStore.js";
import { getView } from "../chokePoint/viewsStore.js";
import { withTransaction } from "../db/pool.js";
import { ValidationError } from "../errors.js";
import type { FilterNode } from "../views/filterTree.js";
import { parseViewConfig, type ViewConfig } from "../views/viewConfig.js";
import { inPlace, type MovedItemUser, type TenantPlace } from "./locateMovedItem.js";
import type { RequestTranslation } from "./translateRequest.js";

/** The columns of the target's databases by the keys the request knows them by. */
export interface ColumnNames {
  /** The key the column `key` of the database has now. */
  column(databaseId: string, key: string): string;
  /** The database the relation column of the database reaches, by its key now. */
  reached(databaseId: string, key: string): string | undefined;
}

export interface WrittenRequest {
  route: string;
  params: Record<string, string>;
  body: unknown;
}

const CREATE_ITEM = "POST /api/databases/:id/items";
const CREATE_VIEW = "POST /api/databases/:id/views";
const PATCH_VIEW = "PATCH /api/views/:id";

const bodySchema = z.record(z.string(), z.unknown());
const relationsSchema = z.array(z.looseObject({ propertyKey: z.string() }));

function renameFilter(node: FilterNode, databaseId: string, names: ColumnNames): FilterNode {
  if (node.type === "and" || node.type === "or") {
    return { ...node, nodes: node.nodes.map((child) => renameFilter(child, databaseId, names)) };
  }
  if (node.type === "not") return { ...node, node: renameFilter(node.node, databaseId, names) };
  if ("path" in node) {
    const first = names.column(databaseId, node.path[0]);
    const reached = names.reached(databaseId, first);
    const second = reached === undefined ? node.path[1] : names.column(reached, node.path[1]);
    return { ...node, path: [first, second] };
  }
  const property = names.column(databaseId, node.property);
  if (node.type === "date_relative" && node.endProperty !== undefined) {
    return { ...node, property, endProperty: names.column(databaseId, node.endProperty) };
  }
  return { ...node, property };
}

/** `config` of a view of the database with its columns as they are called now; one that is no configuration as it is. */
function renameViewConfig(config: unknown, databaseId: string, names: ColumnNames): unknown {
  let parsed: ViewConfig;
  try {
    parsed = parseViewConfig(config);
  } catch (error) {
    // Left as sent: the route refuses it.
    if (error instanceof ValidationError) return config;
    throw error;
  }
  const column = (key: string) => names.column(databaseId, key);
  const keyed = <T>(record: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(record).map(([key, value]) => [column(key), value]));
  const { filter, sort, groupBy, propertyOrder, visibility, widths } = parsed;
  return {
    ...parsed,
    ...(filter ? { filter: renameFilter(filter, databaseId, names) } : {}),
    ...(sort
      ? {
          sort: sort.map((spec) => (spec.property === undefined ? spec : { ...spec, property: column(spec.property) })),
        }
      : {}),
    ...(groupBy === undefined ? {} : { groupBy: column(groupBy) }),
    ...(propertyOrder ? { propertyOrder: propertyOrder.map(column) } : {}),
    ...(visibility ? { visibility: keyed(visibility) } : {}),
    ...(widths ? { widths: keyed(widths) } : {}),
  };
}

/** The request with its columns as they are called now; `databaseId` is the one it writes a relation or a view of. */
export function renameRequestColumns(request: WrittenRequest, databaseId: string, names: ColumnNames): WrittenRequest {
  const { route, params } = request;
  const { propertyKey } = params;
  if (propertyKey !== undefined) {
    return { ...request, params: { ...params, propertyKey: names.column(databaseId, propertyKey) } };
  }
  const body = bodySchema.safeParse(request.body);
  if (!body.success) return request;
  if (route === CREATE_ITEM) {
    const relations = relationsSchema.safeParse(body.data.relations);
    if (!relations.success) return request;
    const renamed = relations.data.map((r) => ({ ...r, propertyKey: names.column(databaseId, r.propertyKey) }));
    return { ...request, body: { ...body.data, relations: renamed } };
  }
  if ((route !== CREATE_VIEW && route !== PATCH_VIEW) || body.data.config === undefined) return request;
  return { ...request, body: { ...body.data, config: renameViewConfig(body.data.config, databaseId, names) } };
}

/** The database whose columns the request names: of its path's database, view or item. */
async function writtenDatabase(client: PoolClient, request: WrittenRequest): Promise<string | undefined> {
  const id = z.uuid().safeParse(request.params.id);
  if (!id.success) return undefined;
  if (request.route === CREATE_ITEM || request.route === CREATE_VIEW) return id.data;
  if (request.route === PATCH_VIEW) return (await getView(client, id.data))?.databaseId ?? undefined;
  return (await getItemsByIdsIncludingDeleted(client, [id.data]))[0]?.databaseId;
}

/** A request from an ended space with the column keys the return gave anew; any other as it is. */
export async function renameColumns(
  pool: Pool,
  user: MovedItemUser,
  target: TenantPlace,
  translation: RequestTranslation,
  request: WrittenRequest,
): Promise<WrittenRequest> {
  if (translation.propertyKeys.size === 0) return request;
  const before = new Map([...translation.ids].map(([oldId, newId]) => [newId, oldId]));
  return inPlace(user, target, () =>
    withTransaction(pool, async (client) => {
      const databaseId = await writtenDatabase(client, request);
      if (databaseId === undefined) return request;
      const { rows } = await client.query<{ database_id: string; key: string; reached: string }>(
        `SELECT database_id, key, config ->> 'targetDatabaseId' AS reached FROM properties
          WHERE tenant_id = app_tenant_default() AND type = 'relation'`,
      );
      const reached = new Map(rows.map((row) => [`${row.database_id}.${row.key}`, row.reached]));
      return renameRequestColumns(request, databaseId, {
        column: (database, key) => translation.propertyKeys.get(before.get(database) ?? database)?.get(key) ?? key,
        reached: (database, key) => reached.get(`${database}.${key}`),
      });
    }),
  );
}
