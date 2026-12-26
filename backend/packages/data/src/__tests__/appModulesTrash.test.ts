import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { APP_MODULES_WITH_DATABASES, type AppModuleKey } from "../appModules/appModuleCatalog.js";
import { setAppModules } from "../appModules/appModulesStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { findItemsDeletedBefore } from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import type { BlobStorageWriter } from "../mail/blobStorage.js";
import { recomputeRollupCell } from "../rollup/recompute.js";
import { setInvalidationHook, type InvalidationEvent } from "../realtimeHook.js";
import { BOOKS_MODULE_ID } from "../seed/libraryModuleKeys.js";
import { RECIPES_MODULE_ID } from "../seed/recipesModuleKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getProfileAccountSummary } from "../tenancy/profileAccountSummary.js";
import { setAppModulesForTest } from "../testSupport/appModuleFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { purgeExpiredArchivedDatabases } from "../trash/purgeArchivedDatabases.js";
import { handleItemTrashPurgeSweepTask, purgeExpiredTrash } from "../trash/purgeExpiredTrash.js";
import {
  createTrashDatabasesRouteHandler,
  createTrashItemsRouteHandler,
  createTrashRestoreRouteHandler,
} from "../trash/trashRouteHandlers.js";

// A disabled app module's trash is hidden from the trash routes and stays in place through the purge sweep. Every
// switch goes through the production path (`PATCH /api/app-modules`); a new tenant starts with every app module off.

const SEEDING_TEST_TIMEOUT_MS = 180_000;
/** How long a transaction that must wait for a lock is given to show up as blocked in Postgres. */
const LOCK_PATIENCE_MS = 10_000;
const POLL_MS = 20;
const ACTING_USER_ID = randomUUID();
const USER = { writerKind: "user" } as const;

const listedRowSchema = z
  .object({
    item: z.object({ id: z.string(), deletedAt: z.string(), computed: z.record(z.string(), z.unknown()) }).loose(),
    page: z
      .object({
        title: z.string(),
        path: z.array(z.object({ itemId: z.string(), title: z.string(), trashed: z.boolean() }).strict()),
      })
      .strict()
      .optional(),
  })
  .loose();
const listBodySchema = z
  .object({ items: z.array(listedRowSchema), totalCount: z.number(), nextCursor: z.string().nullable() })
  .strict();
type ListBody = z.infer<typeof listBodySchema>;

const restoreBodySchema = z
  .object({
    results: z.array(
      z.object({
        id: z.string(),
        kind: z.enum(["item", "database"]),
        status: z.enum(["restored", "not_found", "database_archived", "conflict"]),
      }),
    ),
  })
  .strict();

let adminPool: Pool;
let dataPool: Pool;
let chokePoint: ChokePoint;
let tenantId: string;
let otherTenantId: string;

function inTenant<T>(fn: () => Promise<T>, tenant = tenantId): Promise<T> {
  return runInTenant(tenant, fn);
}

async function setModules(modules: Partial<Record<AppModuleKey, boolean>>, tenant = tenantId): Promise<void> {
  await setAppModulesForTest(dataPool, tenant, modules);
}

async function list(query = "", tenant = tenantId): Promise<ListBody> {
  const result = await inTenant(
    () =>
      createTrashItemsRouteHandler(dataPool)({
        req: { url: `/api/trash/items${query}` },
        identity: { user: { id: "reader", locale: "en" } },
      }),
    tenant,
  );
  expect(result.status).toBe(200);
  return listBodySchema.parse(JSON.parse(JSON.stringify(result.body)));
}

const ids = (body: ListBody): string[] => body.items.map((row) => row.item.id);

async function restore(itemIds: string[], tenant = tenantId) {
  const answer = await inTenant(
    () => createTrashRestoreRouteHandler(dataPool)({ body: { itemIds }, identity: { user: { id: ACTING_USER_ID } } }),
    tenant,
  );
  expect(answer.status).toBe(200);
  return restoreBodySchema.parse(JSON.parse(JSON.stringify(answer.body))).results;
}

async function restoreDatabases(databaseIds: string[], tenant = tenantId) {
  const answer = await inTenant(
    () =>
      createTrashRestoreRouteHandler(dataPool)({ body: { databaseIds }, identity: { user: { id: ACTING_USER_ID } } }),
    tenant,
  );
  expect(answer.status).toBe(200);
  return restoreBodySchema.parse(JSON.parse(JSON.stringify(answer.body))).results;
}

