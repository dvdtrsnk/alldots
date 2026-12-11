import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { runInTenant, type SempMessageRef } from "@alldots/shared";
import { listAppModuleHiddenItemIds } from "../appModules/appModuleHiddenItems.js";
import type { AppModuleKey } from "../appModules/appModuleCatalog.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { writeComputed } from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { createDocStore } from "../docs/docStore.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import { readSempRefContext } from "../semp/sempRefReadContext.js";
import { validateSempMessageRefs } from "../semp/sempMessageRefs.js";
import { BOOKS_MODULE_ID } from "../seed/libraryModuleKeys.js";
import { RECIPES_MODULE_ID } from "../seed/recipesModuleKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import { FILES_MODULE_ID, PROJECTS_MODULE_ID, TRANSCRIPTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { resolveSempHistoryContexts } from "../semp/sempRefHistory.js";
import { listSempThreadMessages, sendSempMessage } from "../sempThreads/sempThreadsStore.js";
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
const ALL_ON: Record<AppModuleKey, boolean> = { books: true, movies: true, recipes: true };
/** How long a change that must wait for a lock is given to show up as blocked in Postgres. */
const LOCK_PATIENCE_MS = 10_000;
/** How long a change that must not wait is given to finish. */
const NO_WAIT_MS = 5_000;
const POLL_MS = 20;

let adminPool: Pool;
let dataPool: Pool;
let cp: ChokePoint;
let tenantId: string;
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
let transcript: ItemRow;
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
];

interface VisibleRefCase {
  name: string;
  ref: () => SempMessageRef;
}

const VISIBLE_REFS: VisibleRefCase[] = [
  { name: "an item ref to a Project", ref: () => itemRef(home) },
  { name: "a block ref to a Project's page", ref: () => ({ kind: "block", itemId: home.id, blockId: homeNote }) },
  { name: "an item ref to a Files item that is also linked to a Project", ref: () => itemRef(scanOfBorschtAndHome) },
];

const readRef = (ref: SempMessageRef) => inTransaction((client) => readSempRefContext(client, ref));

beforeAll(async () => {
  adminPool = getTestPool();
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
  await resetDatabase(adminPool);
  tenantId = await createTestTenant(adminPool);
  await createUser(adminPool, { tenantId, email: `${randomUUID()}@example.test`, passwordHash: "unused" });
  await inTenant(() => seedSystem(dataPool));
  cp = createChokePoint(dataPool);
  const books = await systemDatabase(BOOKS_MODULE_ID);
  const recipes = await systemDatabase(RECIPES_MODULE_ID);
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
  borschtStep = await writeStep(borscht.id, "Simmer the beets");
  homeNote = await writeStep(home.id, "Paint the fence");
  await inTenant(() => cp.softDeleteItem(recipes.id, trashedStew.id));

  // A page below a Recipe lies in the Pages database, which no app module owns, and belongs to the item it hangs under.
  const created = await inTransaction((client) =>
    createSubpageWithClient(client, { parent: { itemId: borscht.id }, title: "Beet notes" }, "user"),
  );
  const notesId = created.pages[0]?.pageItemId;
  if (!notesId) throw new Error("The page below the Recipe was not created");
  const notes = await inTenant(() => cp.findItem(notesId));
  if (!notes) throw new Error("The page below the Recipe is missing");
  notesUnderBorscht = notes;
  notesBlock = await writeStep(notes.id, "Peel first");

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
    await setModules({ books: false, movies: false, recipes: false });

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
      ],
      [borscht.id],
      [],
      [home.id, scanOfBorschtAndHome.id],
    ]);

    await setModules({ books: false, recipes: false });
    const whileOff = await servedMessages(threadId);

    expect(whileOff.map(({ context }) => itemIdsOf(context))).toEqual([
      [home.id],
      [],
      [],
      [home.id, scanOfBorschtAndHome.id],
    ]);
    const served = JSON.stringify(whileOff);
    for (const hidden of [borscht, trashedStew, dune, booksProject, scanOfBorscht, notesUnderBorscht, transcript]) {
      expect(served).not.toContain(hidden.id);
    }
    expect(served).not.toContain("Borscht scan");
    expect(served).not.toContain("Kitchen recording");
    expect(await storedContexts(threadId)).toEqual(stored);

    await setModules(ALL_ON);
    expect(await servedMessages(threadId)).toEqual(whileOn);
    expect(await storedContexts(threadId)).toEqual(stored);
  });

  it("omit only the refs of the app module that is off", async () => {
    await setModules({ books: false, movies: true, recipes: true });
    const threadId = await sendThread([[itemRef(borscht), itemRef(dune), itemRef(home)]]);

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
    await setModules({ books: false, movies: false, recipes: false });
    const refs: SempMessageRef[] = [{ kind: "sleepNight", night: "2026-03-01" }, itemRef(home)];
    const threadId = await sendThread([refs]);

    const [message] = await servedMessages(threadId);

    expect(message?.context).toMatchObject([
      { kind: "sleepNight", night: "2026-03-01" },
      { kind: "item", itemId: home.id },
    ]);
  });
});

describe("the items a disabled app module hides", () => {
  async function inlineItemUnder(host: ItemRow): Promise<ItemRow> {
    const inline = await inTenant(() => cp.createDatabase({ name: "Margin", parentItemId: host.id }));
    await inTenant(() => cp.createProperty({ databaseId: inline.id, key: "name", name: "Name", type: "title" }));
    return inTenant(() => cp.createItem({ databaseId: inline.id, properties: { name: "Margin note" } }));
  }

  it("are the items of a closed database, the items under one, the satellites and nothing else", async () => {
    const marginNote = await inlineItemUnder(borscht);
    const ids = [
      borscht,
      trashedStew,
      dune,
      booksProject,
      scanOfBorscht,
      notesUnderBorscht,
      marginNote,
      home,
      scanOfBorschtAndHome,
    ].map((item) => item.id);
    await setModules(ALL_ON);
    await expect(inTransaction((client) => listAppModuleHiddenItemIds(client, ids, { lock: "" }))).resolves.toEqual(
      new Set(),
    );

    await setModules({ books: false, recipes: false });
    const hidden = await inTransaction((client) => listAppModuleHiddenItemIds(client, ids, { lock: "" }));
    const locked = await inTransaction((client) => listAppModuleHiddenItemIds(client, ids, { lock: " FOR SHARE" }));

    const expected = new Set(
      [borscht, trashedStew, dune, booksProject, scanOfBorscht, notesUnderBorscht, marginNote].map((item) => item.id),
    );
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
