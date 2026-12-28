import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { assertRelationTargetLinkableWithClient } from "../../chokePoint/relationOps.js";
import type { RelatedCollectionRow } from "../../chokePoint/relatedContributors.js";
import { withTransaction } from "../../db/pool.js";
import { CardinalityViolationError, ValidationError } from "../../errors.js";
import {
  createCollectionMetadataResolver,
  type CollectionMetadataResolver,
} from "../../manifest/collectionMetadata.js";
import { loadFullModuleRegistry } from "../../manifest/fullModuleRegistry.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "../../testSupport/projectTreeFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { PROJECT_TREE_MAX_DEPTH } from "../projectTree.js";

// Seeding the system databases of one tenant is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 120_000;

let admin: Pool;
let pool: Pool;
let world: ProjectTreeWorld;
let resolver: CollectionMetadataResolver;

interface DefinitionRow {
  property_id_a: string;
  property_id_b: string;
  cardinality: string;
}

/** Whether `callerItemId` could still link `targetItemId`; the check a proposal of a new project runs. */
function assertLinkable(relationPropertyId: string, targetItemId: string, callerItemId?: string): Promise<void> {
  return world.run(() =>
    withTransaction(pool, (client) =>
      assertRelationTargetLinkableWithClient(client, { relationPropertyId, targetItemId, callerItemId }),
    ),
  );
}

async function relatedRows(itemId: string): Promise<RelatedCollectionRow[]> {
  const rows = await world.run(() => world.cp.listRelatedCollections(itemId, resolver));
  if (rows === null) throw new Error(`Item ${itemId} is not found`);
  return rows;
}

async function selectedIds(row: RelatedCollectionRow): Promise<string[]> {
  if (row.filter === null) throw new Error("The row has no filter");
  const page = await world.run(() => world.cp.queryDatabaseItems(row.databaseId, { filter: row.filter, limit: 200 }));
  return page.items.map((item) => item.id).sort();
}

