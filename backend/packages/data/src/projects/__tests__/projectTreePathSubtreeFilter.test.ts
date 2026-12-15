import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { PERSON_READER, type DatabaseReader } from "../../agentGrants/agentDatabaseAccess.js";
import { createPatchAppModulesRouteHandler } from "../../appModules/appModulesRoutes.js";
import {
  createCollectionMetadataResolver,
  type CollectionMetadataResolver,
} from "../../manifest/collectionMetadata.js";
import { loadFullModuleRegistry } from "../../manifest/fullModuleRegistry.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "../../testSupport/projectTreeFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import type { FilterNode } from "../../views/filterTree.js";
import { PROJECT_TREE_MAX_DEPTH } from "../projectTree.js";

// Seeding the system databases of two tenants is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 180_000;

let admin: Pool;
let pool: Pool;
let mine: ProjectTreeWorld;
let theirs: ProjectTreeWorld;
let resolver: CollectionMetadataResolver;

const pathInSubtree = (path: [string, string], value: string): FilterNode => ({
  type: "relation_path_in_project_subtree",
  path,
  value,
});
const pathContains = (path: [string, string], value: string): FilterNode => ({
  type: "relation_path_contains",
  path,
  value,
});
/** A recording is reached through its event: `Transcripts.event`, then `Events.project`. */
const recordingInSubtree = (value: string): FilterNode => pathInSubtree(["event", "project"], value);

/**
 * The ids of the items of `databaseKey` in `world` that `filter` selects, sorted; the count of the same filter says
 * the same.
 */
async function selected(
  world: ProjectTreeWorld,
  databaseKey: string,
  filter: FilterNode,
  reader?: DatabaseReader,
): Promise<string[]> {
  const databaseId = world.databaseId(databaseKey);
  const page = await world.run(() =>
    world.cp.queryDatabaseItems(databaseId, { filter, limit: 500 }, undefined, reader),
  );
  const [counted] = await world.run(() => world.cp.countItemsBatch([{ databaseId, filter }], { resolver }, reader));
  expect(counted?.count, "the count of the same filter").toBe(page.items.length);
  return page.items.map((item) => item.id).sort();
}

/** An event of `projectId` and a recording of that event. */
async function recordingOf(
  projectId: string,
  world: ProjectTreeWorld = mine,
): Promise<{ event: string; recording: string }> {
  const event = await world.newLinkedItem("events", "project", projectId, { name: "Meeting", date: "2026-12-15" });
  const recording = await world.newLinkedItem("transcripts", "event", event);
  return { event, recording };
}

const sorted = (ids: readonly string[]): string[] => [...ids].sort();