async function accountTrashItems(tenant = tenantId): Promise<number> {
  const summary = await inTenant(() => getProfileAccountSummary(dataPool, { userId: randomUUID() }), tenant);
  return summary.trashItems;
}

function fakeStorage(): BlobStorageWriter {
  return {
    writeStream: () => Promise.reject(new Error("not used by the purge")),
    readStream: () => {
      throw new Error("not used by the purge");
    },
    delete: vi.fn(async () => {}),
  };
}

async function databaseIdOf(moduleId: string, tenant = tenantId): Promise<string> {
  const database = await inTenant(
    () => withTransaction(dataPool, (client) => getDatabaseByModuleId(client, moduleId)),
    tenant,
  );
  if (!database) throw new Error(`System database ${moduleId} is missing`);
  return database.id;
}

/** A fixture item written by a person into the system database of `moduleId`. */
async function createItem(
  moduleId: string,
  name: string,
  tenant = tenantId,
): Promise<{ id: string; databaseId: string }> {
  const databaseId = await databaseIdOf(moduleId, tenant);
  const item = await inTenant(
    () => chokePoint.createItem({ databaseId, properties: { name } }, undefined, undefined, USER),
    tenant,
  );
  return { id: item.id, databaseId };
}

async function trash(item: { id: string; databaseId: string }, tenant = tenantId): Promise<void> {
  const deleted = await inTenant(() => chokePoint.softDeleteItem(item.databaseId, item.id), tenant);
  expect(deleted?.deletedAt).not.toBeNull();
}

/**
 * Raw SQL because the choke point stamps the transaction's `now()` and cannot trash an item in the past. One statement
 * for every id, so items trashed together keep one `deleted_at`.
 */
async function pastRetention(...itemIds: string[]): Promise<void> {
  const result = await adminPool.query(
    "UPDATE items SET deleted_at = now() - interval '31 days' WHERE id = ANY($1::uuid[])",
    [itemIds],
  );
  expect(result.rowCount).toBe(itemIds.length);
}

/** Read as the superuser: ground truth, not an isolation check. */
async function stillTrashed(itemIds: readonly string[]): Promise<string[]> {
  const { rows } = await adminPool.query<{ id: string }>(
    "SELECT id FROM items WHERE id = ANY($1::uuid[]) AND deleted_at IS NOT NULL ORDER BY id",
    [itemIds],
  );
  return rows.map((row) => row.id);
}

async function stillPresent(itemIds: readonly string[]): Promise<string[]> {
  const { rows } = await adminPool.query<{ id: string }>(
    "SELECT id FROM items WHERE id = ANY($1::uuid[]) ORDER BY id",
    [itemIds],
  );
  return rows.map((row) => row.id);
}

async function deletedAtOf(itemId: string): Promise<string> {
  const { rows } = await adminPool.query<{ deleted_at: string }>(
    "SELECT to_char(deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US') AS deleted_at FROM items WHERE id = $1",
    [itemId],
  );
  const row = rows[0];
  if (!row) throw new Error(`Item ${itemId} is missing`);
  return row.deleted_at;
}

/** A trashed Task: its database is no app module's, so it is the control for what stays as before. */
async function trashedTask(name = "Pay rent"): Promise<string> {
  const task = await createItem(TASKS_MODULE_ID, name);
  await trash(task);
  return task.id;
}

const sorted = (values: readonly string[]): string[] => [...values].sort();

beforeAll(async () => {
  adminPool = getTestPool();
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
  chokePoint = createChokePoint(dataPool);
});

beforeEach(async () => {
  await resetDatabase(adminPool);
  tenantId = await createTestTenant(adminPool);
  otherTenantId = await createTestTenant(adminPool);
  await inTenant(() => seedSystem(dataPool));
  await inTenant(() => seedSystem(dataPool), otherTenantId);
}, SEEDING_TEST_TIMEOUT_MS);

afterEach(() => {
  setInvalidationHook(() => {});
});

afterAll(async () => {
  await dataPool?.end();
  await adminPool?.end();
});

