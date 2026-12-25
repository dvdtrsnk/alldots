// The edges of a returned project: those that come with it, the parked ones, and the pointers, which become edges again
// where both ends are the owner's own and the relation has room. Edges are inserted last, since the cardinality trigger
// locks each relation of the owner until the commit.
import type { PoolClient } from "pg";
import { THREADS_MODULE_ID } from "../seed/emailModuleKeys.js";
import { insertEdges } from "./parts/edges.js";
import type { Unrestored } from "./restoreParked.js";
import type { ReturnedEdge } from "./returnTake.js";
import { DATABASE_KEY_SQL, type SystemSchema } from "./systemSchema.js";

/** A pointer between two items of the owner, and the edge it can become. */
export interface PointerEdge extends ReturnedEdge {
  pointerId: string;
}

/**
 * Ends every pointer that names the space where the project now is, `ids` mapping a copy that folded into its original.
 * Returns those with both ends in the owner's tenant as edges; one whose end is gone is deleted and counted.
 */
export async function readPointerEdges(
  client: PoolClient,
  spaceTenantId: string,
  personalTenantId: string,
  ids: ReadonlyMap<string, string>,
  unrestored: Unrestored,
): Promise<PointerEdge[]> {
  const { rows } = await client.query<{
    id: string;
    database_key: string;
    relation_key: string;
    item_a_tenant_id: string;
    item_a: string;
    item_b_tenant_id: string;
    item_b: string;
    metadata: string;
  }>(
    `SELECT id, database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata::text AS metadata
       FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND (item_a_tenant_id = $1 OR item_b_tenant_id = $1)
      ORDER BY id FOR UPDATE`,
    [spaceTenantId],
  );
  const pointers: PointerEdge[] = [];
  for (const row of rows) {
    const aTenant = row.item_a_tenant_id === spaceTenantId ? personalTenantId : row.item_a_tenant_id;
    const bTenant = row.item_b_tenant_id === spaceTenantId ? personalTenantId : row.item_b_tenant_id;
    const itemA = ids.get(row.item_a) ?? row.item_a;
    const itemB = ids.get(row.item_b) ?? row.item_b;
    if (aTenant !== personalTenantId || bTenant !== personalTenantId) {
      // The other end is in another space: the pointer stays.
      await client.query(
        `UPDATE personal_space_links SET item_a_tenant_id = $2, item_a = $3, item_b_tenant_id = $4, item_b = $5
          WHERE tenant_id = app_tenant_default() AND id = $1`,
        [row.id, aTenant, itemA, bTenant, itemB],
      );
      continue;
    }
    const definition = await findDefinition(client, row.database_key, row.relation_key);
    if (definition === null || !(await bothExist(client, itemA, itemB))) {
      await deletePointer(client, row.id);
      unrestored.add("pointers");
      continue;
    }
    await client.query(
      `UPDATE personal_space_links SET item_a_tenant_id = $2, item_a = $3, item_b_tenant_id = $2, item_b = $4
        WHERE tenant_id = app_tenant_default() AND id = $1`,
      [row.id, personalTenantId, itemA, itemB],
    );
    pointers.push({ pointerId: row.id, id: row.id, definitionId: definition, itemA, itemB, metadata: row.metadata });
  }
  return pointers;
}

