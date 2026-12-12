import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runInTenant, type SempMessageRef } from "@alldots/shared";
import { listAppModuleHiddenItemIds } from "../appModules/appModuleHiddenItems.js";
import type { AppModuleKey } from "../appModules/appModuleCatalog.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { writeComputed } from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { ValidationError } from "../errors.js";
import { createDocStore } from "../docs/docStore.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import { readSempRefContext, type SempRefReader } from "../semp/sempRefReadContext.js";
import { validateSempMessageRefs } from "../semp/sempMessageRefs.js";
import { BOOKS_MODULE_ID } from "../seed/libraryModuleKeys.js";
import { RECIPES_MODULE_ID } from "../seed/recipesModuleKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import {
  FILES_MODULE_ID,
  PROJECTS_MODULE_ID,
  TASKS_MODULE_ID,
  TRANSCRIPTS_MODULE_ID,
} from "../seed/tenDatabaseKeys.js";
import {
  finishPlayedTurn,
  playTurn,
  toolResultEvent,
  toolUseEvent,
  turnEndEvent,
  turnStartEvent,
  userMessageEvent,
  type PlayedTurn,
  type TurnSetup,
} from "../semp/__tests__/sempReplyTestSupport.js";
import { resolveSempHistoryContexts } from "../semp/sempRefHistory.js";
import { listSempThreadMessages, sendSempMessage } from "../sempThreads/sempThreadsStore.js";
import { createInboxCardThread } from "../testSupport/inboxCardThreadFixtures.js";
import { startTaskSeries } from "../testSupport/taskSeriesFixtures.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "../testSupport/testDb.js";
import type { DatabaseRow, ItemRow, PropertyRow } from "../types.js";

// Semp keeps what a message already says, but a reference to an item of a closed database, or to an item that a
// disabled app module hides, is read by nobody: the agent's context leaves it out, and so does the message a client
// receives. The stored reference is not changed, so it reads and is served again once the app module is on. The
// switches go through the production write (`setAppModulesForTest`); a new tenant starts with every app module off.

const SEEDING_TEST_TIMEOUT_MS = 180_000;
const ALL_ON: Record<AppModuleKey, boolean> = { books: true, movies: true, recipes: true, transcripts: true };
/** How long a change that must wait for a lock is given to show up as blocked in Postgres. */
const LOCK_PATIENCE_MS = 10_000;
/** How long a change that must not wait is given to finish. */
const NO_WAIT_MS = 5_000;
const POLL_MS = 20;

let adminPool: Pool;
let dataPool: Pool;
let cp: ChokePoint;
let tenantId: string;
let books: DatabaseRow;
let recipes: DatabaseRow;
let projects: DatabaseRow;
let files: DatabaseRow;
let filesRecipe: PropertyRow;
let filesProjects: PropertyRow;

let borscht: ItemRow;
let trashedStew: ItemRow;
let dune: ItemRow;
let booksProject: ItemRow;
let home: ItemRow;
let scanOfBorscht: ItemRow;
let scanOfBorschtAndHome: ItemRow;
let notesUnderBorscht: ItemRow;
/** What hangs under a satellite of a disabled app module, and under a Files item that also names a Project. */
interface Hanging {
  /** A Pages subpage hosted by the item, with a block of its page. */
  page: ItemRow;
  block: string;
  /** An item of an inline database that the item owns. */
  inlineItem: ItemRow;
}
let underBooksProject: Hanging;
let underScanOfBorscht: Hanging & { deepPage: ItemRow; deepBlock: string };
let underScanOfBorschtAndHome: Hanging;
let transcript: ItemRow;
/** A Task whose project is the system project of the Book database, and the repeating series that starts on it. */
let taskOfBooksProject: ItemRow;
let seriesOfBooksProject: string;
/** A visible Files item that also names a Recipe through a relation whose key a Semp ref reads. */
let scanNamingBorscht: ItemRow;
let borschtStep: string;
let homeNote: string;
let notesBlock: string;

const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(tenantId, fn);
const inTransaction = <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  inTenant(() => withTransaction(dataPool, fn));
const setModules = (modules: Partial<Record<AppModuleKey, boolean>>): Promise<void> =>
  setAppModulesForTest(dataPool, tenantId, modules);

