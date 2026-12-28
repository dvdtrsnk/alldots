import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { withTransaction } from "../../db/pool.js";
import type { BlobStorageWriter } from "../../mail/blobStorage.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "../../testSupport/projectTreeFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { withTenantTransaction } from "../../testSupport/tenantFixtures.js";
import { purgeExpiredTrash } from "../../trash/purgeExpiredTrash.js";
import type { FilterNode } from "../../views/filterTree.js";
import { listProjectAncestorIds, listProjectDescendantIds } from "../projectTree.js";

// Seeding the system databases of one tenant is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 120_000;
const PURGE_AGE_DAYS = 31;

let admin: Pool;
let pool: Pool;
let world: ProjectTreeWorld;

const sorted = (ids: readonly string[]): string[] => [...ids].sort();

/** The ids of the tasks `filter` selects, sorted. */
async function selectedTasks(filter: FilterNode): Promise<string[]> {
  const page = await world.run(() => world.cp.queryDatabaseItems(world.databaseId("tasks"), { filter, limit: 500 }));
  return page.items.map((item) => item.id).sort();
}

/** The tasks that read as belonging to `projectId` or to a live project below it. */
const tasksInSubtree = (projectId: string): Promise<string[]> =>
  selectedTasks({ type: "relation_in_project_subtree", property: "project", value: projectId });

function readIn<T>(read: (client: PoolClient) => Promise<T>): Promise<T> {
  return world.run(() => withTransaction(pool, read));
}

const ancestorsOf = (projectId: string): Promise<string[]> =>
  readIn((client) => listProjectAncestorIds(client, projectId));
const descendantsOf = async (projectId: string): Promise<string[]> =>
  sorted(await readIn((client) => listProjectDescendantIds(client, projectId)));

interface StoredEdge {
  id: string;
  parentId: string;
}

/**
 * The edge that stores `childId` under its parent, trashed projects included. The choke point lists live edges only,
 * so a test about what a trashed or purged project leaves behind reads the stored row itself.
 */
async function storedParentEdge(childId: string): Promise<StoredEdge | null> {
  return world.run(() =>
    withTenantTransaction(pool, world.tenantId, async (client) => {
      const { rows } = await client.query<{ id: string; item_a: string }>(
        `SELECT edge.id, edge.item_a FROM item_relations edge
           JOIN relation_definitions definition ON definition.id = edge.relation_definition_id
          WHERE definition.property_id_a = $1 AND edge.item_b = $2`,
        [world.subprojectsPropertyId, childId],
      );
      const [row] = rows;
      return row === undefined ? null : { id: row.id, parentId: row.item_a };
    }),
  );
}

/** The stored row of a project, whether it is trashed or live; `null` once it is gone. */
async function storedProject(projectId: string) {
  return world.run(() => world.cp.getItem(world.projectsDatabaseId, projectId));
}

async function liveProject(projectId: string) {
  const project = await storedProject(projectId);
  if (project === null) throw new Error(`Project ${projectId} is gone`);
  expect(project.deletedAt, `project ${projectId} is live`).toBeNull();
  return project;
}

/** Ages the trashing of `projectId` past the retention. The choke point cannot trash an item in the past. */
async function ageTrashing(projectId: string): Promise<void> {
  await world.run(() =>
    withTenantTransaction(pool, world.tenantId, async (client) => {
      const result = await client.query(
        "UPDATE items SET deleted_at = now() - ($2 || ' days')::interval WHERE id = $1 AND deleted_at IS NOT NULL",
        [projectId, String(PURGE_AGE_DAYS)],
      );
      if (result.rowCount !== 1) throw new Error(`Project ${projectId} was not trashed`);
    }),
  );
}

/** Blob storage no project purge reaches: a call means the sweep removed bytes this test never stored. */
const unusedStorage: BlobStorageWriter = {
  writeStream: () => Promise.reject(new Error("not used by the purge")),
  readStream: () => {
    throw new Error("not used by the purge");
  },
  delete: () => Promise.reject(new Error("not used by the purge")),
};