/** The `schema` invalidations published from now on, as the array fills. */
function recordSchemaInvalidations(): Extract<InvalidationEvent, { scope: "schema" }>[] {
  const events: Extract<InvalidationEvent, { scope: "schema" }>[] = [];
  setInvalidationHook((event) => {
    if (event.scope === "schema") events.push(event);
  });
  return events;
}

describe.each(APP_MODULES_WITH_DATABASES)("the trash of the $key app module", ({ key, databaseModuleIds }) => {
  const [moduleId] = databaseModuleIds;

  /** A trashed item of the app module's database, made while the app module is on. */
  async function trashedItemOfAppModule(): Promise<{ id: string; title: string }> {
    await setModules({ [key]: true });
    const title = `Hidden ${key} ${randomUUID()}`;
    const item = await createItem(moduleId, title);
    await trash(item);
    return { id: item.id, title };
  }

  it("is listed and counted while the app module is on, and left out of both while it is off", async () => {
    const closing = await trashedItemOfAppModule();
    const control = await trashedTask();

    const on = await list();
    expect(sorted(ids(on))).toEqual(sorted([closing.id, control]));
    expect(on.totalCount).toBe(2);
    expect(await accountTrashItems()).toBe(2);
    expect((await list("?limit=1")).nextCursor).not.toBeNull();

    await setModules({ [key]: false });
    const off = await list();
    expect(ids(off)).toEqual([control]);
    expect(off.totalCount).toBe(1);
    expect(await accountTrashItems()).toBe(1);
    expect((await list("?limit=1")).nextCursor).toBeNull();
    expect(JSON.stringify(off)).not.toContain(closing.title);

    await setModules({ [key]: true });
    const again = await list();
    expect(again.items).toEqual(on.items);
    expect(again.totalCount).toBe(2);
    expect(await accountTrashItems()).toBe(2);
  });

  it("is answered as a missing item by a restore while the app module is off, and restores while it is on", async () => {
    const closing = await trashedItemOfAppModule();
    const control = await trashedTask();
    await setModules({ [key]: false });
    const missing = randomUUID();

    const whileOff = await restore([closing.id, control, missing]);

    expect(whileOff).toEqual([
      { id: closing.id, kind: "item", status: "not_found" },
      { id: control, kind: "item", status: "restored" },
      { id: missing, kind: "item", status: "not_found" },
    ]);
    expect(await stillTrashed([closing.id, control])).toEqual([closing.id]);

    await setModules({ [key]: true });
    expect(await restore([closing.id])).toEqual([{ id: closing.id, kind: "item", status: "restored" }]);
    expect(await stillTrashed([closing.id])).toEqual([]);
  });

  it("answers the restore of its database as for a missing database while the app module is off, and restores while it is on", async () => {
    const databaseId = await databaseIdOf(moduleId);
    const missing = randomUUID();
    await setModules({ [key]: false });
    const schemaEvents = recordSchemaInvalidations();

    const whileOff = await restoreDatabases([databaseId, missing]);

    expect(whileOff).toEqual([
      { id: databaseId, kind: "database", status: "not_found" },
      { id: missing, kind: "database", status: "not_found" },
    ]);
    expect(schemaEvents).toEqual([]);

    await setModules({ [key]: true });
    // Switching the app module on publishes its own `schema` invalidation for this database, which would satisfy an
    // assertion on the databases alone; drop it so that only what the restore publishes (with the acting person) counts.
    schemaEvents.length = 0;
    expect(await restoreDatabases([databaseId])).toEqual([{ id: databaseId, kind: "database", status: "restored" }]);
    expect(schemaEvents).toEqual([{ scope: "schema", databaseId, userId: ACTING_USER_ID }]);
  });

  it("stays through a purge sweep while the app module is off, and is purged by the first sweep after it is on", async () => {
    const closing = await trashedItemOfAppModule();
    const control = await trashedTask();
    await pastRetention(closing.id);
    await pastRetention(control);
    const deletedAt = await deletedAtOf(closing.id);
    await setModules({ [key]: false });

    const candidates = await inTenant(() => findItemsDeletedBefore(dataPool, new Date()));
    expect(candidates.map((candidate) => candidate.id)).toEqual([control]);
    const whileOff = await inTenant(() => purgeExpiredTrash(dataPool, fakeStorage()));

    expect(whileOff).toBe(1);
    expect(await stillPresent([closing.id, control])).toEqual([closing.id]);
    expect(await deletedAtOf(closing.id)).toBe(deletedAt);

    await setModules({ [key]: true });
    expect(await inTenant(() => purgeExpiredTrash(dataPool, fakeStorage()))).toBe(1);
    expect(await stillPresent([closing.id])).toEqual([]);
  });
});

