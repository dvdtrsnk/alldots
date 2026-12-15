import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { withTransaction } from "../../db/pool.js";
import { ChokePointError } from "../../errors.js";
import {
  createCollectionMetadataResolver,
  type CollectionMetadataResolver,
} from "../../manifest/collectionMetadata.js";
import { loadFullModuleRegistry } from "../../manifest/fullModuleRegistry.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "../../testSupport/projectTreeFixtures.js";
import { backendPid, waitForBackendBlockedBy } from "../../testSupport/lockWaits.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import type { FilterNode } from "../../views/filterTree.js";
import {
  getProjectTreeDefinitionId,
  listProjectAncestorIds,
  listProjectDescendantIds,
  lockProjectTree,
  projectSubtreeIdsSql,
} from "../projectTree.js";

// Seeding the system databases of two tenants is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 180_000;

let admin: Pool;
let pool: Pool;
let mine: ProjectTreeWorld;
let theirs: ProjectTreeWorld;
let resolver: CollectionMetadataResolver;

/** Runs `read` in the scope of `world`'s tenant, on the runtime-role pool. */
function readIn<T>(world: ProjectTreeWorld, read: (client: PoolClient) => Promise<T>): Promise<T> {
  return world.run(() => withTransaction(pool, read));
}

async function definitionIdOf(world: ProjectTreeWorld): Promise<string> {
  const id = await readIn(world, (client) => getProjectTreeDefinitionId(client));
  if (id === null) throw new Error("The tenant has no project tree definition");
  return id;
}

/** What a refused write shows: status, code and message, without the id the caller named. */
function shapeOf(error: unknown, id: string): string {
  if (!(error instanceof ChokePointError)) throw new Error("Expected a ChokePointError");
  const { status, code, details } = error;
  return JSON.stringify({ status, code, message: error.message, details }).replaceAll(id, "<id>");
}

/**
 * Asserts that naming an id of the other tenant is refused as naming an id that does not exist: the same status, code,
 * message and details apart from the id, and that answer is a 400 `validation_failed`.
 */
function expectRefusedAsMissing(foreignError: unknown, foreignId: string, missingError: unknown, missingId: string) {
  expect(foreignError).toMatchObject({ status: 400, code: "validation_failed" });
  expect(shapeOf(foreignError, foreignId)).toBe(shapeOf(missingError, missingId));
}

const sortedIds = (ids: readonly string[]): string[] => [...ids].sort();