async function systemDatabase(moduleId: string): Promise<DatabaseRow> {
  const database = await inTransaction((client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`System database ${moduleId} is missing`);
  return database;
}

const newItem = (database: DatabaseRow, properties: Record<string, unknown>): Promise<ItemRow> =>
  inTenant(() => cp.createItem({ databaseId: database.id, properties }));

async function writeStep(itemId: string, text: string): Promise<string> {
  const id = randomUUID();
  await inTenant(() =>
    createDocStore(dataPool).putBlock(itemId, { id, flavour: "paragraph", fields: { text } }, "user"),
  );
  return id;
}

const itemRef = (item: ItemRow): SempMessageRef => ({ kind: "item", itemId: item.id, databaseId: item.databaseId });

/** A page below `host` lies in the Pages database, which no app module owns, and belongs to the item it hangs under. */
async function subpageUnder(host: ItemRow, title: string): Promise<ItemRow> {
  const created = await inTransaction((client) =>
    createSubpageWithClient(client, { parent: { itemId: host.id }, title }, "user"),
  );
  const pageId = created.pages[0]?.pageItemId;
  if (!pageId) throw new Error(`The page below ${host.id} was not created`);
  const page = await inTenant(() => cp.findItem(pageId));
  if (!page) throw new Error(`The page below ${host.id} is missing`);
  return page;
}

/**
 * An item of an inline database that `host` owns; the database hangs under the host (`databases.parent_item_id`). The
 * tenant starts with every app module off and `database.create` refuses a host they hide, so the database is made
 * through the one that asks no one.
 */
async function inlineItemUnder(host: ItemRow, name: string): Promise<ItemRow> {
  const inline = await inTenant(() => cp.createInlineDatabase({ name: `Notes of ${name}`, parentItemId: host.id }));
  await inTenant(() => cp.createProperty({ databaseId: inline.id, key: "name", name: "Name", type: "title" }));
  return inTenant(() => cp.createItem({ databaseId: inline.id, properties: { name } }));
}

/** A page and an inline-database item below `host`, the page with a block. */
async function hangUnder(host: ItemRow, name: string): Promise<Hanging> {
  const page = await subpageUnder(host, `${name} page`);
  return { page, block: await writeStep(page.id, `${name} block`), inlineItem: await inlineItemUnder(host, name) };
}

/** The refs that go dark with an app module, whichever kind of item they name. */
interface HiddenRefCase {
  name: string;
  /** The app module whose switch hides the item. */
  module: AppModuleKey;
  ref: () => SempMessageRef;
}

const HIDDEN_REFS: HiddenRefCase[] = [
  { name: "an item ref to a Recipe", module: "recipes", ref: () => itemRef(borscht) },
  {
    name: "a block ref to a Recipe's page",
    module: "recipes",
    ref: () => ({ kind: "block", itemId: borscht.id, blockId: borschtStep }),
  },
  { name: "an item ref to a trashed Recipe", module: "recipes", ref: () => itemRef(trashedStew) },
  { name: "an item ref to a Book", module: "books", ref: () => itemRef(dune) },
  { name: "an item ref to the system project of the Book database", module: "books", ref: () => itemRef(booksProject) },
  { name: "an item ref to a Files item linked only to a Recipe", module: "recipes", ref: () => itemRef(scanOfBorscht) },
  {
    name: "a block ref to a page under a Recipe",
    module: "recipes",
    ref: () => ({ kind: "block", itemId: notesUnderBorscht.id, blockId: notesBlock }),
  },
  {
    name: "a transcript segment ref to a recording under a Recipe",
    module: "recipes",
    ref: () => ({ kind: "transcriptSegment", itemId: transcript.id, startsAt: 1, endsAt: 2 }),
  },
  {
    name: "a block ref to a page under the system project of the Book database",
    module: "books",
    ref: () => ({ kind: "block", itemId: underBooksProject.page.id, blockId: underBooksProject.block }),
  },
  {
    name: "an item ref to an inline-database item under the system project of the Book database",
    module: "books",
    ref: () => itemRef(underBooksProject.inlineItem),
  },
  {
    name: "a block ref to a page under a Files item linked only to a Recipe",
    module: "recipes",
    ref: () => ({ kind: "block", itemId: underScanOfBorscht.page.id, blockId: underScanOfBorscht.block }),
  },
  {
    name: "a block ref to a page two levels under a Files item linked only to a Recipe",
    module: "recipes",
    ref: () => ({ kind: "block", itemId: underScanOfBorscht.deepPage.id, blockId: underScanOfBorscht.deepBlock }),
  },
  {
    name: "an item ref to an inline-database item under a Files item linked only to a Recipe",
    module: "recipes",
    ref: () => itemRef(underScanOfBorscht.inlineItem),
  },
];

interface VisibleRefCase {
  name: string;
  ref: () => SempMessageRef;
}

const VISIBLE_REFS: VisibleRefCase[] = [
  { name: "an item ref to a Project", ref: () => itemRef(home) },
  { name: "a block ref to a Project's page", ref: () => ({ kind: "block", itemId: home.id, blockId: homeNote }) },
  { name: "an item ref to a Files item that is also linked to a Project", ref: () => itemRef(scanOfBorschtAndHome) },
  {
    name: "a block ref to a page under a Files item that is also linked to a Project",
    ref: () => ({ kind: "block", itemId: underScanOfBorschtAndHome.page.id, blockId: underScanOfBorschtAndHome.block }),
  },
  {
    name: "an item ref to an inline-database item under a Files item that is also linked to a Project",
    ref: () => itemRef(underScanOfBorschtAndHome.inlineItem),
  },
];

const readRef = (ref: SempMessageRef, reader?: SempRefReader) =>
  inTransaction((client) => readSempRefContext(client, ref, reader));

beforeAll(async () => {
  adminPool = getTestPool();
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
  await resetDatabase(adminPool);
  tenantId = await createTestTenant(adminPool);
  await createUser(adminPool, { tenantId, email: `${randomUUID()}@example.test`, passwordHash: "unused" });
  await inTenant(() => seedSystem(dataPool));
  cp = createChokePoint(dataPool);
  books = await systemDatabase(BOOKS_MODULE_ID);
  recipes = await systemDatabase(RECIPES_MODULE_ID);
  projects = await systemDatabase(PROJECTS_MODULE_ID);
  files = await systemDatabase(FILES_MODULE_ID);
  const transcripts = await systemDatabase(TRANSCRIPTS_MODULE_ID);

  // The schemas of Files and Recipes are locked; a relation property from Files to Recipes is the one the Files items
  // below use to be linked to a Recipe.
  await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = ANY($1::uuid[])", [
    [files.id, recipes.id],
  ]);
  filesRecipe = (
    await inTenant(() =>
      cp.createRelationProperty({
        sourceDatabaseId: files.id,
        key: "recipe",
        name: "recipe",
        targetDatabaseId: recipes.id,
        cardinality: "many_to_many",
      }),
    )
  ).property;
  const filesProjectsProperty = await inTenant(() => cp.getPropertyByKey(files.id, "projects"));
  if (!filesProjectsProperty) throw new Error("Files has no projects property");
  filesProjects = filesProjectsProperty;
  const link = (property: PropertyRow, caller: ItemRow, target: ItemRow) =>
    inTenant(() =>
      cp.createRelation({ relationPropertyId: property.id, callerItemId: caller.id, targetItemId: target.id }),
    );

  const ownerProjectOf = async (database: DatabaseRow): Promise<ItemRow> => {
    const id = database.ownerProjectItemId;
    const item = id === null ? null : await inTenant(() => cp.findItem(id));
    if (!item) throw new Error(`Database ${database.id} has no owner project`);
    return item;
  };
  booksProject = await ownerProjectOf(books);

  // Every fixture is written as the system writer, which no switch refuses.
  borscht = await newItem(recipes, { name: "Borscht" });
  trashedStew = await newItem(recipes, { name: "Burnt stew" });
  dune = await newItem(books, { name: "Dune" });
  home = await newItem(projects, { name: "Home" });
  scanOfBorscht = await newItem(files, { name: "Borscht scan", type: "png" });
  scanOfBorschtAndHome = await newItem(files, { name: "Borscht and home scan", type: "pdf" });
  await link(filesRecipe, scanOfBorscht, borscht);
  await link(filesRecipe, scanOfBorschtAndHome, borscht);
  await link(filesProjects, scanOfBorschtAndHome, home);

  // What a visible item names through the relation keys a Semp ref reads: a Files item that names an open Project, the
  // system project of the Book database and a Recipe (Files has no `people` property; its schema is unlocked above),
  // and a Task whose project is the system project of the Book database.
  const filesPeople = (
    await inTenant(() =>
      cp.createRelationProperty({
        sourceDatabaseId: files.id,
        key: "people",
        name: "people",
        targetDatabaseId: recipes.id,
        cardinality: "many_to_many",
      }),
    )
  ).property;
  scanNamingBorscht = await newItem(files, { name: "Scan that names a Recipe", type: "pdf" });
  await link(filesProjects, scanNamingBorscht, home);
  await link(filesProjects, scanNamingBorscht, booksProject);
  await link(filesPeople, scanNamingBorscht, borscht);
  const tasks = await systemDatabase(TASKS_MODULE_ID);
  const tasksProject = await inTenant(() => cp.getPropertyByKey(tasks.id, "project"));
  if (!tasksProject) throw new Error("Tasks has no project property");
  taskOfBooksProject = await newItem(tasks, { name: "Read Dune", date: "2026-11-02" });
  await link(tasksProject, taskOfBooksProject, booksProject);
  seriesOfBooksProject = await inTenant(() =>
    startTaskSeries(dataPool, {
      databaseId: tasks.id,
      itemId: taskOfBooksProject.id,
      mode: "fixed",
      rule: { kind: "weekdays", days: ["mon"] },
    }),
  );
  borschtStep = await writeStep(borscht.id, "Simmer the beets");
  homeNote = await writeStep(home.id, "Paint the fence");
  await inTenant(() => cp.softDeleteItem(recipes.id, trashedStew.id));

  notesUnderBorscht = await subpageUnder(borscht, "Beet notes");
  notesBlock = await writeStep(notesUnderBorscht.id, "Peel first");

  // Whatever hangs under a satellite belongs to the satellite as what hangs under a closed item belongs to it: the
  // system project of the Book database, a Files item linked only to a Recipe, and one that also names a Project.
  underBooksProject = await hangUnder(booksProject, "Book plans");
  const scanHanging = await hangUnder(scanOfBorscht, "Scan");
  // A page two levels below the Files item: the page of a page of it.
  const deepPage = await subpageUnder(await subpageUnder(scanOfBorscht, "Scan folder"), "Scan deep page");
  underScanOfBorscht = { ...scanHanging, deepPage, deepBlock: await writeStep(deepPage.id, "Scan deep block") };
  underScanOfBorschtAndHome = await hangUnder(scanOfBorschtAndHome, "Shared scan");

  // No production state closes a recording yet: Transcripts is no app module. Hanging the Transcripts database under a
  // Recipe closes every recording with it, the way an inline database is closed with its host, which is the one state
  // the transcript segment ref can be tested against.
  await adminPool.query("UPDATE databases SET parent_item_id = $1 WHERE id = $2", [borscht.id, transcripts.id]);
  transcript = await newItem(transcripts, { name: "Kitchen recording" });
  const segments = Array.from({ length: 4 }, (_, index) => ({
    speaker: "SPEAKER_00",
    text: `Segment ${index}`,
    startsAt: index,
    endsAt: index + 1,
  }));
  await inTransaction((client) => writeComputed(client, transcripts.id, transcript.id, "segments", segments));
}, SEEDING_TEST_TIMEOUT_MS);

