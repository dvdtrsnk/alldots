import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { runAsSystem, runInSpace, type SpaceMemberRole } from "@alldots/shared";
import { computeDestructiveResourceProjection } from "../chokePoint/destructiveProjection.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import {
  assertRelationCreatableWithClient,
  assertRelationTargetLinkableWithClient,
  createRelationWithClient,
} from "../chokePoint/relationOps.js";
import type { WriterIdentity } from "../chokePoint/writerKind.js";
import { withTransaction } from "../db/pool.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { outcomeOf } from "../testSupport/heldTransaction.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "../testSupport/projectTreeFixtures.js";
import { newShareOwner } from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { createSeededSpace } from "../testSupport/spaceFixtures.js";

const PROJECT_SHARED = { name: "ConflictError", code: "project_shared" };
const FUTURE = new Date("2100-01-01T00:00:00Z");

interface ProjectSpace {
  space: ProjectTreeWorld;
  root: string;
  members: Record<SpaceMemberRole, string>;
}

let adminPool: Pool;
let pool: Pool;
let shared: ProjectSpace;

/** An active space with a member of each role whose profile names `root`, as a project's move into it leaves it. */
async function newProjectSpace(): Promise<ProjectSpace> {
  const [owner, editor, viewer] = [
    await newShareOwner(adminPool, pool),
    await newShareOwner(adminPool, pool),
    await newShareOwner(adminPool, pool),
  ];
  const spaceId = await createSeededSpace(pool, { ownerUserId: owner.userId, name: "Garden" });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      await activateMembership(client, spaceId, editor.userId, "editor");
      await activateMembership(client, spaceId, viewer.userId, "viewer");
    }),
  );
  const space = await createProjectTreeWorld(pool, spaceId);
  const root = await space.newProject({ name: "Garden" });
  // The move of a project is what names it in the profile; it has no writer here.
  await adminPool.query("UPDATE space_profiles SET project_item_id = $2 WHERE tenant_id = $1", [spaceId, root]);
  return { space, root, members: { owner: owner.userId, editor: editor.userId, viewer: viewer.userId } };
}

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  shared = await newProjectSpace();
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

const asMember = <T>({ space, members }: ProjectSpace, role: SpaceMemberRole, fn: () => Promise<T>): Promise<T> =>
  runInSpace(space.tenantId, { userId: members[role], role }, fn);

async function edgesAndTrash(spaceId: string): Promise<unknown> {
  const { rows } = await adminPool.query<Record<string, unknown>>(
    `SELECT (SELECT json_agg(json_build_array(item_a, item_b) ORDER BY item_a, item_b) FROM item_relations WHERE tenant_id = $1) AS edges,
            (SELECT json_agg(json_build_array(id, version, deleted_at) ORDER BY id) FROM items WHERE tenant_id = $1) AS items`,
    [spaceId],
  );
  return rows;
}

/** The project of a Task, an Event or a Transcript. */
async function projectOf({ space }: ProjectSpace, databaseKey: string, itemId: string): Promise<string[]> {
  return space.run(async () => {
    const property = (await space.cp.listProperties(space.databaseId(databaseKey))).find(
      ({ key }) => key === "project",
    );
    if (!property) throw new Error(`${databaseKey} has no project property`);
    return ((await space.cp.listItemRelations(itemId, property.id)) ?? []).map((entry) => entry.targetItemId);
  });
}

