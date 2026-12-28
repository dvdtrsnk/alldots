// What moves with a single item into a shared project, and what it leaves of its old project. The set is closed as the
// set of a whole project is (`projectSet.ts`), from the items that belong to the named one.
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import * as databasesStore from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { listRelationsForItem } from "../chokePoint/relationsStore.js";
import {
  createRelationWithClient,
  deleteRelationWithClient,
  setRelationWithClient,
} from "../chokePoint/relationOps.js";
import { withTransaction } from "../db/pool.js";
import { NotFoundError } from "../errors.js";
import { listSystemProjectIds } from "../projects/projectTreeGuard.js";
import { projectSubtreeIdsSql } from "../projects/projectTree.js";
import { enqueueRollupRecomputeForEdge } from "../rollup/recompute.js";
import {
  FILES_MODULE_ID,
  PROJECTS_MODULE_ID,
  TASKS_MODULE_ID,
  TRANSCRIPTS_MODULE_ID,
} from "../seed/tenDatabaseKeys.js";
import { getSpaceProject } from "../tenancy/spaceProfilesStore.js";
import { loadRelationEdgeContext } from "../chokePoint/relationEdgeContext.js";
import { getRelationDefinition } from "../chokePoint/relationsStore.js";
import { SYSTEM_WRITER } from "../chokePoint/writerKind.js";
import { projectTreeEdgeWriteHook } from "../projects/projectTreeGuard.js";
import { readTranscriptionSourceFileItemId } from "../transcription/transcriptionJob.js";
import { listCopies } from "./copiesStore.js";
import { insertEdges } from "./parts/edges.js";
import type { TransferPart } from "./parts/part.js";
import { closeSet, readProjectSet, type ProjectSet } from "./projectSet.js";
import type { ProjectTransfer } from "./transferStore.js";
import {
  DATABASE_KEY_SQL,
  readSystemSchema,
  requireDatabaseId,
  requireDefinition,
  type SystemSchema,
} from "./systemSchema.js";

export type MovableKind = "task" | "event" | "file" | "transcript" | "project";

const EVENTS_DATABASE_KEY = "events";

export const DATABASE_KEY_BY_KIND: Readonly<Record<MovableKind, string>> = {
  task: TASKS_MODULE_ID,
  event: EVENTS_DATABASE_KEY,
  file: FILES_MODULE_ID,
  transcript: TRANSCRIPTS_MODULE_ID,
  project: PROJECTS_MODULE_ID,
};

const KIND_BY_DATABASE_KEY: ReadonlyMap<string, MovableKind> = new Map(
  (Object.keys(DATABASE_KEY_BY_KIND) as MovableKind[]).map((kind) => [DATABASE_KEY_BY_KIND[kind], kind]),
);

/**
 * The relations by which an item belongs to a project. `onProject` says whether the property is on the project's side;
 * the other end of its edge is the member.
 */
const CONTAINMENT: Readonly<Record<MovableKind, { relation: string; onProject: boolean }>> = {
  project: { relation: "projects.subprojects", onProject: true },
  task: { relation: "projects.tasks", onProject: true },
  event: { relation: "projects.events", onProject: true },
  transcript: { relation: "projects.transcripts", onProject: true },
  file: { relation: "files.projects", onProject: false },
};

/**
 * The kind of a live item of the tenant in scope; `notMovable` for one that belongs to no shared project, `null` for
 * none. A system project is not movable.
 */
export async function readItemKind(client: PoolClient, itemId: string): Promise<MovableKind | "notMovable" | null> {
  const { rows } = await client.query<{ database_key: string | null }>(
    `SELECT CASE WHEN d.system THEN ${DATABASE_KEY_SQL} END AS database_key
       FROM items i JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
      WHERE i.tenant_id = app_tenant_default() AND i.id = $1 AND i.deleted_at IS NULL`,
    [itemId],
  );
  const [row] = rows;
  if (!row) return null;
  const kind = row.database_key === null ? undefined : KIND_BY_DATABASE_KEY.get(row.database_key);
  if (kind === undefined) return "notMovable";
  if (kind === "project" && (await listSystemProjectIds(client, [itemId])).length > 0) return "notMovable";
  return kind;
}