async function findDefinition(client: PoolClient, databaseKey: string, relationKey: string): Promise<string | null> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT rd.id
       FROM relation_definitions rd
       JOIN properties p ON p.tenant_id = rd.tenant_id AND p.id = rd.property_id_a
       JOIN databases d ON d.tenant_id = p.tenant_id AND d.id = p.database_id
      WHERE rd.tenant_id = app_tenant_default() AND coalesce(${DATABASE_KEY_SQL}, d.id::text) = $1 AND p.key = $2`,
    [databaseKey, relationKey],
  );
  return rows[0]?.id ?? null;
}

async function bothExist(client: PoolClient, itemA: string, itemB: string): Promise<boolean> {
  const { rows } = await client.query(
    "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
    [[itemA, itemB]],
  );
  return rows.length === new Set([itemA, itemB]).size;
}

async function deletePointer(client: PoolClient, id: string): Promise<void> {
  await client.query("DELETE FROM personal_space_links WHERE tenant_id = app_tenant_default() AND id = $1", [id]);
}

type Inserted = "inserted" | "present" | "refused";

/** Inserts one edge unless it is there, its relation has no room, or what it names is gone. */
async function insertEdgeWithRoom(client: PoolClient, edge: ReturnedEdge): Promise<Inserted> {
  const params = [edge.definitionId, edge.itemA, edge.itemB];
  const present = await client.query(
    `SELECT 1 FROM item_relations
      WHERE tenant_id = app_tenant_default() AND relation_definition_id = $1 AND item_a = $2 AND item_b = $3`,
    params,
  );
  if (present.rows.length > 0) return "present";
  const result = await client.query(
    `INSERT INTO item_relations (id, relation_definition_id, item_a, item_b, metadata)
     SELECT $4, d.id, $2::uuid, $3::uuid, $5::jsonb FROM relation_definitions d
      WHERE d.tenant_id = app_tenant_default() AND d.id = $1
        AND EXISTS (SELECT 1 FROM items WHERE tenant_id = d.tenant_id AND id = $2::uuid)
        AND EXISTS (SELECT 1 FROM items WHERE tenant_id = d.tenant_id AND id = $3::uuid)
        AND NOT EXISTS (
          SELECT 1 FROM item_relations e
           WHERE e.tenant_id = d.tenant_id AND e.relation_definition_id = d.id
             AND ((d.cardinality = 'one_to_one' AND (e.item_a = $2::uuid OR e.item_b = $3::uuid))
               OR (d.cardinality = 'one_to_many' AND e.item_b = $3::uuid)))
     ON CONFLICT DO NOTHING`,
    [...params, edge.id, edge.metadata],
  );
  return result.rowCount === 1 ? "inserted" : "refused";
}

/**
 * Inserts the edges of a returned project. `own` are those between items that just came back, which the space kept
 * consistent; `touching` reach items the owner had all along and go in where there is room. A pointer whose edge is in
 * is deleted; one without room stays as a pointer. Returns the `touching` edges that were inserted.
 */
export async function insertReturnedEdges(
  client: PoolClient,
  edges: { own: readonly ReturnedEdge[]; touching: readonly ReturnedEdge[]; pointers: readonly PointerEdge[] },
  unrestored: Unrestored,
): Promise<ReturnedEdge[]> {
  await insertEdges(client, edges.own);
  const linked: ReturnedEdge[] = [];
  for (const edge of edges.touching) {
    const result = await insertEdgeWithRoom(client, edge);
    if (result === "refused") unrestored.add("item_relations");
    if (result === "inserted") linked.push(edge);
  }
  for (const pointer of edges.pointers) {
    if ((await insertEdgeWithRoom(client, pointer)) === "refused") unrestored.add("pointers");
    else await deletePointer(client, pointer.pointerId);
  }
  return linked;
}

/** The mail threads that pointed at a project of the space get it as their project again, where they have none. */
export async function readThreadProjectEdges(
  client: PoolClient,
  spaceTenantId: string,
  schema: SystemSchema,
): Promise<PointerEdge[]> {
  const { rows } = await client.query<{ thread_id: string; project_item_id: string; item_id: string | null }>(
    `SELECT l.thread_id, l.project_item_id, t.item_id
       FROM mail_thread_space_links l
       LEFT JOIN mail_threads t ON t.tenant_id = l.tenant_id AND t.id = l.thread_id
      WHERE l.tenant_id = app_tenant_default() AND l.space_tenant_id = $1
      ORDER BY l.thread_id`,
    [spaceTenantId],
  );
  if (rows.length === 0) return [];
  const definition = schema.properties.get(`${THREADS_MODULE_ID}.project`)?.definition;
  return rows.flatMap((row) => {
    if (!definition || row.item_id === null) return [];
    const [itemA, itemB] =
      definition.side === "a" ? [row.item_id, row.project_item_id] : [row.project_item_id, row.item_id];
    return [{ pointerId: row.thread_id, id: row.thread_id, definitionId: definition.id, itemA, itemB, metadata: "{}" }];
  });
}

/** A link whose thread got its project back is gone; one without room is counted and ends, as its space does. */
export async function insertThreadProjectEdges(
  client: PoolClient,
  spaceTenantId: string,
  edges: readonly PointerEdge[],
  unrestored: Unrestored,
): Promise<void> {
  for (const edge of edges) {
    if ((await insertEdgeWithRoom(client, edge)) === "refused") unrestored.add("mail_thread_space_links");
  }
  await client.query(
    "DELETE FROM mail_thread_space_links WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1",
    [spaceTenantId],
  );
}