describe("the root", () => {
  const writers: ReadonlyArray<readonly [string, (project: ProjectSpace) => WriterIdentity | undefined]> = [
    ["a person", ({ members }) => ({ writerKind: "user", onBehalfOfUserId: members.owner })],
    ["an agent of the root", ({ space, root }) => space.agentWriter(root)],
    ["the system", () => undefined],
  ];
  const attempts: ReadonlyArray<
    readonly [string, (project: ProjectSpace, other: string, writer?: WriterIdentity) => Promise<unknown>]
  > = [
    [
      "trashed",
      ({ space, root }, _other, writer) => space.cp.softDeleteItem(space.projectsDatabaseId, root, undefined, writer),
    ],
    [
      "restored",
      ({ space, root }, _other, writer) => space.cp.restoreItem(space.projectsDatabaseId, root, undefined, writer),
    ],
    [
      "set under another project",
      ({ space, root }, other, writer) =>
        space.cp.setRelation(
          { relationPropertyId: space.parentPropertyId, callerItemId: root, targetItemId: other },
          writer,
        ),
    ],
    [
      "put under another project",
      ({ space, root }, other, writer) =>
        space.cp.createRelation(
          { relationPropertyId: space.parentPropertyId, callerItemId: root, targetItemId: other },
          writer,
        ),
    ],
    [
      "added as a subproject",
      ({ space, root }, other, writer) =>
        space.cp.createRelation(
          { relationPropertyId: space.subprojectsPropertyId, callerItemId: other, targetItemId: root },
          writer,
        ),
    ],
  ];

  it.each(
    attempts.flatMap(([attempt, run]) => writers.map(([label, writer]) => [attempt, label, run, writer] as const)),
  )("is not %s by %s", async (_attempt, _label, run, writer) => {
    const other = await shared.space.newProject({ name: "Other" });
    const before = await edgesAndTrash(shared.space.tenantId);

    await expect(shared.space.run(() => run(shared, other, writer(shared)))).rejects.toMatchObject(PROJECT_SHARED);

    expect(await edgesAndTrash(shared.space.tenantId)).toEqual(before);
  });

  it.each(
    attempts.flatMap(([attempt, run]) =>
      (["owner", "editor", "viewer"] as const).map((role) => [attempt, role, run] as const),
    ),
  )("is not %s by a member with the role %s", async (_attempt, role, run) => {
    const other = await shared.space.newProject({ name: "Other" });
    const before = await edgesAndTrash(shared.space.tenantId);
    const writer: WriterIdentity = { writerKind: "user", onBehalfOfUserId: shared.members[role] };

    // A viewer writes nothing at all, so its own refusal comes first.
    await expect(asMember(shared, role, () => run(shared, other, writer))).rejects.toMatchObject(
      role === "viewer" ? { name: "ForbiddenError" } : PROJECT_SHARED,
    );

    expect(await edgesAndTrash(shared.space.tenantId)).toEqual(before);
  });

  it("is not purged, though a row of it were in the trash", async () => {
    const other = await newProjectSpace();
    await adminPool.query("UPDATE items SET deleted_at = now() - interval '90 days' WHERE id = $1", [other.root]);

    await expect(
      other.space.run(() => other.space.cp.purgeExpiredTrashSubtree(other.root, FUTURE)),
    ).rejects.toMatchObject(PROJECT_SHARED);

    const { rows } = await adminPool.query("SELECT id FROM items WHERE id = $1", [other.root]);
    expect(rows).toHaveLength(1);
  });

  it("is refused when an agent asks to trash it, before an approval exists", async () => {
    const ask = (itemId: string) =>
      shared.space.run(() =>
        withTransaction(pool, (client) =>
          computeDestructiveResourceProjection(client, { operation: "item.delete", input: { itemId } }),
        ),
      );
    const subproject = await shared.space.newProject({ name: "Beds" });

    await expect(ask(shared.root)).rejects.toMatchObject(PROJECT_SHARED);
    await expect(ask(subproject)).resolves.toMatchObject({ snapshot: { sha256: expect.any(String) } });
  });

  it("does not guard its subprojects: one is trashed, restored and purged", async () => {
    const { space, root } = shared;
    const subproject = await space.newProject({ name: "Beds" });
    const writer: WriterIdentity = { writerKind: "user", onBehalfOfUserId: shared.members.editor };

    await asMember(shared, "editor", () =>
      space.cp.softDeleteItem(space.projectsDatabaseId, subproject, undefined, writer),
    );
    expect(await space.run(() => space.cp.getItem(space.projectsDatabaseId, subproject))).toMatchObject({
      deletedAt: expect.any(String),
    });
    await asMember(shared, "editor", () =>
      space.cp.restoreItem(space.projectsDatabaseId, subproject, undefined, writer),
    );
    expect(await space.parentOf(subproject)).toBe(root);
    await space.trash(subproject);
    const purged = await space.run(() => space.cp.purgeExpiredTrashSubtree(subproject, FUTURE));
    expect(purged.purgedItemIds).toEqual([subproject]);
  });

  it("changes nothing in a space whose profile names no project", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const spaceId = await createSeededSpace(pool, { ownerUserId: owner.userId, name: "By hand" });
    const space = await createProjectTreeWorld(pool, spaceId);
    const [parent, child] = [await space.newProject(), await space.newProject()];

    await space.setParent(child, parent);
    await space.setParent(child, null);
    expect(await space.parentOf(child)).toBeNull();
    await space.trash(parent);
    await expect(space.restore(parent)).resolves.toBeUndefined();
  });
});

