import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { PERSON_READER, type DatabaseReader } from "../../agentGrants/agentDatabaseAccess.js";
import { createPatchAppModulesRouteHandler } from "../../appModules/appModulesRoutes.js";
import { withTransaction } from "../../db/pool.js";
import {
  createCollectionMetadataResolver,
  type CollectionMetadataResolver,
} from "../../manifest/collectionMetadata.js";
import { loadFullModuleRegistry } from "../../manifest/fullModuleRegistry.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "../../testSupport/projectTreeFixtures.js";
import {
  createRuntimeRolePool,
  createTestProjectItem,
  createTestTenant,
  getTestPool,
  resetDatabase,
} from "../../testSupport/testDb.js";
import { computeDeleteImpact, type DeleteImpact } from "../deleteImpact.js";

// Seeding the system databases of two tenants is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 180_000;

let admin: Pool;
let pool: Pool;
let mine: ProjectTreeWorld;
let theirs: ProjectTreeWorld;
let resolver: CollectionMetadataResolver;

function impactOrNull(world: ProjectTreeWorld, itemId: string, reader?: DatabaseReader): Promise<DeleteImpact | null> {
  return world.run(() => withTransaction(pool, (client) => computeDeleteImpact(client, itemId, resolver, reader)));
}

async function impactOf(world: ProjectTreeWorld, itemId: string, reader?: DatabaseReader): Promise<DeleteImpact> {
  const impact = await impactOrNull(world, itemId, reader);
  if (impact === null) throw new Error(`Item ${itemId} has no delete impact`);
  return impact;
}

/** The `subprojects` of a project's delete impact, which a project always has. */
async function subprojectsOf(world: ProjectTreeWorld, projectId: string, reader?: DatabaseReader): Promise<number> {
  const { subprojects } = await impactOf(world, projectId, reader);
  if (subprojects === undefined) throw new Error(`The delete impact of project ${projectId} has no subprojects`);
  return subprojects;
}