describe("the filter relation_path_in_project_subtree", () => {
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

  describe("matches an item whose intermediate item is related to the project or to a live project below it", () => {
    it("at every depth from one level to the deepest, and only below the project asked for", async () => {
      const chain = await mine.newChain(PROJECT_TREE_MAX_DEPTH);
      const recordings: string[] = [];
      for (const project of chain) recordings.push((await recordingOf(project)).recording);

      for (let level = 0; level < chain.length; level += 1) {
        expect(
          await selected(mine, "transcripts", recordingInSubtree(chain[level]!)),
          `from level ${level + 1}`,
        ).toEqual(sorted(recordings.slice(level)));
      }
    });

    it("a project without children matches only what its own events carry", async () => {
      const [project] = await mine.newChain(1);
      const own = await recordingOf(project!);
      await recordingOf(await mine.newProject());
      expect(await selected(mine, "transcripts", recordingInSubtree(project!))).toEqual([own.recording]);
    });

    it("a project nothing is related to matches nothing, also with an id that is no project", async () => {
      const project = await mine.newProject();
      expect(await selected(mine, "transcripts", recordingInSubtree(project))).toEqual([]);
      expect(await selected(mine, "transcripts", recordingInSubtree(randomUUID()))).toEqual([]);
      // The id of an event is no project: the end of the path is a project or it is nothing.
      const { event } = await recordingOf(await mine.newProject());
      expect(await selected(mine, "transcripts", recordingInSubtree(event))).toEqual([]);
    });

    it("the descendants of every branch of a tree, and neither a sibling nor an ancestor", async () => {
      const top = await mine.newProject();
      const left = await mine.newProject();
      const right = await mine.newProject();
      const leftChild = await mine.newProject();
      await mine.setParent(left, top);
      await mine.setParent(right, top);
      await mine.setParent(leftChild, left);
      const own = {
        top: (await recordingOf(top)).recording,
        left: (await recordingOf(left)).recording,
        right: (await recordingOf(right)).recording,
        leftChild: (await recordingOf(leftChild)).recording,
      };

      expect(await selected(mine, "transcripts", recordingInSubtree(top))).toEqual(sorted(Object.values(own)));
      expect(await selected(mine, "transcripts", recordingInSubtree(left))).toEqual(sorted([own.left, own.leftChild]));
      expect(await selected(mine, "transcripts", recordingInSubtree(right))).toEqual([own.right]);
    });

    it("equals what the project's own path matches plus what the own path of each descendant matches", async () => {
      const [top, child, grandchild] = await mine.newChain(3);
      for (const project of [top!, child!, grandchild!]) {
        await recordingOf(project);
        await recordingOf(project);
      }
      const own = async (project: string) => selected(mine, "transcripts", pathContains(["event", "project"], project));

      expect(await selected(mine, "transcripts", recordingInSubtree(top!))).toEqual(
        sorted([...(await own(top!)), ...(await own(child!)), ...(await own(grandchild!))]),
      );
      expect(await own(top!)).toHaveLength(2);
    });

    it("matches a recording that carries only the event of a subproject, which the project's own path does not", async () => {
      const [parent, child] = await mine.newChain(2);
      const { recording } = await recordingOf(child!);

      expect(await selected(mine, "transcripts", pathContains(["event", "project"], parent!))).toEqual([]);
      expect(await selected(mine, "transcripts", recordingInSubtree(parent!))).toEqual([recording]);
    });

    it("takes a relation of the tree itself as the second hop, as Projects.parent from a task's project", async () => {
      const [top, child, grandchild] = await mine.newChain(3);
      // The project of this task has no parent, so it is in no result below.
      await mine.newLinkedItem("tasks", "project", top!);
      const onChild = await mine.newLinkedItem("tasks", "project", child!);
      const onGrandchild = await mine.newLinkedItem("tasks", "project", grandchild!);

      // Tasks whose project has a parent in the subtree of `top`.
      expect(await selected(mine, "tasks", pathInSubtree(["project", "parent"], top!))).toEqual(
        sorted([onChild, onGrandchild]),
      );
      expect(await selected(mine, "tasks", pathInSubtree(["project", "parent"], child!))).toEqual([onGrandchild]);
    });

    it("selects the same for a person reader as for the system when nothing is hidden from the person", async () => {
      // Tasks is open to the person, which the Transcripts database of a disabled app module is not.
      const [parent, child] = await mine.newChain(2);
      const task = await mine.newLinkedItem("tasks", "files", await mine.newLinkedItem("files", "projects", child!));
      const filter = pathInSubtree(["files", "projects"], parent!);

      expect(await selected(mine, "tasks", filter, PERSON_READER)).toEqual([task]);
      expect(await selected(mine, "tasks", filter)).toEqual([task]);
    });

    it("is one condition among others: it is combined with and, or and not like any other", async () => {
      const [parent, child] = await mine.newChain(2);
      const onParent = await recordingOf(parent!);
      const onChild = await recordingOf(child!);

      const notInChild: FilterNode = { type: "not", node: recordingInSubtree(child!) };
      expect(
        await selected(mine, "transcripts", { type: "and", nodes: [recordingInSubtree(parent!), notInChild] }),
      ).toEqual([onParent.recording]);
      expect(
        await selected(mine, "transcripts", {
          type: "or",
          nodes: [recordingInSubtree(child!), recordingInSubtree(parent!)],
        }),
      ).toEqual(sorted([onParent.recording, onChild.recording]));
    });
  });

  describe("counts an item once", () => {
    it("when the intermediate item is related to the project and to its child and grandchild", async () => {
      const [top, child, grandchild] = await mine.newChain(3);
      const file = await mine.newLinkedItem("files", "projects", top!);
      await mine.link("files", "projects", file, child!);
      await mine.link("files", "projects", file, grandchild!);
      const task = await mine.newLinkedItem("tasks", "files", file);
      const filter = (root: string) => pathInSubtree(["files", "projects"], root);

      expect(await selected(mine, "tasks", filter(top!))).toEqual([task]);
      expect(await selected(mine, "tasks", filter(child!))).toEqual([task]);
    });

    it("when the item has two intermediate items in two children of the project", async () => {
      const top = await mine.newProject();
      const left = await mine.newProject();
      const right = await mine.newProject();
      await mine.setParent(left, top);
      await mine.setParent(right, top);
      const leftFile = await mine.newLinkedItem("files", "projects", left);
      const rightFile = await mine.newLinkedItem("files", "projects", right);
      const task = await mine.newLinkedItem("tasks", "files", leftFile);
      await mine.link("tasks", "files", task, rightFile);

      expect(await selected(mine, "tasks", pathInSubtree(["files", "projects"], top))).toEqual([task]);
    });

    it("when the item has two intermediate items in the project itself", async () => {
      const [top] = await mine.newChain(1);
      const first = await mine.newLinkedItem("files", "projects", top!);
      const second = await mine.newLinkedItem("files", "projects", top!);
      const task = await mine.newLinkedItem("tasks", "files", first);
      await mine.link("tasks", "files", task, second);

      expect(await selected(mine, "tasks", pathInSubtree(["files", "projects"], top!))).toEqual([task]);
    });
  });

  describe("leaves out what is trashed", () => {
    it("a trashed child and everything below it, the others staying, and brings them back on restore", async () => {
      const [top, middle, bottom] = await mine.newChain(3);
      const sibling = await mine.newProject();
      await mine.setParent(sibling, top!);
      const own = (await recordingOf(top!)).recording;
      const siblings = (await recordingOf(sibling)).recording;
      const middles = (await recordingOf(middle!)).recording;
      const bottoms = (await recordingOf(bottom!)).recording;
      const before = await selected(mine, "transcripts", recordingInSubtree(top!));
      expect(before).toEqual(sorted([own, siblings, middles, bottoms]));

      await mine.trash(middle!);

      expect(await selected(mine, "transcripts", recordingInSubtree(top!))).toEqual(sorted([own, siblings]));

      await mine.restore(middle!);

      expect(await selected(mine, "transcripts", recordingInSubtree(top!))).toEqual(before);
    });

    it("a trashed project at the bottom, the other levels staying", async () => {
      const chain = await mine.newChain(4);
      const recordings: string[] = [];
      for (const project of chain) recordings.push((await recordingOf(project)).recording);

      await mine.trash(chain[3]!);

      expect(await selected(mine, "transcripts", recordingInSubtree(chain[0]!))).toEqual(
        sorted(recordings.slice(0, 3)),
      );
      await mine.restore(chain[3]!);
    });

    it("starts at the project it is asked for even when that one is trashed, as no live check of the root is made", async () => {
      const [root, child] = await mine.newChain(2);
      const rootRecording = (await recordingOf(root!)).recording;
      const childRecording = (await recordingOf(child!)).recording;

      await mine.trash(root!);

      expect(await selected(mine, "transcripts", recordingInSubtree(root!))).toEqual(
        sorted([rootRecording, childRecording]),
      );
      await mine.restore(root!);
    });

    it("an item whose intermediate item is trashed, and a trashed item itself", async () => {
      const [top, child] = await mine.newChain(2);
      const kept = await recordingOf(child!);
      const trashedEvent = await recordingOf(top!);
      const trashedRecording = await recordingOf(top!);
      await mine.run(() => mine.cp.softDeleteItem(mine.databaseId("events"), trashedEvent.event));
      await mine.run(() => mine.cp.softDeleteItem(mine.databaseId("transcripts"), trashedRecording.recording));

      expect(await selected(mine, "transcripts", recordingInSubtree(top!))).toEqual([kept.recording]);
    });
  });

  describe("walks a stored tree that no production write can leave", () => {
    it("ending at a cycle: every project once, no endless walk", async () => {
      const first = await mine.newProject();
      const second = await mine.newProject();
      // The guard refuses the second edge; a cycle is stored only by hand.
      await mine.insertRawTreeEdge(first, second);
      await mine.insertRawTreeEdge(second, first);
      const firstRecording = (await recordingOf(first)).recording;
      const secondRecording = (await recordingOf(second)).recording;

      expect(await selected(mine, "transcripts", recordingInSubtree(first))).toEqual(
        sorted([firstRecording, secondRecording]),
      );
    });

    it("ending at ten levels, below which a deeper stored chain is not read", async () => {
      const chain = await Promise.all(Array.from({ length: PROJECT_TREE_MAX_DEPTH + 2 }, () => mine.newProject()));
      for (let index = 1; index < chain.length; index += 1)
        await mine.insertRawTreeEdge(chain[index - 1]!, chain[index]!);
      const recordings: string[] = [];
      for (const project of chain) recordings.push((await recordingOf(project)).recording);

      expect(await selected(mine, "transcripts", recordingInSubtree(chain[0]!))).toEqual(
        sorted(recordings.slice(0, PROJECT_TREE_MAX_DEPTH)),
      );
    });
  });

  describe("is refused", () => {
    const refusedOnFilter = { status: 400, code: "validation_failed", details: { field: "filter" } };

    it("when the second relation does not point at Projects", async () => {
      // Events.company is a relation, to Companies.
      await expect(
        selected(mine, "transcripts", pathInSubtree(["event", "company"], randomUUID())),
      ).rejects.toMatchObject(refusedOnFilter);
    });

    it.each([
      ["the first key is no relation", ["name", "project"]],
      ["the second key is no relation", ["event", "name"]],
      ["the first key does not exist", ["nothing", "project"]],
      ["the second key does not exist", ["event", "nothing"]],
    ] as const)("when %s", async (_name, path) => {
      await expect(
        selected(mine, "transcripts", pathInSubtree([path[0], path[1]], randomUUID())),
      ).rejects.toMatchObject(refusedOnFilter);
    });

    it("with a value that is no UUID, before any SQL is built", async () => {
      await expect(
        selected(mine, "transcripts", pathInSubtree(["event", "project"], "not-a-uuid")),
      ).rejects.toMatchObject({ status: 400, details: { field: "filter" } });
    });
  });

  describe("respects the app modules a reader is hidden from", () => {
    /** Every app module is off after seeding, so each test ends with Books off again. */
    async function setBooksModule(enabled: boolean): Promise<void> {
      const answer = await mine.run(() =>
        createPatchAppModulesRouteHandler(pool)({ body: { modules: { books: enabled } } }),
      );
      expect(answer.status).toBe(200);
    }

    it("an edge to the system project of a disabled module is no edge for a reader, and is one for the system", async () => {
      const books = await mine
        .run(() => mine.cp.listDatabases())
        .then((all) => all.find((entry) => entry.key === "books"));
      const booksProject = books?.ownerProjectItemId;
      if (!booksProject) throw new Error("Books has no owner project");
      const task = await mine.newLinkedItem(
        "tasks",
        "files",
        await mine.newLinkedItem("files", "projects", booksProject),
      );
      const filter = pathInSubtree(["files", "projects"], booksProject);
      try {
        await setBooksModule(true);
        expect(await selected(mine, "tasks", filter, PERSON_READER)).toEqual([task]);

        await setBooksModule(false);
        expect(await selected(mine, "tasks", filter, PERSON_READER)).toEqual([]);
        expect(await selected(mine, "tasks", filter)).toEqual([task]);
      } finally {
        await setBooksModule(false);
      }
    });

    it("an intermediate item that is the system project of a disabled module is no intermediate for a reader, and is one for the system", async () => {
      const books = await mine
        .run(() => mine.cp.listDatabases())
        .then((all) => all.find((entry) => entry.key === "books"));
      const booksProject = books?.ownerProjectItemId;
      if (!booksProject) throw new Error("Books has no owner project");
      const top = await mine.newProject();
      // The guard refuses a system project in the tree, so this edge is stored by hand: a state the filter must still read.
      await mine.insertRawTreeEdge(top, booksProject);
      const task = await mine.newLinkedItem("tasks", "project", booksProject);
      const filter = pathInSubtree(["project", "parent"], top);
      try {
        await setBooksModule(true);
        expect(await selected(mine, "tasks", filter, PERSON_READER)).toEqual([task]);

        await setBooksModule(false);
        expect(await selected(mine, "tasks", filter, PERSON_READER)).toEqual([]);
        expect(await selected(mine, "tasks", filter)).toEqual([task]);
      } finally {
        await setBooksModule(false);
      }
    });
  });

  describe("is unreachable across tenants", () => {
    it("matches no item of this tenant for a project of the other tenant, and the other tenant still finds its own", async () => {
      const [theirTop, theirChild] = await theirs.newChain(2);
      const theirRecording = await recordingOf(theirChild!, theirs);
      await recordingOf(await mine.newProject());

      expect(await selected(mine, "transcripts", recordingInSubtree(theirTop!))).toEqual([]);
      expect(await selected(theirs, "transcripts", recordingInSubtree(theirTop!))).toEqual([theirRecording.recording]);
    });

    it("does not let the other tenant see this tenant's recordings through a project of this tenant", async () => {
      const [top, child] = await mine.newChain(2);
      const { recording } = await recordingOf(child!);

      expect(await selected(mine, "transcripts", recordingInSubtree(top!))).toEqual([recording]);
      expect(await selected(theirs, "transcripts", recordingInSubtree(top!))).toEqual([]);
    });
  });
});
