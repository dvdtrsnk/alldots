import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { withTransaction } from "../../db/pool.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "../../testSupport/projectTreeFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import {
  getProjectTreeDefinitionId,
  listProjectAncestorIds,
  listProjectDescendantIds,
  PROJECT_TREE_MAX_DEPTH,
} from "../projectTree.js";

// Seeding the system databases of two tenants is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 180_000;

let admin: Pool;
let pool: Pool;
let world: ProjectTreeWorld;
let unseededTenantId: string;

const sorted = (ids: readonly string[]): string[] => [...ids].sort();

/** The ids of the live projects below `projectId`, sorted: the walk has no order of its own. */
function descendantsOf(projectId: string): Promise<string[]> {
  return world.run(() =>
    withTransaction(pool, async (client) => sorted(await listProjectDescendantIds(client, projectId))),
  );
}

/** The ids of the live projects above `projectId`, nearest parent first. */
function ancestorsOf(projectId: string): Promise<string[]> {
  return world.run(() => withTransaction(pool, (client) => listProjectAncestorIds(client, projectId)));
}

/** `levels` projects stored one under the next with plain inserts, which the guard would refuse beyond ten levels. */
async function newRawChain(levels: number): Promise<string[]> {
  const ids: string[] = [];
  for (let level = 0; level < levels; level += 1) {
    const id = await world.newProject();
    const above = ids.at(-1);
    if (above !== undefined) await world.insertRawTreeEdge(above, id);
    ids.push(id);
  }
  return ids;
}