afterAll(async () => {
  await dataPool?.end();
});

describe("the context of a Semp reference to an item of a disabled app module", () => {
  it.each(HIDDEN_REFS)(
    "omits $name while its app module is off and reads it again, unchanged, once it is on",
    async ({ module, ref }) => {
      await setModules(ALL_ON);
      const whileOn = await readRef(ref());
      expect(whileOn).not.toBeNull();

      await setModules({ [module]: false });
      await expect(readRef(ref())).resolves.toBeNull();

      await setModules({ [module]: true });
      await expect(readRef(ref())).resolves.toEqual(whileOn);
    },
  );

  it("is the answer for an item that does not exist", async () => {
    await setModules({ recipes: false });

    await expect(readRef({ kind: "item", itemId: randomUUID(), databaseId: borscht.databaseId })).resolves.toBeNull();
    await expect(readRef(itemRef(borscht))).resolves.toBeNull();
  });

  it("reads an item of an app module that is on while another app module is off", async () => {
    await setModules({ books: false, recipes: true });

    await expect(readRef(itemRef(borscht))).resolves.toMatchObject({ label: "Borscht" });
    await expect(readRef(itemRef(dune))).resolves.toBeNull();
  });

  it.each(VISIBLE_REFS)("reads $name while every app module is off", async ({ ref }) => {
    await setModules({ books: false, movies: false, recipes: false, transcripts: false });

    await expect(readRef(ref())).resolves.not.toBeNull();
  });
});