describe("the delete impact of a project (subprojects)", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data");
    await resetDatabase(admin);
    mine = await createProjectTreeWorld(pool, await createTestTenant(admin));
    theirs = await createProjectTreeWorld(pool, await createTestTenant(admin));
    resolver = await createCollectionMetadataResolver(await loadFullModuleRegistry());
  }, SEEDING_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  it("is 0 for a project without children, as a number the response always carries for a project", async () => {
    const project = await mine.newProject();
    const impact = await impactOf(mine, project);
    expect(impact.subprojects).toBe(0);
    expect(impact).toHaveProperty("subprojects");
  });

  it("counts the live direct children and nothing deeper", async () => {
    const parent = await mine.newProject();
    const childA = await mine.newProject();
    const childB = await mine.newProject();
    const grandchild = await mine.newProject();
    await mine.setParent(childA, parent);
    await mine.setParent(childB, parent);
    await mine.setParent(grandchild, childA);

    expect(await subprojectsOf(mine, parent)).toBe(2);
    expect(await subprojectsOf(mine, childA), "a child counts its own children").toBe(1);
  });

  it("lists in `related` the project's own records and its direct children only, never what lies in its subtree", async () => {
    const [parent, child, grandchild] = await mine.newChain(3);
    for (const project of [parent!, child!, grandchild!]) {
      await mine.newLinkedItem("tasks", "project", project);
      await mine.newLinkedItem("files", "projects", project);
    }
    const countsOf = (rows: ReadonlyArray<{ databaseKey: string | null; count: number }>) =>
      Object.fromEntries(rows.map((row) => [row.databaseKey, row.count]));

    const impact = await impactOf(mine, parent!);
    const subtreeRows = await mine.run(() =>
      mine.cp.listRelatedCollections(parent!, resolver, undefined, { includeSubprojects: true }),
    );

    // The delete confirmation counts the parent's own task and file and its one child; the grandchild's records and
    // the grandchild are not the parent's to lose. The related list of the same project reads the whole subtree.
    expect(countsOf(impact.related)).toMatchObject({ tasks: 1, files: 1, projects: 1 });
    expect(countsOf(subtreeRows ?? [])).toMatchObject({ files: 3, projects: 2 });
    expect(impact.subprojects).toBe(1);
  });

  it("does not count the project's own parent, so a child without children answers 0", async () => {
    const parent = await mine.newProject();
    const child = await mine.newProject();
    await mine.setParent(child, parent);

    expect(await subprojectsOf(mine, child)).toBe(0);
  });

  it("answers a project in the middle of a tree with its own children only", async () => {
    const [top, middle] = await mine.newChain(2);
    const leafA = await mine.newProject();
    const leafB = await mine.newProject();
    await mine.setParent(leafA, middle!);
    await mine.setParent(leafB, middle!);

    expect(await subprojectsOf(mine, middle!), "the parent edge is not a child").toBe(2);
    expect(await subprojectsOf(mine, top!)).toBe(1);
  });

  it("leaves out a trashed child and counts it again once it is restored", async () => {
    const parent = await mine.newProject();
    const live = await mine.newProject();
    const trashed = await mine.newProject();
    const belowTrashed = await mine.newProject();
    await mine.setParent(live, parent);
    await mine.setParent(trashed, parent);
    await mine.setParent(belowTrashed, trashed);

    expect(await subprojectsOf(mine, parent), "before the trash").toBe(2);
    await mine.trash(trashed);
    expect(await subprojectsOf(mine, parent), "the trashed child reads as top level already").toBe(1);
    await mine.restore(trashed);
    expect(await subprojectsOf(mine, parent), "after the restore").toBe(2);
  });

  it("counts the children a project keeps after its other children moved away", async () => {
    const parent = await mine.newProject();
    const staying = await mine.newProject();
    const moving = await mine.newProject();
    const elsewhere = await mine.newProject();
    await mine.setParent(staying, parent);
    await mine.setParent(moving, parent);
    expect(await subprojectsOf(mine, parent)).toBe(2);

    await mine.setParent(moving, elsewhere);
    expect(await subprojectsOf(mine, parent)).toBe(1);
    await mine.setParent(staying, null);
    expect(await subprojectsOf(mine, parent)).toBe(0);
  });

  it("counts the children of a parent that is itself closed, as status changes nothing in the tree", async () => {
    const parent = await mine.newProject({ status: "inProgress" });
    const child = await mine.newProject();
    await mine.setParent(child, parent);
    await mine.run(() =>
      mine.cp.updateItem({
        databaseId: mine.projectsDatabaseId,
        itemId: parent,
        propertiesPatch: { status: "archived" },
      }),
    );

    expect(await subprojectsOf(mine, parent)).toBe(1);
  });

  describe("every other kind of item", () => {
    it("has no subprojects field", async () => {
      const project = await mine.newProject();
      const task = await mine.newLinkedItem("tasks", "project", project);
      const company = (
        await mine.run(() =>
          mine.cp.createItem({ databaseId: mine.databaseId("companies"), properties: { name: "Company" } }),
        )
      ).id;

      expect(await impactOf(mine, task)).not.toHaveProperty("subprojects");
      expect(await impactOf(mine, company)).not.toHaveProperty("subprojects");
    });
  });

  describe("a reader", () => {
    it("is told the same count as the person: Projects is a non-sensitive system database, open to every reader", async () => {
      const parent = await mine.newProject();
      for (let index = 0; index < 2; index += 1) await mine.setParent(await mine.newProject(), parent);
      const agentProject = await mine.run(() => createTestProjectItem(pool));

      expect(await subprojectsOf(mine, parent, agentProject)).toBe(2);
      expect(await subprojectsOf(mine, parent, PERSON_READER)).toBe(2);
      expect(await subprojectsOf(mine, parent)).toBe(2);
    });

    describe("of a project whose stored tree holds the system project of a disabled app module", () => {
      async function setBooksModule(enabled: boolean): Promise<void> {
        const answer = await mine.run(() =>
          createPatchAppModulesRouteHandler(pool)({ body: { modules: { books: enabled } } }),
        );
        expect(answer.status).toBe(200);
      }

      it("does not count the satellite for a reader, and counts it for the system", async () => {
        const books = await mine
          .run(() => mine.cp.listDatabases())
          .then((all) => all.find((entry) => entry.key === "books"));
        const booksProject = books?.ownerProjectItemId;
        if (!booksProject) throw new Error("Books has no owner project");
        const parent = await mine.newProject();
        await mine.setParent(await mine.newProject(), parent);
        // The tree guard refuses a system project as a child, so only a stored edge puts it under the parent.
        await mine.insertRawTreeEdge(parent, booksProject);
        try {
          // Every app module is off after seeding.
          expect(await subprojectsOf(mine, parent, PERSON_READER)).toBe(1);
          expect(await subprojectsOf(mine, parent), "the system sees every stored child").toBe(2);

          await setBooksModule(true);
          expect(await subprojectsOf(mine, parent, PERSON_READER)).toBe(2);
        } finally {
          await setBooksModule(false);
        }
      });
    });
  });

  describe("another tenant", () => {
    it("is invisible: its project answers like an id that does not exist, and its children are not counted", async () => {
      const myParent = await mine.newProject();
      await mine.setParent(await mine.newProject(), myParent);
      const theirParent = await theirs.newProject();
      for (let index = 0; index < 3; index += 1) await theirs.setParent(await theirs.newProject(), theirParent);

      expect(await impactOrNull(mine, theirParent)).toBeNull();
      expect(await impactOrNull(mine, randomUUID())).toBeNull();
      expect(await impactOrNull(theirs, myParent)).toBeNull();
      expect(await subprojectsOf(mine, myParent)).toBe(1);
      expect(await subprojectsOf(theirs, theirParent)).toBe(3);
    });
  });
});
