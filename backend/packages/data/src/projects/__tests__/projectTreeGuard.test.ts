import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { createRelationIfAbsentWithClient, moveRelationEdgesWithClient } from "../../chokePoint/relationOps.js";
import type { WriterIdentity } from "../../chokePoint/writerKind.js";
import { withTransaction } from "../../db/pool.js";
import { CardinalityViolationError, ValidationError } from "../../errors.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "../../testSupport/projectTreeFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { PROJECT_PARENT_KEY, PROJECT_SUBPROJECTS_KEY, PROJECT_TREE_MAX_DEPTH } from "../projectTree.js";

// Seeding the system databases of one tenant is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 120_000;

let admin: Pool;
let pool: Pool;
let world: ProjectTreeWorld;

/** Writes the edge that makes `parent` the parent of `child`, as `writer`, through one of the edge's write paths. */
type Attach = (parent: string, child: string, writer: WriterIdentity) => Promise<void>;

/** Every public write path that adds the edge, from either of its two properties. */
const attachPaths: ReadonlyArray<readonly [string, Attach]> = [
  ["set on parent", (parent, child, writer) => world.setParent(child, parent, writer)],
  ["put on parent", (parent, child, writer) => world.putParent(child, parent, writer)],
  ["put on subprojects", (parent, child, writer) => world.addSubproject(parent, child, writer)],
];

const SYSTEM: WriterIdentity = { writerKind: "system" };
const HUMAN: WriterIdentity = { writerKind: "user" };

const REFUSED = { status: 400, code: "validation_failed" } as const;

const WRITER_NAMES = ["a human", "the system", "an agent"] as const;
type WriterName = (typeof WRITER_NAMES)[number];

/** The writer of that kind; an agent runs in `projectId`. */
function writerNamed(name: WriterName, projectId: string): WriterIdentity {
  if (name === "a human") return HUMAN;
  if (name === "the system") return SYSTEM;
  return world.agentWriter(projectId);
}

/** One case per write path and per kind of writer: the guard depends on neither. */
const PATH_AND_WRITER = attachPaths.flatMap(([pathName, attach]) =>
  WRITER_NAMES.map((writerName) => ({ attach, writerName, label: `${pathName} by ${writerName}` })),
);

async function expectRefusal(promise: Promise<unknown>, code: string, extra: Record<string, unknown> = {}) {
  await expect(promise).rejects.toBeInstanceOf(ValidationError);
  await expect(promise).rejects.toMatchObject({ ...REFUSED, details: { code, ...extra } });
}

