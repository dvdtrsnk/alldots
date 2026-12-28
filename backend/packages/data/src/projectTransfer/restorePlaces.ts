// Gives the projects of a returned shared project the areas and the parent the owner's places held.
import type { PoolClient } from "pg";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { requireAffectedRows } from "../db/pool.js";
import { listProjectDescendantIds, PROJECT_TREE_MAX_DEPTH } from "../projects/projectTree.js";
import type { SharedProjectPlace } from "../projects/sharedProjectPlacesStore.js";
import { insertEdgeWithRoom } from "./returnEdges.js";
import type { Unrestored } from "./restoreParked.js";
import { requireDatabaseId, requireDefinition, type SystemSchema } from "./systemSchema.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";

const chainRow = z.object({ start_id: z.uuid(), id: z.uuid(), tags: z.array(z.string()).nullable() });

export interface PlacesToRestore {
  rootItemId: string;
  /** The items that came back with this move. */
  arrivingIds: readonly string[];
  places: readonly SharedProjectPlace[];
  /** Whether this is the move itself, which has every place; a later one reads areas off the projects already here. */
  first: boolean;
}

/**
 * A project takes the areas of its own place, else those of the nearest project above it up to the root that has one;
 * one with no such place keeps what it came with. The root goes back below the parent of its place, when that is still
 * a project that is not below the root.
 */
export async function restorePlaces(
  client: PoolClient,
  target: SystemSchema,
  restore: PlacesToRestore,
  unrestored: Unrestored,
): Promise<void> {
  await restoreAreas(client, target, restore);
  await restoreParent(client, target, restore, unrestored);
}

async function restoreAreas(client: PoolClient, target: SystemSchema, restore: PlacesToRestore): Promise<void> {
  // Each arriving project with itself and what is above it up to the root, nearest first.
  const { rows } = await client.query(
    `WITH RECURSIVE chain (start_id, id, depth) AS (
       SELECT i.id, i.id, 0 FROM items i
        WHERE i.tenant_id = app_tenant_default() AND i.id = ANY($1::uuid[]) AND i.database_id = $2
       UNION ALL
       SELECT chain.start_id, edge.item_a, chain.depth + 1
         FROM chain
         JOIN item_relations edge ON edge.tenant_id = app_tenant_default()
           AND edge.relation_definition_id = $3 AND edge.item_b = chain.id
        WHERE chain.id <> $4 AND chain.depth < ${PROJECT_TREE_MAX_DEPTH}
     )
     SELECT chain.start_id, chain.id, above.properties -> 'tags' AS tags
       FROM chain JOIN items above ON above.tenant_id = app_tenant_default() AND above.id = chain.id
      ORDER BY chain.start_id, chain.depth`,
    [
      restore.arrivingIds,
      requireDatabaseId(target, PROJECTS_MODULE_ID),
      requireDefinition(target, "projects.subprojects").id,
      restore.rootItemId,
    ],
  );
  const own = new Map(restore.places.map((place) => [place.projectId, place.areas]));
  const arriving = new Set(restore.arrivingIds);
  const areas = new Map<string, readonly string[]>();
  const current = new Map<string, readonly string[]>();
  for (const raw of rows) {
    const row = chainRow.parse(raw);
    if (row.id === row.start_id) current.set(row.start_id, row.tags ?? []);
    if (areas.has(row.start_id)) continue;
    const found = own.get(row.id) ?? (restore.first || arriving.has(row.id) ? undefined : (row.tags ?? []));
    if (found !== undefined) areas.set(row.start_id, found);
  }
  for (const [projectId, keys] of areas) {
    if (isDeepStrictEqual(current.get(projectId), keys)) continue;
    requireAffectedRows(
      await client.query(
        `UPDATE items SET properties = CASE WHEN $2::jsonb = '[]' THEN properties - 'tags'
                                            ELSE jsonb_set(properties, '{tags}', $2::jsonb) END,
                version = version + 1, updated_at = now()
          WHERE tenant_id = app_tenant_default() AND id = $1`,
        [projectId, JSON.stringify(keys)],
      ),
      "the areas of a returned project",
    );
  }
}

async function restoreParent(
  client: PoolClient,
  target: SystemSchema,
  restore: PlacesToRestore,
  unrestored: Unrestored,
): Promise<void> {
  const root = restore.places.find((place) => place.projectId === restore.rootItemId);
  if (!root || root.parentProjectId === null) return;
  const parentId = root.parentProjectId;
  const projects = await client.query(
    "SELECT 1 FROM items WHERE tenant_id = app_tenant_default() AND id = $1 AND database_id = $2",
    [parentId, requireDatabaseId(target, PROJECTS_MODULE_ID)],
  );
  const definitionId = requireDefinition(target, "projects.subprojects").id;
  const { rows: parents } = await client.query<{ id: string; item_a: string }>(
    `SELECT id, item_a FROM item_relations
      WHERE tenant_id = app_tenant_default() AND relation_definition_id = $1 AND item_b = $2`,
    [definitionId, restore.rootItemId],
  );
  // The link that stayed with the person is an edge again already, under its own id.
  if (parents.some((edge) => edge.item_a === parentId)) return;
  const below = await listProjectDescendantIds(client, restore.rootItemId);
  const movable = projects.rows.length > 0 && !below.includes(parentId);
  if (movable && parents.length > 0) {
    requireAffectedRows(
      await client.query("DELETE FROM item_relations WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])", [
        parents.map((edge) => edge.id),
      ]),
      "the replaced parent of a returned project",
    );
  }
  const inserted = movable
    ? await insertEdgeWithRoom(client, {
        id: randomUUID(),
        definitionId,
        itemA: parentId,
        itemB: restore.rootItemId,
        metadata: "{}",
      })
    : "refused";
  if (inserted === "refused") unrestored.add("item_relations");
}