/** What the space says about the move, read before it: the personal half cannot see the space. */
export interface SpaceFacts {
  /** The root of the shared project, for which copies are made. */
  copyProjectId: string;
  /** The copies the person's map named when the facts were read. */
  knownCopyIds: ReadonlySet<string>;
  /** Those of them that are still in the space, trashed ones included. */
  presentCopyIds: ReadonlySet<string>;
}

/** The kinds of copies a move of an item makes and reuses. */
export const COPY_KINDS = ["person", "company", "file", "page"] as const;

export async function readSpaceFacts(
  pool: Pool,
  input: { personalTenantId: string; spaceTenantId: string },
): Promise<SpaceFacts> {
  const known = await runInTenant(input.personalTenantId, () =>
    withTransaction(pool, async (client) => {
      const ids: string[] = [];
      for (const kind of COPY_KINDS) ids.push(...(await listCopies(client, input.spaceTenantId, kind)).values());
      return ids;
    }),
  );
  return runInTenant(input.spaceTenantId, () =>
    withTransaction(pool, async (client) => {
      const project = await getSpaceProject(client);
      if (!project) throw new Error("The space has no project");
      const { rows } = await client.query<{ id: string }>(
        "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
        [known],
      );
      return {
        copyProjectId: project.id,
        knownCopyIds: new Set(known),
        presentCopyIds: new Set(rows.map((row) => row.id)),
      };
    }),
  );
}

export interface ItemSet {
  set: ProjectSet;
  /** The items that can have a project of their own, which the move takes from them. */
  members: readonly { id: string; kind: MovableKind }[];
  /** The members the target project gets whether or not they had a project. */
  headIds: readonly string[];
}

const ids = (rows: { id: string }[]): string[] => rows.map((row) => row.id);

/** The columns of the edges of `kind`'s containment: the member's and the project's, each `item_a` or `item_b`. */
function containmentColumns(schema: SystemSchema, kind: MovableKind) {
  const { relation, onProject } = CONTAINMENT[kind];
  const { id, side } = requireDefinition(schema, relation);
  const memberIsA = onProject ? side === "b" : side === "a";
  return { definitionId: id, member: memberIsA ? "item_a" : "item_b", project: memberIsA ? "item_b" : "item_a" };
}

async function listProjectsOf(
  client: PoolClient,
  schema: SystemSchema,
  kind: MovableKind,
  itemIds: readonly string[],
): Promise<string[]> {
  const { definitionId, member, project } = containmentColumns(schema, kind);
  // The names of the two columns are what is interpolated.
  const { rows } = await client.query<{ id: string }>(
    `SELECT DISTINCT ${project} AS id FROM item_relations
      WHERE tenant_id = app_tenant_default() AND relation_definition_id = $1 AND ${member} = ANY($2::uuid[])`,
    [definitionId, itemIds],
  );
  return ids(rows);
}

/** Of `candidates`, those with no project of their own or one of `projectIds`. */
async function withoutOtherProject(
  client: PoolClient,
  schema: SystemSchema,
  kind: MovableKind,
  candidates: readonly string[],
  projectIds: readonly string[],
): Promise<string[]> {
  const { definitionId, member, project } = containmentColumns(schema, kind);
  // Only the literal column names of the containment are interpolated; every value is a parameter.
  const { rows } = await client.query<{ id: string }>(
    `SELECT c.id FROM unnest($1::uuid[]) AS c (id)
      WHERE NOT EXISTS (SELECT 1 FROM item_relations edge
        WHERE edge.tenant_id = app_tenant_default() AND edge.relation_definition_id = $2 AND edge.${member} = c.id
          AND NOT edge.${project} = ANY($3::uuid[]))`,
    [candidates, definitionId, projectIds],
  );
  return ids(rows);
}

interface Named {
  id: string;
  database_id: string;
  properties: Record<string, unknown>;
}

