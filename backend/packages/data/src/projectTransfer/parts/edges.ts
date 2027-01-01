// The edges of a shared project: one inside it moves, one to a copied person or company leads to the copy, and one to
// anything that stays becomes a pointer of the owner.
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { enqueueRollupRecomputeForEdge } from "../../rollup/recompute.js";
import { requireRowCount } from "../movedRows.js";
import type { TransferHalf } from "../moveBetweenOwnTenants.js";
import { insertParkedRows } from "../parkedRowsStore.js";
import {
  insertPersonalSpaceLinks,
  repointPersonalSpaceLinks,
  type PersonalSpaceLinkInput,
} from "../personalSpaceLinksStore.js";
import type { ProjectSet } from "../projectSet.js";
import { crossingEdgeSql } from "../returnedValuesStore.js";
import { TASKS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { DATABASE_KEY_SQL, requireDatabaseId, requireDefinition, type SystemSchema } from "../systemSchema.js";
import type { InlineSchema } from "./inlineDatabases.js";

interface Edge {
  id: string;
  definitionId: string;
  itemA: string;
  itemB: string;
  /** JSON text. */
  metadata: string;
}

export interface TakenEdges {
  /** With the definitions and the copies of the target. */
  moved: readonly Edge[];
  /** Tasks that were in an event that stays, whose day has to be computed again. */
  unhostedTaskIds: readonly string[];
}

/** `ids` maps system definitions and copied items to their counterparts in the target. */
export async function takeEdges(
  { client, transfer }: TransferHalf,
  set: ProjectSet,
  inline: InlineSchema,
  ids: ReadonlyMap<string, string>,
  copied: ReadonlySet<string>,
): Promise<TakenEdges> {
  const { rows } = await client.query<{
    id: string;
    relation_definition_id: string;
    item_a: string;
    item_b: string;
    metadata: string;
  }>(
    `DELETE FROM item_relations
      WHERE tenant_id = app_tenant_default()
        AND (item_a = ANY($1::uuid[]) OR item_b = ANY($1::uuid[]) OR relation_definition_id = ANY($2::uuid[]))
      RETURNING id, relation_definition_id, item_a, item_b, metadata::text AS metadata`,
    [set.itemIds, inline.definitionIds],
  );
  const edges = rows.map((row) => ({
    id: row.id,
    definitionId: row.relation_definition_id,
    itemA: row.item_a,
    itemB: row.item_b,
    metadata: row.metadata,
  }));

  const sides = await readSidesA(client, [...new Set(edges.map((edge) => edge.definitionId))]);
  const inSet = new Set(set.itemIds);
  const crossing = new Set(inline.definitionIds);
  for (const id of inline.parkedDefinitionIds) crossing.delete(id);
  const targetDefinition = (id: string): string | undefined => ids.get(id) ?? (crossing.has(id) ? id : undefined);

  const moved: Edge[] = [];
  const pointers: PersonalSpaceLinkInput[] = [];
  const staying: Edge[] = [];
  const cut: Edge[] = [];
  for (const edge of edges) {
    const a = inSet.has(edge.itemA);
    const b = inSet.has(edge.itemB);
    if (!a && !b) {
      staying.push(edge);
      continue;
    }
    if (!(a && b)) cut.push(edge);
    // A withheld edge stays the owner's pointer, whatever copy the space has.
    const reaches = (end: string): boolean => copied.has(end) && !set.withheldEdgeIds.has(edge.id);
    const definitionId = targetDefinition(edge.definitionId);
    const itemA = a ? edge.itemA : reaches(edge.itemA) ? ids.get(edge.itemA) : undefined;
    const itemB = b ? edge.itemB : reaches(edge.itemB) ? ids.get(edge.itemB) : undefined;
    if (definitionId !== undefined && itemA !== undefined && itemB !== undefined) {
      moved.push({ ...edge, definitionId, itemA, itemB });
      continue;
    }
    if (a && b) throw new Error("A relation inside the project has no counterpart in the space");
    const side = sides.get(edge.definitionId);
    if (!side) throw new Error("An edge of the project has no relation");
    pointers.push({
      id: edge.id,
      ...side,
      itemATenantId: a ? transfer.spaceTenantId : transfer.personalTenantId,
      itemA: edge.itemA,
      itemBTenantId: b ? transfer.spaceTenantId : transfer.personalTenantId,
      itemB: edge.itemB,
      metadata: edge.metadata,
    });
  }
  await repointPersonalSpaceLinks(client, set.itemIds, transfer.personalTenantId, transfer.spaceTenantId);
  await insertPersonalSpaceLinks(client, pointers);
  await insertParkedRows(
    client,
    transfer.spaceTenantId,
    "item_relations",
    staying.map((edge) => ({ itemId: null, row: toRow(edge) })),
  );
  await recomputeStayingRollups(client, cut);

  const hostEvents = requireDefinition(set.schema, "tasks.hostEvents");
  return {
    moved,
    unhostedTaskIds: cut
      .filter((edge) => edge.definitionId === hostEvents.id)
      .map((edge) => (hostEvents.side === "a" ? edge.itemA : edge.itemB))
      .filter((id) => inSet.has(id)),
  };
}

/**
 * The edges of a copied person or a newly copied file to a copied company as new ones between the copies. The owner's
 * own person takes none along.
 */
export async function readEdgesOfCopies(
  client: PoolClient,
  set: ProjectSet,
  ids: ReadonlyMap<string, string>,
): Promise<Edge[]> {
  const { rows } = await client.query<{
    relation_definition_id: string;
    item_a: string;
    item_b: string;
    metadata: string;
  }>(
    `SELECT relation_definition_id, item_a, item_b, metadata::text AS metadata FROM item_relations edge
      WHERE tenant_id = app_tenant_default()
        AND ((relation_definition_id = $3
              AND ((item_a = ANY($1::uuid[]) AND item_b = ANY($2::uuid[])) OR (item_a = ANY($2::uuid[]) AND item_b = ANY($1::uuid[]))))
          OR (relation_definition_id = $5
              AND ((item_a = ANY($6::uuid[]) AND item_b = ANY($2::uuid[])) OR (item_a = ANY($2::uuid[]) AND item_b = ANY($6::uuid[])))))
        AND ${crossingEdgeSql("edge", 4)}`,
    [
      [...set.personIds, ...set.reusedCopies.keys()].filter((id) => id !== set.selfPersonId),
      [...set.companyIds, ...set.reusedCopies.keys()],
      requireDefinition(set.schema, "people.companies").id,
      set.copyProjectId,
      requireDefinition(set.schema, "files.companies").id,
      // A copy the space had before stays as it is.
      set.fileCopyIds,
    ],
  );
  const counterpart = (id: string): string => {
    const found = ids.get(id);
    if (found === undefined) throw new Error("An edge of a copy has no counterpart in the space");
    return found;
  };
  // The space has the edge between two copies it had before.
  const made = rows.filter((row) => !(set.reusedCopies.has(row.item_a) && set.reusedCopies.has(row.item_b)));
  return made.map((row) => ({
    id: randomUUID(),
    definitionId: counterpart(row.relation_definition_id),
    itemA: counterpart(row.item_a),
    itemB: counterpart(row.item_b),
    metadata: row.metadata,
  }));
}

function toRow(edge: Edge): string {
  const { id, definitionId, itemA, itemB, metadata } = edge;
  const ends = JSON.stringify({ id, relation_definition_id: definitionId, item_a: itemA, item_b: itemB });
  return `${ends.slice(0, -1)},"metadata":${metadata}}`;
}

/** The name of each relation: the property and the database of its side A. */
export async function readSidesA(
  client: PoolClient,
  definitionIds: readonly string[],
): Promise<Map<string, { databaseKey: string; relationKey: string }>> {
  const { rows } = await client.query<{ id: string; database_key: string; relation_key: string }>(
    `SELECT rd.id, coalesce(${DATABASE_KEY_SQL}, d.id::text) AS database_key, p.key AS relation_key
       FROM relation_definitions rd
       JOIN properties p ON p.tenant_id = rd.tenant_id AND p.id = rd.property_id_a
       JOIN databases d ON d.tenant_id = p.tenant_id AND d.id = p.database_id
      WHERE rd.tenant_id = app_tenant_default() AND rd.id = ANY($1::uuid[])`,
    [definitionIds],
  );
  return new Map(rows.map((row) => [row.id, { databaseKey: row.database_key, relationKey: row.relation_key }]));
}

/** A rollup of an item that stays counts an edge that was cut no longer. */
async function recomputeStayingRollups(client: PoolClient, cut: readonly Edge[]): Promise<void> {
  const { rows } = await client.query<{ relation_definition_id: string }>(
    `SELECT DISTINCT relation_definition_id FROM rollup_dependencies
      WHERE tenant_id = app_tenant_default() AND relation_definition_id = ANY($1::uuid[])`,
    [[...new Set(cut.map((edge) => edge.definitionId))]],
  );
  const rolledUp = new Set(rows.map((row) => row.relation_definition_id));
  for (const { definitionId, itemA, itemB } of cut) {
    if (rolledUp.has(definitionId)) {
      await enqueueRollupRecomputeForEdge(client, { relationDefinitionId: definitionId, itemA, itemB });
    }
  }
}

/**
 * Gives the root to a moved task without a project and a parent task: a stored day may have neither, and in the space
 * every task has a place.
 */
export async function placeTasks(client: PoolClient, set: ProjectSet, target: SystemSchema): Promise<void> {
  await client.query(
    `INSERT INTO item_relations (relation_definition_id, item_a, item_b)
     SELECT $3, $5, task.id FROM items task
      WHERE task.tenant_id = app_tenant_default() AND task.id = ANY($1::uuid[]) AND task.database_id = $2
        AND NOT EXISTS (SELECT 1 FROM item_relations edge WHERE edge.tenant_id = task.tenant_id
                          AND edge.item_b = task.id AND edge.relation_definition_id IN ($3, $4))`,
    [
      set.itemIds,
      requireDatabaseId(target, TASKS_MODULE_ID),
      requireDefinition(target, "projects.tasks").id,
      requireDefinition(target, "tasks.subtasks").id,
      set.rootItemId,
    ],
  );
}

/** Inserted last: the cardinality trigger locks each relation of the target until the commit. */
export async function insertEdges(client: PoolClient, edges: readonly Edge[]): Promise<void> {
  if (edges.length === 0) return;
  const result = await client.query(
    `INSERT INTO item_relations (id, relation_definition_id, item_a, item_b, metadata)
     SELECT id, definition_id, item_a, item_b, metadata::jsonb
       FROM unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::uuid[], $5::text[])
         AS edge (id, definition_id, item_a, item_b, metadata)
      ORDER BY definition_id, id`,
    [
      edges.map((edge) => edge.id),
      edges.map((edge) => edge.definitionId),
      edges.map((edge) => edge.itemA),
      edges.map((edge) => edge.itemB),
      edges.map((edge) => edge.metadata),
    ],
  );
  requireRowCount(result, edges.length, "the insert of moved item_relations");
}