describe("the place of an item", () => {
  it("is the root for a project without a parent, and the chosen parent for one that gets it", async () => {
    const { space, root } = shared;
    const created = await space.newProject({ name: "New" });
    expect(await space.parentOf(created)).toBe(root);
    const other = await space.newProject({ name: "Other" });

    await space.putParent(created, other);
    expect(await space.parentOf(created)).toBe(other);
    await space.setParent(created, null);
    expect(await space.parentOf(created)).toBe(root);
    await space.setParent(created, other);
    expect(await space.parentOf(created)).toBe(other);
    await space.removeParent(created, other);
    expect(await space.parentOf(created)).toBe(root);
    await space.addSubproject(other, created);
    expect(await space.parentOf(created)).toBe(other);
    await space.removeSubproject(other, created);
    expect(await space.parentOf(created)).toBe(root);
    // The root's own edge comes back when it is the one removed.
    await space.removeParent(created, root);
    expect(await space.parentOf(created)).toBe(root);
  });

  it("is the root for a project an editor creates", async () => {
    const { space, root, members } = shared;
    const writer: WriterIdentity = { writerKind: "user", onBehalfOfUserId: members.editor };

    const created = await asMember(shared, "editor", () =>
      space.cp.createItem(
        { databaseId: space.projectsDatabaseId, properties: { name: "Mine" } },
        undefined,
        undefined,
        writer,
      ),
    );

    expect(await space.parentOf(created.id)).toBe(root);
  });

  it("leaves the root and the system projects without a parent", async () => {
    const { space, root } = shared;
    const system = await space.newSystemProject();

    expect(await space.parentOf(root)).toBeNull();
    expect(await space.parentOf(system)).toBeNull();
    expect(await space.parentOf(space.ownerProjectId("calendars"))).toBeNull();
  });

  it.each([
    ["tasks", {}],
    ["events", { date: "2026-06-01" }],
    ["transcripts", {}],
  ])("is the root for an item of %s without a project", async (databaseKey, properties) => {
    const { space, root } = shared;
    const { id } = await space.run(() =>
      space.cp.createItem({
        databaseId: space.databaseId(databaseKey),
        properties: { name: "Item", ...properties },
      }),
    );
    expect(await projectOf(shared, databaseKey, id)).toEqual([root]);
    const other = await space.newProject({ name: "Other" });

    await space.link(databaseKey, "project", id, other);
    expect(await projectOf(shared, databaseKey, id)).toEqual([other]);
    const project = (await space.run(() => space.cp.listProperties(space.databaseId(databaseKey)))).find(
      ({ key }) => key === "project",
    );
    await space.run(() =>
      space.cp.setRelation({ relationPropertyId: String(project?.id), callerItemId: id, targetItemId: null }),
    );
    expect(await projectOf(shared, databaseKey, id)).toEqual([root]);
  });

  it("is the project an item got in the transaction that created it", async () => {
    const { space } = shared;
    const other = await space.newProject({ name: "Other" });
    const project = (await space.run(() => space.cp.listProperties(space.databaseId("tasks")))).find(
      ({ key }) => key === "project",
    );

    const taskId = await space.run(() =>
      withTransaction(pool, async (client) => {
        const task = await createItemWithClient(client, { databaseId: space.databaseId("tasks"), properties: {} });
        await createRelationWithClient(client, {
          relationPropertyId: String(project?.id),
          callerItemId: task.id,
          targetItemId: other,
        });
        return task.id;
      }),
    );

    expect(await projectOf(shared, "tasks", taskId)).toEqual([other]);
  });

  it("is the parent task for a subtask, and the root again for one taken out of its task", async () => {
    const { space, root } = shared;
    const tasks = space.databaseId("tasks");
    const properties = await space.run(() => space.cp.listProperties(tasks));
    const parentTask = String(properties.find(({ key }) => key === "parent")?.id);
    const parent = await space.run(() => space.cp.createItem({ databaseId: tasks, properties: { name: "Parent" } }));
    const subtask = await space.run(() =>
      withTransaction(pool, async (client) => {
        const created = await createItemWithClient(client, { databaseId: tasks, properties: { name: "Sub" } });
        await createRelationWithClient(client, {
          relationPropertyId: parentTask,
          callerItemId: created.id,
          targetItemId: parent.id,
        });
        return created.id;
      }),
    );
    expect(await projectOf(shared, "tasks", subtask)).toEqual([]);

    await space.run(() =>
      space.cp.setRelation({ relationPropertyId: parentTask, callerItemId: subtask, targetItemId: null }),
    );

    expect(await projectOf(shared, "tasks", subtask)).toEqual([root]);
  });

  it("is the root for what a purged subproject held, and for what is restored after the purge", async () => {
    const { space, root } = shared;
    const subproject = await space.newProject({ name: "Beds" });
    const below = await space.newProject({ name: "Tomatoes" });
    await space.setParent(below, subproject);
    const live = await space.newLinkedItem("tasks", "project", subproject);
    const trashed = await space.newLinkedItem("tasks", "project", subproject);
    await space.run(() => space.cp.softDeleteItem(space.databaseId("tasks"), trashed));
    await space.trash(subproject);

    await space.run(() => space.cp.purgeExpiredTrashSubtree(subproject, FUTURE));
    expect(await space.parentOf(below)).toBe(root);
    expect(await projectOf(shared, "tasks", live)).toEqual([root]);

    await space.run(() => space.cp.restoreItem(space.databaseId("tasks"), trashed));
    expect(await projectOf(shared, "tasks", trashed)).toEqual([root]);
  });

  it.each([
    { position: "a live subtask of a purged task", levels: 2 },
    { position: "a live task below a trashed subtask of a purged task", levels: 3 },
  ])("is the root for $position", async ({ levels }) => {
    const { space, root } = shared;
    const tasks = space.databaseId("tasks");
    const project = (await space.run(() => space.cp.listProperties(tasks))).find(({ key }) => key === "project");
    const branch: string[] = [];
    for (let level = 1; level <= levels; level += 1) {
      const task = await space.run(() =>
        space.cp.createItem({ databaseId: tasks, properties: { name: `Level ${level}` } }),
      );
      const parentId = branch.at(-1);
      if (parentId !== undefined) {
        await space.link("tasks", "parent", task.id, parentId);
        await space.run(() =>
          space.cp.setRelation({ relationPropertyId: String(project?.id), callerItemId: task.id, targetItemId: null }),
        );
      }
      branch.push(task.id);
    }
    const [top = "", leaf = ""] = [branch[0], branch.at(-1)];
    expect(await projectOf(shared, "tasks", leaf)).toEqual([]);
    await space.run(() => space.cp.softDeleteItem(tasks, top));
    await space.run(() => space.cp.restoreItem(tasks, leaf));

    const purged = await space.run(() => space.cp.purgeExpiredTrashSubtree(top, FUTURE));

    expect(purged.purgedItemIds).toEqual(branch.slice(0, -1));
    expect(await projectOf(shared, "tasks", leaf)).toEqual([root]);
  });

  it("is left as it is by the check of an edge that is not written", async () => {
    const { space, root } = shared;
    const task = await space.run(() =>
      space.cp.createItem({ databaseId: space.databaseId("tasks"), properties: { name: "Checked" } }),
    );
    const other = await space.newProject({ name: "Other" });
    const project = (await space.run(() => space.cp.listProperties(space.databaseId("tasks")))).find(
      ({ key }) => key === "project",
    );
    const edge = { relationPropertyId: String(project?.id), callerItemId: task.id, targetItemId: other };

    // Whether the check passes is not the point: the task keeps its place either way.
    await outcomeOf(
      space.run(() => withTransaction(pool, (client) => assertRelationTargetLinkableWithClient(client, edge))),
    );
    await outcomeOf(
      space.run(() => withTransaction(pool, (client) => assertRelationCreatableWithClient(client, edge))),
    );

    expect(await projectOf(shared, "tasks", task.id)).toEqual([root]);
    await expect(
      space.run(() =>
        withTransaction(pool, (client) =>
          assertRelationCreatableWithClient(client, {
            relationPropertyId: space.parentPropertyId,
            callerItemId: root,
            targetItemId: other,
          }),
        ),
      ),
    ).rejects.toMatchObject(PROJECT_SHARED);
  });
});
