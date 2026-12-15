import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { withTransaction } from "../../db/pool.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "../../testSupport/projectTreeFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { listLiveProjectAncestors } from "../projectAncestors.js";
import { listProjectAncestorIds, PROJECT_TREE_MAX_DEPTH } from "../projectTree.js";

// Seeding the system databases of two tenants is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 180_000;

let admin: Pool;
let pool: Pool;
let mine: ProjectTreeWorld;
let theirs: ProjectTreeWorld;

/** Runs `read` in the scope of `world`'s tenant, on the runtime-role pool. */
function readIn<T>(world: ProjectTreeWorld, read: (client: PoolClient) => Promise<T>): Promise<T> {
  return world.run(() => withTransaction(pool, read));
}

const idsOf = (listed: readonly { id: string }[] | undefined): string[] => (listed ?? []).map((entry) => entry.id);

describe("the live ancestors of many projects", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data", { max: 8 });
    await resetDatabase(admin);
    mine = await createProjectTreeWorld(pool, await createTestTenant(admin));
    theirs = await createProjectTreeWorld(pool, await createTestTenant(admin));
  }, SEEDING_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  it("answers each project with what the single-project ancestor read answers, nearest parent first", async () => {
    const [root = "", child = "", grandchild = ""] = await mine.newChain(3);
    const sibling = await mine.newProject();
    await mine.setParent(sibling, root);
    const other = await mine.newProject();
    const ids = [root, child, grandchild, sibling, other];

    const batch = await readIn(mine, (client) => listLiveProjectAncestors(client, ids));
    const single = await readIn(mine, async (client) => {
      const answers = new Map<string, string[]>();
      for (const id of ids) answers.set(id, await listProjectAncestorIds(client, id));
      return answers;
    });

    expect(idsOf(batch.get(grandchild))).toEqual([child, root]);
    expect(idsOf(batch.get(sibling))).toEqual([root]);
    for (const id of ids) expect(idsOf(batch.get(id))).toEqual(single.get(id));
  });

  it("holds an empty entry for a project with no parent, an unknown id and an id asked twice", async () => {
    const root = await mine.newProject();
    const child = await mine.newProject();
    await mine.setParent(child, root);
    const unknown = randomUUID();

    const batch = await readIn(mine, (client) => listLiveProjectAncestors(client, [root, child, unknown, child]));

    expect([...batch.keys()].sort()).toEqual([root, child, unknown].sort());
    expect(idsOf(batch.get(root))).toEqual([]);
    expect(idsOf(batch.get(unknown))).toEqual([]);
    expect(idsOf(batch.get(child))).toEqual([root]);
  });

  it("answers an empty map for no project", async () => {
    expect(await readIn(mine, (client) => listLiveProjectAncestors(client, []))).toEqual(new Map());
  });

  it("walks every level of a tree of the most levels", async () => {
    const chain = await mine.newChain(PROJECT_TREE_MAX_DEPTH);
    const deepest = chain.at(-1) ?? "";
    expect(chain).toHaveLength(PROJECT_TREE_MAX_DEPTH);

    const batch = await readIn(mine, (client) => listLiveProjectAncestors(client, [deepest]));

    expect(idsOf(batch.get(deepest))).toEqual(chain.slice(0, -1).reverse());
  });

  it("ends at a trashed ancestor, as the children of a trashed project read as top level", async () => {
    const [, middle = "", leaf = "", below = ""] = await mine.newChain(4);
    await mine.trash(middle);

    const batch = await readIn(mine, (client) => listLiveProjectAncestors(client, [leaf, below]));

    expect(idsOf(batch.get(leaf))).toEqual([]);
    expect(idsOf(batch.get(below))).toEqual([leaf]);
  });

  it("reaches a trashed project's own live ancestors, because the project it starts from is not checked", async () => {
    const [root = "", child = ""] = await mine.newChain(2);
    await mine.trash(child);
    const batch = await readIn(mine, (client) => listLiveProjectAncestors(client, [child]));
    expect(idsOf(batch.get(child))).toEqual([root]);
  });

  it("ends the walk of a cycle in stored edges that no write leaves", async () => {
    const first = await mine.newProject();
    const second = await mine.newProject();
    await mine.insertRawTreeEdge(first, second);
    await mine.insertRawTreeEdge(second, first);

    const batch = await readIn(mine, (client) => listLiveProjectAncestors(client, [first, second]));

    expect(idsOf(batch.get(first))).toEqual([second]);
    expect(idsOf(batch.get(second))).toEqual([first]);
  });

  it("cuts the ancestors' names in SQL to the characters asked for, and reads none when none are asked for", async () => {
    const root = await mine.newProject({ name: "Parent project with a long name" });
    const child = await mine.newProject({ name: "Child project" });
    await mine.setParent(child, root);

    const cut = await readIn(mine, (client) => listLiveProjectAncestors(client, [child], 6));
    const unnamed = await readIn(mine, (client) => listLiveProjectAncestors(client, [child]));

    expect(cut.get(child)).toEqual([{ id: root, name: "Parent" }]);
    expect(unnamed.get(child)).toEqual([{ id: root, name: "" }]);
  });

  it("reads a project without a name as an empty name", async () => {
    const root = await mine.newProject();
    const child = await mine.newProject();
    await mine.setParent(child, root);
    const batch = await readIn(mine, (client) => listLiveProjectAncestors(client, [child], 20));
    expect(batch.get(child)).toEqual([{ id: root, name: "" }]);
  });

  describe("another tenant", () => {
    it("never reaches the projects of the other tenant, whichever tenant asks", async () => {
      const [theirRoot = "", theirChild = ""] = await theirs.newChain(2);
      const [myRoot = "", myChild = ""] = await mine.newChain(2);

      const asked = await readIn(mine, (client) => listLiveProjectAncestors(client, [theirChild, myChild], 20));
      const theirOwn = await readIn(theirs, (client) => listLiveProjectAncestors(client, [theirChild]));

      expect(idsOf(asked.get(theirChild))).toEqual([]);
      expect(idsOf(asked.get(myChild))).toEqual([myRoot]);
      expect(idsOf(theirOwn.get(theirChild))).toEqual([theirRoot]);
    });
  });
});
