// The root of a project space, which is the project its profile names. The root cannot be trashed, restored, purged or
// put under another project, whoever asks: `ConflictError` `project_shared`. Nothing stands beside it: a project without
// a parent, and a Task, Event or Transcript without a project, gets the root when the transaction that left it without
// one ends. A subtask has its place through its parent task, and a system project (the seed's "Calendars") stays as it
// is. In every other tenant the hooks change nothing.
import type { PoolClient } from "pg";
import type {
  ItemCreateHook,
  ItemPurgePreLockHook,
  ItemRestoreHook,
  ItemTrashPreLockHookContext,
  ItemUpdateHook,
  RelationEdgeChangedHook,
  RelationEdgeWriteHook,
} from "../chokePoint/hooks.js";
import { normalizeRelationSides } from "../chokePoint/relationEdgeContext.js";
import { createRelationWithClient, deleteRelationWithClient } from "../chokePoint/relationOps.js";
import * as relationsStore from "../chokePoint/relationsStore.js";
import { runAtBodyEndOnce, TransactionLocal } from "../db/pool.js";
import { ConflictError } from "../errors.js";
import { PROJECT_PARENT_KEY, PROJECT_SUBPROJECTS_KEY } from "../projects/projectTree.js";
import {
  EVENTS_MODULE_ID,
  PROJECTS_MODULE_ID,
  TASKS_MODULE_ID,
  TRANSCRIPTS_MODULE_ID,
} from "../seed/tenDatabaseKeys.js";
import { SPACE_NAME_MAX_LENGTH } from "../tenancy/createSpace.js";
import { renameSpaceOfProject } from "../tenancy/spaceProfilesStore.js";
import { getTaskTreeDefinitionId, listTaskDescendantIds } from "../tasks/taskTree.js";

/** Key of the relation property that holds the project of a Task, an Event and a Transcript. */
const PROJECT_KEY = "project";

const PLACED_MODULE_IDS: readonly string[] = [
  PROJECTS_MODULE_ID,
  TASKS_MODULE_ID,
  EVENTS_MODULE_ID,
  TRANSCRIPTS_MODULE_ID,
];

/** The keys of both sides of every place relation: an edge of any other property needs no look at the space. */
const PLACE_EDGE_KEYS: ReadonlySet<string> = new Set([
  PROJECT_PARENT_KEY,
  PROJECT_SUBPROJECTS_KEY,
  PROJECT_KEY,
  "tasks",
  "events",
  "transcripts",
]);

/** The single-valued relation that gives the items of one database their place among the projects. */
interface PlaceRelation {
  moduleId: string;
  databaseId: string;
  propertyId: string;
  definitionId: string;
  /** The placed item is side A of the edge, its project side B; otherwise the other way round. */
  itemIsSideA: boolean;
}

/** In the order of their definition ids, so the placements of two transactions take their locks alike. */
async function listPlaceRelations(client: PoolClient): Promise<PlaceRelation[]> {
  const { rows } = await client.query<{
    module_id: string;
    database_id: string;
    property_id: string;
    definition_id: string;
    item_is_side_a: boolean;
  }>(
    `SELECT d.owner_module_id AS module_id, d.id AS database_id, p.id AS property_id, rd.id AS definition_id,
            rd.property_id_a = p.id AS item_is_side_a
       FROM databases d
       JOIN properties p ON p.tenant_id = d.tenant_id AND p.database_id = d.id AND p.type = 'relation'
        AND p.key = CASE WHEN d.owner_module_id = $2 THEN $3 ELSE $4 END
       JOIN relation_definitions rd ON rd.tenant_id = p.tenant_id AND (rd.property_id_a = p.id OR rd.property_id_b = p.id)
      WHERE d.tenant_id = app_tenant_default() AND d.system AND d.owner_module_id = ANY($1::text[])
      ORDER BY rd.id`,
    [PLACED_MODULE_IDS, PROJECTS_MODULE_ID, PROJECT_PARENT_KEY, PROJECT_KEY],
  );
  return rows.map((row) => ({
    moduleId: row.module_id,
    databaseId: row.database_id,
    propertyId: row.property_id,
    definitionId: row.definition_id,
    itemIsSideA: row.item_is_side_a,
  }));
}

