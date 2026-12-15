import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import type { WriterIdentity } from "../chokePoint/writerKind.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../db/pool.js";
import { seedSystem } from "../seed/seedSystem.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { withTenantTransaction } from "./tenantFixtures.js";

/**
 * One seeded tenant with helpers that build and read the project hierarchy only through production writes (the choke
 * point), as the runtime role: row-level security applies to every helper. Every project is created with the system
 * writer unless a helper says otherwise.
 */
export interface ProjectTreeWorld {
  tenantId: string;
  cp: ChokePoint;
  projectsDatabaseId: string;
  /** The id of the system database `databaseKey` (for example `tasks`) of the tenant. */
  databaseId(databaseKey: string): string;
  /** The system project that owns the system database `databaseKey` (for example `books`). */
  ownerProjectId(databaseKey: string): string;
  /** `Projects.subprojects`, side A of the tree relation: the property of the parent. */
  subprojectsPropertyId: string;
  /** `Projects.parent`, side B of the tree relation, single-valued: the property of the child. */
  parentPropertyId: string;
  /** Runs `fn` in the tenant's scope. */
  run<T>(fn: () => Promise<T>): Promise<T>;
  newProject(properties?: Record<string, unknown>): Promise<string>;
  /** A project of a system module: it carries `systemActive` (`active` false is a deactivated one). */
  newSystemProject(active?: boolean): Promise<string>;
  /**
   * Gives an existing project `systemActive` with a system-writer patch. The guard refuses an edge of a system project,
   * so a project of a tree becomes one only this way: it is how a test reaches a stored tree that holds one.
   */
  markAsSystemProject(projectId: string, active?: boolean): Promise<void>;
  /** `relation.set` on `Projects.parent`; a `null` parent clears it. */
  setParent(childId: string, parentId: string | null, writer?: WriterIdentity): Promise<void>;
  /** `relation.put` on `Projects.parent`, the child's own side: it does not replace a parent the child has. */
  putParent(childId: string, parentId: string, writer?: WriterIdentity): Promise<void>;
  /** `relation.put` on `Projects.subprojects`. */
  addSubproject(parentId: string, childId: string, writer?: WriterIdentity): Promise<void>;
  /** `relation.delete` on `Projects.subprojects`. */
  removeSubproject(parentId: string, childId: string, writer?: WriterIdentity): Promise<void>;
  /** `relation.delete` on `Projects.parent`. */
  removeParent(childId: string, parentId: string, writer?: WriterIdentity): Promise<void>;
  parentOf(projectId: string): Promise<string | null>;
  /** The direct children, stored edges as the project's own side lists them, sorted by id. */
  subprojectsOf(projectId: string): Promise<string[]>;
  /**
   * Stores one edge of the tree relation with a plain `INSERT`, outside the choke point and so outside the guard, for a
   * state no write leaves: a cycle, or a tree deeper than `PROJECT_TREE_MAX_DEPTH`. Row-level security still applies.
   */
  insertRawTreeEdge(parentId: string, childId: string): Promise<void>;
  /** The edges of the tree relation, trashed projects' included. */
  edgeCount(): Promise<number>;
  /** The projects stored in the tenant, trashed ones included. */
  projectCount(): Promise<number>;
  /** `levels` new projects, each under the one before it; returned from the root down. */
  newChain(levels: number): Promise<string[]>;
  /**
   * Moves `projectId` to the trash as the system writer. The cascade is the item's own (the items below it through
   * `parentItemId` and what its module's cascade expansion adds), and it follows no edge of the project tree: the
   * subprojects stay live and read as top level.
   */
  trash(projectId: string): Promise<void>;
  /** Brings a trashed project back as the system writer. */
  restore(projectId: string): Promise<void>;
  /**
   * A new item of the system database `databaseKey` (for example `tasks`) related to `projectId` through the relation
   * property `relationKey` of that database (for example `project`, or `projects` on Files).
   */
  newLinkedItem(
    databaseKey: string,
    relationKey: string,
    projectId: string,
    properties?: Record<string, unknown>,
  ): Promise<string>;
  /** Writes one edge from `itemId`'s own relation property `relationKey` (`relation.put`). */
  link(databaseKey: string, relationKey: string, itemId: string, targetId: string): Promise<void>;
  /** A writer identity of an agent run in `projectId`. */
  agentWriter(projectId: string): WriterIdentity;
}

