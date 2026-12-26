// The edges of a returned project: those that come with it, the parked ones, and the pointers, which become edges again
// where both ends are the owner's own and the relation has room. Edges are inserted last, since the cardinality trigger
// locks each relation of the owner until the commit.
import type { PoolClient } from "pg";
import { loadRelationEdgeContext } from "../chokePoint/relationEdgeContext.js";
import { getRelationDefinition } from "../chokePoint/relationsStore.js";
import { SYSTEM_WRITER } from "../chokePoint/writerKind.js";
import { ValidationError } from "../errors.js";
import { projectTreeEdgeWriteHook } from "../projects/projectTreeGuard.js";
import { taskTreeEdgeWriteHook } from "../tasks/taskTreeGuard.js";
import { deleteMailThreadSpaceLinksOfSpace } from "../mail/mailThreadSpaceLinksStore.js";
import { THREADS_MODULE_ID } from "../seed/emailModuleKeys.js";
import { insertEdges } from "./parts/edges.js";
import {
  deletePersonalSpaceLink,
  lockPersonalSpaceLinks,
  setPersonalSpaceLinkEnds,
} from "./personalSpaceLinksStore.js";
import type { Unrestored } from "./restoreParked.js";
import type { ReturnedEdge } from "./returnTake.js";
import { DATABASE_KEY_SQL, type SystemSchema } from "./systemSchema.js";
import { COMPLETION_POINTER } from "../tasks/taskCompletedInEventHook.js";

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
  const rows = await lockPersonalSpaceLinks(client, spaceTenantId);
  const pointers: PointerEdge[] = [];
  for (const row of rows) {
    const aTenant = row.item_a_tenant_id === spaceTenantId ? personalTenantId : row.item_a_tenant_id;
    const bTenant = row.item_b_tenant_id === spaceTenantId ? personalTenantId : row.item_b_tenant_id;
    const itemA = ids.get(row.item_a) ?? row.item_a;
    const itemB = ids.get(row.item_b) ?? row.item_b;
    // The task is side B. A completion a task no longer says ends here: a write in the space could not remove it.
    const completion =
      row.database_key === COMPLETION_POINTER.databaseKey && row.relation_key === COMPLETION_POINTER.relationKey;
    if (completion && bTenant === personalTenantId && (await isOpenTask(client, itemB))) {
      await deletePersonalSpaceLink(client, row.id);
      continue;
    }
    if (aTenant !== personalTenantId || bTenant !== personalTenantId) {
      // The other end is in another space: the pointer stays.
      await setPersonalSpaceLinkEnds(client, {
        id: row.id,
        item_a_tenant_id: aTenant,
        item_a: itemA,
        item_b_tenant_id: bTenant,
        item_b: itemB,
      });
      continue;
    }
    const definition = await findDefinition(client, row.database_key, row.relation_key);
    if (definition === null || !(await bothExist(client, itemA, itemB))) {
      await deletePersonalSpaceLink(client, row.id);
      unrestored.add("pointers");
      continue;
    }
    await setPersonalSpaceLinkEnds(client, {
      id: row.id,
      item_a_tenant_id: personalTenantId,
      item_a: itemA,
      item_b_tenant_id: personalTenantId,
      item_b: itemB,
    });
    pointers.push({ pointerId: row.id, id: row.id, definitionId: definition, itemA, itemB, metadata: row.metadata });
  }
  return pointers;
}

/** Whether the item is there and its status is neither `done` nor `wontDo`. */
async function isOpenTask(client: PoolClient, itemId: string): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1 FROM items
      WHERE tenant_id = app_tenant_default() AND id = $1
        AND coalesce(properties ->> 'status', '') NOT IN ('done', 'wontDo')`,
    [itemId],
  );
  return rows.length > 0;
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
 * is deleted; one without room stays as a pointer.
 */
export async function insertReturnedEdges(
  client: PoolClient,
  edges: { own: readonly ReturnedEdge[]; touching: readonly ReturnedEdge[]; pointers: readonly PointerEdge[] },
  rootId: string,
  unrestored: Unrestored,
): Promise<void> {
  // The space puts an item whose place was set elsewhere under its root again, so such a pointer goes first.
  const placedByRoot = edges.own.filter(
    (edge) =>
      edge.itemA === rootId &&
      edges.pointers.some(
        (pointer) =>
          pointer.definitionId === edge.definitionId && pointer.itemB === edge.itemB && pointer.itemA !== rootId,
      ),
  );
  await insertEdges(
    client,
    edges.own.filter((edge) => !placedByRoot.includes(edge)),
  );
  for (const edge of edges.touching) {
    if ((await insertEdgeWithRoom(client, edge)) === "refused") unrestored.add("item_relations");
  }
  for (const pointer of edges.pointers) {
    const refused = !(await treeAllows(client, pointer)) || (await insertEdgeWithRoom(client, pointer)) === "refused";
    if (refused) unrestored.add("pointers");
    else await deletePersonalSpaceLink(client, pointer.pointerId);
  }
  // Back where the pointer did not take its place.
  for (const edge of placedByRoot) await insertEdgeWithRoom(client, edge);
}

/** Whether the guards of the task and project trees let the edge of a pointer in: they run for every writer of one. */
async function treeAllows(client: PoolClient, edge: ReturnedEdge): Promise<boolean> {
  const definition = await getRelationDefinition(client, edge.definitionId);
  if (!definition) return false;
  const write = {
    client,
    edgeContext: await loadRelationEdgeContext(client, definition.propertyIdA),
    callerItemId: edge.itemA,
    targetItemId: edge.itemB,
    writer: SYSTEM_WRITER,
    checkOnly: true as const,
  };
  try {
    await taskTreeEdgeWriteHook(write);
    await projectTreeEdgeWriteHook(write);
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    return false;
  }
  return true;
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
  await deleteMailThreadSpaceLinksOfSpace(client, spaceTenantId);
}