interface Dependent {
  id: string;
  databaseId: string;
  title: string;
}

/** A subpage of the item `hostId`, in the open Pages database, made by the production subpage write. */
async function pageUnder(hostId: string): Promise<Dependent> {
  const title = `Reading notes ${randomUUID()}`;
  const created = await inTenant(() =>
    withTransaction(dataPool, (client) =>
      createSubpageWithClient(client, { parent: { itemId: hostId }, title }, "user"),
    ),
  );
  const id = created.pages[0]?.pageItemId;
  if (!id) throw new Error("The page was not created");
  const page = await inTenant(() => chokePoint.findItemIncludingDeleted(id));
  if (!page) throw new Error("The page is missing");
  return { id, databaseId: page.databaseId, title };
}

/** An item of an inline database, which no app module owns, that the item `hostId` owns. */
async function inlineItemUnder(hostId: string): Promise<Dependent> {
  const inline = await inTenant(() => chokePoint.createDatabase({ name: "Notes", parentItemId: hostId }));
  await inTenant(() => chokePoint.createProperty({ databaseId: inline.id, key: "name", name: "Name", type: "title" }));
  const title = `Margin note ${randomUUID()}`;
  const item = await inTenant(() =>
    chokePoint.createItem({ databaseId: inline.id, properties: { name: title } }, undefined, undefined, USER),
  );
  return { id: item.id, databaseId: inline.id, title };
}

/**
 * Items of an open database that hang under an item of a closed one: they belong to it, so a disabled app module hides
 * and keeps them with it. Each is trashed alone, with its host live, or trashed in the epoch of its host.
 */
const DEPENDENTS = [
  { kind: "a page", under: pageUnder },
  { kind: "an item of an inline database", under: inlineItemUnder },
] as const;
const TRASH_SHAPES = [
  { shape: "alone", withHost: false },
  { shape: "with its host", withHost: true },
] as const;
const DEPENDENT_CASES = DEPENDENTS.flatMap(({ kind, under }) =>
  TRASH_SHAPES.map(({ shape, withHost }) => ({ name: `${kind} trashed ${shape}`, under, withHost })),
);

/** A Book and a dependent of it, trashed as the case says while `books` is on. `root` is the one the trash lists. */
async function trashedUnderBook(under: (hostId: string) => Promise<Dependent>, withHost: boolean) {
  await setModules({ books: true });
  const hostTitle = `Hidden book ${randomUUID()}`;
  const host = await createItem(BOOKS_MODULE_ID, hostTitle);
  const dependent = await under(host.id);
  await trash(withHost ? host : dependent);
  if (withHost) expect(await deletedAtOf(dependent.id)).toBe(await deletedAtOf(host.id));
  return {
    titles: [hostTitle, dependent.title],
    trashed: withHost ? [host.id, dependent.id] : [dependent.id],
    root: withHost ? host.id : dependent.id,
  };
}