describe("the reads of the project tree", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data");
    await resetDatabase(admin);
    world = await createProjectTreeWorld(pool, await createTestTenant(admin));
    unseededTenantId = await createTestTenant(admin);
  }, SEEDING_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  describe("getProjectTreeDefinitionId", () => {
    it("is the relation definition of Projects.subprojects", async () => {
      const property = await world.run(() => world.cp.getProperty(world.subprojectsPropertyId));
      const definitionId = await world.run(() => withTransaction(pool, (client) => getProjectTreeDefinitionId(client)));
      expect(definitionId).not.toBeNull();
      expect(definitionId).toBe(property?.config.relationDefinitionId);
    });

    it("is null in a tenant whose Projects database is not seeded, where both walks find nothing", async () => {
      const read = <T>(fn: (client: PoolClient) => Promise<T>) =>
        runInTenant(unseededTenantId, () => withTransaction(pool, fn));
      expect(await read((client) => getProjectTreeDefinitionId(client))).toBeNull();
      expect(await read((client) => listProjectDescendantIds(client, randomUUID()))).toEqual([]);
      expect(await read((client) => listProjectAncestorIds(client, randomUUID()))).toEqual([]);
    });
  });

  describe("listProjectDescendantIds", () => {
    it("lists every live project below a project at any depth, and neither the project nor a sibling nor an ancestor", async () => {
      const top = await world.newProject();
      const left = await world.newProject();
      const right = await world.newProject();
      const leftChild = await world.newProject();
      const leftGrandchild = await world.newProject();
      const unrelated = await world.newProject();
      await world.setParent(left, top);
      await world.setParent(right, top);
      await world.setParent(leftChild, left);
      await world.setParent(leftGrandchild, leftChild);

      expect(await descendantsOf(top)).toEqual(sorted([left, right, leftChild, leftGrandchild]));
      expect(await descendantsOf(left)).toEqual(sorted([leftChild, leftGrandchild]));
      expect(await descendantsOf(leftChild)).toEqual([leftGrandchild]);
      expect(await descendantsOf(right)).toEqual([]);
      expect(await descendantsOf(unrelated)).toEqual([]);
    });

    it("is empty for an id that is no project", async () => {
      expect(await descendantsOf(randomUUID())).toEqual([]);
    });

    it("leaves out a trashed project and everything below it, and lists them again once it is restored", async () => {
      const [top, middle, bottom] = await world.newChain(3);
      const sibling = await world.newProject();
      await world.setParent(sibling, top!);

      await world.trash(middle!);
      expect(await descendantsOf(top!)).toEqual([sibling]);

      await world.restore(middle!);
      expect(await descendantsOf(top!)).toEqual(sorted([middle!, bottom!, sibling]));
    });

    it("starts at a trashed project without checking it, and lists its live descendants", async () => {
      const [root, child] = await world.newChain(2);
      await world.trash(root!);
      expect(await descendantsOf(root!)).toEqual([child]);
    });

    it("ends at the deepest level: a stored chain of eleven is read down to its tenth project", async () => {
      const chain = await newRawChain(PROJECT_TREE_MAX_DEPTH + 1);
      expect(await descendantsOf(chain[0]!)).toEqual(sorted(chain.slice(1, PROJECT_TREE_MAX_DEPTH)));
    });

    it("ends at a stored cycle, listing each project of it once and not the project it started from", async () => {
      const first = await world.newProject();
      const second = await world.newProject();
      await world.insertRawTreeEdge(first, second);
      await world.insertRawTreeEdge(second, first);

      expect(await descendantsOf(first)).toEqual([second]);
      expect(await descendantsOf(second)).toEqual([first]);
    });
  });

  describe("listProjectAncestorIds", () => {
    it("lists the parent first, then each ancestor up to the root, and nothing for a root", async () => {
      const chain = await world.newChain(4);

      expect(await ancestorsOf(chain[3]!)).toEqual([chain[2], chain[1], chain[0]]);
      expect(await ancestorsOf(chain[1]!)).toEqual([chain[0]]);
      expect(await ancestorsOf(chain[0]!)).toEqual([]);
    });

    it("lists neither the project nor a sibling nor a child of an ancestor", async () => {
      const [top, middle] = await world.newChain(2);
      const bottom = await world.newProject();
      const sibling = await world.newProject();
      const uncle = await world.newProject();
      await world.setParent(bottom, middle!);
      await world.setParent(sibling, middle!);
      await world.setParent(uncle, top!);

      expect(await ancestorsOf(bottom)).toEqual([middle, top]);
    });

    it("is empty for an id that is no project", async () => {
      expect(await ancestorsOf(randomUUID())).toEqual([]);
    });

    it("ends at a trashed ancestor, which is not listed itself, and lists the chain again once it is restored", async () => {
      const chain = await world.newChain(4);

      await world.trash(chain[1]!);
      expect(await ancestorsOf(chain[3]!)).toEqual([chain[2]]);

      await world.trash(chain[2]!);
      expect(await ancestorsOf(chain[3]!)).toEqual([]);

      await world.restore(chain[2]!);
      await world.restore(chain[1]!);
      expect(await ancestorsOf(chain[3]!)).toEqual([chain[2], chain[1], chain[0]]);
    });

    it("starts at a trashed project without checking it, and lists its live ancestors", async () => {
      const chain = await world.newChain(3);
      await world.trash(chain[2]!);
      expect(await ancestorsOf(chain[2]!)).toEqual([chain[1], chain[0]]);
    });

    it("ends at the deepest level: a stored chain of eleven is read up from its last project to the second", async () => {
      const chain = await newRawChain(PROJECT_TREE_MAX_DEPTH + 1);
      expect(await ancestorsOf(chain.at(-1)!)).toEqual(chain.slice(1, PROJECT_TREE_MAX_DEPTH).reverse());
    });

    it("ends at a stored cycle, listing each project of it once and not the project it started from", async () => {
      const first = await world.newProject();
      const second = await world.newProject();
      await world.insertRawTreeEdge(first, second);
      await world.insertRawTreeEdge(second, first);

      expect(await ancestorsOf(first)).toEqual([second]);
      expect(await ancestorsOf(second)).toEqual([first]);
    });
  });
});