/** The project the tenant in scope is the space of; `null` in every other tenant and until the project has moved in. */
async function getProjectSpaceRoot(client: PoolClient): Promise<string | null> {
  const { rows } = await client.query<{ project_item_id: string | null }>(
    "SELECT project_item_id FROM space_profiles WHERE tenant_id = app_tenant_default()",
  );
  return rows[0]?.project_item_id ?? null;
}

function projectSharedError(projectId: string): ConflictError {
  return new ConflictError("The shared project is the root of its space", { projectId }, "project_shared");
}

/**
 * Refuses a trash, restore or purge that names the root. It runs before a row is locked, also when an agent's request
 * to trash is judged, so no approval is queued for one.
 */
export const projectSpaceRootPreLockHook = async ({ client, itemId }: ItemTrashPreLockHookContext): Promise<void> => {
  const root = await getProjectSpaceRoot(client);
  if (root !== null && itemId.toLowerCase() === root) throw projectSharedError(root);
};

/** The space of a shared project carries its name, so a rename of the project renames it in the same transaction. */
export const projectSpaceNameUpdateHook: ItemUpdateHook = async ({ client, database, item, propertiesPatch }) => {
  if (database.ownerModuleId !== PROJECTS_MODULE_ID || !("name" in propertiesPatch)) return;
  const { name } = item.properties;
  const shown = typeof name === "string" ? [...name.trim()].slice(0, SPACE_NAME_MAX_LENGTH).join("") : "";
  if (shown !== "") await renameSpaceOfProject(client, item.id, shown);
};

/**
 * Refuses the root as the child of another project, for every writer and from either side of the relation. An item that
 * is put into another project while the root is its project leaves the root first, since it has one project at most.
 */
export const projectSpaceEdgeWriteHook: RelationEdgeWriteHook = async ({
  client,
  edgeContext,
  callerItemId,
  targetItemId,
  checkOnly,
}) => {
  if (!PLACE_EDGE_KEYS.has(edgeContext.property.key)) return;
  const root = await getProjectSpaceRoot(client);
  if (root === null) return;
  const definitionId = edgeContext.reldef.id;
  const relation = (await listPlaceRelations(client)).find((entry) => entry.definitionId === definitionId);
  if (!relation) return;
  const { itemA, itemB } = normalizeRelationSides(
    edgeContext.reldef,
    edgeContext.property.id,
    callerItemId.toLowerCase(),
    targetItemId.toLowerCase(),
  );
  const [itemId, projectId] = relation.itemIsSideA ? [itemA, itemB] : [itemB, itemA];
  if (relation.moduleId === PROJECTS_MODULE_ID && itemId === root) throw projectSharedError(root);
  if (checkOnly || projectId === root) return;
  const [rootA, rootB] = relation.itemIsSideA ? [itemId, root] : [root, itemId];
  if ((await relationsStore.getItemRelationByTuple(client, definitionId, rootA, rootB)) === null) return;
  await deleteRelationWithClient(client, {
    relationPropertyId: relation.propertyId,
    callerItemId: itemId,
    targetItemId: root,
  });
};

/** The items a transaction may have left without a project. */
const itemsToPlace = new TransactionLocal<Set<string>>(() => new Set());
const PLACE_ITEMS = Symbol("project space placement");

/** Reads no profile in a managed transaction: `placeItems` does, once for all of its items. */
async function placeAtBodyEnd(client: PoolClient, itemIds: readonly string[]): Promise<void> {
  const noted = itemsToPlace.get(client);
  if (!noted) {
    if ((await getProjectSpaceRoot(client)) === null) return;
    throw new Error("An item gets its place in a project space only in a managed transaction");
  }
  for (const itemId of itemIds) noted.add(itemId);
  runAtBodyEndOnce(client, PLACE_ITEMS, placeItems);
}