describe("an item under an item of a disabled app module", () => {
  it.each(DEPENDENT_CASES)(
    "$name is left out of the trash and answered as a missing item while the app module is off, and is back once it is on",
    async ({ under, withHost }) => {
      const { titles, trashed, root } = await trashedUnderBook(under, withHost);
      const control = await trashedTask();
      expect(sorted(ids(await list()))).toEqual(sorted([root, control]));
      await setModules({ books: false });

      const off = await list();
      expect(ids(off)).toEqual([control]);
      expect(off.totalCount).toBe(1);
      expect(await accountTrashItems()).toBe(1);
      for (const title of titles) expect(JSON.stringify(off)).not.toContain(title);
      expect(await restore(trashed)).toEqual(trashed.map((id) => ({ id, kind: "item", status: "not_found" })));
      expect(await stillTrashed(trashed)).toEqual(sorted(trashed));

      await setModules({ books: true });
      expect(sorted(ids(await list()))).toEqual(sorted([root, control]));
      expect(await restore([root])).toEqual([{ id: root, kind: "item", status: "restored" }]);
      expect(await stillTrashed(trashed)).toEqual([]);
    },
  );

  it.each(DEPENDENT_CASES)(
    "$name stays through a purge sweep while the app module is off, and is purged by the first sweep after it is on",
    async ({ under, withHost }) => {
      const { trashed } = await trashedUnderBook(under, withHost);
      const control = await trashedTask();
      await pastRetention(...trashed);
      await pastRetention(control);
      const deletedAt = await deletedAtOf(trashed[0] ?? "");
      await setModules({ books: false });

      const candidates = await inTenant(() => findItemsDeletedBefore(dataPool, new Date()));
      expect(candidates.map((candidate) => candidate.id)).toEqual([control]);
      expect(await inTenant(() => purgeExpiredTrash(dataPool, fakeStorage()))).toBe(1);
      expect(await stillPresent(trashed)).toEqual(sorted(trashed));
      expect(await deletedAtOf(trashed[0] ?? "")).toBe(deletedAt);

      await setModules({ books: true });
      await inTenant(() => purgeExpiredTrash(dataPool, fakeStorage()));
      expect(await stillPresent(trashed)).toEqual([]);
    },
  );
});

/** What `GET /api/trash/databases` answers: the ids it lists and its count. */
async function archivedDatabases(): Promise<{ ids: string[]; totalCount: number }> {
  const answer = await inTenant(() => createTrashDatabasesRouteHandler(dataPool)());
  expect(answer.status).toBe(200);
  const body = z
    .object({ databases: z.array(z.object({ id: z.string() }).loose()), totalCount: z.number() })
    .parse(JSON.parse(JSON.stringify(answer.body)));
  return { ids: body.databases.map((database) => database.id), totalCount: body.totalCount };
}

async function accountTrashDatabases(): Promise<number> {
  const summary = await inTenant(() => getProfileAccountSummary(dataPool, { userId: randomUUID() }));
  return summary.trashDatabases;
}

/** Whether the database still exists, and whether it is still archived: ground truth, read as the superuser. */
async function databaseState(databaseId: string): Promise<"purged" | "archived" | "live"> {
  const { rows } = await adminPool.query<{ archived: boolean }>(
    "SELECT archived_at IS NOT NULL AS archived FROM databases WHERE id = $1",
    [databaseId],
  );
  const row = rows[0];
  return row === undefined ? "purged" : row.archived ? "archived" : "live";
}

async function purgeDeadlinePassed(...databaseIds: string[]): Promise<void> {
  const result = await adminPool.query(
    "UPDATE databases SET purge_at = now() - interval '1 day' WHERE id = ANY($1::uuid[]) AND archived_at IS NOT NULL",
    [databaseIds],
  );
  expect(result.rowCount).toBe(databaseIds.length);
}