const textOf = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/** The named task's whole series, with the subtasks that go where it goes. */
async function seedsOfTask(client: PoolClient, schema: SystemSchema, root: Named) {
  const seriesId = textOf(root.properties.seriesId);
  let heads = [root.id];
  if (seriesId !== null) {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM items
        WHERE tenant_id = app_tenant_default() AND database_id = $1 AND deleted_at IS NULL
          AND (properties ->> 'seriesId' = $2
            OR id IN (SELECT item_id FROM task_recurrence
                       WHERE tenant_id = app_tenant_default() AND series_id::text = $2))`,
      [root.database_id, seriesId],
    );
    heads = [...new Set([...heads, ...ids(rows)])];
  }
  const projects = await listProjectsOf(client, schema, "task", [root.id]);
  heads = [...new Set([root.id, ...(await withoutOtherProject(client, schema, "task", heads, projects))])];
  const subtasks = requireDefinition(schema, "tasks.subtasks");
  const [parent, child] = subtasks.side === "a" ? ["item_a", "item_b"] : ["item_b", "item_a"];
  const all = new Set(heads);
  for (let frontier = heads; frontier.length > 0;) {
    // Only the literal column names of the containment are interpolated; every value is a parameter.
    const { rows } = await client.query<{ id: string }>(
      `SELECT task.id FROM item_relations edge
         JOIN items task ON task.tenant_id = edge.tenant_id AND task.id = edge.${child} AND task.deleted_at IS NULL
        WHERE edge.tenant_id = app_tenant_default() AND edge.relation_definition_id = $1
          AND edge.${parent} = ANY($2::uuid[])`,
      [subtasks.id, frontier],
    );
    const found = ids(rows).filter((id) => !all.has(id));
    frontier = await withoutOtherProject(client, schema, "task", found, projects);
    for (const id of frontier) all.add(id);
  }
  return { headIds: heads, members: [...all].map((id) => ({ id, kind: "task" as const })) };
}

/** The series the named event is, or is a day of, with every day of it. */
async function seedsOfEvent(client: PoolClient, schema: SystemSchema, root: Named) {
  const masterId = textOf(root.properties.seriesId) ?? root.id;
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE tenant_id = app_tenant_default() AND database_id = $1 AND deleted_at IS NULL
        AND (id::text = $2 OR properties ->> 'seriesId' = $2)`,
    [root.database_id, masterId],
  );
  const members = ids(rows).map((id) => ({ id, kind: "event" as const }));
  const all = members.map(({ id }) => id);
  const projects = await listProjectsOf(client, schema, "event", [root.id]);
  const days = await withoutOtherProject(client, schema, "event", all, projects);
  const heads = new Set([...all.filter((id) => id === masterId), root.id, ...days]);
  return { headIds: [...heads], members };
}

/** A transcript goes with the file it was made of, and a file with the transcripts made of it. */
async function seedsOfRecording(client: PoolClient, schema: SystemSchema, root: Named, kind: "file" | "transcript") {
  const members: { id: string; kind: MovableKind }[] = [{ id: root.id, kind }];
  if (kind === "file") {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM items
        WHERE tenant_id = app_tenant_default() AND database_id = $1 AND deleted_at IS NULL
          AND properties ->> 'link' = 'alldots://items/' || $2`,
      [schema.databases.get(TRANSCRIPTS_MODULE_ID) ?? null, root.id],
    );
    members.push(...ids(rows).map((id) => ({ id, kind: "transcript" as const })));
  } else {
    const source = readTranscriptionSourceFileItemId(root.properties.link);
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM items
        WHERE tenant_id = app_tenant_default() AND database_id = $1 AND deleted_at IS NULL AND id::text = $2`,
      [schema.databases.get(FILES_MODULE_ID) ?? null, source],
    );
    members.push(...ids(rows).map((id) => ({ id, kind: "file" as const })));
  }
  return { headIds: [root.id], members };
}

async function seedsOf(client: PoolClient, schema: SystemSchema, root: Named, kind: MovableKind) {
  if (kind === "task") return seedsOfTask(client, schema, root);
  if (kind === "event") return seedsOfEvent(client, schema, root);
  if (kind === "file" || kind === "transcript") return seedsOfRecording(client, schema, root, kind);
  const { rows } = await client.query<{ id: string }>(projectSubtreeIdsSql(1, 2), [
    requireDefinition(schema, "projects.subprojects").id,
    root.id,
  ]);
  return { headIds: [root.id], members: ids(rows).map((id) => ({ id, kind: "project" as const })) };
}

async function readReusedCopies(
  client: PoolClient,
  spaceTenantId: string,
  facts: SpaceFacts,
): Promise<Map<string, string>> {
  const reused = new Map<string, string>();
  for (const kind of ["person", "company", "file"] as const) {
    for (const [original, copy] of await listCopies(client, spaceTenantId, kind)) {
      if (facts.presentCopyIds.has(copy)) reused.set(original, copy);
    }
  }
  return reused;
}