/** A new item. Judged at the end of the transaction, after the caller linked it to a project or a parent task. */
export const projectSpaceItemCreateHook: ItemCreateHook = async ({ client, database, item }) => {
  if (isPlaced(database)) await placeAtBodyEnd(client, [item.id]);
};

/** An item whose project was purged while it was in the trash. */
export const projectSpaceItemRestoreHook: ItemRestoreHook = async ({ client, database, item }) => {
  if (isPlaced(database)) await placeAtBodyEnd(client, [item.id]);
};

/** Both ends of a removed edge: a cleared project, a cleared parent project, or a subtask taken out of its task. */
export const projectSpaceEdgeChangedHook: RelationEdgeChangedHook = async ({ client, op, itemA, itemB }) => {
  if (op === "delete") await placeAtBodyEnd(client, [itemA, itemB]);
};

/** What a purged project held; the purge removes the edges itself, without the edge hooks. */
export const projectSpaceProjectPurgePreLockHook: ItemPurgePreLockHook = async ({ client, itemId }) => {
  if ((await getProjectSpaceRoot(client)) === null) return;
  const edges = await relationsStore.listAllRelationsForItem(client, itemId);
  await placeAtBodyEnd(
    client,
    edges.map((edge) => (edge.itemA === itemId ? edge.itemB : edge.itemA)),
  );
};

/** Every task below a purged one: the purge takes the trashed subtasks along, and a live one may stand below any. */
export const projectSpaceTaskPurgePreLockHook: ItemPurgePreLockHook = async ({ client, itemId }) => {
  if ((await getProjectSpaceRoot(client)) === null) return;
  const taskTreeId = await getTaskTreeDefinitionId(client);
  if (taskTreeId !== null) await placeAtBodyEnd(client, await listTaskDescendantIds(client, taskTreeId, itemId));
};

function isPlaced(database: { system: boolean; ownerModuleId: string | null }): boolean {
  return database.system && database.ownerModuleId !== null && PLACED_MODULE_IDS.includes(database.ownerModuleId);
}

/** Gives the root to every noted item that is live and has no place. The writes are the system's, not the member's. */
async function placeItems(client: PoolClient): Promise<void> {
  const noted = [...(itemsToPlace.get(client) ?? [])];
  const root = noted.length === 0 ? null : await getProjectSpaceRoot(client);
  if (root === null) return;
  const taskTreeId = await getTaskTreeDefinitionId(client);
  for (const relation of await listPlaceRelations(client)) {
    for (const itemId of await listItemsWithoutPlace(client, relation, noted, root, taskTreeId)) {
      await createRelationWithClient(client, {
        relationPropertyId: relation.propertyId,
        callerItemId: itemId,
        targetItemId: root,
      });
    }
  }
}

async function listItemsWithoutPlace(
  client: PoolClient,
  relation: PlaceRelation,
  itemIds: readonly string[],
  root: string,
  taskTreeId: string | null,
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT i.id FROM items i
      WHERE i.tenant_id = app_tenant_default() AND i.database_id = $1 AND i.id = ANY($2::uuid[]) AND i.deleted_at IS NULL
        AND i.id <> $3
        AND NOT ($4::boolean AND i.properties ->> 'systemActive' IS NOT NULL)
        AND NOT EXISTS (
          SELECT 1 FROM item_relations edge
           WHERE edge.tenant_id = i.tenant_id
             AND ((edge.relation_definition_id = $5 AND i.id = CASE WHEN $6::boolean THEN edge.item_a ELSE edge.item_b END)
               OR ($7::boolean AND edge.relation_definition_id = $8 AND edge.item_b = i.id))
        )
      ORDER BY i.id`,
    [
      relation.databaseId,
      itemIds,
      root,
      relation.moduleId === PROJECTS_MODULE_ID,
      relation.definitionId,
      relation.itemIsSideA,
      relation.moduleId === TASKS_MODULE_ID,
      taskTreeId,
    ],
  );
  return rows.map((row) => row.id);
}
