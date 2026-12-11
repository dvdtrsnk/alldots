import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { APP_MODULES, type AppModuleKey } from "../appModules/appModuleCatalog.js";
import { setAppModules } from "../appModules/appModulesStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { findItemsDeletedBefore } from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import type { BlobStorageWriter } from "../mail/blobStorage.js";
import { BOOKS_MODULE_ID } from "../seed/libraryModuleKeys.js";
import { RECIPES_MODULE_ID } from "../seed/recipesModuleKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getProfileAccountSummary } from "../tenancy/profileAccountSummary.js";
import { setAppModulesForTest } from "../testSupport/appModuleFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { handleItemTrashPurgeSweepTask, purgeExpiredTrash } from "../trash/purgeExpiredTrash.js";
import { createTrashItemsRouteHandler, createTrashRestoreRouteHandler } from "../trash/trashRouteHandlers.js";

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
    item: z.object({ id: z.string(), deletedAt: z.string() }).loose(),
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
        identity: { user: { locale: "en" } },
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

/** Raw SQL because the choke point stamps the transaction's `now()` and cannot trash an item in the past. */
async function pastRetention(itemId: string): Promise<void> {
  const result = await adminPool.query("UPDATE items SET deleted_at = now() - interval '31 days' WHERE id = $1", [
    itemId,
  ]);
  expect(result.rowCount).toBe(1);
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

afterAll(async () => {
  await dataPool?.end();
  await adminPool?.end();
});

describe.each(APP_MODULES)("the trash of the $key app module", ({ key, databaseModuleIds }) => {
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

describe("a trashed page hosted by an item of a disabled app module", () => {
  it("is listed with a path that leaves the host out, and with the host while the app module is on", async () => {
    await setModules({ books: true });
    const title = `Hidden book ${randomUUID()}`;
    const book = await createItem(BOOKS_MODULE_ID, title);
    const created = await inTenant(() =>
      withTransaction(dataPool, (client) =>
        createSubpageWithClient(client, { parent: { itemId: book.id }, title: "Reading notes" }, "user"),
      ),
    );
    const pageItemId = created.pages[0]?.pageItemId;
    if (!pageItemId) throw new Error("The page was not created");
    const page = await inTenant(() => chokePoint.findItemIncludingDeleted(pageItemId));
    if (!page) throw new Error("The page is missing");
    await trash({ id: pageItemId, databaseId: page.databaseId });

    const on = await list();
    expect(ids(on)).toEqual([pageItemId]);
    expect(on.items[0]?.page?.path).toEqual([{ itemId: book.id, title, trashed: false }]);

    await setModules({ books: false });
    const off = await list();
    expect(ids(off)).toEqual([pageItemId]);
    expect(off.items[0]?.page).toEqual({ title: "Reading notes", path: [] });
    expect(JSON.stringify(off)).not.toContain(title);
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
});