describe("an archived inline database under an item of a disabled app module", () => {
  /** An archived inline database owned by a Book, and an archived database of no item as the control. */
  async function archivedUnderBook(): Promise<{ inline: string; control: string }> {
    await setModules({ books: true });
    const book = await createItem(BOOKS_MODULE_ID, `Hidden book ${randomUUID()}`);
    const inline = await inTenant(() => chokePoint.createDatabase({ name: "Margin notes", parentItemId: book.id }));
    const control = await inTenant(() => chokePoint.createDatabase({ name: "Control notes" }));
    await inTenant(() => chokePoint.archiveDatabase(inline.id));
    await inTenant(() => chokePoint.archiveDatabase(control.id));
    return { inline: inline.id, control: control.id };
  }

  it("is left out of the archived databases and their count, and answered as a missing database by a restore, while the app module is off", async () => {
    const { inline, control } = await archivedUnderBook();
    expect(await archivedDatabases()).toEqual({ ids: expect.arrayContaining([inline, control]), totalCount: 2 });
    expect(await accountTrashDatabases()).toBe(2);
    await setModules({ books: false });

    expect(await archivedDatabases()).toEqual({ ids: [control], totalCount: 1 });
    expect(await accountTrashDatabases()).toBe(1);
    expect(await restoreDatabases([inline])).toEqual([{ id: inline, kind: "database", status: "not_found" }]);
    expect(await databaseState(inline)).toBe("archived");

    await setModules({ books: true });
    expect(await archivedDatabases()).toEqual({ ids: expect.arrayContaining([inline, control]), totalCount: 2 });
    expect(await restoreDatabases([inline])).toEqual([{ id: inline, kind: "database", status: "restored" }]);
    expect(await databaseState(inline)).toBe("live");
  });

  it("stays through the purge sweep while the app module is off, and is purged by the first sweep after it is on", async () => {
    const { inline, control } = await archivedUnderBook();
    await purgeDeadlinePassed(inline, control);
    await setModules({ books: false });

    expect(await inTenant(() => purgeExpiredArchivedDatabases(dataPool, fakeStorage()))).toBe(1);
    expect([await databaseState(inline), await databaseState(control)]).toEqual(["archived", "purged"]);

    await setModules({ books: true });
    expect(await inTenant(() => purgeExpiredArchivedDatabases(dataPool, fakeStorage()))).toBe(1);
    expect(await databaseState(inline)).toBe("purged");
  });

  it("makes a purge wait for the PATCH that disables the app module and leave the database alone", async () => {
    const { inline } = await archivedUnderBook();
    await purgeDeadlinePassed(inline);
    const patch = await holdDisabling("books");

    const purging = inTenant(() => purgeExpiredArchivedDatabases(dataPool, fakeStorage()));
    const waited = await waitUntilBlockedBy(patch.pid);
    await patch.commit();

    expect(waited).toBe(true);
    expect(await purging).toBe(0);
    expect(await databaseState(inline)).toBe("archived");
  });
});

describe("a rollup over a disabled app module in a trashed item", () => {
  it("reads as hidden in the trash while the app module is off, and as its value while it is on", async () => {
    await setModules({ books: true });
    const books = await databaseIdOf(BOOKS_MODULE_ID);
    const log = await inTenant(() => chokePoint.createDatabase({ name: "Reading log" }));
    await inTenant(() => chokePoint.createProperty({ databaseId: log.id, key: "name", name: "Name", type: "title" }));
    const { property: book } = await inTenant(() =>
      chokePoint.createRelationProperty({
        sourceDatabaseId: log.id,
        key: "book",
        name: "Book",
        targetDatabaseId: books,
        cardinality: "many_to_many",
      }),
    );
    const bookCount = await inTenant(() =>
      chokePoint.createProperty({
        databaseId: log.id,
        key: "bookCount",
        name: "Book count",
        type: "rollup",
        config: { relationPropertyKey: "book", aggregation: "count" },
      }),
    );
    const entry = await inTenant(() =>
      chokePoint.createItem({ databaseId: log.id, properties: { name: "May" } }, undefined, undefined, USER),
    );
    const dune = await createItem(BOOKS_MODULE_ID, "Dune");
    await inTenant(() =>
      chokePoint.createRelation({ relationPropertyId: book.id, callerItemId: entry.id, targetItemId: dune.id }),
    );
    await inTenant(() => recomputeRollupCell(dataPool, bookCount.id, entry.id));
    await trash({ id: entry.id, databaseId: log.id });
    const computed = async () => (await list()).items.find((row) => row.item.id === entry.id)?.item.computed;

    expect(await computed()).toEqual({ bookCount: 1 });
    await setModules({ books: false });
    expect(await computed()).toEqual({ bookCount: { value: null, hidden: true } });
    await setModules({ books: true });
    expect(await computed()).toEqual({ bookCount: 1 });
  });
});