describe("the switch rows a read of a reference holds", () => {
  /** Whether a backend waits for a lock that a transaction of the backend `blockerPid` holds. */
  async function someoneWaitsFor(blockerPid: number): Promise<boolean> {
    const { rows } = await adminPool.query<{ waiting: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS waiting",
      [blockerPid],
    );
    return rows[0]?.waiting === true;
  }

  /** Runs `work` in a transaction of the tenant and keeps it open until `release()`. */
  async function holdTransaction(work: (client: PoolClient) => Promise<unknown>) {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let hold: (pid: number) => void = () => {};
    const held = new Promise<number>((resolve) => {
      hold = resolve;
    });
    const done = inTransaction(async (client) => {
      await work(client);
      const { rows } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      hold(rows[0]?.pid ?? 0);
      await gate;
    });
    const pid = await Promise.race([held, done]);
    if (typeof pid !== "number") throw new Error("The transaction ended before it could be held");
    return { pid, release, done };
  }

  /** `"waiting"` while the change waits for the transaction of `pid`, `"finished"` when it ends before that. */
  async function raceChange(pid: number, change: Promise<void>, patienceMs: number): Promise<"waiting" | "finished"> {
    const deadline = Date.now() + patienceMs;
    let finished = false;
    void change.then(() => {
      finished = true;
    });
    while (Date.now() < deadline && !finished) {
      if (await someoneWaitsFor(pid)) return "waiting";
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    return "finished";
  }

  it("makes a PATCH that disables the app module wait for the read that found the item open, then omits the item", async () => {
    await setModules(ALL_ON);
    const reading = await holdTransaction((client) => readSempRefContext(client, itemRef(borscht)));
    const patch = setModules({ recipes: false });
    let outcome: "waiting" | "finished";
    try {
      outcome = await raceChange(reading.pid, patch, LOCK_PATIENCE_MS);
    } finally {
      reading.release();
    }
    await Promise.all([reading.done, patch]);

    expect(outcome).toBe("waiting");
    await expect(readRef(itemRef(borscht))).resolves.toBeNull();
  });

  it("makes no PATCH wait for the validation of the refs of a message", async () => {
    await setModules(ALL_ON);
    const validation = await holdTransaction((client) =>
      validateSempMessageRefs(client, [itemRef(borscht), { kind: "block", itemId: borscht.id, blockId: borschtStep }]),
    );
    const patch = setModules({ recipes: false });
    let outcome: "waiting" | "finished";
    try {
      outcome = await raceChange(validation.pid, patch, NO_WAIT_MS);
    } finally {
      validation.release();
    }
    await Promise.all([validation.done, patch]);

    expect(outcome).toBe("finished");
  });

  it("makes no PATCH wait for the page of message history that was resolved", async () => {
    await setModules(ALL_ON);
    const history = await holdTransaction((client) => resolveSempHistoryContexts(client, [[itemRef(borscht)]]));
    const patch = setModules({ recipes: false });
    let outcome: "waiting" | "finished";
    try {
      outcome = await raceChange(history.pid, patch, NO_WAIT_MS);
    } finally {
      history.release();
    }
    await Promise.all([history.done, patch]);

    expect(outcome).toBe("finished");
  });
});

interface ServedMessage {
  id: string;
  role: string;
  context: unknown;
}

/** One chat thread whose user messages carry the contexts, sent as the route does: validated, then stored. */
async function sendThread(contexts: readonly SempMessageRef[][]): Promise<string> {
  let threadId: string | undefined;
  for (const context of contexts) {
    const sent = await inTransaction(async (client) =>
      sendSempMessage(client, {
        text: "Look at this",
        context: await validateSempMessageRefs(client, context),
        hasContext: context.length > 0,
        ...(threadId ? { threadId } : {}),
      }),
    );
    threadId = sent.threadId;
  }
  if (!threadId) throw new Error("No message was sent");
  return threadId;
}

/** The user messages of the thread as the route serves them, oldest first. */
async function servedMessages(threadId: string): Promise<ServedMessage[]> {
  const page = await inTransaction((client) => listSempThreadMessages(client, threadId, 50, null));
  return page.rows
    .filter((row) => row.role === "user")
    .map(({ id, role, context }) => ({ id, role, context }))
    .reverse();
}

async function storedContexts(threadId: string): Promise<unknown[]> {
  const { rows } = await adminPool.query<{ context: unknown }>(
    "SELECT context FROM semp_messages WHERE tenant_id = $1 AND thread_id = $2 AND role = 'user' ORDER BY created_at, id",
    [tenantId, threadId],
  );
  return rows.map((row) => row.context);
}

/** The ids of the refs a served context carries, in order. */
function itemIdsOf(context: unknown): string[] {
  if (!Array.isArray(context)) throw new Error("The served context is not a list");
  return context.map((entry: unknown) => {
    if (typeof entry !== "object" || entry === null || !("itemId" in entry) || typeof entry.itemId !== "string") {
      throw new Error("A served ref has no item id");
    }
    return entry.itemId;
  });
}

describe("the message refs served to clients", () => {
  const FIRST_MESSAGE = (): SempMessageRef[] => [
    itemRef(borscht),
    { kind: "block", itemId: borscht.id, blockId: borschtStep },
    itemRef(home),
    itemRef(scanOfBorscht),
    { kind: "block", itemId: notesUnderBorscht.id, blockId: notesBlock },
    { kind: "transcriptSegment", itemId: transcript.id, startsAt: 1, endsAt: 2 },
    itemRef(dune),
    itemRef(booksProject),
    { kind: "block", itemId: underBooksProject.page.id, blockId: underBooksProject.block },
    itemRef(underBooksProject.inlineItem),
    { kind: "block", itemId: underScanOfBorscht.page.id, blockId: underScanOfBorscht.block },
    { kind: "block", itemId: underScanOfBorscht.deepPage.id, blockId: underScanOfBorscht.deepBlock },
    itemRef(underScanOfBorscht.inlineItem),
    { kind: "block", itemId: underScanOfBorschtAndHome.page.id, blockId: underScanOfBorschtAndHome.block },
    itemRef(underScanOfBorschtAndHome.inlineItem),
  ];

  it("omit the refs to hidden items while their app modules are off, keep the stored refs and serve them again once the app modules are on", async () => {
    await setModules(ALL_ON);
    const threadId = await sendThread([
      FIRST_MESSAGE(),
      [itemRef(borscht)],
      [],
      [itemRef(home), itemRef(scanOfBorschtAndHome)],
    ]);
    const stored = await storedContexts(threadId);
    const whileOn = await servedMessages(threadId);
    expect(whileOn.map(({ context }) => itemIdsOf(context))).toEqual([
      [
        borscht.id,
        borscht.id,
        home.id,
        scanOfBorscht.id,
        notesUnderBorscht.id,
        transcript.id,
        dune.id,
        booksProject.id,
        underBooksProject.page.id,
        underBooksProject.inlineItem.id,
        underScanOfBorscht.page.id,
        underScanOfBorscht.deepPage.id,
        underScanOfBorscht.inlineItem.id,
        underScanOfBorschtAndHome.page.id,
        underScanOfBorschtAndHome.inlineItem.id,
      ],
      [borscht.id],
      [],
      [home.id, scanOfBorschtAndHome.id],
    ]);

    await setModules({ books: false, recipes: false });
    const whileOff = await servedMessages(threadId);

    expect(whileOff.map(({ context }) => itemIdsOf(context))).toEqual([
      [home.id, underScanOfBorschtAndHome.page.id, underScanOfBorschtAndHome.inlineItem.id],
      [],
      [],
      [home.id, scanOfBorschtAndHome.id],
    ]);
    const served = JSON.stringify(whileOff);
    const hiddenItems = [
      borscht,
      trashedStew,
      dune,
      booksProject,
      scanOfBorscht,
      notesUnderBorscht,
      transcript,
      underBooksProject.page,
      underBooksProject.inlineItem,
      underScanOfBorscht.page,
      underScanOfBorscht.deepPage,
      underScanOfBorscht.inlineItem,
    ];
    for (const hidden of hiddenItems) expect(served).not.toContain(hidden.id);
    for (const title of ["Borscht scan", "Kitchen recording", "Book plans", "Scan page", "Scan deep page"]) {
      expect(served).not.toContain(title);
    }
    expect(await storedContexts(threadId)).toEqual(stored);

    await setModules(ALL_ON);
    expect(await servedMessages(threadId)).toEqual(whileOn);
    expect(await storedContexts(threadId)).toEqual(stored);
  });

  it("omit only the refs of the app module that is off", async () => {
    // Sent while every app module is on: a send refuses a ref to an item of one that is off.
    await setModules(ALL_ON);
    const threadId = await sendThread([[itemRef(borscht), itemRef(dune), itemRef(home)]]);
    await setModules({ books: false, movies: true, recipes: true });

    const [message] = await servedMessages(threadId);

    expect(itemIdsOf(message?.context)).toEqual([borscht.id, home.id]);
  });

  it("omit a ref in the labeled form the run history keeps as they omit the plain form", async () => {
    await setModules({ recipes: false });
    const labeled = [
      { ...itemRef(borscht), label: "Borscht" },
      { ...itemRef(home), label: "Home" },
    ];
    // A stored context is written by the send route as plain refs, so the labeled form is stored as the history keeps it.
    const threadId = await inTransaction(async (client) => {
      const sent = await sendSempMessage(client, { text: "Look at this", context: labeled, hasContext: true });
      return sent.threadId;
    });

    const [message] = await servedMessages(threadId);

    expect(itemIdsOf(message?.context)).toEqual([home.id]);
    expect(await storedContexts(threadId)).toEqual([labeled]);
  });

  it("serve refs that are no item refs as they were", async () => {
    await setModules({ books: false, movies: false, recipes: false, transcripts: false });
    const refs: SempMessageRef[] = [{ kind: "sleepNight", night: "2026-03-01" }, itemRef(home)];
    const threadId = await sendThread([refs]);

    const [message] = await servedMessages(threadId);

    expect(message?.context).toMatchObject([
      { kind: "sleepNight", night: "2026-03-01" },
      { kind: "item", itemId: home.id },
    ]);
  });
});

const validate = (refs: SempMessageRef[]) => inTransaction((client) => validateSempMessageRefs(client, refs));

/** What the send route answers with when it refuses the refs. */
async function refusalOf(refs: SempMessageRef[]) {
  const error = await validate(refs).then(
    () => null,
    (failure: unknown) => failure,
  );
  if (!(error instanceof ValidationError)) throw new Error("The refs were not refused");
  return { status: error.status, code: error.code, message: error.message, details: error.details };
}

/** The same ref with an id that names no item. */
const namingNothing = (ref: SempMessageRef): SempMessageRef =>
  ref.kind === "item" || ref.kind === "block" || ref.kind === "transcriptSegment"
    ? { ...ref, itemId: randomUUID() }
    : ref;

describe("the refs validated when a message is sent", () => {
  it.each(HIDDEN_REFS)(
    "refuses $name while its app module is off as it refuses an id that names nothing, and accepts it once the app module is on",
    async ({ module, ref }) => {
      await setModules(ALL_ON);
      await expect(validate([ref()])).resolves.toEqual([ref()]);

      await setModules({ [module]: false });
      const refused = await refusalOf([ref()]);
      expect(refused).toMatchObject({ status: 400, code: "validation_failed", details: { field: "context[0]" } });
      expect(refused).toEqual(await refusalOf([namingNothing(ref())]));

      await setModules({ [module]: true });
      await expect(validate([ref()])).resolves.toEqual([ref()]);
    },
  );

  it.each(VISIBLE_REFS)("accepts $name while every app module is off", async ({ ref }) => {
    await setModules({ books: false, movies: false, recipes: false, transcripts: false });

    await expect(validate([ref()])).resolves.toEqual([ref()]);
  });

  it("refuses the hidden ref of a message by its own index and accepts the refs of the app modules that are on", async () => {
    await setModules({ books: true, movies: true, recipes: false });

    await expect(
      validate([itemRef(dune), itemRef(home), { kind: "sleepNight", night: "2026-03-01" }]),
    ).resolves.toEqual([itemRef(dune), itemRef(home), { kind: "sleepNight", night: "2026-03-01" }]);
    await expect(refusalOf([itemRef(home), itemRef(borscht), itemRef(dune)])).resolves.toMatchObject({
      details: { field: "context[1]" },
    });
  });

  it("refuses a hidden item whatever the case of the id it is named by", async () => {
    await setModules({ recipes: false });

    const upper = { ...itemRef(borscht), itemId: borscht.id.toUpperCase() };

    await expect(refusalOf([upper])).resolves.toEqual(await refusalOf([namingNothing(upper)]));
    await setModules({ recipes: true });
    await expect(validate([upper])).resolves.toEqual([upper]);
  });
});

describe("the items a disabled app module hides", () => {
  it("are the items of a closed database, the items under one, the items under a satellite, the satellites and nothing else", async () => {
    const marginNote = await inlineItemUnder(borscht, "Margin note");
    const hangingUnder = (hanging: Hanging): ItemRow[] => [hanging.page, hanging.inlineItem];
    const hiddenItems = [
      borscht,
      trashedStew,
      dune,
      booksProject,
      scanOfBorscht,
      notesUnderBorscht,
      marginNote,
      ...hangingUnder(underBooksProject),
      ...hangingUnder(underScanOfBorscht),
      underScanOfBorscht.deepPage,
    ];
    const visibleItems = [home, scanOfBorschtAndHome, ...hangingUnder(underScanOfBorschtAndHome)];
    const ids = [...hiddenItems, ...visibleItems].map((item) => item.id);
    await setModules(ALL_ON);
    await expect(inTransaction((client) => listAppModuleHiddenItemIds(client, ids, { lock: "" }))).resolves.toEqual(
      new Set(),
    );

    await setModules({ books: false, recipes: false });
    const hidden = await inTransaction((client) => listAppModuleHiddenItemIds(client, ids, { lock: "" }));
    const locked = await inTransaction((client) => listAppModuleHiddenItemIds(client, ids, { lock: " FOR SHARE" }));

    const expected = new Set(hiddenItems.map((item) => item.id));
    expect(hidden).toEqual(expected);
    expect(locked).toEqual(expected);
  });

  it("are named in lower case whatever the case of the id asked about, and an id that names no item is not among them", async () => {
    await setModules({ recipes: false });

    const hidden = await inTransaction((client) =>
      listAppModuleHiddenItemIds(client, [borscht.id.toUpperCase(), randomUUID()], { lock: "" }),
    );

    expect(hidden).toEqual(new Set([borscht.id]));
  });
});

const relationsSchema = z.object({
  relations: z.record(
    z.string(),
    z.object({
      names: z.array(z.string()),
      truncated: z.boolean(),
      hidden: z.array(z.object({ id: z.string(), hidden: z.literal(true) })).optional(),
    }),
  ),
});

/** The relation `key` of what a read of a reference handed over. */
function relationOf(context: Awaited<ReturnType<typeof readRef>>, key: string) {
  const relation = relationsSchema.parse(context?.details).relations[key];
  if (!relation) throw new Error(`The context lists no relation ${key}`);
  return relation;
}

const nameOf = (item: ItemRow): string => z.string().parse(item.properties.name);

interface RelationCase {
  name: string;
  /** The app module whose switch hides the target. */
  module: AppModuleKey;
  /** A visible item, read through one kind of ref. */
  ref: () => SempMessageRef;
  key: string;
  hiddenTarget: () => ItemRow;
  /** The names of the targets that no app module hides. */
  kept: string[];
}

const RELATION_CASES: RelationCase[] = [
  {
    name: "the system project of the Book database that a Files item names",
    module: "books",
    ref: () => itemRef(scanNamingBorscht),
    key: "projects",
    hiddenTarget: () => booksProject,
    kept: ["Home"],
  },
  {
    name: "a Recipe that a Files item names",
    module: "recipes",
    ref: () => itemRef(scanNamingBorscht),
    key: "people",
    hiddenTarget: () => borscht,
    kept: [],
  },
  {
    name: "the system project of the Book database that a Task names",
    module: "books",
    ref: () => itemRef(taskOfBooksProject),
    key: "project",
    hiddenTarget: () => booksProject,
    kept: [],
  },
  {
    name: "the system project of the Book database that a Task names, read as a trace",
    module: "books",
    ref: () => ({
      kind: "taskTrace",
      itemId: taskOfBooksProject.id,
      databaseId: taskOfBooksProject.databaseId,
      traceDay: "2026-11-02",
    }),
    key: "project",
    hiddenTarget: () => booksProject,
    kept: [],
  },
  {
    name: "the system project of the Book database that a Task names, read as an occurrence",
    module: "books",
    ref: () => ({ kind: "taskOccurrence", seriesId: seriesOfBooksProject, occurrenceDate: "2026-11-09" }),
    key: "project",
    hiddenTarget: () => booksProject,
    kept: [],
  },
];

const READERS = [
  { name: "no reader", reader: (): SempRefReader | undefined => undefined },
  { name: "an agent project", reader: (): SempRefReader | undefined => ({ agentProjectItemId: home.id }) },
];

describe.each(READERS)("the relations of a Semp reference to a visible item, read by $name", ({ reader }) => {
  it.each(RELATION_CASES)(
    "leave out $name while its app module is off and name it again, unchanged, once it is on",
    async ({ module, ref, key, hiddenTarget, kept }) => {
      await setModules(ALL_ON);
      const whileOn = await readRef(ref(), reader());
      expect(relationOf(whileOn, key).names).toContain(nameOf(hiddenTarget()));

      await setModules({ [module]: false });
      const whileOff = await readRef(ref(), reader());
      // Omitted, not marked: no `hidden` entry stands for the target either.
      expect(relationOf(whileOff, key)).toEqual({ names: kept, truncated: false });
      expect(JSON.stringify(whileOff)).not.toContain(hiddenTarget().id);

      await setModules({ [module]: true });
      await expect(readRef(ref(), reader())).resolves.toEqual(whileOn);
    },
  );
});

const inboxRelatedSchema = z.object({ inboxRelated: z.object({ items: z.array(z.object({ id: z.string() })) }) });

describe("a proposal card that writes to a database of a disabled app module", () => {
  let recipeCard: { sourceId: string; cardId: string };
  let projectCard: { sourceId: string; cardId: string };
  let recipeCardRef: SempMessageRef;
  let projectCardRef: SempMessageRef;

  beforeAll(async () => {
    // A revise validates the envelope as the route does, so the cards are written while their targets are open.
    await setModules(ALL_ON);
    recipeCard = await createInboxCardThread(dataPool, tenantId, {
      target: recipes.id,
      properties: { name: "Beef goulash" },
    });
    projectCard = await createInboxCardThread(dataPool, tenantId, {
      target: projects.id,
      properties: { name: "Garden shed" },
    });
    const refTo = async (cardId: string): Promise<SempMessageRef> => {
      const card = await inTenant(() => cp.findItem(cardId));
      if (!card) throw new Error("The card is missing");
      return itemRef(card);
    };
    recipeCardRef = await refTo(recipeCard.cardId);
    projectCardRef = await refTo(projectCard.cardId);
  }, SEEDING_TEST_TIMEOUT_MS);

  it("is omitted from the context of a ref to it while its app module is off and read again once it is on", async () => {
    await setModules(ALL_ON);
    const whileOn = await readRef(recipeCardRef);
    expect(JSON.stringify(whileOn)).toContain("Beef goulash");

    await setModules({ recipes: false });
    await expect(readRef(recipeCardRef)).resolves.toBeNull();
    // A card that writes to an open database is read as before.
    await expect(readRef(projectCardRef)).resolves.toMatchObject({ state: "active" });

    await setModules({ recipes: true });
    await expect(readRef(recipeCardRef)).resolves.toEqual(whileOn);
  });

  it("is omitted from the refs served to clients while its app module is off, and served again once it is on", async () => {
    await setModules(ALL_ON);
    const threadId = await sendThread([[recipeCardRef, projectCardRef]]);
    const whileOn = await servedMessages(threadId);
    expect(whileOn.map(({ context }) => itemIdsOf(context))).toEqual([[recipeCard.cardId, projectCard.cardId]]);

    await setModules({ recipes: false });
    const whileOff = await servedMessages(threadId);
    expect(whileOff.map(({ context }) => itemIdsOf(context))).toEqual([[projectCard.cardId]]);
    expect(await storedContexts(threadId)).toEqual([[recipeCardRef, projectCardRef]]);

    await setModules({ recipes: true });
    expect(await servedMessages(threadId)).toEqual(whileOn);
  });

  it("is refused when a message is sent while its app module is off, as a ref to nothing is, and accepted once it is on", async () => {
    await setModules(ALL_ON);
    await expect(validate([recipeCardRef, projectCardRef])).resolves.toEqual([recipeCardRef, projectCardRef]);

    await setModules({ recipes: false });
    await expect(refusalOf([projectCardRef, recipeCardRef])).resolves.toEqual({
      ...(await refusalOf([namingNothing(recipeCardRef)])),
      details: { field: "context[1]" },
    });
    // A card that writes to an open database is accepted as before.
    await expect(validate([projectCardRef])).resolves.toEqual([projectCardRef]);

    await setModules({ recipes: true });
    await expect(validate([recipeCardRef])).resolves.toEqual([recipeCardRef]);
  });

  it("is one of the items the app module hides, and a card that writes to an open database is not", async () => {
    const ids = [recipeCard.cardId, projectCard.cardId, recipeCard.sourceId, projectCard.sourceId];
    await setModules(ALL_ON);
    await expect(inTransaction((client) => listAppModuleHiddenItemIds(client, ids, { lock: "" }))).resolves.toEqual(
      new Set(),
    );

    await setModules({ recipes: false });
    for (const lock of ["", " FOR SHARE"] as const) {
      await expect(inTransaction((client) => listAppModuleHiddenItemIds(client, ids, { lock }))).resolves.toEqual(
        new Set([recipeCard.cardId]),
      );
    }
  });

  it("is left out of the related items of the Inbox item it was written for while its app module is off, and listed again once it is on", async () => {
    await setModules(ALL_ON);
    const sourceRef = async (sourceId: string): Promise<SempMessageRef> => {
      const source = await inTenant(() => cp.findItem(sourceId));
      if (!source) throw new Error("The Inbox item is missing");
      return itemRef(source);
    };
    const relatedIds = (context: Awaited<ReturnType<typeof readRef>>) =>
      inboxRelatedSchema.parse(context?.details).inboxRelated.items.map((item) => item.id);
    const whileOn = await readRef(await sourceRef(recipeCard.sourceId));
    expect(relatedIds(whileOn)).toEqual([recipeCard.cardId]);
    expect(JSON.stringify(whileOn)).toContain("Beef goulash");

    await setModules({ recipes: false });
    const whileOff = await readRef(await sourceRef(recipeCard.sourceId));
    expect(relatedIds(whileOff)).toEqual([]);
    expect(JSON.stringify(whileOff)).not.toContain(recipeCard.cardId);
    expect(JSON.stringify(whileOff)).not.toContain("Beef goulash");
    // The Inbox item of a card that writes to an open database lists it as before.
    expect(relatedIds(await readRef(await sourceRef(projectCard.sourceId)))).toEqual([projectCard.cardId]);

    await setModules({ recipes: true });
    await expect(readRef(await sourceRef(recipeCard.sourceId))).resolves.toEqual(whileOn);
  });
});

describe("the change cards served with a reply", () => {
  interface Cast {
    goulash: ItemRow;
    emma: ItemRow;
    goulashScan: ItemRow;
    garden: ItemRow;
    /** An item of an inline database that the Files item owns. */
    goulashMargin: ItemRow;
  }

  const turnSetup = (): TurnSetup => ({ admin: adminPool, runtime: dataPool, tenant: tenantId });

  /** A Recipe, a Book, a Files item linked only to the Recipe, a Project and an inline-database item of the Files item. */
  async function newCast(): Promise<Cast> {
    const goulash = await newItem(recipes, { name: "Goulash" });
    const goulashScan = await newItem(files, { name: "Goulash scan", type: "png" });
    await inTenant(() =>
      cp.createRelation({
        relationPropertyId: filesRecipe.id,
        callerItemId: goulashScan.id,
        targetItemId: goulash.id,
      }),
    );
    return {
      goulash,
      goulashScan,
      emma: await newItem(books, { name: "Emma" }),
      garden: await newItem(projects, { name: "Garden" }),
      goulashMargin: await inlineItemUnder(goulashScan, "Goulash margin"),
    };
  }

  /**
   * A reply that renamed `items`: the items are renamed through the choke point, then the reply that says so is played
   * and finished with the production writers and the production projector, which store its change cards.
   */
  async function replyThatRenamed(items: readonly ItemRow[]): Promise<PlayedTurn> {
    const renamed = items.map((item) => ({ item, from: nameOf(item), to: `${nameOf(item)} (renamed)` }));
    for (const { item, to } of renamed) {
      await inTenant(() =>
        cp.updateItem({ databaseId: item.databaseId, itemId: item.id, propertiesPatch: { name: to } }),
      );
    }
    const calls = renamed.flatMap(({ item, from, to }, index) => {
      const call = {
        toolCallId: `rename-${index}`,
        name: "item_patch",
        operation: "item.patch",
        targetItemId: item.id,
      };
      return [
        toolUseEvent({ ...call, args: { itemId: item.id, properties: { name: to }, ifVersion: "v" } }, 5 + index * 10),
        toolResultEvent(call, 9 + index * 10, {
          text: JSON.stringify({ id: item.id, databaseId: item.databaseId, properties: { name: to } }),
          details: { error: false, changes: [{ key: "name", before: from, after: to }] },
        }),
      ];
    });
    const turn = await playTurn(turnSetup(), [
      userMessageEvent(),
      turnStartEvent(1),
      ...calls,
      turnEndEvent(20 + items.length * 10),
    ]);
    await finishPlayedTurn(turnSetup(), turn, "done");
    return turn;
  }

  /** The reply as the route serves it. */
  async function servedReply(turn: PlayedTurn) {
    const page = await inTransaction((client) => listSempThreadMessages(client, turn.threadId, 50, null));
    const row = page.rows.find((candidate) => candidate.id === turn.messageId);
    if (!row) throw new Error("The reply is missing from the history");
    return row;
  }

  async function storedChanges(turn: PlayedTurn): Promise<unknown> {
    const { rows } = await adminPool.query<{ changes: unknown }>("SELECT changes FROM semp_messages WHERE id = $1", [
      turn.messageId,
    ]);
    if (!rows[0]) throw new Error("The stored reply is missing");
    return rows[0].changes;
  }

  const idsOf = (reply: Awaited<ReturnType<typeof servedReply>>): string[] =>
    (reply.changes ?? []).map((card) => card.itemId);

  it("omit the cards of the items that disabled app modules hide, keep the stored cards and serve them again once the app modules are on", async () => {
    await setModules(ALL_ON);
    const cast = await newCast();
    const turn = await replyThatRenamed([cast.goulash, cast.emma, cast.goulashScan, cast.garden, cast.goulashMargin]);
    const stored = await storedChanges(turn);
    const whileOn = await servedReply(turn);
    expect(idsOf(whileOn)).toEqual([
      cast.goulash.id,
      cast.emma.id,
      cast.goulashScan.id,
      cast.garden.id,
      cast.goulashMargin.id,
    ]);

    await setModules({ books: false, recipes: false });
    const whileOff = await servedReply(turn);

    expect(idsOf(whileOff)).toEqual([cast.garden.id]);
    // Nothing of a hidden item is in a card: not its id, its title before or after the reply, or its values.
    const served = JSON.stringify(whileOff.changes);
    for (const hidden of [cast.goulash, cast.emma, cast.goulashScan, cast.goulashMargin]) {
      expect(served).not.toContain(hidden.id);
      expect(served).not.toContain(nameOf(hidden));
    }
    expect(await storedChanges(turn)).toEqual(stored);

    await setModules(ALL_ON);
    expect((await servedReply(turn)).changes).toEqual(whileOn.changes);
    expect(await storedChanges(turn)).toEqual(stored);
  });

  it.each([
    { off: { books: false, recipes: true }, served: ["goulash", "goulashScan", "garden", "goulashMargin"] as const },
    { off: { books: true, recipes: false }, served: ["emma", "garden"] as const },
  ])("omit only the cards of the app module that is off: $off", async ({ off, served }) => {
    await setModules(ALL_ON);
    const cast = await newCast();
    const turn = await replyThatRenamed([cast.goulash, cast.emma, cast.goulashScan, cast.garden, cast.goulashMargin]);

    await setModules(off);

    expect(idsOf(await servedReply(turn))).toEqual(served.map((name) => cast[name].id));
  });

  it("serve a reply whose cards are all hidden without a changes key, and with its cards once the app module is on", async () => {
    await setModules(ALL_ON);
    const cast = await newCast();
    const turn = await replyThatRenamed([cast.goulash, cast.goulashScan, cast.goulashMargin]);

    await setModules({ recipes: false });
    expect(Object.hasOwn(await servedReply(turn), "changes")).toBe(false);

    await setModules({ recipes: true });
    expect(idsOf(await servedReply(turn))).toEqual([cast.goulash.id, cast.goulashScan.id, cast.goulashMargin.id]);
  });
});

describe("the switches and items of another tenant", () => {
  let otherTenantId: string;
  let lentils: ItemRow;

  const inOtherTenant = <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> =>
    runInTenant(otherTenantId, () => withTransaction(dataPool, fn));

  beforeAll(async () => {
    otherTenantId = await createTestTenant(adminPool);
    await createUser(adminPool, {
      tenantId: otherTenantId,
      email: `${randomUUID()}@example.test`,
      passwordHash: "unused",
    });
    await runInTenant(otherTenantId, () => seedSystem(dataPool));
    const otherRecipes = await runInTenant(otherTenantId, () =>
      withTransaction(dataPool, (client) => getDatabaseByModuleId(client, RECIPES_MODULE_ID)),
    );
    if (!otherRecipes) throw new Error("The other tenant has no Recipes database");
    lentils = await runInTenant(otherTenantId, () =>
      cp.createItem({ databaseId: otherRecipes.id, properties: { name: "Lentils" } }),
    );
  }, SEEDING_TEST_TIMEOUT_MS);

  it.each([
    { own: true, other: false },
    { own: false, other: true },
  ])(
    "read and serve a Recipe as the switch of its own tenant says (recipes on: $own), whatever the switch of another tenant says (recipes on: $other)",
    async ({ own, other }) => {
      await setModules({ recipes: own });
      await setAppModulesForTest(dataPool, otherTenantId, { recipes: other });

      const ownRead = await readRef(itemRef(borscht));
      const otherRead = await inOtherTenant((client) => readSempRefContext(client, itemRef(lentils)));
      const ownServed = await inTransaction((client) => resolveSempHistoryContexts(client, [[itemRef(borscht)]]));
      const otherServed = await inOtherTenant((client) => resolveSempHistoryContexts(client, [[itemRef(lentils)]]));

      expect(ownRead === null).toBe(!own);
      expect(otherRead === null).toBe(!other);
      expect(ownServed.flat().length).toBe(own ? 1 : 0);
      expect(otherServed.flat().length).toBe(other ? 1 : 0);
      // An id of the other tenant names no item here: it is in no set, whatever either switch says.
      for (const lock of ["", " FOR SHARE"] as const) {
        await expect(
          inTransaction((client) => listAppModuleHiddenItemIds(client, [borscht.id, lentils.id], { lock })),
        ).resolves.toEqual(own ? new Set() : new Set([borscht.id]));
        await expect(
          inOtherTenant((client) => listAppModuleHiddenItemIds(client, [borscht.id, lentils.id], { lock })),
        ).resolves.toEqual(other ? new Set() : new Set([lentils.id]));
      }
    },
  );
});
