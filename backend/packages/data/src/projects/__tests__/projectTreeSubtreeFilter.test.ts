import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { PERSON_READER, type DatabaseReader } from "../../agentGrants/agentDatabaseAccess.js";
import { createPatchAppModulesRouteHandler } from "../../appModules/appModulesRoutes.js";
import { ValidationError } from "../../errors.js";
import {
  createCollectionMetadataResolver,
  type CollectionMetadataResolver,
} from "../../manifest/collectionMetadata.js";
import { loadFullModuleRegistry } from "../../manifest/fullModuleRegistry.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "../../testSupport/projectTreeFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import type { FilterNode } from "../../views/filterTree.js";
import { PROJECT_TREE_MAX_DEPTH } from "../projectTree.js";

// Seeding the system databases of one tenant is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 120_000;

let admin: Pool;
let pool: Pool;
let world: ProjectTreeWorld;
let resolver: CollectionMetadataResolver;

const inSubtree = (property: string, value: string): FilterNode => ({
  type: "relation_in_project_subtree",
  property,
  value,
});

/** The ids of the items of `databaseKey` that `filter` selects, sorted; the count says the same. */
async function selected(databaseKey: string, filter: FilterNode, reader?: DatabaseReader): Promise<string[]> {
  const databaseId = world.databaseId(databaseKey);
  const page = await world.run(() =>
    world.cp.queryDatabaseItems(databaseId, { filter, limit: 500 }, undefined, reader),
  );
  const [counted] = await world.run(() => world.cp.countItemsBatch([{ databaseId, filter }], { resolver }, reader));
  expect(counted?.count, "the count of the same filter").toBe(page.items.length);
  return page.items.map((item) => item.id).sort();
}

const sorted = (ids: readonly string[]): string[] => [...ids].sort();