/** Seeds `tenantId` and returns the helpers. `pool` must be a runtime-role pool, so row-level security applies. */
export async function createProjectTreeWorld(pool: Pool, tenantId: string): Promise<ProjectTreeWorld> {
  const run = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(tenantId, fn);
  await run(() => seedSystem(pool, createViewTypeRegistry()));
  const cp = createChokePoint(pool);
  const projects = await run(() =>
    withTransaction(pool, (client) => getDatabaseByModuleId(client, PROJECTS_MODULE_ID)),
  );
  if (!projects) throw new Error("The Projects database was not seeded");
  const databases = await run(() => cp.listDatabases());
  const databaseId = (key: string): string => {
    const found = databases.find((candidate) => candidate.key === key);
    if (!found) throw new Error(`Missing database ${key}`);
    return found.id;
  };
  const ownerProjectId = (key: string): string => {
    const owner = databases.find((candidate) => candidate.key === key)?.ownerProjectItemId;
    if (!owner) throw new Error(`Database ${key} has no owner project`);
    return owner;
  };
  const propertyCache = new Map<string, Promise<Awaited<ReturnType<ChokePoint["listProperties"]>>>>();
  const propertyId = async (databaseKey: string, key: string): Promise<string> => {
    const id = databaseId(databaseKey);
    let listed = propertyCache.get(id);
    if (listed === undefined) {
      listed = run(() => cp.listProperties(id));
      propertyCache.set(id, listed);
    }
    const property = (await listed).find((candidate) => candidate.key === key);
    if (!property) throw new Error(`Missing ${databaseKey} property ${key}`);
    return property.id;
  };
  const subprojectsPropertyId = await propertyId(PROJECTS_MODULE_ID, "subprojects");
  const parentPropertyId = await propertyId(PROJECTS_MODULE_ID, "parent");

  const edge = (relationPropertyId: string, callerItemId: string, targetItemId: string) => ({
    relationPropertyId,
    callerItemId,
    targetItemId,
  });
  const world: ProjectTreeWorld = {
    tenantId,
    cp,
    projectsDatabaseId: projects.id,
    databaseId,
    ownerProjectId,
    subprojectsPropertyId,
    parentPropertyId,
    run,
    async newProject(itemProperties = {}) {
      return (await run(() => cp.createItem({ databaseId: projects.id, properties: itemProperties }))).id;
    },
    newSystemProject(active = true) {
      return world.newProject({ systemActive: active });
    },
    async markAsSystemProject(projectId, active = true) {
      await run(() =>
        cp.updateItem({ databaseId: projects.id, itemId: projectId, propertiesPatch: { systemActive: active } }),
      );
    },
    async setParent(childId, parentId, writer) {
      await run(() =>
        cp.setRelation({ relationPropertyId: parentPropertyId, callerItemId: childId, targetItemId: parentId }, writer),
      );
    },
    async putParent(childId, parentId, writer) {
      await run(() => cp.createRelation(edge(parentPropertyId, childId, parentId), writer));
    },
    async addSubproject(parentId, childId, writer) {
      await run(() => cp.createRelation(edge(subprojectsPropertyId, parentId, childId), writer));
    },
    async removeSubproject(parentId, childId, writer) {
      await run(() => cp.deleteRelation(edge(subprojectsPropertyId, parentId, childId), writer));
    },
    async removeParent(childId, parentId, writer) {
      await run(() => cp.deleteRelation(edge(parentPropertyId, childId, parentId), writer));
    },
    async parentOf(projectId) {
      const entries = await run(() => cp.listItemRelations(projectId, parentPropertyId));
      return entries?.[0]?.targetItemId ?? null;
    },
    async subprojectsOf(projectId) {
      const entries = await run(() => cp.listItemRelations(projectId, subprojectsPropertyId));
      return (entries ?? []).map((entry) => entry.targetItemId).sort();
    },
    async projectCount() {
      return run(() =>
        withTenantTransaction(pool, tenantId, async (client) => {
          const { rows } = await client.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM items WHERE database_id = $1",
            [projects.id],
          );
          return rows[0]?.count ?? 0;
        }),
      );
    },
    async insertRawTreeEdge(parentId, childId) {
      await run(() =>
        withTenantTransaction(pool, tenantId, async (client) => {
          const { rowCount } = await client.query(
            `INSERT INTO item_relations (relation_definition_id, item_a, item_b)
             SELECT rd.id, $2, $3 FROM relation_definitions rd WHERE rd.property_id_a = $1`,
            [subprojectsPropertyId, parentId, childId],
          );
          if (rowCount !== 1) throw new Error("The raw tree edge was not stored");
        }),
      );
    },
    async edgeCount() {
      return run(() =>
        withTenantTransaction(pool, tenantId, async (client) => {
          const { rows } = await client.query<{ count: number }>(
            `SELECT count(*)::int AS count FROM item_relations edge
               JOIN relation_definitions definition ON definition.id = edge.relation_definition_id
              WHERE definition.property_id_a = $1`,
            [subprojectsPropertyId],
          );
          return rows[0]?.count ?? 0;
        }),
      );
    },
    async newChain(levels) {
      const ids: string[] = [];
      for (let level = 0; level < levels; level += 1) {
        const id = await world.newProject();
        const above = ids.at(-1);
        if (above !== undefined) await world.setParent(id, above);
        ids.push(id);
      }
      return ids;
    },
    async trash(projectId) {
      await run(() => cp.softDeleteItem(projects.id, projectId));
    },
    async restore(projectId) {
      await run(() => cp.restoreItem(projects.id, projectId));
    },
    async newLinkedItem(databaseKey, relationKey, projectId, itemProperties = {}) {
      const item = await run(() => cp.createItem({ databaseId: databaseId(databaseKey), properties: itemProperties }));
      await world.link(databaseKey, relationKey, item.id, projectId);
      return item.id;
    },
    async link(databaseKey, relationKey, itemId, targetId) {
      await run(async () => cp.createRelation(edge(await propertyId(databaseKey, relationKey), itemId, targetId)));
    },
    agentWriter(projectId) {
      return { writerKind: "agent", agentRunId: randomUUID(), agentProjectItemId: projectId };
    },
  };
  return world;
}