async function errorOf(call: () => Promise<unknown>): Promise<unknown> {
  return call().then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe("the project tree of one tenant is unreachable for another", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data", { max: 8 });
    await resetDatabase(admin);
    mine = await createProjectTreeWorld(pool, await createTestTenant(admin));
    theirs = await createProjectTreeWorld(pool, await createTestTenant(admin));
    resolver = await createCollectionMetadataResolver(await loadFullModuleRegistry());
  }, SEEDING_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  describe("the guard", () => {
    it("treats a project of the other tenant as it treats an id that does not exist, from either property", async () => {
      const foreign = await theirs.newProject();
      const own = await mine.newProject();
      const missing = randomUUID();

      const asParent = [
        await errorOf(() => mine.setParent(own, foreign)),
        await errorOf(() => mine.setParent(own, missing)),
      ];
      const asChild = [
        await errorOf(() => mine.addSubproject(own, foreign)),
        await errorOf(() => mine.addSubproject(own, missing)),
      ];
      const asCaller = [
        await errorOf(() => mine.setParent(foreign, own)),
        await errorOf(() => mine.setParent(missing, own)),
      ];

      for (const [foreignError, missingError] of [asParent, asChild, asCaller]) {
        expectRefusedAsMissing(foreignError, foreign, missingError, missing);
      }
      expect(await mine.parentOf(own)).toBeNull();
      expect(await mine.subprojectsOf(own)).toEqual([]);
      expect(await theirs.subprojectsOf(foreign)).toEqual([]);
    });

    it("refuses a write across tenants for an agent and a human writer in the same way", async () => {
      const foreign = await theirs.newProject();
      const own = await mine.newProject();
      const missing = randomUUID();
      for (const writer of [{ writerKind: "user" as const }, mine.agentWriter(own)]) {
        const foreignError = await errorOf(() => mine.setParent(own, foreign, writer));
        const missingError = await errorOf(() => mine.setParent(own, missing, writer));
        expectRefusedAsMissing(foreignError, foreign, missingError, missing);
      }
    });

    it("keeps the edge of each tenant under its own relation definition and tenant", async () => {
      const [myParent, myChild] = await mine.newChain(2);
      const [theirParent, theirChild] = await theirs.newChain(2);

      const rowsOf = (world: ProjectTreeWorld) =>
        readIn(world, async (client) => {
          const { rows } = await client.query<{ item_a: string; item_b: string; tenant_id: string }>(
            `SELECT item_a, item_b, tenant_id FROM item_relations
              WHERE relation_definition_id = (SELECT id FROM relation_definitions WHERE property_id_a = $1)`,
            [world.subprojectsPropertyId],
          );
          return rows;
        });

      expect(await mine.parentOf(myChild!)).toBe(myParent);
      expect(await theirs.parentOf(theirChild!)).toBe(theirParent);
      expect((await rowsOf(mine)).every((row) => row.tenant_id === mine.tenantId)).toBe(true);
      expect((await rowsOf(theirs)).every((row) => row.tenant_id === theirs.tenantId)).toBe(true);
      expect((await rowsOf(mine)).map((row) => row.item_b)).not.toContain(theirChild);
      // The other tenant's definition, asked for in this tenant's scope, has no row to show.
      const theirDefinition = await definitionIdOf(theirs);
      const hidden = await readIn(mine, async (client) => {
        const { rows } = await client.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM item_relations WHERE relation_definition_id = $1",
          [theirDefinition],
        );
        return rows[0]?.count;
      });
      expect(hidden).toBe(0);
    });

    it("makes a write of one tenant wait for its own tree lock and for no lock of the other tenant", async () => {
      const myParent = await mine.newProject();
      const myChild = await mine.newProject();
      const theirParent = await theirs.newProject();
      const theirChild = await theirs.newProject();

      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let markHeld: (pid: number) => void = () => {};
      const held = new Promise<number>((resolve) => {
        markHeld = resolve;
      });
      const holder = mine.run(() =>
        withTransaction(pool, async (client) => {
          await lockProjectTree(client);
          markHeld(await backendPid(client));
          await gate;
        }),
      );
      const pid = await held;
      const mineWrite = errorOf(() => mine.setParent(myChild, myParent)).then((error) => error ?? "committed");
      try {
        // The other tenant's write goes through while this tenant's tree lock is held.
        await theirs.setParent(theirChild, theirParent);
        expect(await theirs.parentOf(theirChild)).toBe(theirParent);
        await waitForBackendBlockedBy(admin, pid);
      } finally {
        release();
      }
      await holder;

      expect(await mineWrite).toBe("committed");
      expect(await mine.parentOf(myChild)).toBe(myParent);
    });
  });

  describe("the reads", () => {
    it("find no descendant and no ancestor of a project of the other tenant", async () => {
      const [top, middle, bottom] = await theirs.newChain(3);

      expect(sortedIds(await readIn(theirs, (client) => listProjectDescendantIds(client, top!)))).toEqual(
        sortedIds([middle!, bottom!]),
      );
      expect(await readIn(mine, (client) => listProjectDescendantIds(client, top!))).toEqual([]);
      expect(await readIn(mine, (client) => listProjectAncestorIds(client, bottom!))).toEqual([]);
      expect(await readIn(theirs, (client) => listProjectAncestorIds(client, bottom!))).toEqual([middle, top]);
    });

    it("walk nothing of the other tenant even with the other tenant's definition id in hand", async () => {
      const [top, middle] = await theirs.newChain(2);
      const theirDefinition = await definitionIdOf(theirs);

      const walked = await readIn(mine, async (client) => {
        const { rows } = await client.query<{ id: string }>(projectSubtreeIdsSql(1, 2), [theirDefinition, top]);
        return rows.map((row) => row.id);
      });

      // The root is always in the set, and nothing below it: the edges are another tenant's rows.
      expect(walked).toEqual([top]);
      expect(walked).not.toContain(middle);
    });

    it("give each tenant its own definition of the tree", async () => {
      const mineId = await definitionIdOf(mine);
      const theirsId = await definitionIdOf(theirs);
      expect(mineId).not.toBe(theirsId);
    });
  });

  describe("the filter", () => {
    const filterOn = (root: string): FilterNode => ({
      type: "relation_in_project_subtree",
      property: "project",
      value: root,
    });

    it("matches no item of this tenant for a project of the other tenant", async () => {
      const [theirTop, theirChild] = await theirs.newChain(2);
      const theirTask = await theirs.newLinkedItem("tasks", "project", theirChild!);
      await mine.newLinkedItem("tasks", "project", await mine.newProject());

      const seenByMe = await mine.run(() =>
        mine.cp.queryDatabaseItems(mine.databaseId("tasks"), { filter: filterOn(theirTop!), limit: 100 }),
      );
      const seenByThem = await theirs.run(() =>
        theirs.cp.queryDatabaseItems(theirs.databaseId("tasks"), { filter: filterOn(theirTop!), limit: 100 }),
      );

      expect(seenByMe.items).toEqual([]);
      expect(seenByThem.items.map((item) => item.id)).toEqual([theirTask]);
    });

    it("cannot be pointed at a database of the other tenant, which answers as a database that does not exist", async () => {
      const [top, child] = await theirs.newChain(2);
      await theirs.newLinkedItem("tasks", "project", child!);
      const foreignDatabase = theirs.databaseId("tasks");
      const missingDatabase = randomUUID();
      const ask = (databaseId: string) =>
        errorOf(() => mine.run(() => mine.cp.queryDatabaseItems(databaseId, { filter: filterOn(top!), limit: 100 })));

      const foreignError = await ask(foreignDatabase);
      const missingError = await ask(missingDatabase);

      expectRefusedAsMissing(foreignError, foreignDatabase, missingError, missingDatabase);
    });

    it("finds no related collection of a project of the other tenant", async () => {
      const [top] = await theirs.newChain(2);
      expect(await mine.run(() => mine.cp.listRelatedCollections(top!, resolver))).toBeNull();
    });
  });
});