describe("the project tree relation", () => {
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

  describe("the seeded definition", () => {
    it("is one relation of the Projects database to itself, with a property on each side", async () => {
      const properties = await world.run(() => world.cp.listProperties(world.projectsDatabaseId));
      const subprojects = properties.find((property) => property.key === "subprojects");
      const parent = properties.find((property) => property.key === "parent");

      expect(subprojects).toMatchObject({
        id: world.subprojectsPropertyId,
        databaseId: world.projectsDatabaseId,
        type: "relation",
        config: { targetDatabaseId: world.projectsDatabaseId },
      });
      expect(parent).toMatchObject({
        id: world.parentPropertyId,
        databaseId: world.projectsDatabaseId,
        type: "relation",
        config: { targetDatabaseId: world.projectsDatabaseId },
      });
      expect(subprojects?.config.relationDefinitionId).toBeTypeOf("string");
      expect(parent?.config.relationDefinitionId).toBe(subprojects?.config.relationDefinitionId);
    });

    it("is one_to_many with Projects.subprojects as side A and Projects.parent as side B", async () => {
      const definitions = await world.run(() =>
        withTransaction(pool, async (client) => {
          const { rows } = await client.query<DefinitionRow>(
            `SELECT property_id_a, property_id_b, cardinality FROM relation_definitions
              WHERE property_id_a = $1 OR property_id_b = $1 OR property_id_a = $2 OR property_id_b = $2`,
            [world.subprojectsPropertyId, world.parentPropertyId],
          );
          return rows;
        }),
      );

      expect(definitions).toEqual([
        {
          property_id_a: world.subprojectsPropertyId,
          property_id_b: world.parentPropertyId,
          cardinality: "one_to_many",
        },
      ]);
    });

    it("keeps the label of both properties in the catalog, not in the row", async () => {
      const properties = await world.run(() => world.cp.listProperties(world.projectsDatabaseId));
      const names = properties
        .filter((property) => property.key === "subprojects" || property.key === "parent")
        .map((property) => property.name);
      expect(names).toEqual([null, null]);
    });

    it("lists both properties with the other relations of Projects", async () => {
      const properties = await world.run(() => world.cp.listProperties(world.projectsDatabaseId));
      const relationKeys = properties
        .filter((property) => property.type === "relation")
        .map((property) => property.key);
      expect(relationKeys).toEqual(expect.arrayContaining(["subprojects", "parent", "company", "tasks", "people"]));
    });
  });

  describe("an edge", () => {
    it("is stored from the parent (item A) to the child (item B) and listed from both properties", async () => {
      const parent = await world.newProject();
      const child = await world.newProject();
      await world.setParent(child, parent);

      const stored = await world.run(() =>
        withTransaction(pool, async (client) => {
          const { rows } = await client.query<{ item_a: string; item_b: string }>(
            `SELECT item_a, item_b FROM item_relations
              WHERE relation_definition_id = (SELECT id FROM relation_definitions WHERE property_id_a = $1)
                AND (item_a = $2 OR item_b = $2)`,
            [world.subprojectsPropertyId, child],
          );
          return rows;
        }),
      );

      expect(stored).toEqual([{ item_a: parent, item_b: child }]);
      expect(await world.parentOf(child)).toBe(parent);
      expect(await world.subprojectsOf(parent)).toEqual([child]);
    });

    it("lets a parent hold many children and a child hold one parent", async () => {
      const parent = await world.newProject();
      const children = [await world.newProject(), await world.newProject()];
      for (const child of children) await world.setParent(child, parent);
      expect(await world.subprojectsOf(parent)).toEqual([...children].sort());
      for (const child of children) expect(await world.parentOf(child)).toBe(parent);
    });

    it("refuses a second parent from the child's side and from the parent's side", async () => {
      const first = await world.newProject();
      const second = await world.newProject();
      const child = await world.newProject();
      await world.setParent(child, first);

      await expect(world.putParent(child, second)).rejects.toBeInstanceOf(CardinalityViolationError);
      await expect(world.addSubproject(second, child)).rejects.toBeInstanceOf(CardinalityViolationError);

      expect(await world.parentOf(child)).toBe(first);
    });

    it("stays stored when the parent is trashed, which reads as no parent until it is restored", async () => {
      const [parent, child] = await world.newChain(2);
      const edgesBefore = await world.edgeCount();

      await world.trash(parent!);
      expect(await world.edgeCount()).toBe(edgesBefore);
      expect(await world.parentOf(child!)).toBeNull();

      await world.restore(parent!);
      expect(await world.parentOf(child!)).toBe(parent);
    });
  });

  describe("a project that has children and no parent yet", () => {
    it("is linkable as the child of another project, which a self relation must not refuse for its own children", async () => {
      const middle = await world.newProject();
      const below = await world.newProject();
      await world.setParent(below, middle);
      const newParent = await world.newProject();

      // `middle` holds an edge as the parent of `below` but none as a child.
      await expect(assertLinkable(world.subprojectsPropertyId, middle, newParent)).resolves.toBeUndefined();
    });

    it("is linkable as the child of a project that is still to be created", async () => {
      const middle = await world.newProject();
      const below = await world.newProject();
      await world.setParent(below, middle);

      await expect(assertLinkable(world.subprojectsPropertyId, middle)).resolves.toBeUndefined();
    });

    it("is refused as the child of a second project once it has a parent, and accepted for its own parent", async () => {
      const [top, middle] = await world.newChain(2);
      const below = await world.newProject();
      await world.setParent(below, middle!);
      const other = await world.newProject();

      await expect(assertLinkable(world.subprojectsPropertyId, middle!, other)).rejects.toBeInstanceOf(
        CardinalityViolationError,
      );
      await expect(assertLinkable(world.subprojectsPropertyId, middle!)).rejects.toBeInstanceOf(
        CardinalityViolationError,
      );
      await expect(assertLinkable(world.subprojectsPropertyId, middle!, top)).resolves.toBeUndefined();
    });

    it("is linkable as the parent of a project, whichever other edges it holds", async () => {
      const [top, middle] = await world.newChain(2);
      const newChild = await world.newProject();
      await expect(assertLinkable(world.parentPropertyId, middle!, newChild)).resolves.toBeUndefined();
      await expect(assertLinkable(world.parentPropertyId, top!)).resolves.toBeUndefined();
    });
  });

  describe("a proposal of a new project", () => {
    it("is refused under a system project, whose edge the guard refuses before anything is written", async () => {
      const system = await world.newSystemProject();
      const rejection = assertLinkable(world.parentPropertyId, system);
      await expect(rejection).rejects.toBeInstanceOf(ValidationError);
      await expect(rejection).rejects.toMatchObject({ details: { code: "projectSystemNotNestable" } });
    });

    it("is refused as the parent of a system project", async () => {
      const system = await world.newSystemProject();
      await expect(assertLinkable(world.subprojectsPropertyId, system)).rejects.toMatchObject({
        details: { code: "projectSystemNotNestable" },
      });
    });

    it("is refused below the deepest level", async () => {
      const chain = await world.newChain(PROJECT_TREE_MAX_DEPTH);
      await expect(assertLinkable(world.parentPropertyId, chain.at(-1)!)).rejects.toMatchObject({
        details: { code: "projectDepthExceeded", maxDepth: PROJECT_TREE_MAX_DEPTH },
      });
      await expect(assertLinkable(world.parentPropertyId, chain.at(-2)!)).resolves.toBeUndefined();
    });

    it("is refused as the parent of a tree that already has the deepest height", async () => {
      const full = await world.newChain(PROJECT_TREE_MAX_DEPTH);
      const oneShort = await world.newChain(PROJECT_TREE_MAX_DEPTH - 1);
      await expect(assertLinkable(world.subprojectsPropertyId, full[0]!)).rejects.toMatchObject({
        details: { code: "projectDepthExceeded", maxDepth: PROJECT_TREE_MAX_DEPTH },
      });
      await expect(assertLinkable(world.subprojectsPropertyId, oneShort[0]!)).resolves.toBeUndefined();
    });
  });

  describe("the related collections of a project with a parent and children", () => {
    it("answers, lists each project once, never the project itself, and counts what its filter selects", async () => {
      const [, middle] = await world.newChain(2);
      const children = [await world.newProject(), await world.newProject()];
      for (const child of children) await world.setParent(child, middle!);

      const rows = await relatedRows(middle!);

      const projects = rows.find((row) => row.databaseId === world.projectsDatabaseId);
      expect(projects).toBeDefined();
      const selected = await selectedIds(projects!);
      expect(selected).toEqual(expect.arrayContaining(children));
      expect(selected).not.toContain(middle);
      expect(new Set(selected).size).toBe(selected.length);
      expect(projects!.count).toBe(selected.length);
    });

    it("answers for the topmost project, a leaf and a project that is alone", async () => {
      const [top, , leaf] = await world.newChain(3);
      const alone = await world.newProject();

      await expect(relatedRows(top!)).resolves.toBeInstanceOf(Array);
      await expect(relatedRows(leaf!)).resolves.toBeInstanceOf(Array);
      expect(await relatedRows(alone)).toEqual([]);
    });
  });
});