describe("the switches of two tenants", () => {
  it("hide one tenant's trashed Recipe and not the other's, in the list, the restore and the sweep", async () => {
    const expiredRecipe = async (tenant: string): Promise<string> => {
      await setModules({ recipes: true }, tenant);
      const recipe = await createItem(RECIPES_MODULE_ID, `Goulash ${randomUUID()}`, tenant);
      await trash(recipe, tenant);
      await pastRetention(recipe.id);
      return recipe.id;
    };
    const ofOffTenant = await expiredRecipe(tenantId);
    const ofOnTenant = await expiredRecipe(otherTenantId);
    await setModules({ recipes: false });

    expect(ids(await list())).toEqual([]);
    expect(ids(await list("", otherTenantId))).toEqual([ofOnTenant]);
    expect(await restore([ofOffTenant])).toEqual([{ id: ofOffTenant, kind: "item", status: "not_found" }]);
    expect(await stillTrashed([ofOffTenant])).toEqual([ofOffTenant]);

    await runAsSystem("test", () => handleItemTrashPurgeSweepTask(dataPool, fakeStorage()));

    expect(await stillPresent([ofOffTenant, ofOnTenant])).toEqual([ofOffTenant]);

    await setModules({ recipes: true });
    await runAsSystem("test", () => handleItemTrashPurgeSweepTask(dataPool, fakeStorage()));
    expect(await stillPresent([ofOffTenant, ofOnTenant])).toEqual([]);
  });
});

/** Whether a backend waits for a lock that a transaction of the backend `blockerPid` holds. */
async function someoneWaitsFor(blockerPid: number): Promise<boolean> {
  const { rows } = await adminPool.query<{ waiting: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS waiting",
    [blockerPid],
  );
  return rows[0]?.waiting === true;
}

/** Polls until a backend waits for a lock of `blockerPid`; `false` once `LOCK_PATIENCE_MS` ran out. */
async function waitUntilBlockedBy(blockerPid: number): Promise<boolean> {
  const deadline = Date.now() + LOCK_PATIENCE_MS;
  while (Date.now() < deadline) {
    if (await someoneWaitsFor(blockerPid)) return true;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return false;
}

/**
 * A `PATCH` that has disabled `key` and not yet committed: its transaction holds the switch row `FOR UPDATE`.
 * `commit()` ends it and settles once the change is committed.
 */
async function holdDisabling(key: AppModuleKey): Promise<{ pid: number; commit: () => Promise<void> }> {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let hold: (pid: number) => void = () => {};
  const held = new Promise<number>((resolve) => {
    hold = resolve;
  });
  const done = inTenant(() =>
    withTransaction(dataPool, async (client: PoolClient) => {
      await setAppModules(client, { [key]: false });
      const { rows } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      hold(rows[0]?.pid ?? 0);
      await gate;
    }),
  );
  const pid = await Promise.race([held, done]);
  if (typeof pid !== "number") throw new Error("The switching transaction ended before it could be held");
  return {
    pid,
    commit: async () => {
      release();
      await done;
    },
  };
}

describe("a transaction that reads the switch while a PATCH disabling the app module is open", () => {
  it("makes a restore wait for the PATCH and answer as for a missing item", async () => {
    await setModules({ recipes: true });
    const recipe = await createItem(RECIPES_MODULE_ID, "Goulash");
    await trash(recipe);
    const patch = await holdDisabling("recipes");

    const restoring = restore([recipe.id]);
    const waited = await waitUntilBlockedBy(patch.pid);
    await patch.commit();

    expect(waited).toBe(true);
    expect(await restoring).toEqual([{ id: recipe.id, kind: "item", status: "not_found" }]);
    expect(await stillTrashed([recipe.id])).toEqual([recipe.id]);
  });

  it("makes a purge wait for the PATCH and leave the item of the closed database alone", async () => {
    await setModules({ recipes: true });
    const recipe = await createItem(RECIPES_MODULE_ID, "Goulash");
    await trash(recipe);
    await pastRetention(recipe.id);
    const patch = await holdDisabling("recipes");

    const purging = inTenant(() => purgeExpiredTrash(dataPool, fakeStorage()));
    const waited = await waitUntilBlockedBy(patch.pid);
    await patch.commit();

    expect(waited).toBe(true);
    expect(await purging).toBe(0);
    expect(await stillPresent([recipe.id])).toEqual([recipe.id]);
  });

  it("makes a purge wait for the PATCH and leave a page under an item of the closed database alone", async () => {
    const { trashed } = await trashedUnderBook(pageUnder, false);
    await pastRetention(...trashed);
    const patch = await holdDisabling("books");

    const purging = inTenant(() => purgeExpiredTrash(dataPool, fakeStorage()));
    const waited = await waitUntilBlockedBy(patch.pid);
    await patch.commit();

    expect(waited).toBe(true);
    expect(await purging).toBe(0);
    expect(await stillPresent(trashed)).toEqual(trashed);
  });
});