/** A parent with two children, one of which has a child of its own, each with a task of its own. */
async function familyWithTasks() {
  const parent = await world.newProject({ name: "Parent project" });
  const childA = await world.newProject({ name: "Child project A" });
  const childB = await world.newProject({ name: "Child project B" });
  const grandchild = await world.newProject({ name: "Grandchild project" });
  await world.setParent(childA, parent);
  await world.setParent(childB, parent);
  await world.setParent(grandchild, childA);
  const task = {
    parent: await world.newLinkedItem("tasks", "project", parent),
    childA: await world.newLinkedItem("tasks", "project", childA),
    childB: await world.newLinkedItem("tasks", "project", childB),
    grandchild: await world.newLinkedItem("tasks", "project", grandchild),
  };
  return { parent, childA, childB, grandchild, task };
}

describe("the project tree and the Trash", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data");
    await resetDatabase(admin);
    world = await createProjectTreeWorld(pool, await createTestTenant(admin));
  }, SEEDING_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  describe("trashing a parent", () => {
    it("does not trash a child or a grandchild, and leaves every edge and every task in place", async () => {
      const { parent, childA, childB, grandchild, task } = await familyWithTasks();
      const edges = {
        childA: await storedParentEdge(childA),
        childB: await storedParentEdge(childB),
        grandchild: await storedParentEdge(grandchild),
      };
      expect(edges.childA?.parentId).toBe(parent);

      await world.trash(parent);

      expect((await storedProject(parent))?.deletedAt, "the parent is trashed").not.toBeNull();
      for (const id of [childA, childB, grandchild]) await liveProject(id);
      expect({
        childA: await storedParentEdge(childA),
        childB: await storedParentEdge(childB),
        grandchild: await storedParentEdge(grandchild),
      }).toEqual(edges);
      for (const [name, taskId] of Object.entries(task)) {
        if (name === "parent") continue;
        const stored = await world.run(() => world.cp.getItem(world.databaseId("tasks"), taskId));
        expect(stored?.deletedAt, `the task of ${name} is live`).toBeNull();
      }
    });

    it("makes a child read as top level through the tree helpers, and its own subtree stays its own", async () => {
      const grandparent = await world.newProject();
      const parent = await world.newProject();
      const child = await world.newProject();
      const grandchild = await world.newProject();
      await world.setParent(parent, grandparent);
      await world.setParent(child, parent);
      await world.setParent(grandchild, child);
      expect(await ancestorsOf(child), "before the trash").toEqual([parent, grandparent]);
      expect(await descendantsOf(grandparent), "before the trash").toEqual(sorted([parent, child, grandchild]));

      await world.trash(parent);

      expect(await ancestorsOf(child), "the child has no live ancestor").toEqual([]);
      expect(await ancestorsOf(grandchild), "the grandchild stops at the child").toEqual([child]);
      expect(await descendantsOf(grandparent), "the walk does not pass the trashed parent").toEqual([]);
      expect(await descendantsOf(child), "the child keeps its own children").toEqual([grandchild]);
    });

    it("makes a child read as top level through the subtree filter", async () => {
      const grandparent = await world.newProject();
      const parent = await world.newProject();
      const child = await world.newProject();
      const grandchild = await world.newProject();
      await world.setParent(parent, grandparent);
      await world.setParent(child, parent);
      await world.setParent(grandchild, child);
      const task = {
        grandparent: await world.newLinkedItem("tasks", "project", grandparent),
        parent: await world.newLinkedItem("tasks", "project", parent),
        child: await world.newLinkedItem("tasks", "project", child),
        grandchild: await world.newLinkedItem("tasks", "project", grandchild),
      };
      expect(await tasksInSubtree(grandparent), "before the trash").toEqual(sorted(Object.values(task)));

      await world.trash(parent);

      // The trashed parent and everything below it drop out of the grandparent's reads.
      expect(await tasksInSubtree(grandparent)).toEqual([task.grandparent]);
      // The child is a root now: its own reads cover it and its descendants, nothing above it.
      expect(await tasksInSubtree(child)).toEqual(sorted([task.child, task.grandchild]));
      expect(await tasksInSubtree(grandchild)).toEqual([task.grandchild]);
    });

    it("nests the children again when the parent is restored, with no write to a child or to an edge", async () => {
      const { parent, childA, childB, grandchild, task } = await familyWithTasks();
      const before = {
        edges: [await storedParentEdge(childA), await storedParentEdge(childB), await storedParentEdge(grandchild)],
        versions: [
          (await liveProject(childA)).version,
          (await liveProject(childB)).version,
          (await liveProject(grandchild)).version,
        ],
      };
      await world.trash(parent);
      expect(await ancestorsOf(childA)).toEqual([]);

      await world.restore(parent);

      expect(await ancestorsOf(childA)).toEqual([parent]);
      expect(await ancestorsOf(grandchild)).toEqual([childA, parent]);
      expect(await descendantsOf(parent)).toEqual(sorted([childA, childB, grandchild]));
      expect(await tasksInSubtree(parent)).toEqual(sorted(Object.values(task)));
      // Nothing was written for the children: the same edge rows, the same item versions.
      expect([
        await storedParentEdge(childA),
        await storedParentEdge(childB),
        await storedParentEdge(grandchild),
      ]).toEqual(before.edges);
      expect([
        (await liveProject(childA)).version,
        (await liveProject(childB)).version,
        (await liveProject(grandchild)).version,
      ]).toEqual(before.versions);
    });

    it("removes the parent's edges when it is purged and leaves the children as roots with their content intact", async () => {
      const { parent, childA, childB, grandchild, task } = await familyWithTasks();
      const content = {
        childA: (await liveProject(childA)).properties,
        childB: (await liveProject(childB)).properties,
        grandchild: (await liveProject(grandchild)).properties,
      };
      await world.trash(parent);
      await ageTrashing(parent);

      await world.run(() => purgeExpiredTrash(pool, unusedStorage));

      expect(await storedProject(parent), "the parent is gone").toBeNull();
      expect(await storedParentEdge(childA), "the edge to the purged parent is gone").toBeNull();
      expect(await storedParentEdge(childB)).toBeNull();
      expect(await world.parentOf(childA)).toBeNull();
      expect(await ancestorsOf(childA)).toEqual([]);
      // The children are live roots with the values they had; the grandchild still hangs under its own parent.
      expect({
        childA: (await liveProject(childA)).properties,
        childB: (await liveProject(childB)).properties,
        grandchild: (await liveProject(grandchild)).properties,
      }).toEqual(content);
      expect((await storedParentEdge(grandchild))?.parentId).toBe(childA);
      expect(await descendantsOf(childA)).toEqual([grandchild]);
      // The content of the children is still related to them, and their own subtrees read it.
      expect(await tasksInSubtree(childA)).toEqual(sorted([task.childA, task.grandchild]));
      expect(await tasksInSubtree(childB)).toEqual([task.childB]);
    });

    it("lets a child that was a root before the purge be moved under another project afterwards", async () => {
      const parent = await world.newProject();
      const child = await world.newProject();
      const other = await world.newProject();
      await world.setParent(child, parent);
      await world.trash(parent);
      await ageTrashing(parent);
      await world.run(() => purgeExpiredTrash(pool, unusedStorage));

      await world.setParent(child, other);

      expect(await world.parentOf(child)).toBe(other);
    });
  });

  describe("trashing a child", () => {
    it("leaves the parent, its edges and its other children untouched", async () => {
      const { parent, childA, childB, task } = await familyWithTasks();
      const parentBefore = await liveProject(parent);
      const siblingBefore = await liveProject(childB);
      const siblingEdge = await storedParentEdge(childB);

      await world.trash(childA);

      const parentAfter = await liveProject(parent);
      expect({ version: parentAfter.version, properties: parentAfter.properties }).toEqual({
        version: parentBefore.version,
        properties: parentBefore.properties,
      });
      expect((await liveProject(childB)).version).toBe(siblingBefore.version);
      expect(await storedParentEdge(childB)).toEqual(siblingEdge);
      // Only the trashed child and what sits below it drop out of the parent's reads.
      expect(await descendantsOf(parent)).toEqual([childB]);
      expect(await tasksInSubtree(parent)).toEqual(sorted([task.parent, task.childB]));
    });

    it("nests the child again when it is restored, with no write to the parent or to the edge", async () => {
      const { parent, childA, grandchild, task } = await familyWithTasks();
      const parentVersion = (await liveProject(parent)).version;
      const edge = await storedParentEdge(childA);
      await world.trash(childA);

      await world.restore(childA);

      expect((await liveProject(parent)).version).toBe(parentVersion);
      expect(await storedParentEdge(childA)).toEqual(edge);
      expect(await ancestorsOf(grandchild)).toEqual([childA, parent]);
      expect(await tasksInSubtree(parent)).toEqual(sorted(Object.values(task)));
    });
  });

  describe("status never cascades", () => {
    const patchStatus = (projectId: string, status: string) =>
      world.run(() =>
        world.cp.updateItem({
          databaseId: world.projectsDatabaseId,
          itemId: projectId,
          propertiesPatch: { status },
        }),
      );

    async function familyWithStatuses() {
      const parent = await world.newProject({ status: "inProgress" });
      const active = await world.newProject({ status: "inProgress" });
      const longTerm = await world.newProject({ status: "longTerm" });
      await world.setParent(active, parent);
      await world.setParent(longTerm, parent);
      const tasks = [
        await world.newLinkedItem("tasks", "project", parent),
        await world.newLinkedItem("tasks", "project", active),
        await world.newLinkedItem("tasks", "project", longTerm),
      ];
      return { parent, active, longTerm, tasks };
    }

    it.each(["done", "archived"])("closing a parent as %s writes nothing to its children", async (status) => {
      const { parent, active, longTerm, tasks } = await familyWithStatuses();
      const before = [await liveProject(active), await liveProject(longTerm)];

      const closed = await patchStatus(parent, status);

      expect(closed.properties.status).toBe(status);
      expect(closed.properties.completedAt, "the parent itself is completed").not.toBeNull();
      const after = [await liveProject(active), await liveProject(longTerm)];
      expect(after.map((child) => child.version)).toEqual(before.map((child) => child.version));
      expect(after.map((child) => child.properties)).toEqual(before.map((child) => child.properties));
      expect(after.map((child) => child.properties.status)).toEqual(["inProgress", "longTerm"]);
      // The tree reads the same: a closed parent still holds its children and their content.
      expect(await world.subprojectsOf(parent)).toEqual(sorted([active, longTerm]));
      expect(await ancestorsOf(active)).toEqual([parent]);
      expect(await tasksInSubtree(parent)).toEqual(sorted(tasks));
    });

    it.each(["done", "archived"])("closing a child as %s writes nothing to its parent", async (status) => {
      const { parent, active, longTerm, tasks } = await familyWithStatuses();
      const parentBefore = await liveProject(parent);
      const siblingBefore = await liveProject(longTerm);

      const closed = await patchStatus(active, status);

      expect(closed.properties.status).toBe(status);
      const parentAfter = await liveProject(parent);
      expect({ version: parentAfter.version, properties: parentAfter.properties }).toEqual({
        version: parentBefore.version,
        properties: parentBefore.properties,
      });
      expect((await liveProject(longTerm)).version).toBe(siblingBefore.version);
      // The closed child stays in the tree, so the parent still reads its content.
      expect(await ancestorsOf(active)).toEqual([parent]);
      expect(await tasksInSubtree(parent)).toEqual(sorted(tasks));
    });

    it("reopening a closed parent writes nothing to its children either", async () => {
      const { parent, active } = await familyWithStatuses();
      await patchStatus(parent, "done");
      const before = await liveProject(active);

      const reopened = await patchStatus(parent, "inProgress");

      expect(reopened.properties.status).toBe("inProgress");
      expect((await liveProject(active)).version).toBe(before.version);
    });
  });
});