/** The set of one item of the tenant in scope; `null` when it is not a live item of a movable kind. */
export async function readItemSet(
  client: PoolClient,
  input: { itemId: string; spaceTenantId: string; facts: SpaceFacts },
  parts: readonly TransferPart[],
): Promise<ItemSet | null> {
  const kind = await readItemKind(client, input.itemId);
  if (kind === null || kind === "notMovable") return null;
  const schema = await readSystemSchema(client);
  const { rows } = await client.query<Named>(
    "SELECT id, database_id, properties FROM items WHERE tenant_id = app_tenant_default() AND id = $1",
    [input.itemId],
  );
  const [root] = rows;
  if (!root) return null;
  const { headIds, members } = await seedsOf(client, schema, root, kind);
  const formerProjectIds: string[] = [];
  for (const movable of new Set(members.map((member) => member.kind))) {
    const ofKind = members.filter((member) => member.kind === movable).map((member) => member.id);
    formerProjectIds.push(...(await listProjectsOf(client, schema, movable, ofKind)));
  }
  const set = await closeSet(
    client,
    {
      schema,
      rootItemId: root.id,
      copyProjectId: input.facts.copyProjectId,
      seeds: members.map(({ id }) => id),
      reusedCopies: await readReusedCopies(client, input.spaceTenantId, input.facts),
      formerProjectIds,
    },
    parts,
  );
  const known = new Set(members.map((member) => member.id));
  const files = await listFilesWithInheritedProject(
    client,
    schema,
    set.itemIds.filter((id) => !known.has(id)),
  );
  return { set, members: [...members, ...files.map((id) => ({ id, kind: "file" as const }))], headIds };
}