describe("the guard of the project tree", () => {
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

  describe("allows", () => {
    it.each(PATH_AND_WRITER)(
      "a parent set through $label, which a read shows from both sides",
      async ({ attach, writerName }) => {
        const parent = await world.newProject();
        const child = await world.newProject();

        await attach(parent, child, writerNamed(writerName, parent));

        expect(await world.parentOf(child)).toBe(parent);
        expect(await world.subprojectsOf(parent)).toEqual([child]);
      },
    );

    it("a parent with many children, each of them with children of its own", async () => {
      const parent = await world.newProject();
      const children = [await world.newProject(), await world.newProject(), await world.newProject()];
      const grandchild = await world.newProject();
      for (const child of children) await world.setParent(child, parent);
      await world.setParent(grandchild, children[0]!);

      expect(await world.subprojectsOf(parent)).toEqual([...children].sort());
      expect(await world.parentOf(grandchild)).toBe(children[0]);
    });

    it("setting the parent a project already has, which changes nothing", async () => {
      const [parent, child] = await world.newChain(2);
      await world.setParent(child!, parent!);
      expect(await world.parentOf(child!)).toBe(parent);
      expect(await world.subprojectsOf(parent!)).toEqual([child]);
    });

    it("a tree of exactly the deepest allowed height", async () => {
      const chain = await world.newChain(PROJECT_TREE_MAX_DEPTH);
      expect(await world.parentOf(chain.at(-1)!)).toBe(chain.at(-2));
    });

    it("a project of a user that carries no systemActive, next to system projects that do", async () => {
      await world.newSystemProject();
      const parent = await world.newProject();
      const child = await world.newProject();
      await world.setParent(child, parent);
      expect(await world.parentOf(child)).toBe(parent);
    });
  });

  describe("leaves alone a relation of a database that is not Projects", () => {
    /** A user database with a self relation under the keys of the project tree: `subprojects` (A) and `parent` (B). */
    async function newUserTreeDatabase() {
      return world.run(async () => {
        const database = await world.cp.createDatabase({ name: "Categories" });
        const { property, inverseProperty } = await world.cp.createRelationProperty({
          sourceDatabaseId: database.id,
          targetDatabaseId: database.id,
          key: PROJECT_SUBPROJECTS_KEY,
          name: "Subcategories",
          cardinality: "one_to_many",
          inverse: { key: PROJECT_PARENT_KEY, name: "Parent category" },
        });
        if (inverseProperty === null) throw new Error("The self relation has no inverse property");
        const newItem = async () =>
          (await world.run(() => world.cp.createItem({ databaseId: database.id, properties: {} }))).id;
        return { parentPropertyId: inverseProperty.id, subitemsPropertyId: property.id, newItem };
      });
    }

    it("a user database's own self relation keyed parent and subprojects: an item under itself, a cycle, an eleventh level", async () => {
      const { parentPropertyId, subitemsPropertyId, newItem } = await newUserTreeDatabase();
      const under = (childId: string, parentId: string) =>
        world.run(() =>
          world.cp.setRelation({ relationPropertyId: parentPropertyId, callerItemId: childId, targetItemId: parentId }),
        );

      const self = await newItem();
      await under(self, self);
      const [first, second] = [await newItem(), await newItem()];
      await under(second, first);
      await under(first, second);
      const levels: string[] = [];
      for (let level = 0; level <= PROJECT_TREE_MAX_DEPTH; level += 1) {
        const item = await newItem();
        const above = levels.at(-1);
        if (above !== undefined) await under(item, above);
        levels.push(item);
      }

      const stored = (id: string) => world.run(() => world.cp.listItemRelations(id, parentPropertyId));
      expect((await stored(self))?.map((edge) => edge.targetItemId)).toEqual([self]);
      expect((await stored(first))?.map((edge) => edge.targetItemId)).toEqual([second]);
      expect((await stored(levels.at(-1)!))?.map((edge) => edge.targetItemId)).toEqual([levels.at(-2)]);
      expect(levels).toHaveLength(PROJECT_TREE_MAX_DEPTH + 1);
      expect(
        (await world.run(() => world.cp.listItemRelations(first, subitemsPropertyId)))?.map(
          (edge) => edge.targetItemId,
        ),
      ).toEqual([second]);
    });
  });

  describe("refuses with projectParentSelf", () => {
    it.each(PATH_AND_WRITER)("a project under itself through $label", async ({ attach, writerName }) => {
      const project = await world.newProject();

      await expectRefusal(attach(project, project, writerNamed(writerName, project)), "projectParentSelf");

      expect(await world.parentOf(project)).toBeNull();
      expect(await world.subprojectsOf(project)).toEqual([]);
    });
  });

  describe("refuses with projectSystemNotNestable", () => {
    it.each(["active", "inactive"] as const)("a %s system project as the parent of a user project", async (state) => {
      for (const [, attach] of attachPaths) {
        const system = await world.newSystemProject(state === "active");
        const child = await world.newProject();
        await expectRefusal(attach(system, child, HUMAN), "projectSystemNotNestable", { projectId: system });
        expect(await world.parentOf(child)).toBeNull();
        expect(await world.subprojectsOf(system)).toEqual([]);
      }
    });

    it.each(["active", "inactive"] as const)("a %s system project as the child of a user project", async (state) => {
      for (const [, attach] of attachPaths) {
        const parent = await world.newProject();
        const system = await world.newSystemProject(state === "active");
        await expectRefusal(attach(parent, system, HUMAN), "projectSystemNotNestable", { projectId: system });
        expect(await world.parentOf(system)).toBeNull();
        expect(await world.subprojectsOf(parent)).toEqual([]);
      }
    });

    it("a system project under another system project", async () => {
      const first = await world.newSystemProject();
      const second = await world.newSystemProject();
      await expectRefusal(world.setParent(second, first), "projectSystemNotNestable");
      expect(await world.parentOf(second)).toBeNull();
    });

    it.each(PATH_AND_WRITER)("a system project as the parent through $label", async ({ attach, writerName }) => {
      const system = await world.newSystemProject();
      const child = await world.newProject();

      await expectRefusal(attach(system, child, writerNamed(writerName, child)), "projectSystemNotNestable", {
        projectId: system,
      });

      expect(await world.parentOf(child)).toBeNull();
    });
  });

  describe("refuses with projectParentCycle", () => {
    it.each(PATH_AND_WRITER)("a project under its own child through $label", async ({ attach, writerName }) => {
      const [top, child] = await world.newChain(2);

      // `top` becomes a child of `child`, which already is a child of `top`.
      await expectRefusal(attach(child!, top!, writerNamed(writerName, top!)), "projectParentCycle");

      expect(await world.parentOf(top!)).toBeNull();
      expect(await world.parentOf(child!)).toBe(top);
    });

    it("a project under a descendant several levels down", async () => {
      const chain = await world.newChain(5);
      await expectRefusal(world.setParent(chain[0]!, chain[4]!), "projectParentCycle");
      await expectRefusal(world.addSubproject(chain[4]!, chain[0]!), "projectParentCycle");
      expect(await world.parentOf(chain[0]!)).toBeNull();
    });

    it("a project under a descendant that sits below a trashed project, as the stored tree is measured", async () => {
      const [top, middle, bottom] = await world.newChain(3);
      await world.trash(middle!);
      await expectRefusal(world.setParent(top!, bottom!), "projectParentCycle");
      await world.restore(middle!);
      expect(await world.parentOf(top!)).toBeNull();
    });

    it("a project under a descendant in the middle of a larger tree, next to a sibling that is no ancestor", async () => {
      const [top, left] = await world.newChain(2);
      const right = await world.newProject();
      await world.setParent(right, top!);
      const leftChild = await world.newProject();
      await world.setParent(leftChild, left!);

      await expectRefusal(world.setParent(top!, leftChild), "projectParentCycle");
      // A sibling subtree is no cycle: `right` may move under `left`.
      await world.setParent(right, left!);
      expect(await world.parentOf(right)).toBe(left);
    });
  });

  describe("refuses with projectDepthExceeded", () => {
    it.each(PATH_AND_WRITER)("an eleventh level through $label", async ({ attach, writerName }) => {
      const chain = await world.newChain(PROJECT_TREE_MAX_DEPTH);
      const extra = await world.newProject();

      await expectRefusal(attach(chain.at(-1)!, extra, writerNamed(writerName, extra)), "projectDepthExceeded", {
        maxDepth: PROJECT_TREE_MAX_DEPTH,
      });

      expect(await world.parentOf(extra)).toBeNull();
      expect(await world.subprojectsOf(chain.at(-1)!)).toEqual([]);
    });

    it("a subtree whose own height pushes the result past the limit, and allows it one level higher", async () => {
      const upper = await world.newChain(7);
      const lower = await world.newChain(4);
      // 7 + 4 = 11 levels under the seventh project of `upper`.
      await expectRefusal(world.setParent(lower[0]!, upper[6]!), "projectDepthExceeded", {
        maxDepth: PROJECT_TREE_MAX_DEPTH,
      });
      expect(await world.parentOf(lower[0]!)).toBeNull();
      // 6 + 4 = 10 levels.
      await world.setParent(lower[0]!, upper[5]!);
      expect(await world.parentOf(lower[0]!)).toBe(upper[5]);
    });

    it("a tree that is deep because of a trashed project, as the stored tree is measured", async () => {
      const chain = await world.newChain(PROJECT_TREE_MAX_DEPTH);
      await world.trash(chain[4]!);
      const extra = await world.newProject();
      await expectRefusal(world.setParent(extra, chain.at(-1)!), "projectDepthExceeded");
      expect(await world.parentOf(extra)).toBeNull();
    });

    it("a subtree that is deep because of a trashed project", async () => {
      const upper = await world.newChain(6);
      const lower = await world.newChain(5);
      await world.trash(lower[2]!);
      await expectRefusal(world.setParent(lower[0]!, upper[5]!), "projectDepthExceeded");
    });
  });

  describe("reports the first reason that applies", () => {
    it("the self reason before the system reason", async () => {
      const system = await world.newSystemProject();
      await expectRefusal(world.setParent(system, system), "projectParentSelf");
    });

    // The guard refuses every edge of a system project, so a system project that has a cycle to report is one that
    // became a system project while it was in a tree: the helper marks it afterwards.
    it.each([
      ["child", 0],
      ["parent", 1],
    ] as const)(
      "the system reason before the cycle reason, the system project being the %s of the edge",
      async (_end, at) => {
        const chain = await world.newChain(2);
        const system = chain[at]!;
        await world.markAsSystemProject(system);

        // `top` under its own child closes a cycle, and one end of the edge is a system project.
        await expectRefusal(world.setParent(chain[0]!, chain[1]!), "projectSystemNotNestable", { projectId: system });
        await expectRefusal(world.addSubproject(chain[1]!, chain[0]!), "projectSystemNotNestable", {
          projectId: system,
        });

        expect(await world.parentOf(chain[0]!)).toBeNull();
        expect(await world.parentOf(chain[1]!)).toBe(chain[0]);
      },
    );

    it("the system reason before the depth reason", async () => {
      const chain = await world.newChain(PROJECT_TREE_MAX_DEPTH);
      await world.markAsSystemProject(chain.at(-1)!);
      const extra = await world.newProject();

      // An eleventh level under a system project: the system reason applies, and so does the depth reason.
      await expectRefusal(world.setParent(extra, chain.at(-1)!), "projectSystemNotNestable", {
        projectId: chain.at(-1),
      });
      expect(await world.parentOf(extra)).toBeNull();
    });

    it("the cycle reason before the depth reason", async () => {
      const chain = await world.newChain(PROJECT_TREE_MAX_DEPTH);
      await expectRefusal(world.setParent(chain[0]!, chain.at(-1)!), "projectParentCycle");
    });
  });

  describe("a move is one atomic write", () => {
    it("replaces the first parent with the second in one write", async () => {
      const first = await world.newProject();
      const second = await world.newProject();
      const child = await world.newProject();
      await world.setParent(child, first);

      await world.setParent(child, second);

      expect(await world.parentOf(child)).toBe(second);
      expect(await world.subprojectsOf(first)).toEqual([]);
      expect(await world.subprojectsOf(second)).toEqual([child]);
    });

    it("moves a project together with its whole subtree", async () => {
      const [, middle, bottom] = await world.newChain(3);
      const elsewhere = await world.newProject();

      await world.setParent(middle!, elsewhere);

      expect(await world.parentOf(middle!)).toBe(elsewhere);
      expect(await world.parentOf(bottom!)).toBe(middle);
    });

    it("keeps the old parent when the move is refused, from the child's side and from the parent's side", async () => {
      const [top, child, grandchild] = await world.newChain(3);
      const edgesBefore = await world.edgeCount();

      await expectRefusal(world.setParent(child!, grandchild!), "projectParentCycle");
      await expectRefusal(world.setParent(top!, grandchild!), "projectParentCycle");
      await expectRefusal(world.setParent(child!, child!), "projectParentSelf");
      await expectRefusal(world.setParent(child!, await world.newSystemProject()), "projectSystemNotNestable");

      expect(await world.parentOf(child!)).toBe(top);
      expect(await world.subprojectsOf(top!)).toEqual([child]);
      expect(await world.edgeCount()).toBe(edgesBefore);
    });

    it("keeps the old parent when a move would pass the depth limit", async () => {
      const chain = await world.newChain(PROJECT_TREE_MAX_DEPTH);
      const mover = await world.newProject();
      const oldParent = await world.newProject();
      await world.setParent(mover, oldParent);

      await expectRefusal(world.setParent(mover, chain.at(-1)!), "projectDepthExceeded");

      expect(await world.parentOf(mover)).toBe(oldParent);
    });

    it("refuses a second parent put on the child's own side, and from the parent's side, with the first kept", async () => {
      const first = await world.newProject();
      const second = await world.newProject();
      const child = await world.newProject();
      await world.setParent(child, first);

      await expect(world.putParent(child, second)).rejects.toBeInstanceOf(CardinalityViolationError);
      await expect(world.addSubproject(second, child)).rejects.toBeInstanceOf(CardinalityViolationError);

      expect(await world.parentOf(child)).toBe(first);
      expect(await world.subprojectsOf(second)).toEqual([]);
    });
  });

  describe("clearing the parent", () => {
    it("removes the edge when the parent is set to null", async () => {
      const [parent, child] = await world.newChain(2);
      const edgesBefore = await world.edgeCount();

      await world.setParent(child!, null);

      expect(await world.parentOf(child!)).toBeNull();
      expect(await world.subprojectsOf(parent!)).toEqual([]);
      expect(await world.edgeCount()).toBe(edgesBefore - 1);
    });

    it("clearing a project that has no parent changes nothing", async () => {
      const project = await world.newProject();
      const edgesBefore = await world.edgeCount();
      await world.setParent(project, null);
      expect(await world.edgeCount()).toBe(edgesBefore);
    });

    it.each([
      ["from the child's side", (parent: string, child: string) => world.removeParent(child, parent, HUMAN)],
      ["from the parent's side", (parent: string, child: string) => world.removeSubproject(parent, child, HUMAN)],
    ] as const)("removes the edge deleted %s", async (_name, remove) => {
      const [parent, child] = await world.newChain(2);
      await remove(parent!, child!);
      expect(await world.parentOf(child!)).toBeNull();
      expect(await world.subprojectsOf(parent!)).toEqual([]);
    });

    it("keeps the children of a project that loses its own parent, as a tree of their own", async () => {
      const [top, middle, bottom] = await world.newChain(3);
      await world.setParent(middle!, null);
      expect(await world.parentOf(bottom!)).toBe(middle);
      expect(await world.subprojectsOf(top!)).toEqual([]);
    });

    it("a cleared project can be given a parent below its former subtree's other branch", async () => {
      const [top, middle] = await world.newChain(2);
      await world.setParent(middle!, null);
      await world.setParent(top!, middle!);
      expect(await world.parentOf(top!)).toBe(middle);
    });
  });

  describe("the other paths that write an edge", () => {
    it("createRelationIfAbsent refuses a cycle and leaves the edge out", async () => {
      const [top, child] = await world.newChain(2);
      await expectRefusal(
        world.run(() =>
          withTransaction(pool, (client) =>
            createRelationIfAbsentWithClient(client, {
              relationPropertyId: world.subprojectsPropertyId,
              callerItemId: child!,
              targetItemId: top!,
            }),
          ),
        ),
        "projectParentCycle",
      );
      expect(await world.parentOf(top!)).toBeNull();
    });

    it("createRelationIfAbsent writes an allowed edge once and reports a repeat as already present", async () => {
      const parent = await world.newProject();
      const child = await world.newProject();
      const write = () =>
        world.run(() =>
          withTransaction(pool, (client) =>
            createRelationIfAbsentWithClient(client, {
              relationPropertyId: world.parentPropertyId,
              callerItemId: child,
              targetItemId: parent,
            }),
          ),
        );
      expect((await write()).inserted, "the first call writes the edge").toBe(true);
      expect((await write()).inserted, "the repeat finds the edge present").toBe(false);
      expect(await world.subprojectsOf(parent)).toEqual([child]);
    });

    describe("createItemWithRelations", () => {
      const createUnder = (parentId: string) =>
        world.run(() =>
          world.cp.createItemWithRelations({
            databaseId: world.projectsDatabaseId,
            properties: {},
            relations: [{ kind: "resolved", relationPropertyId: world.parentPropertyId, targetItemIds: [parentId] }],
          }),
        );

      it("creates a project under a parent", async () => {
        const parent = await world.newProject();
        const created = await createUnder(parent);
        expect(await world.parentOf(created.id)).toBe(parent);
      });

      it("refuses a system parent and leaves no project behind", async () => {
        const system = await world.newSystemProject();
        const projectsBefore = await world.projectCount();
        await expectRefusal(createUnder(system), "projectSystemNotNestable", { projectId: system });
        expect(await world.projectCount()).toBe(projectsBefore);
      });

      it("refuses a level beyond the maximum depth and leaves no project behind", async () => {
        const chain = await world.newChain(PROJECT_TREE_MAX_DEPTH);
        const projectsBefore = await world.projectCount();
        await expectRefusal(createUnder(chain.at(-1)!), "projectDepthExceeded", { maxDepth: PROJECT_TREE_MAX_DEPTH });
        expect(await world.projectCount()).toBe(projectsBefore);
      });
    });

    it("moveRelationEdges refuses to move subprojects under one of themselves and leaves them where they are", async () => {
      const source = await world.newProject();
      const child = await world.newProject();
      await world.setParent(child, source);
      const below = await world.newProject();
      await world.setParent(below, child);

      const result = await world.run(() =>
        withTransaction(pool, (client) =>
          moveRelationEdgesWithClient(client, {
            relationPropertyId: world.subprojectsPropertyId,
            side: "caller",
            fromItemId: source,
            toItemId: below,
          }),
        ),
      );

      expect(result.moved).toBe(0);
      expect(result.refused).toEqual([
        expect.objectContaining({ relationPropertyId: world.subprojectsPropertyId, otherItemId: child }),
      ]);
      expect(await world.parentOf(child)).toBe(source);
    });

    it("moveRelationEdges moves the subprojects of one project to another that is free", async () => {
      const source = await world.newProject();
      const target = await world.newProject();
      const children = [await world.newProject(), await world.newProject()];
      for (const child of children) await world.setParent(child, source);

      const result = await world.run(() =>
        withTransaction(pool, (client) =>
          moveRelationEdgesWithClient(client, {
            relationPropertyId: world.subprojectsPropertyId,
            side: "caller",
            fromItemId: source,
            toItemId: target,
          }),
        ),
      );

      expect(result).toEqual({ moved: 2, refused: [] });
      expect(await world.subprojectsOf(target)).toEqual([...children].sort());
      expect(await world.subprojectsOf(source)).toEqual([]);
    });
  });
});