describe("the filter relation_in_project_subtree", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data");
    await resetDatabase(admin);
    world = await createProjectTreeWorld(pool, await createTestTenant(admin));
    resolver = await createCollectionMetadataResolver(await loadFullModuleRegistry());
  }, SEEDING_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  describe("matches an item related to the project or to a live project below it", () => {
    it("at every depth from one level to the deepest, and only below the project asked for", async () => {
      const chain = await world.newChain(PROJECT_TREE_MAX_DEPTH);
      const tasks: string[] = [];
      for (const project of chain) tasks.push(await world.newLinkedItem("tasks", "project", project));

      for (let level = 0; level < chain.length; level += 1) {
        expect(await selected("tasks", inSubtree("project", chain[level]!)), `from level ${level + 1}`).toEqual(
          sorted(tasks.slice(level)),
        );
      }
    });

    it("a project without children matches only what is related to it", async () => {
      const [project] = await world.newChain(1);
      const own = await world.newLinkedItem("tasks", "project", project!);
      await world.newLinkedItem("tasks", "project", await world.newProject());
      expect(await selected("tasks", inSubtree("project", project!))).toEqual([own]);
    });

    it("a project nothing is related to matches nothing, also with an id that is no project", async () => {
      const project = await world.newProject();
      expect(await selected("tasks", inSubtree("project", project))).toEqual([]);
      expect(await selected("tasks", inSubtree("project", randomUUID()))).toEqual([]);
    });

    it("the descendants of every branch of a tree, and neither a sibling nor an ancestor", async () => {
      const top = await world.newProject();
      const left = await world.newProject();
      const right = await world.newProject();
      const leftChild = await world.newProject();
      await world.setParent(left, top);
      await world.setParent(right, top);
      await world.setParent(leftChild, left);
      const own = {
        top: await world.newLinkedItem("tasks", "project", top),
        left: await world.newLinkedItem("tasks", "project", left),
        right: await world.newLinkedItem("tasks", "project", right),
        leftChild: await world.newLinkedItem("tasks", "project", leftChild),
      };

      expect(await selected("tasks", inSubtree("project", top))).toEqual(sorted(Object.values(own)));
      expect(await selected("tasks", inSubtree("project", left))).toEqual(sorted([own.left, own.leftChild]));
      expect(await selected("tasks", inSubtree("project", right))).toEqual([own.right]);
    });

    it("equals the items of the project alone plus the own items of each descendant", async () => {
      const top = await world.newProject();
      const child = await world.newProject();
      const grandchild = await world.newProject();
      await world.setParent(child, top);
      await world.setParent(grandchild, child);
      for (const project of [top, child, grandchild]) {
        await world.newLinkedItem("files", "projects", project);
        await world.newLinkedItem("files", "projects", project);
      }
      const direct = (project: string) =>
        selected("files", { type: "relation_contains", property: "projects", value: project });

      expect(await selected("files", inSubtree("projects", top))).toEqual(
        sorted([...(await direct(top)), ...(await direct(child)), ...(await direct(grandchild))]),
      );
      expect(await direct(top)).toHaveLength(2);
    });

    it("reaches items through the property of the other side of the relation, from Projects itself", async () => {
      const top = await world.newProject();
      const child = await world.newProject();
      const grandchild = await world.newProject();
      const outside = await world.newProject();
      await world.setParent(child, top);
      await world.setParent(grandchild, child);

      // Projects whose parent lies in the subtree of `top`: its descendants, not `top` itself.
      expect(await selected("projects", inSubtree("parent", top))).toEqual(sorted([child, grandchild]));
      // Projects with a child in the subtree of `top`: `top` and the inner projects.
      expect(await selected("projects", inSubtree("subprojects", top))).toEqual(sorted([top, child]));
      expect(await selected("projects", inSubtree("parent", outside))).toEqual([]);
    });
  });

  describe("counts an item once", () => {
    it("when it is related to the project and to its child and grandchild", async () => {
      const [top, child, grandchild] = await world.newChain(3);
      const file = await world.newLinkedItem("files", "projects", top!);
      await world.link("files", "projects", file, child!);
      await world.link("files", "projects", file, grandchild!);

      expect(await selected("files", inSubtree("projects", top!))).toEqual([file]);
      expect(await selected("files", inSubtree("projects", child!))).toEqual([file]);
    });

    it("when it is related to two children of the project", async () => {
      const top = await world.newProject();
      const left = await world.newProject();
      const right = await world.newProject();
      await world.setParent(left, top);
      await world.setParent(right, top);
      const file = await world.newLinkedItem("files", "projects", left);
      await world.link("files", "projects", file, right);

      expect(await selected("files", inSubtree("projects", top))).toEqual([file]);
    });
  });

  describe("leaves out a trashed project and everything below it", () => {
    it("a trashed child, whose own items and whose children's items are not matched", async () => {
      const [top, middle, bottom] = await world.newChain(3);
      const sibling = await world.newProject();
      await world.setParent(sibling, top!);
      const own = await world.newLinkedItem("tasks", "project", top!);
      const siblings = await world.newLinkedItem("tasks", "project", sibling);
      const middles = await world.newLinkedItem("tasks", "project", middle!);
      const bottoms = await world.newLinkedItem("tasks", "project", bottom!);
      const before = await selected("tasks", inSubtree("project", top!));
      expect(before).toEqual(sorted([own, siblings, middles, bottoms]));

      await world.trash(middle!);

      expect(await selected("tasks", inSubtree("project", top!))).toEqual(sorted([own, siblings]));

      await world.restore(middle!);

      expect(await selected("tasks", inSubtree("project", top!))).toEqual(before);
    });

    it("a trashed project at the bottom, the other levels staying", async () => {
      const chain = await world.newChain(4);
      const tasks: string[] = [];
      for (const project of chain) tasks.push(await world.newLinkedItem("tasks", "project", project));
      await world.trash(chain[3]!);
      expect(await selected("tasks", inSubtree("project", chain[0]!))).toEqual(sorted(tasks.slice(0, 3)));
      await world.restore(chain[3]!);
    });

    it("starts at the project it is asked for even when that one is trashed, as it is no live check of the root", async () => {
      const [root, child] = await world.newChain(2);
      const rootTask = await world.newLinkedItem("tasks", "project", root!);
      const childTask = await world.newLinkedItem("tasks", "project", child!);
      await world.trash(root!);
      expect(await selected("tasks", inSubtree("project", root!))).toEqual(sorted([rootTask, childTask]));
      await world.restore(root!);
    });

    it("does not match a trashed item related to the subtree", async () => {
      const [top, child] = await world.newChain(2);
      const kept = await world.newLinkedItem("tasks", "project", child!);
      const trashed = await world.newLinkedItem("tasks", "project", top!);
      await world.run(() => world.cp.softDeleteItem(world.databaseId("tasks"), trashed));
      expect(await selected("tasks", inSubtree("project", top!))).toEqual([kept]);
    });
  });

  describe("walks a stored tree that no production write can leave", () => {
    it("ending at a cycle: every project once, no endless walk", async () => {
      const first = await world.newProject();
      const second = await world.newProject();
      // The guard refuses the second edge; a cycle is stored only by hand.
      await world.insertRawTreeEdge(first, second);
      await world.insertRawTreeEdge(second, first);
      const firstTask = await world.newLinkedItem("tasks", "project", first);
      const secondTask = await world.newLinkedItem("tasks", "project", second);

      expect(await selected("tasks", inSubtree("project", first))).toEqual(sorted([firstTask, secondTask]));
    });

    it("ending at ten levels, below which a deeper stored chain is not read", async () => {
      const chain = await Promise.all(Array.from({ length: PROJECT_TREE_MAX_DEPTH + 2 }, () => world.newProject()));
      for (let index = 1; index < chain.length; index += 1)
        await world.insertRawTreeEdge(chain[index - 1]!, chain[index]!);
      const tasks: string[] = [];
      for (const project of chain) tasks.push(await world.newLinkedItem("tasks", "project", project));

      expect(await selected("tasks", inSubtree("project", chain[0]!))).toEqual(
        sorted(tasks.slice(0, PROJECT_TREE_MAX_DEPTH)),
      );
    });
  });

  describe("is refused", () => {
    it("on a relation that does not point at Projects", async () => {
      await expect(selected("files", inSubtree("companies", randomUUID()))).rejects.toBeInstanceOf(ValidationError);
      await expect(selected("files", inSubtree("companies", randomUUID()))).rejects.toMatchObject({
        status: 400,
        details: { field: "companies" },
      });
    });

    it("on a property that is no relation", async () => {
      await expect(selected("tasks", inSubtree("name", randomUUID()))).rejects.toMatchObject({
        status: 400,
        details: { field: "name" },
      });
    });

    it("on a property the database does not have", async () => {
      await expect(selected("tasks", inSubtree("nothing", randomUUID()))).rejects.toMatchObject({
        status: 400,
        details: { field: "nothing" },
      });
    });

    it("with a value that is no UUID", async () => {
      await expect(selected("tasks", inSubtree("project", "not-a-uuid"))).rejects.toMatchObject({ status: 400 });
    });
  });

  describe("respects the app modules a reader is hidden from", () => {
    async function setBooksModule(enabled: boolean): Promise<void> {
      const answer = await world.run(() =>
        createPatchAppModulesRouteHandler(pool)({ body: { modules: { books: enabled } } }),
      );
      expect(answer.status).toBe(200);
    }

    it("an edge to the system project of a disabled module is no edge for a reader, and is one for the system", async () => {
      const books = await world
        .run(() => world.cp.listDatabases())
        .then((all) => all.find((entry) => entry.key === "books"));
      const booksProject = books?.ownerProjectItemId;
      if (!booksProject) throw new Error("Books has no owner project");
      const file = await world.newLinkedItem("files", "projects", booksProject);
      const filter = inSubtree("projects", booksProject);
      try {
        await setBooksModule(true);
        expect(await selected("files", filter, PERSON_READER)).toEqual([file]);

        await setBooksModule(false);
        expect(await selected("files", filter, PERSON_READER)).toEqual([]);
        expect(await selected("files", filter)).toEqual([file]);
      } finally {
        await setBooksModule(true);
      }
    });
  });
});