/** The files among them whose project is inherited, and so follows the item that brought it. */
async function listFilesWithInheritedProject(
  client: PoolClient,
  schema: SystemSchema,
  itemIds: readonly string[],
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT i.id FROM items i
       JOIN value_links v ON v.tenant_id = i.tenant_id AND v.item_id = i.id AND v.property_key = 'projects'
      WHERE i.tenant_id = app_tenant_default() AND i.id = ANY($1::uuid[]) AND i.database_id = $2 AND v.state = 'on'`,
    [itemIds, requireDatabaseId(schema, FILES_MODULE_ID)],
  );
  return ids(rows);
}

/**
 * What a transfer into a space moves, read in the source: the set of its project, or of its item with `facts`; `null`
 * when what it names is not there to move. A whole project has no members to take from another.
 */
export async function readTransferSet(
  client: PoolClient,
  transfer: ProjectTransfer,
  facts: SpaceFacts | null,
  parts: readonly TransferPart[],
): Promise<ItemSet | null> {
  if (transfer.direction !== "item") {
    const set = await readProjectSet(client, transfer.projectItemId, parts);
    return set && { set, members: [], headIds: [] };
  }
  if (!facts) throw new Error("The move of an item needs what its space says");
  const input = { itemId: transfer.projectItemId, spaceTenantId: transfer.spaceTenantId, facts };
  return readItemSet(client, input, parts);
}

/** The facts of the space for a transfer of an item, `null` for any other. */
export async function readTransferFacts(pool: Pool, transfer: ProjectTransfer): Promise<SpaceFacts | null> {
  return transfer.direction === "item" ? readSpaceFacts(pool, transfer) : null;
}

/** The projects the members would be taken from: those of theirs that do not move with them. */
export async function detachableProjectIds(client: PoolClient, item: ItemSet): Promise<string[]> {
  const projects = new Set<string>();
  for (const kind of Object.keys(CONTAINMENT) as MovableKind[]) {
    const memberIds = item.members.filter((member) => member.kind === kind).map((member) => member.id);
    if (memberIds.length === 0) continue;
    for (const id of await listProjectsOf(client, item.set.schema, kind, memberIds)) projects.add(id);
  }
  return [...projects].filter((id) => !item.set.itemIds.includes(id));
}

/**
 * Removes the edges by which the members belong to a project that does not move with them, and returns which members
 * had one. The item is put into another project, so no pointer is left of the old one.
 */
export async function detachFromFormerProjects(client: PoolClient, item: ItemSet): Promise<string[]> {
  const detached: string[] = [];
  for (const kind of Object.keys(CONTAINMENT) as MovableKind[]) {
    const memberIds = item.members.filter((member) => member.kind === kind).map((member) => member.id);
    if (memberIds.length === 0) continue;
    const { definitionId, member, project } = containmentColumns(item.set.schema, kind);
    // Only the literal column names of the containment are interpolated; every value is a parameter.
    const { rows, rowCount } = await client.query<{ member_id: string; item_a: string; item_b: string }>(
      `DELETE FROM item_relations
        WHERE tenant_id = app_tenant_default() AND relation_definition_id = $1 AND ${member} = ANY($2::uuid[])
          AND NOT ${project} = ANY($3::uuid[])
        RETURNING ${member} AS member_id, item_a, item_b`,
      [definitionId, memberIds, item.set.itemIds],
    );
    if (rowCount === 0) continue;
    for (const row of rows) {
      detached.push(row.member_id);
      await enqueueRollupRecomputeForEdge(client, {
        relationDefinitionId: definitionId,
        itemA: row.item_a,
        itemB: row.item_b,
      });
    }
  }
  return [...new Set(detached)];
}

/**
 * The ordinary change of an item's project within its tenant: the project becomes the only one it belongs to, or with
 * `null` it has none.
 */
export async function changeProject(
  client: PoolClient,
  input: { itemId: string; kind: MovableKind; projectId: string | null; userId: string },
): Promise<void> {
  const { itemId, kind, projectId, userId } = input;
  const { definitionId, member } = containmentColumns(await readSystemSchema(client), kind);
  const column = member === "item_a" ? "property_id_a" : "property_id_b";
  // Only the literal column names of the containment are interpolated; every value is a parameter.
  const { rows } = await client.query<{ property_id: string }>(
    `SELECT ${column} AS property_id FROM relation_definitions WHERE tenant_id = app_tenant_default() AND id = $1`,
    [definitionId],
  );
  const relationPropertyId = rows[0]?.property_id;
  if (relationPropertyId === undefined) throw new Error(`The containment of a ${kind} has no property`);
  const writer = { writerKind: "user" } as const;
  const relation = { relationPropertyId, callerItemId: itemId };
  // A file may belong to several projects; every other kind to one.
  if (kind !== "file") {
    await setRelationWithClient(client, { ...relation, targetItemId: projectId }, writer, userId);
    return;
  }
  let held = false;
  for (const edge of await listRelationsForItem(client, definitionId, itemId)) {
    const other = member === "item_a" ? edge.itemB : edge.itemA;
    if (other === projectId) held = true;
    else await deleteRelationWithClient(client, { ...relation, targetItemId: other }, undefined, writer, userId);
  }
  if (projectId !== null && !held) {
    await createRelationWithClient(client, { ...relation, targetItemId: projectId }, undefined, writer, userId);
  }
}

/** Refuses a target that is not a live project of the tenant in scope. */
export async function requireLiveProject(client: PoolClient, projectId: string): Promise<void> {
  const projects = await databasesStore.getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
  if (!projects) throw new Error("The tenant has no Projects database");
  const project = await itemsStore.getItemById(client, projects.id, projectId);
  if (!project || project.deletedAt) throw new NotFoundError("Project not found", { projectId });
}

/** Puts the moved members into the target project, in the scope of the space. */
export async function attachToProject(
  client: PoolClient,
  projectId: string,
  members: ItemSet["members"],
): Promise<void> {
  const schema = await readSystemSchema(client);
  const edges = members.map((moved) => {
    const { definitionId, member } = containmentColumns(schema, moved.kind);
    const [itemA, itemB] = member === "item_a" ? [moved.id, projectId] : [projectId, moved.id];
    return { kind: moved.kind, id: randomUUID(), definitionId, itemA, itemB, metadata: "{}" };
  });
  // The edges are inserted beside the choke point, so the guard of the project tree is asked here.
  for (const edge of edges.filter(({ kind }) => kind === "project")) {
    const definition = await getRelationDefinition(client, edge.definitionId);
    if (definition === null) continue;
    await projectTreeEdgeWriteHook({
      client,
      edgeContext: await loadRelationEdgeContext(client, definition.propertyIdA),
      callerItemId: edge.itemA,
      targetItemId: edge.itemB,
      writer: SYSTEM_WRITER,
      checkOnly: true,
    });
  }
  await insertEdges(client, edges);
}
