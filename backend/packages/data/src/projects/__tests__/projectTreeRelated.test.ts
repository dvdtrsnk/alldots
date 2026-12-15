import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { PERSON_READER, type DatabaseReader } from "../../agentGrants/agentDatabaseAccess.js";
import { createPatchAppModulesRouteHandler } from "../../appModules/appModulesRoutes.js";
import type { RelatedCollectionRow } from "../../chokePoint/relatedContributors.js";
import type { RelatedReadOptions, RelatedResolver } from "../../chokePoint/relatedOps.js";
import { withTransaction } from "../../db/pool.js";
import { getOrCreateJournalItem } from "../../journal/journalStore.js";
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

const OWN: RelatedReadOptions = { includeSubprojects: false };
const WITH_SUBPROJECTS: RelatedReadOptions = { includeSubprojects: true };

let admin: Pool;
let pool: Pool;
let world: ProjectTreeWorld;
/** The manifests' resolver, which leaves Tasks out of a project's related list. */
let manifestResolver: CollectionMetadataResolver;
/** The same, with every collection listed, so the Tasks row of a project can be read. */
let resolver: RelatedResolver;

async function relatedRows(
  itemId: string,
  options?: RelatedReadOptions,
  withResolver: RelatedResolver = resolver,
): Promise<RelatedCollectionRow[]> {
  const rows = await world.run(() => world.cp.listRelatedCollections(itemId, withResolver, undefined, options));
  if (rows === null) throw new Error(`Item ${itemId} is not found`);
  return rows;
}

async function rowOf(
  itemId: string,
  databaseKey: string,
  options?: RelatedReadOptions,
): Promise<RelatedCollectionRow | undefined> {
  return (await relatedRows(itemId, options)).find((row) => row.databaseKey === databaseKey);
}

/**
 * The ids of the records the row's own filter selects for `reader` (the system when none), sorted; the row's count,
 * read for the same reader, says the same.
 */
async function selectedIds(row: RelatedCollectionRow | undefined, reader?: DatabaseReader): Promise<string[]> {
  if (row === undefined) return [];
  if (row.filter === null) throw new Error("The row has no filter");
  const filter = row.filter;
  const page = await world.run(() =>
    world.cp.queryDatabaseItems(row.databaseId, { filter, limit: 500 }, undefined, reader),
  );
  expect(row.count, "the count of the row").toBe(page.items.length);
  return page.items.map((item) => item.id).sort();
}

const sorted = (ids: readonly string[]): string[] => [...ids].sort();

let journalDay = 0;

/** A new Journal entry for a day no other entry of the file holds: the module creates its entries by period. */
async function newJournalDay(): Promise<string> {
  journalDay += 1;
  const reference = new Date(Date.UTC(2026, 0, journalDay, 12));
  return world.run(() =>
    withTransaction(pool, async (client) => {
      const entry = await getOrCreateJournalItem(client, world.databaseId("journal"), "day", reference, "UTC");
      return entry.id;
    }),
  );
}

/** Sets the project of a recording, which ends the value link that takes it from the recording's event. */
async function setRecordingProject(recordingId: string, projectId: string): Promise<void> {
  const transcriptProperties = await world.run(() => world.cp.listProperties(world.databaseId("transcripts")));
  const projectProperty = transcriptProperties.find((property) => property.key === "project");
  if (!projectProperty) throw new Error("Missing transcripts property project");
  await world.run(() =>
    world.cp.setRelation({
      relationPropertyId: projectProperty.id,
      callerItemId: recordingId,
      targetItemId: projectId,
    }),
  );
}

