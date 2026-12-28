import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { itemDeleteWithClient } from "../../chokePoint/itemTrash.js";
import { setRelationWithClient } from "../../chokePoint/relationOps.js";
import { withTransaction } from "../../db/pool.js";
import { setInvalidationHook, type InvalidationEvent } from "../../realtimeHook.js";
import { createActionQueueAffinity } from "../../scheduler/actions.js";
import { PROJECTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "../../testSupport/projectTreeFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";

// Seeding the system databases of two tenants is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 180_000;

type RelationEvent = Extract<InvalidationEvent, { scope: "relation" }>;

let admin: Pool;
let pool: Pool;
let world: ProjectTreeWorld;
let other: ProjectTreeWorld;
let events: InvalidationEvent[] = [];

beforeAll(async () => {
  admin = getTestPool();
  pool = await createRuntimeRolePool(admin, "alldots_data", { max: 8 });
  await resetDatabase(admin);
  world = await createProjectTreeWorld(pool, await createTestTenant(admin));
  other = await createProjectTreeWorld(pool, await createTestTenant(admin));
}, SEEDING_TEST_TIMEOUT_MS);

afterAll(async () => {
  await pool.end();
  await admin.end();
});

beforeEach(() => {
  events = [];
  setInvalidationHook((event) => events.push(event));
});

afterEach(() => {
  setInvalidationHook(() => {});
});

const relationEvents = (): RelationEvent[] =>
  events.filter((event): event is RelationEvent => event.scope === "relation");

/** What the relation events say about `itemId`: one `propertyKey/op` entry per event, sorted. */
function saidAbout(itemId: string): string[] {
  return relationEvents()
    .filter((event) => event.itemId === itemId)
    .map((event) => `${event.propertyKey}/${event.op}`)
    .sort();
}

/** The ids the relation events name, each once, sorted. */
const announcedIds = (): string[] => [...new Set(relationEvents().map((event) => event.itemId))].sort();

const sorted = (ids: readonly string[]): string[] => [...ids].sort();

/** The stored `version` and `updatedAt` of each project: they move only when the row is written. */
async function rowStamps(
  projectIds: readonly string[],
): Promise<Array<{ id: string; version: string; updatedAt: string }>> {
  return Promise.all(
    projectIds.map(async (id) => {
      const project = await world.run(() => world.cp.getItem(world.projectsDatabaseId, id));
      if (project === null) throw new Error(`Project ${id} is gone`);
      return { id, version: project.version, updatedAt: project.updatedAt };
    }),
  );
}

/** The ids the `item` events name: an ancestor that is announced but not written is named by none. */
const itemEventIds = (): string[] => events.flatMap((event) => (event.scope === "item" ? [event.itemId] : []));

/** The event an ancestor of a project gets for an edge between the project and a record of `counterpartDatabaseId`. */
function ancestorEvent(
  itemId: string,
  counterpartDatabaseId: string,
  propertyKey: string | null,
  op: "put" | "delete",
): RelationEvent {
  return { scope: "relation", databaseId: world.projectsDatabaseId, counterpartDatabaseId, itemId, propertyKey, op };
}

/** The event an ancestor gets when the subtree below it gains or loses a project. */
const subprojectsEvent = (itemId: string, op: "put" | "delete"): RelationEvent =>
  ancestorEvent(itemId, world.projectsDatabaseId, "subprojects", op);

async function propertyIdOf(databaseKey: string, key: string): Promise<string> {
  const properties = await world.run(() => world.cp.listProperties(world.databaseId(databaseKey)));
  const property = properties.find((candidate) => candidate.key === key);
  if (!property) throw new Error(`Missing ${databaseKey} property ${key}`);
  return property.id;
}

/** A new item of the system database `databaseKey` that relates to nothing. */
async function newItem(databaseKey: string, properties: Record<string, unknown> = {}): Promise<string> {
  return (await world.run(() => world.cp.createItem({ databaseId: world.databaseId(databaseKey), properties }))).id;
}

describe("the realtime announcements of a project tree", () => {
  describe("a project that moves from one parent to another", () => {
    it("announces the old parent, the new parent and every ancestor of either, and nothing below the project", async () => {
      const [oldGrandparent, oldParent] = await world.newChain(2);
      const [newGreatGrandparent, newGrandparent, newParent] = await world.newChain(3);
      const project = await world.newProject();
      const child = await world.newProject();
      const bystander = await world.newProject();
      await world.setParent(project, oldParent!);
      await world.setParent(child, project);
      const ancestors = [oldGrandparent!, oldParent!, newGreatGrandparent!, newGrandparent!, newParent!];
      const stampsBefore = await rowStamps(ancestors);
      events = [];

      await world.setParent(project, newParent!);
      // The ancestors are announced and not written: no row moved, and no `item` event names one.
      expect(await rowStamps(ancestors)).toEqual(stampsBefore);
      expect(itemEventIds().filter((id) => ancestors.includes(id))).toEqual([]);

      const announced = relationEvents();
      expect(announced).toContainEqual(subprojectsEvent(oldGrandparent!, "delete"));
      expect(announced).toContainEqual(subprojectsEvent(newGrandparent!, "put"));
      expect(announced).toContainEqual(subprojectsEvent(newGreatGrandparent!, "put"));
      expect(saidAbout(oldParent!)).toEqual(["subprojects/delete"]);
      expect(saidAbout(newParent!)).toEqual(["subprojects/put"]);
      expect(announcedIds()).toEqual(
        sorted([project, oldParent!, oldGrandparent!, newParent!, newGrandparent!, newGreatGrandparent!]),
      );
      // The project keeps its own subprojects, so only its own `parent` edge is named and nothing of its subtree.
      expect(saidAbout(project)).toEqual(["parent/put"]);
      expect(saidAbout(child)).toEqual([]);
      expect(saidAbout(bystander)).toEqual([]);
    });

    it("announces an ancestor that both chains share once, as the last write left it", async () => {
      const root = await world.newProject();
      const left = await world.newProject();
      const right = await world.newProject();
      await world.setParent(left, root);
      await world.setParent(right, root);
      const project = await world.newProject();
      await world.setParent(project, left);
      events = [];

      await world.setParent(project, right);

      expect(relationEvents().filter((event) => event.itemId === root)).toEqual([subprojectsEvent(root, "put")]);
    });

    it("announces the same for a removal and an addition written from the parent's side", async () => {
      const [oldGrandparent, oldParent] = await world.newChain(2);
      const [newGrandparent, newParent] = await world.newChain(2);
      const project = await world.newProject();
      await world.addSubproject(oldParent!, project);
      events = [];

      await world.removeSubproject(oldParent!, project);
      expect(relationEvents()).toContainEqual(subprojectsEvent(oldGrandparent!, "delete"));
      expect(saidAbout(newGrandparent!)).toEqual([]);
      events = [];

      await world.addSubproject(newParent!, project);
      expect(relationEvents()).toContainEqual(subprojectsEvent(newGrandparent!, "put"));
      expect(saidAbout(oldGrandparent!)).toEqual([]);
    });
  });

  describe("a project that gets a parent or loses it", () => {
    const setters: ReadonlyArray<[string, (child: string, parent: string) => Promise<void>]> = [
      ["relation.set on parent", (child, parent) => world.setParent(child, parent)],
      ["relation.put on parent", (child, parent) => world.putParent(child, parent)],
      ["relation.put on subprojects", (child, parent) => world.addSubproject(parent, child)],
    ];
    const clearers: ReadonlyArray<[string, (child: string, parent: string) => Promise<void>]> = [
      ["relation.set on parent to none", (child) => world.setParent(child, null)],
      ["relation.delete on parent", (child, parent) => world.removeParent(child, parent)],
      ["relation.delete on subprojects", (child, parent) => world.removeSubproject(parent, child)],
    ];

    it.each(setters)("%s announces the new parent and its ancestors", async (_name, write) => {
      const [grandparent, parent] = await world.newChain(2);
      const project = await world.newProject();
      events = [];

      await write(project, parent!);

      expect(relationEvents()).toContainEqual(subprojectsEvent(grandparent!, "put"));
      expect(saidAbout(parent!)).toEqual(["subprojects/put"]);
      expect(announcedIds()).toEqual(sorted([project, parent!, grandparent!]));
    });

    it.each(clearers)("%s announces the old parent and its ancestors", async (_name, write) => {
      const [grandparent, parent] = await world.newChain(2);
      const project = await world.newProject();
      await world.setParent(project, parent!);
      events = [];

      await write(project, parent!);

      expect(relationEvents()).toContainEqual(subprojectsEvent(grandparent!, "delete"));
      expect(saidAbout(parent!)).toEqual(["subprojects/delete"]);
      expect(announcedIds()).toEqual(sorted([project, parent!, grandparent!]));
    });

    it("names only the parent and the project when the parent is a root", async () => {
      const parent = await world.newProject();
      const project = await world.newProject();
      events = [];

      await world.setParent(project, parent);

      expect(announcedIds()).toEqual(sorted([project, parent]));
    });

    it("walks the ancestors up to the deepest level of the tree", async () => {
      const chain = await world.newChain(9);
      const project = await world.newProject();
      events = [];

      await world.setParent(project, chain.at(-1)!);

      expect(announcedIds()).toEqual(sorted([project, ...chain]));
    });
  });

  describe("a record whose project edge changes", () => {
    it("announces the old and the new project and every ancestor of either when a task moves from one to the other", async () => {
      const [oldGrandparent, oldProject] = await world.newChain(2);
      const [newGreatGrandparent, newGrandparent, newProject] = await world.newChain(3);
      const task = await world.newLinkedItem("tasks", "project", oldProject!);
      const tasksDatabaseId = world.databaseId("tasks");
      const relationPropertyId = await propertyIdOf("tasks", "project");
      const ancestors = [oldGrandparent!, newGreatGrandparent!, newGrandparent!];
      const stampsBefore = await rowStamps(ancestors);
      events = [];

      await world.run(() =>
        world.cp.setRelation({ relationPropertyId, callerItemId: task, targetItemId: newProject! }),
      );
      // The ancestors are announced and not written: no row moved, and no `item` event names one.
      expect(await rowStamps(ancestors)).toEqual(stampsBefore);
      expect(itemEventIds().filter((id) => ancestors.includes(id))).toEqual([]);

      const announced = relationEvents();
      expect(announced).toContainEqual(ancestorEvent(oldGrandparent!, tasksDatabaseId, "tasks", "delete"));
      expect(announced).toContainEqual(ancestorEvent(newGrandparent!, tasksDatabaseId, "tasks", "put"));
      expect(announced).toContainEqual(ancestorEvent(newGreatGrandparent!, tasksDatabaseId, "tasks", "put"));
      expect(announcedIds()).toEqual(
        sorted([task, oldProject!, oldGrandparent!, newProject!, newGrandparent!, newGreatGrandparent!]),
      );
    });

    it("announces the ancestors of the project for a link and an unlink written from the record's side", async () => {
      const [grandparent, project] = await world.newChain(2);
      const tasksDatabaseId = world.databaseId("tasks");
      const task = await newItem("tasks");
      const relationPropertyId = await propertyIdOf("tasks", "project");
      events = [];

      await world.link("tasks", "project", task, project!);
      expect(relationEvents()).toContainEqual(ancestorEvent(grandparent!, tasksDatabaseId, "tasks", "put"));
      expect(announcedIds()).toEqual(sorted([task, project!, grandparent!]));
      events = [];

      await world.run(() =>
        world.cp.deleteRelation({ relationPropertyId, callerItemId: task, targetItemId: project! }),
      );
      expect(relationEvents()).toContainEqual(ancestorEvent(grandparent!, tasksDatabaseId, "tasks", "delete"));
      expect(announcedIds()).toEqual(sorted([task, project!, grandparent!]));
    });

    it("announces the ancestors of the project for a link written from the project's side", async () => {
      const [grandparent, project] = await world.newChain(2);
      const task = await newItem("tasks");
      const relationPropertyId = await propertyIdOf(PROJECTS_MODULE_ID, "tasks");
      events = [];

      await world.run(() =>
        world.cp.createRelation({ relationPropertyId, callerItemId: project!, targetItemId: task }),
      );

      expect(relationEvents()).toContainEqual(ancestorEvent(grandparent!, world.databaseId("tasks"), "tasks", "put"));
      expect(announcedIds()).toEqual(sorted([task, project!, grandparent!]));
    });

    it("names the property of the project's side for a many-to-many relation", async () => {
      const [grandparent, project] = await world.newChain(2);
      events = [];

      const person = await world.newLinkedItem("people", "projects", project!);

      expect(relationEvents()).toContainEqual(ancestorEvent(grandparent!, world.databaseId("people"), "people", "put"));
      expect(announcedIds()).toEqual(sorted([person, project!, grandparent!]));
    });

    it("names no property for a one-way relation, which has none on the project's side", async () => {
      const [grandparent, project] = await world.newChain(2);
      const notes = await world.run(() => world.cp.createDatabase({ name: "Notes" }));
      const { property } = await world.run(() =>
        world.cp.createRelationProperty({
          sourceDatabaseId: notes.id,
          key: "project",
          name: "Project",
          targetDatabaseId: world.projectsDatabaseId,
        }),
      );
      const note = (await world.run(() => world.cp.createItem({ databaseId: notes.id, properties: {} }))).id;
      events = [];

      await world.run(() =>
        world.cp.createRelation({ relationPropertyId: property.id, callerItemId: note, targetItemId: project! }),
      );

      expect(relationEvents()).toContainEqual(ancestorEvent(grandparent!, notes.id, null, "put"));
      expect(announcedIds()).toEqual(sorted([note, project!, grandparent!]));
    });

    it("names no ancestor above a project that has no parent", async () => {
      const project = await world.newProject();
      events = [];

      const task = await world.newLinkedItem("tasks", "project", project);

      expect(announcedIds()).toEqual(sorted([task, project]));
    });

    it("names no ancestor for a relation that does not reach Projects", async () => {
      const [, project] = await world.newChain(2);
      const person = await world.newLinkedItem("people", "projects", project!);
      const event = await newItem("events", { name: "Meeting", date: "2026-12-15" });
      events = [];

      await world.link("events", "people", event, person);

      expect(announcedIds()).toEqual(sorted([event, person]));
    });

    it("names no ancestor for an edge written again or for an update of its metadata", async () => {
      const [grandparent, project] = await world.newChain(2);
      const person = await world.newLinkedItem("people", "projects", project!);
      const edge = {
        relationPropertyId: await propertyIdOf("people", "projects"),
        callerItemId: person,
        targetItemId: project!,
      };
      events = [];

      await world.run(() => world.cp.createRelation(edge));
      expect(saidAbout(grandparent!)).toEqual([]);
      expect(saidAbout(project!)).toEqual(["people/put"]);
      events = [];

      await world.run(() => world.cp.updateRelation({ ...edge, metadata: { note: "changed" } }));
      expect(saidAbout(grandparent!)).toEqual([]);
      expect(saidAbout(project!)).toEqual(["people/metadata"]);
    });
  });

  describe("the trash", () => {
    it("announces the parent and every ancestor when a project that has a parent is trashed, and again when it is restored", async () => {
      const [grandparent, parent, project] = await world.newChain(3);
      const child = await world.newProject();
      await world.setParent(child, project!);
      events = [];

      await world.trash(project!);
      expect(relationEvents()).toEqual([subprojectsEvent(parent!, "delete"), subprojectsEvent(grandparent!, "delete")]);
      events = [];

      await world.restore(project!);
      expect(relationEvents()).toEqual([subprojectsEvent(parent!, "put"), subprojectsEvent(grandparent!, "put")]);
    });

    it("announces no project when a project without a parent is trashed or restored", async () => {
      const project = await world.newProject();
      await world.setParent(await world.newProject(), project);
      events = [];

      await world.trash(project);
      await world.restore(project);

      expect(relationEvents()).toEqual([]);
    });

    it("announces nothing above a trashed parent, which no longer holds the project in its subtree", async () => {
      const [, parent, project] = await world.newChain(3);
      await world.trash(parent!);
      events = [];

      await world.trash(project!);
      await world.restore(project!);

      expect(relationEvents()).toEqual([]);
    });
  });

  describe("a write that does not commit", () => {
    it("announces nothing when the transaction of a move rolls back", async () => {
      const [, oldParent] = await world.newChain(2);
      const [, newParent] = await world.newChain(2);
      const project = await world.newProject();
      await world.setParent(project, oldParent!);
      events = [];

      await expect(
        world.run(() =>
          withTransaction(pool, async (client) => {
            await setRelationWithClient(client, {
              relationPropertyId: world.parentPropertyId,
              callerItemId: project,
              targetItemId: newParent!,
            });
            throw new Error("rolled back on purpose");
          }),
        ),
      ).rejects.toThrow("rolled back on purpose");

      expect(events).toEqual([]);
      expect(await world.parentOf(project)).toBe(oldParent);
    });

    it("announces nothing when the guard refuses a move", async () => {
      const [grandparent, parent] = await world.newChain(2);
      events = [];

      await expect(world.setParent(grandparent!, parent!)).rejects.toMatchObject({
        details: { code: "projectParentCycle" },
      });

      expect(events).toEqual([]);
    });

    it("announces nothing when the transaction of a trash rolls back", async () => {
      const [, , project] = await world.newChain(3);
      events = [];

      await expect(
        world.run(() =>
          withTransaction(pool, async (client) => {
            await itemDeleteWithClient(client, world.projectsDatabaseId, project!, {
              queueAffinity: createActionQueueAffinity(),
            });
            throw new Error("rolled back on purpose");
          }),
        ),
      ).rejects.toThrow("rolled back on purpose");

      expect(events).toEqual([]);
    });
  });

  describe("another tenant", () => {
    it("is announced only the projects of the tenant that wrote", async () => {
      const [ownRoot, ownParent] = await world.newChain(2);
      const ownProject = await world.newProject();
      const [otherRoot, otherParent] = await other.newChain(2);
      const otherProject = await other.newProject();
      events = [];

      await world.setParent(ownProject, ownParent!);
      expect(announcedIds()).toEqual(sorted([ownProject, ownParent!, ownRoot!]));
      events = [];

      await other.setParent(otherProject, otherParent!);
      expect(announcedIds()).toEqual(sorted([otherProject, otherParent!, otherRoot!]));
    });

    it("announces nothing for a link to a project of the other tenant, which the write refuses", async () => {
      const foreignProject = await other.newProject();
      const task = await newItem("tasks");
      events = [];

      await expect(world.link("tasks", "project", task, foreignProject)).rejects.toMatchObject({
        code: "validation_failed",
      });

      expect(events).toEqual([]);
    });
  });
});