describe("the related collections of a project through its subtree", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data");
    await resetDatabase(admin);
    world = await createProjectTreeWorld(pool, await createTestTenant(admin));
    manifestResolver = await createCollectionMetadataResolver(await loadFullModuleRegistry());
    resolver = {
      ...manifestResolver,
      relatedOrder(database) {
        const declared = manifestResolver.relatedOrder?.(database);
        return declared === undefined ? undefined : { order: declared.order, omit: [] };
      },
    };
  }, SEEDING_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  describe("counts and selects what lies in the subtree", () => {
    it("at every depth up to the deepest, and equals the project's own items plus those of its descendants", async () => {
      const chain = await world.newChain(PROJECT_TREE_MAX_DEPTH);
      const tasks: string[] = [];
      for (const project of chain) tasks.push(await world.newLinkedItem("tasks", "project", project));

      for (let level = 0; level < chain.length; level += 1) {
        const project = chain[level]!;
        const own = await rowOf(project, "tasks", OWN);
        const withSubprojects = await rowOf(project, "tasks", WITH_SUBPROJECTS);

        expect(await selectedIds(own), `own, level ${level + 1}`).toEqual([tasks[level]]);
        expect(await selectedIds(withSubprojects), `subtree, level ${level + 1}`).toEqual(sorted(tasks.slice(level)));
        let descendantsOwn = 0;
        for (const descendant of chain.slice(level + 1))
          descendantsOwn += (await rowOf(descendant, "tasks", OWN))!.count;
        expect(withSubprojects!.count).toBe(own!.count + descendantsOwn);
      }
    });

    it("every branch of a tree and neither a sibling nor an ancestor", async () => {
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

      expect(await selectedIds(await rowOf(top, "tasks", WITH_SUBPROJECTS))).toEqual(sorted(Object.values(own)));
      expect(await selectedIds(await rowOf(left, "tasks", WITH_SUBPROJECTS))).toEqual(
        sorted([own.left, own.leftChild]),
      );
      expect(await selectedIds(await rowOf(right, "tasks", WITH_SUBPROJECTS))).toEqual([own.right]);
      expect(await selectedIds(await rowOf(left, "tasks", OWN))).toEqual([own.left]);
    });

    it("a project without subprojects reads the same either way", async () => {
      const project = await world.newProject();
      const task = await world.newLinkedItem("tasks", "project", project);

      expect(await selectedIds(await rowOf(project, "tasks", OWN))).toEqual([task]);
      expect(await selectedIds(await rowOf(project, "tasks", WITH_SUBPROJECTS))).toEqual([task]);
    });

    it("counts a record related to both the project and one of its subprojects once", async () => {
      const [parent, child, grandchild] = await world.newChain(3);
      const onBoth = await world.newLinkedItem("files", "projects", parent!);
      await world.link("files", "projects", onBoth, child!);
      const onChildAndGrandchild = await world.newLinkedItem("files", "projects", child!);
      await world.link("files", "projects", onChildAndGrandchild, grandchild!);

      const files = await rowOf(parent!, "files", WITH_SUBPROJECTS);

      expect(await selectedIds(files)).toEqual(sorted([onBoth, onChildAndGrandchild]));
      expect(files!.count).toBe(2);
      expect(await selectedIds(await rowOf(parent!, "files", OWN))).toEqual([onBoth]);
    });

    it("counts nothing of a trashed subproject or of what lies below it, and counts it again once restored", async () => {
      const [parent, child, grandchild] = await world.newChain(3);
      const sibling = await world.newProject();
      await world.setParent(sibling, parent!);
      const tasks = {
        parent: await world.newLinkedItem("tasks", "project", parent!),
        child: await world.newLinkedItem("tasks", "project", child!),
        grandchild: await world.newLinkedItem("tasks", "project", grandchild!),
        sibling: await world.newLinkedItem("tasks", "project", sibling),
      };
      const selectedFromParent = async () => selectedIds(await rowOf(parent!, "tasks", WITH_SUBPROJECTS));

      await world.trash(child!);
      expect(await selectedFromParent()).toEqual(sorted([tasks.parent, tasks.sibling]));

      await world.restore(child!);
      expect(await selectedFromParent()).toEqual(sorted(Object.values(tasks)));

      await world.trash(grandchild!);
      expect(await selectedFromParent()).toEqual(sorted([tasks.parent, tasks.child, tasks.sibling]));
    });

    it("counts nothing for the trashed items of a subproject", async () => {
      const [parent, child] = await world.newChain(2);
      const kept = await world.newLinkedItem("tasks", "project", child!);
      const trashed = await world.newLinkedItem("tasks", "project", child!);
      await world.run(() => world.cp.softDeleteItem(world.databaseId("tasks"), trashed));

      expect(await selectedIds(await rowOf(parent!, "tasks", WITH_SUBPROJECTS))).toEqual([kept]);
    });

    it("selects through a database that points at Projects with more than one relation property, each record once", async () => {
      const [parent, child] = await world.newChain(2);
      const projectsDatabaseId = world.projectsDatabaseId;
      const notes = await world.run(() => world.cp.createDatabase({ name: "Notes" }));
      const relationProperty = (key: string) =>
        world.run(() =>
          world.cp.createRelationProperty({
            sourceDatabaseId: notes.id,
            key,
            name: key,
            targetDatabaseId: projectsDatabaseId,
          }),
        );
      const primary = (await relationProperty("primary")).property;
      const secondary = (await relationProperty("secondary")).property;
      const link = (property: { id: string }, noteId: string, projectId: string) =>
        world.run(() =>
          world.cp.createRelation({ relationPropertyId: property.id, callerItemId: noteId, targetItemId: projectId }),
        );
      const onBoth = (await world.run(() => world.cp.createItem({ databaseId: notes.id, properties: {} }))).id;
      await link(primary, onBoth, parent!);
      await link(secondary, onBoth, child!);
      const onChild = (await world.run(() => world.cp.createItem({ databaseId: notes.id, properties: {} }))).id;
      await link(secondary, onChild, child!);

      const subtreeRow = (await relatedRows(parent!, WITH_SUBPROJECTS)).find((row) => row.databaseId === notes.id);
      const ownRow = (await relatedRows(parent!, OWN)).find((row) => row.databaseId === notes.id);

      expect(subtreeRow?.filter).toEqual({
        type: "or",
        nodes: [
          { type: "relation_in_project_subtree", property: "primary", value: parent },
          { type: "relation_in_project_subtree", property: "secondary", value: parent },
        ],
      });
      expect(await selectedIds(subtreeRow)).toEqual(sorted([onBoth, onChild]));
      // Only the relation property that holds the project itself is named, as for a row without the subtree.
      expect(ownRow?.filter).toEqual({ type: "relation_contains", property: "primary", value: parent });
      expect(await selectedIds(ownRow)).toEqual([onBoth]);
    });

    it("puts the scope the option names into the filter of the row: the subtree node for true, the direct relation for false and for no option", async () => {
      const [parent, child] = await world.newChain(2);
      await world.newLinkedItem("files", "projects", child!);

      const subtree = await rowOf(parent!, "files", WITH_SUBPROJECTS);
      const own = await rowOf(child!, "files", OWN);
      const absent = await world.run(() =>
        world.cp
          .listRelatedCollections(child!, resolver)
          .then((rows) => rows?.find((row) => row.databaseKey === "files")),
      );

      expect(subtree?.filter).toEqual({ type: "relation_in_project_subtree", property: "projects", value: parent });
      expect(own?.filter).toEqual({ type: "relation_contains", property: "projects", value: child });
      expect(absent?.filter).toEqual({ type: "relation_contains", property: "projects", value: child });
    });
  });

  describe("the Projects row of a project", () => {
    it("is its subprojects: every live descendant with the subtree, the direct live children without", async () => {
      const [grandparent, parent, firstChild] = await world.newChain(3);
      const secondChild = await world.newProject();
      const grandchild = await world.newProject();
      await world.setParent(secondChild, parent!);
      await world.setParent(grandchild, firstChild!);

      expect(await selectedIds(await rowOf(parent!, "projects", WITH_SUBPROJECTS))).toEqual(
        sorted([firstChild!, secondChild, grandchild]),
      );
      expect(await selectedIds(await rowOf(parent!, "projects", OWN))).toEqual(sorted([firstChild!, secondChild]));
      expect(await selectedIds(await rowOf(grandparent!, "projects", WITH_SUBPROJECTS))).toEqual(
        sorted([parent!, firstChild!, secondChild, grandchild]),
      );
      expect(await selectedIds(await rowOf(grandparent!, "projects", OWN))).toEqual([parent]);
    });

    it("never lists the parent: a project with a parent and no children has no Projects row", async () => {
      const [, child] = await world.newChain(2);

      expect(await rowOf(child!, "projects", OWN)).toBeUndefined();
      expect(await rowOf(child!, "projects", WITH_SUBPROJECTS)).toBeUndefined();
      expect(await rowOf(child!, "projects")).toBeUndefined();
    });

    it("never lists the parent or the project itself for a project with a parent and children, and lists each child once", async () => {
      const [grandparent, parent] = await world.newChain(2);
      const children = [await world.newProject(), await world.newProject()];
      for (const child of children) await world.setParent(child, parent!);
      const grandchild = await world.newProject();
      await world.setParent(grandchild, children[0]!);

      for (const options of [OWN, WITH_SUBPROJECTS]) {
        const ids = await selectedIds(await rowOf(parent!, "projects", options));
        expect(ids).not.toContain(grandparent);
        expect(ids).not.toContain(parent);
        expect(new Set(ids).size).toBe(ids.length);
      }
      expect(await selectedIds(await rowOf(parent!, "projects", WITH_SUBPROJECTS))).toEqual(
        sorted([...children, grandchild]),
      );
    });

    it("leaves out a trashed subproject and what lies below it, and a project without subprojects has no row", async () => {
      const [parent, child, grandchild] = await world.newChain(3);
      const sibling = await world.newProject();
      await world.setParent(sibling, parent!);

      await world.trash(child!);

      expect(await selectedIds(await rowOf(parent!, "projects", WITH_SUBPROJECTS))).toEqual([sibling]);
      expect(await selectedIds(await rowOf(parent!, "projects", OWN))).toEqual([sibling]);
      expect(await rowOf(grandchild!, "projects", OWN)).toBeUndefined();

      await world.restore(child!);
      expect(await selectedIds(await rowOf(parent!, "projects", WITH_SUBPROJECTS))).toEqual(
        sorted([child!, grandchild!, sibling]),
      );
    });

    it("carries the subtree node on the parent property and the direct relation without the subtree", async () => {
      const [parent] = await world.newChain(2);

      expect((await rowOf(parent!, "projects", WITH_SUBPROJECTS))?.filter).toEqual({
        type: "relation_in_project_subtree",
        property: "parent",
        value: parent,
      });
      expect((await rowOf(parent!, "projects", OWN))?.filter).toEqual({
        type: "relation_contains",
        property: "parent",
        value: parent,
      });
    });
  });

  describe("the row of every kind of content equals the project's own row plus the own rows of its descendants", () => {
    interface ContentKind {
      databaseKey: string;
      /** The relation property of the content that holds its project or projects. */
      relationKey: string;
      /** Whether one record can be related to several projects. */
      several: boolean;
      /** The properties of a new record, for a kind that requires some. */
      properties?: Record<string, unknown>;
      /** Creates a new record the way its module does, for a kind that has no manual create. */
      create?: () => Promise<string>;
    }
    const CONTENT_KINDS: ContentKind[] = [
      { databaseKey: "tasks", relationKey: "project", several: false },
      {
        databaseKey: "events",
        relationKey: "project",
        several: false,
        properties: { name: "Meeting", date: "2026-12-15" },
      },
      { databaseKey: "files", relationKey: "projects", several: true },
      { databaseKey: "healthRecords", relationKey: "projects", several: true },
      { databaseKey: "transcripts", relationKey: "project", several: false },
      { databaseKey: "people", relationKey: "projects", several: true },
      { databaseKey: "journal", relationKey: "project", several: true, create: newJournalDay },
    ];

    it.each(CONTENT_KINDS)("for $databaseKey", async (kind) => {
      const top = await world.newProject();
      const left = await world.newProject();
      const right = await world.newProject();
      const leftChild = await world.newProject();
      const outside = await world.newProject();
      await world.setParent(left, top);
      await world.setParent(right, top);
      await world.setParent(leftChild, left);
      const make = async (project: string): Promise<string> => {
        if (kind.create === undefined) {
          return world.newLinkedItem(kind.databaseKey, kind.relationKey, project, kind.properties);
        }
        const created = await kind.create();
        await world.link(kind.databaseKey, kind.relationKey, created, project);
        return created;
      };
      for (const project of [top, left, right, leftChild, outside]) await make(project);
      // A record that two projects of the subtree hold is one record of the parent, not two.
      let duplicates = 0;
      if (kind.several) {
        const onTopAndLeft = await make(top);
        await world.link(kind.databaseKey, kind.relationKey, onTopAndLeft, left);
        const onLeftAndLeftChild = await make(left);
        await world.link(kind.databaseKey, kind.relationKey, onLeftAndLeftChild, leftChild);
        duplicates = 2;
      }
      if (kind.databaseKey === "transcripts") {
        // A recording that only an event of a subproject carries, as the Transcripts row of a parent must hold it.
        const event = await world.newLinkedItem("events", "project", leftChild, { name: "Review", date: "2026-12-16" });
        const recording = await world.newLinkedItem("transcripts", "event", event);
        await setRecordingProject(recording, outside);
      }
      const ownIds = async (project: string) => selectedIds(await rowOf(project, kind.databaseKey, OWN));
      const fromParts = async (projects: string[]): Promise<{ distinct: string[]; total: number }> => {
        const lists = await Promise.all(projects.map(ownIds));
        return { distinct: sorted([...new Set(lists.flat())]), total: lists.reduce((sum, ids) => sum + ids.length, 0) };
      };

      const wholeTree = await fromParts([top, left, right, leftChild]);
      const subtree = await rowOf(top, kind.databaseKey, WITH_SUBPROJECTS);
      expect(await selectedIds(subtree), "the ids of the parent's row").toEqual(wholeTree.distinct);
      expect(subtree?.count, "the count of the parent's row").toBe(wholeTree.distinct.length);
      expect(subtree?.count, "own plus the descendants' own, each record once").toBe(wholeTree.total - duplicates);
      expect((await ownIds(top)).length, "the parent's own row alone is smaller").toBeLessThan(
        wholeTree.distinct.length,
      );
      const branch = await fromParts([left, leftChild]);
      const leftRow = await rowOf(left, kind.databaseKey, WITH_SUBPROJECTS);
      expect(await selectedIds(leftRow), "the ids of an inner project's row").toEqual(branch.distinct);
      expect(leftRow?.count).toBe(branch.distinct.length);
      expect(await selectedIds(await rowOf(right, kind.databaseKey, WITH_SUBPROJECTS))).toEqual(await ownIds(right));
    });
  });

  describe("the Threads row of a project", () => {
    // The row carries no filter, as no Threads row does: a client lists the threads of a project through the mail
    // list, so the row is checked by its count.
    it("counts the threads of the subtree and of nothing else, each once", async () => {
      const [parent, child, grandchild] = await world.newChain(3);
      const elsewhere = await world.newProject();
      await world.newLinkedItem("threads", "project", parent!);
      await world.newLinkedItem("threads", "project", child!);
      await world.newLinkedItem("threads", "project", child!);
      await world.newLinkedItem("threads", "project", grandchild!);
      await world.newLinkedItem("threads", "project", elsewhere);

      const counts = async (project: string, options: RelatedReadOptions) =>
        (await rowOf(project, "threads", options))?.count;
      expect(await counts(parent!, OWN)).toBe(1);
      expect(await counts(parent!, WITH_SUBPROJECTS)).toBe(4);
      expect(await counts(child!, OWN)).toBe(2);
      expect(await counts(child!, WITH_SUBPROJECTS)).toBe(3);
      expect(await counts(grandchild!, WITH_SUBPROJECTS)).toBe(1);
      expect((await rowOf(parent!, "threads", WITH_SUBPROJECTS))?.filter).toBeNull();
      const ownTotal = (await counts(parent!, OWN))! + (await counts(child!, OWN))! + (await counts(grandchild!, OWN))!;
      expect(await counts(parent!, WITH_SUBPROJECTS)).toBe(ownTotal);
    });

    it("leaves out the threads of a trashed subproject and of everything below it", async () => {
      const [parent, child, grandchild] = await world.newChain(3);
      await world.newLinkedItem("threads", "project", parent!);
      await world.newLinkedItem("threads", "project", child!);
      await world.newLinkedItem("threads", "project", grandchild!);

      await world.trash(child!);
      expect((await rowOf(parent!, "threads", WITH_SUBPROJECTS))?.count).toBe(1);
      await world.restore(child!);
      expect((await rowOf(parent!, "threads", WITH_SUBPROJECTS))?.count).toBe(3);
    });
  });

  describe("the Transcripts row of a project", () => {
    const own = (property: "relation_in_project_subtree" | "relation_contains", value: string): FilterNode => ({
      type: property,
      property: "project",
      value,
    });
    const throughEvent = (
      type: "relation_path_in_project_subtree" | "relation_path_contains",
      value: string,
    ): FilterNode => ({ type, path: ["event", "project"], value });

    it("holds the recordings of the subtree set on a project, and those of the events of the subtree", async () => {
      const [parent, child] = await world.newChain(2);
      const onChild = await world.newLinkedItem("transcripts", "project", child!);
      const onParent = await world.newLinkedItem("transcripts", "project", parent!);
      const event = await world.newLinkedItem("events", "project", parent!, { name: "Meeting", date: "2026-12-15" });
      const throughParentEvent = await world.newLinkedItem("transcripts", "event", event);
      const childEvent = await world.newLinkedItem("events", "project", child!, { name: "Review", date: "2026-12-16" });
      const throughChildEvent = await world.newLinkedItem("transcripts", "event", childEvent);
      // A recording of another project, and of an event of another project, that neither selection may reach.
      const elsewhere = await world.newProject();
      await world.newLinkedItem("transcripts", "project", elsewhere);
      await world.newLinkedItem(
        "transcripts",
        "event",
        await world.newLinkedItem("events", "project", elsewhere, { name: "Other", date: "2026-12-17" }),
      );

      const subtree = await rowOf(parent!, "transcripts", WITH_SUBPROJECTS);
      const ownRow = await rowOf(parent!, "transcripts", OWN);

      expect(subtree?.filter).toEqual({
        type: "or",
        nodes: [own("relation_in_project_subtree", parent!), throughEvent("relation_path_in_project_subtree", parent!)],
      });
      expect(await selectedIds(subtree)).toEqual(sorted([onChild, onParent, throughParentEvent, throughChildEvent]));
      expect(ownRow?.filter).toEqual({
        type: "or",
        nodes: [own("relation_contains", parent!), throughEvent("relation_path_contains", parent!)],
      });
      expect(await selectedIds(ownRow)).toEqual(sorted([onParent, throughParentEvent]));
    });

    it("holds in the row of the parent a recording that only an event of a subproject carries, at every depth", async () => {
      const chain = await world.newChain(PROJECT_TREE_MAX_DEPTH);
      const elsewhere = await world.newProject();
      const recordings: string[] = [];
      for (const project of chain) {
        const event = await world.newLinkedItem("events", "project", project, { name: "Review", date: "2026-12-16" });
        const recording = await world.newLinkedItem("transcripts", "event", event);
        // The recording takes its event's project while the value link is on; setting another project ends the link,
        // so that the event alone names the project of the chain.
        await setRecordingProject(recording, elsewhere);
        recordings.push(recording);
      }

      for (let level = 0; level < chain.length; level += 1) {
        const withSubprojects = await rowOf(chain[level]!, "transcripts", WITH_SUBPROJECTS);
        expect(await selectedIds(withSubprojects), `subtree, level ${level + 1}`).toEqual(
          sorted(recordings.slice(level)),
        );
        expect(await selectedIds(await rowOf(chain[level]!, "transcripts", OWN)), `own, level ${level + 1}`).toEqual([
          recordings[level],
        ]);
      }
      expect(await selectedIds(await rowOf(elsewhere, "transcripts", OWN))).toEqual(sorted(recordings));
    });

    it("counts a recording once that both its own project and its event's project name within the subtree", async () => {
      const [parent, child] = await world.newChain(2);
      const event = await world.newLinkedItem("events", "project", child!, { name: "Review", date: "2026-12-16" });
      const recording = await world.newLinkedItem("transcripts", "event", event);
      await setRecordingProject(recording, parent!);

      const row = await rowOf(parent!, "transcripts", WITH_SUBPROJECTS);

      expect(row?.count).toBe(1);
      expect(await selectedIds(row)).toEqual([recording]);
    });

    it("leaves out a recording of an event of a trashed subproject and of what lies below it, and takes it back on restore", async () => {
      const [parent, child, grandchild] = await world.newChain(3);
      const elsewhere = await world.newProject();
      const recordings: string[] = [];
      for (const project of [parent!, child!, grandchild!]) {
        const event = await world.newLinkedItem("events", "project", project, { name: "Review", date: "2026-12-16" });
        const recording = await world.newLinkedItem("transcripts", "event", event);
        await setRecordingProject(recording, elsewhere);
        recordings.push(recording);
      }

      await world.trash(child!);
      expect(await selectedIds(await rowOf(parent!, "transcripts", WITH_SUBPROJECTS))).toEqual([recordings[0]]);

      await world.restore(child!);
      expect(await selectedIds(await rowOf(parent!, "transcripts", WITH_SUBPROJECTS))).toEqual(sorted(recordings));
    });

    it("keeps for the row without the subtree the project and its own events only", async () => {
      const [parent, child] = await world.newChain(2);
      const elsewhere = await world.newProject();
      const event = await world.newLinkedItem("events", "project", child!, { name: "Review", date: "2026-12-16" });
      const recording = await world.newLinkedItem("transcripts", "event", event);
      await setRecordingProject(recording, elsewhere);

      expect(await selectedIds(await rowOf(child!, "transcripts", OWN))).toEqual([recording]);
      expect(await selectedIds(await rowOf(parent!, "transcripts", OWN))).toEqual([]);
      expect(await selectedIds(await rowOf(parent!, "transcripts", WITH_SUBPROJECTS))).toEqual([recording]);
    });
  });

  describe("a record that is not a project", () => {
    it("reads the same whatever includeSubprojects says", async () => {
      const [parent, child] = await world.newChain(2);
      const person = await world.newLinkedItem("people", "projects", parent!);
      await world.link("people", "projects", person, child!);

      const unset = await relatedRows(person);
      const projects = unset.find((row) => row.databaseKey === "projects");

      expect(projects).toMatchObject({
        count: 2,
        via: "direct",
        filter: { type: "relation_contains", property: "people", value: person },
      });
      expect(await relatedRows(person, OWN)).toEqual(unset);
      expect(await relatedRows(person, WITH_SUBPROJECTS)).toEqual(unset);
    });
  });

  describe("a reader", () => {
    it("counts and selects the subtree for a person as for the system when nothing is hidden from the person", async () => {
      const [parent, child] = await world.newChain(2);
      const task = await world.newLinkedItem("tasks", "project", child!);
      const file = await world.newLinkedItem("files", "projects", child!);

      const rows = await world.run(() =>
        world.cp.listRelatedCollections(parent!, resolver, PERSON_READER, WITH_SUBPROJECTS),
      );

      expect(rows?.find((row) => row.databaseKey === "tasks")?.count).toBe(1);
      expect(rows?.find((row) => row.databaseKey === "files")?.count).toBe(1);
      expect(
        await selectedIds(
          rows?.find((row) => row.databaseKey === "tasks"),
          PERSON_READER,
        ),
      ).toEqual([task]);
      expect(
        await selectedIds(
          rows?.find((row) => row.databaseKey === "files"),
          PERSON_READER,
        ),
      ).toEqual([file]);
    });

    describe("of a project whose stored tree holds the system project of a disabled app module", () => {
      async function setBooksModule(enabled: boolean): Promise<void> {
        const answer = await world.run(() =>
          createPatchAppModulesRouteHandler(pool)({ body: { modules: { books: enabled } } }),
        );
        expect(answer.status).toBe(200);
      }

      /** The Books system project stored below `parent` and a file of it; the guard refuses it as a child, a raw edge does not. */
      async function storeBooksProjectBelow(parent: string): Promise<{ booksProject: string; booksFile: string }> {
        const books = (await world.run(() => world.cp.listDatabases())).find((entry) => entry.key === "books");
        const booksProject = books?.ownerProjectItemId;
        if (!booksProject) throw new Error("Books has no owner project");
        await world.insertRawTreeEdge(parent, booksProject);
        return { booksProject, booksFile: await world.newLinkedItem("files", "projects", booksProject) };
      }

      it("leaves the system project and its records out for a person, counts them for the system, and the count is what the row selects", async () => {
        const [parent, child] = await world.newChain(2);
        const childFile = await world.newLinkedItem("files", "projects", child!);
        const { booksProject, booksFile } = await storeBooksProjectBelow(parent!);
        const readerRows = () =>
          world.run(() => world.cp.listRelatedCollections(parent!, resolver, PERSON_READER, WITH_SUBPROJECTS));
        try {
          // Every app module is off after seeding.
          const hidden = await readerRows();
          const hiddenFiles = hidden?.find((row) => row.databaseKey === "files");
          const hiddenProjects = hidden?.find((row) => row.databaseKey === "projects");
          expect(await selectedIds(hiddenFiles, PERSON_READER)).toEqual([childFile]);
          expect(await selectedIds(hiddenProjects, PERSON_READER)).toEqual([child]);
          const system = await relatedRows(parent!, WITH_SUBPROJECTS);
          expect(await selectedIds(system.find((row) => row.databaseKey === "files"))).toEqual(
            sorted([childFile, booksFile]),
          );
          expect(await selectedIds(system.find((row) => row.databaseKey === "projects"))).toEqual(
            sorted([child!, booksProject]),
          );

          await setBooksModule(true);
          const open = await readerRows();
          expect(
            await selectedIds(
              open?.find((row) => row.databaseKey === "files"),
              PERSON_READER,
            ),
          ).toEqual(sorted([childFile, booksFile]));
          expect(
            await selectedIds(
              open?.find((row) => row.databaseKey === "projects"),
              PERSON_READER,
            ),
          ).toEqual(sorted([child!, booksProject]));
        } finally {
          await setBooksModule(false);
        }
      });
    });
  });

  it("lists no Tasks row for a project through the manifests' resolver", async () => {
    const [parent, child] = await world.newChain(2);
    await world.newLinkedItem("tasks", "project", child!);
    await world.newLinkedItem("files", "projects", child!);

    const keys = (await relatedRows(parent!, WITH_SUBPROJECTS, manifestResolver)).map((row) => row.databaseKey);

    expect(keys).toContain("files");
    expect(keys).not.toContain("tasks");
  });
});
