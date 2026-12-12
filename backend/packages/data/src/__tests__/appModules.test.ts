import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { APP_MODULES } from "../appModules/appModuleCatalog.js";
import { createGetAppModulesRouteHandler, createPatchAppModulesRouteHandler } from "../appModules/appModulesRoutes.js";
import { getAppModules, seedAppModules, setAppModules, type AppModulesPatch } from "../appModules/appModulesStore.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { ValidationError } from "../errors.js";
import { setInvalidationHook, type InvalidationEvent } from "../realtimeHook.js";
import { seedSystem } from "../seed/seedSystem.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { getTestPool, resetDatabase } from "../testSupport/testDb.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTenantZeroId,
  withTenantTransaction,
} from "../testSupport/tenantFixtures.js";

// Row-level security is asserted on the runtime-role pool with two tenants; the admin pool only reads and breaks rows.
let adminPool: Pool;
let runtimePool: Pool;
let events: InvalidationEvent[];

const ALL_OFF = [
  { key: "books", enabled: false },
  { key: "movies", enabled: false },
  { key: "recipes", enabled: false },
  { key: "transcripts", enabled: false },
];

beforeAll(async () => {
  adminPool = getTestPool();
  runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
});

beforeEach(async () => {
  await resetDatabase(adminPool);
  events = [];
  setInvalidationHook((event) => events.push(event));
});

afterEach(() => {
  setInvalidationHook(() => {});
});

afterAll(async () => {
  await runtimePool?.end();
  await adminPool?.end();
});

function seedTenant(tenantId: string): Promise<unknown> {
  return runInTenant(tenantId, () => seedSystem(runtimePool));
}

function getAppModulesRoute(tenantId: string) {
  return runInTenant(tenantId, () => createGetAppModulesRouteHandler(runtimePool)());
}

function patchAppModulesRoute(tenantId: string, body: unknown) {
  return runInTenant(tenantId, () => createPatchAppModulesRouteHandler(runtimePool)({ body }));
}

function inTenantTransaction<T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return runInTenant(tenantId, () => withTenantTransaction(runtimePool, tenantId, fn));
}

interface StoredRow {
  module_key: string;
  enabled: boolean;
  updated_at: Date;
}

async function storedRows(tenantId: string): Promise<StoredRow[]> {
  const { rows } = await adminPool.query<StoredRow>(
    "SELECT module_key, enabled, updated_at FROM tenant_app_modules WHERE tenant_id = $1 ORDER BY module_key",
    [tenantId],
  );
  return rows;
}

async function databaseIdOf(tenantId: string, moduleId: string): Promise<string> {
  const database = await runInTenant(tenantId, () =>
    withTransaction(runtimePool, (client) => getDatabaseByModuleId(client, moduleId)),
  );
  if (!database) throw new Error(`The ${moduleId} database was not seeded`);
  return database.id;
}

describe("app modules", () => {
  it("lists books, movies, recipes and transcripts in that order, each owning the database of the same module id", () => {
    expect(APP_MODULES).toEqual([
      { key: "books", databaseModuleIds: ["books"] },
      { key: "movies", databaseModuleIds: ["movies"] },
      { key: "recipes", databaseModuleIds: ["recipes"] },
      { key: "transcripts", databaseModuleIds: ["transcripts"] },
    ]);
  });

  describe("provisioning", () => {
    it("starts a provisioned tenant with one row per catalog key, all off, and answers them in catalog order", async () => {
      const tenant = await createTestTenant(adminPool, { status: "provisioning" });
      await expect(provisionTenant(runtimePool, tenant)).resolves.toBe("created");

      const answer = await getAppModulesRoute(tenant);

      expect(answer).toEqual({ status: 200, body: { modules: ALL_OFF } });
      expect((await storedRows(tenant)).map((row) => ({ key: row.module_key, enabled: row.enabled }))).toEqual(ALL_OFF);
    });

    it("keeps one row per catalog key and the stored values when the seed runs twice", async () => {
      const tenant = getTenantZeroId();
      await seedTenant(tenant);
      await patchAppModulesRoute(tenant, { modules: { movies: true } });

      await expect(provisionTenant(runtimePool, tenant)).resolves.toBe("already-provisioned");
      await runInTenant(tenant, () => withTransaction(runtimePool, (client) => seedAppModules(client)));

      expect((await storedRows(tenant)).map((row) => [row.module_key, row.enabled])).toEqual([
        ["books", false],
        ["movies", true],
        ["recipes", false],
        ["transcripts", false],
      ]);
    });

    it("reports a catalog key without a row as off, and a PATCH that names it inserts the row", async () => {
      const tenant = getTenantZeroId();
      await seedTenant(tenant);
      await adminPool.query("DELETE FROM tenant_app_modules WHERE module_key = 'movies'");

      expect((await getAppModulesRoute(tenant)).body).toEqual({ modules: ALL_OFF });

      const patched = await patchAppModulesRoute(tenant, { modules: { movies: true } });

      expect(patched.body).toEqual({
        modules: [
          { key: "books", enabled: false },
          { key: "movies", enabled: true },
          { key: "recipes", enabled: false },
          { key: "transcripts", enabled: false },
        ],
      });
      expect((await storedRows(tenant)).map((row) => row.module_key)).toEqual([
        "books",
        "movies",
        "recipes",
        "transcripts",
      ]);
    });
  });

  describe("PATCH and GET", () => {
    it("changes only the named app module and answers the same body to a following GET", async () => {
      const tenant = getTenantZeroId();
      await seedTenant(tenant);
      const before = await storedRows(tenant);

      const patched = await patchAppModulesRoute(tenant, { modules: { books: true } });

      expect(patched).toEqual({
        status: 200,
        body: {
          modules: [
            { key: "books", enabled: true },
            { key: "movies", enabled: false },
            { key: "recipes", enabled: false },
            { key: "transcripts", enabled: false },
          ],
        },
      });
      expect(await getAppModulesRoute(tenant)).toEqual(patched);
      const after = await storedRows(tenant);
      expect(after.find((row) => row.module_key === "books")?.updated_at.getTime()).toBeGreaterThan(
        before.find((row) => row.module_key === "books")?.updated_at.getTime() ?? Infinity,
      );
      for (const key of ["movies", "recipes", "transcripts"]) {
        expect(after.find((row) => row.module_key === key)).toEqual(before.find((row) => row.module_key === key));
      }
    });

    it("switches several app modules in one request and switches one back off", async () => {
      const tenant = getTenantZeroId();
      await seedTenant(tenant);

      const both = await patchAppModulesRoute(tenant, { modules: { recipes: true, books: true } });
      expect(both.body).toEqual({
        modules: [
          { key: "books", enabled: true },
          { key: "movies", enabled: false },
          { key: "recipes", enabled: true },
          { key: "transcripts", enabled: false },
        ],
      });

      const off = await patchAppModulesRoute(tenant, { modules: { books: false } });
      expect(off.body).toEqual({
        modules: [
          { key: "books", enabled: false },
          { key: "movies", enabled: false },
          { key: "recipes", enabled: true },
          { key: "transcripts", enabled: false },
        ],
      });
    });

    it.each<[string, unknown, string]>([
      ["an unknown app module", { modules: { journal: true } }, "modules"],
      ["an unknown app module next to a valid one", { modules: { books: true, journal: true } }, "modules"],
      ["a key that only differs in case", { modules: { Books: true } }, "modules"],
      ["a non-boolean value", { modules: { books: "yes" } }, "modules.books"],
      ["a number as value", { modules: { movies: 1 } }, "modules.movies"],
      ["a null value", { modules: { recipes: null } }, "modules.recipes"],
      ["a non-boolean value next to a valid one", { modules: { books: true, movies: "on" } }, "modules.movies"],
      ["an empty modules object", { modules: {} }, "modules"],
      ["modules as an array", { modules: ["books"] }, "modules"],
      ["modules as null", { modules: null }, "modules"],
      ["modules as a string", { modules: "books" }, "modules"],
      ["a missing modules object", {}, "modules"],
      ["an extra top-level field", { modules: { books: true }, mode: "all" }, "body"],
      ["a top-level app module key instead of modules", { books: true }, "body"],
    ])("refuses %s with a 400 naming the field and writes nothing", async (_name, body, field) => {
      const tenant = getTenantZeroId();
      await seedTenant(tenant);
      const before = await storedRows(tenant);

      await expect(patchAppModulesRoute(tenant, body)).rejects.toMatchObject({
        status: 400,
        code: "validation_failed",
        details: { field },
      });

      expect(await storedRows(tenant)).toEqual(before);
      expect(events).toEqual([]);
    });

    it.each([null, [], "modules", 5, undefined])("refuses the body %j that is not a JSON object", async (body) => {
      const tenant = getTenantZeroId();
      await seedTenant(tenant);
      const before = await storedRows(tenant);

      await expect(patchAppModulesRoute(tenant, body)).rejects.toBeInstanceOf(ValidationError);

      expect(await storedRows(tenant)).toEqual(before);
    });

    it("omits an unknown key from the validation error", async () => {
      const tenant = getTenantZeroId();
      await seedTenant(tenant);
      const key = "private-key-sentinel";

      const failure = await patchAppModulesRoute(tenant, { modules: { [key]: true } }).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ValidationError);
      if (!(failure instanceof ValidationError)) throw new Error("Expected a validation error");
      expect(`${failure.message} ${JSON.stringify(failure.details)}`).not.toContain(key);
    });
  });

  describe("tenant isolation", () => {
    it("lets each tenant read and change only its own rows, and refuses a row written for another tenant", async () => {
      const tenantA = getTenantZeroId();
      const tenantB = await createTestTenant(adminPool);
      await seedTenant(tenantA);
      await seedTenant(tenantB);

      await patchAppModulesRoute(tenantA, { modules: { books: true, recipes: true } });
      expect((await getAppModulesRoute(tenantB)).body).toEqual({ modules: ALL_OFF });

      await patchAppModulesRoute(tenantB, { modules: { movies: true } });
      expect((await getAppModulesRoute(tenantA)).body).toEqual({
        modules: [
          { key: "books", enabled: true },
          { key: "movies", enabled: false },
          { key: "recipes", enabled: true },
          { key: "transcripts", enabled: false },
        ],
      });
      expect((await getAppModulesRoute(tenantB)).body).toEqual({
        modules: [
          { key: "books", enabled: false },
          { key: "movies", enabled: true },
          { key: "recipes", enabled: false },
          { key: "transcripts", enabled: false },
        ],
      });

      const seenByB = await inTenantTransaction(tenantB, (client) =>
        client.query<{ tenant_id: string }>("SELECT tenant_id FROM tenant_app_modules"),
      );
      expect(seenByB.rows.map((row) => row.tenant_id)).toEqual([tenantB, tenantB, tenantB, tenantB]);
      await expect(
        inTenantTransaction(tenantB, (client) =>
          client.query("UPDATE tenant_app_modules SET enabled = false WHERE tenant_id = $1", [tenantA]),
        ),
      ).resolves.toMatchObject({ rowCount: 0 });
      await expect(
        inTenantTransaction(tenantB, (client) =>
          client.query("INSERT INTO tenant_app_modules (tenant_id, module_key, enabled) VALUES ($1, 'books', true)", [
            tenantA,
          ]),
        ),
      ).rejects.toMatchObject({ code: "42501" });
      expect((await storedRows(tenantA)).map((row) => [row.module_key, row.enabled])).toEqual([
        ["books", true],
        ["movies", false],
        ["recipes", true],
        ["transcripts", false],
      ]);
    });
  });

  describe("realtime invalidations", () => {
    it("announces a committed change once as appModules and overview, plus a schema invalidation for the database of the changed app module", async () => {
      const tenant = getTenantZeroId();
      await seedTenant(tenant);
      const booksDatabaseId = await databaseIdOf(tenant, "books");

      await patchAppModulesRoute(tenant, { modules: { books: true } });

      expect(events).toHaveLength(3);
      expect(events).toEqual(
        expect.arrayContaining([
          { scope: "appModules" },
          { scope: "overview" },
          { scope: "schema", databaseId: booksDatabaseId, appModuleSwitch: true },
        ]),
      );
    });

    it("sends one schema invalidation per changed app module and none for an app module the call left as it was", async () => {
      const tenant = getTenantZeroId();
      await seedTenant(tenant);
      await patchAppModulesRoute(tenant, { modules: { movies: true } });
      events.length = 0;

      await patchAppModulesRoute(tenant, { modules: { books: true, movies: true, recipes: true } });

      const schemaIds = events.flatMap((event) => (event.scope === "schema" ? [event.databaseId] : []));
      expect([...schemaIds].sort()).toEqual(
        [await databaseIdOf(tenant, "books"), await databaseIdOf(tenant, "recipes")].sort(),
      );
      expect(events.filter((event) => event.scope === "appModules")).toHaveLength(1);
      expect(events.filter((event) => event.scope === "overview")).toHaveLength(1);
    });

    it("announces a change back off the same way", async () => {
      const tenant = getTenantZeroId();
      await seedTenant(tenant);
      await patchAppModulesRoute(tenant, { modules: { recipes: true } });
      events.length = 0;

      await patchAppModulesRoute(tenant, { modules: { recipes: false } });

      expect(events).toHaveLength(3);
      expect(events).toContainEqual({
        scope: "schema",
        databaseId: await databaseIdOf(tenant, "recipes"),
        appModuleSwitch: true,
      });
    });

    it("announces nothing for a PATCH that changes no value, a missing row set to off included", async () => {
      const tenant = getTenantZeroId();
      await seedTenant(tenant);
      await adminPool.query("DELETE FROM tenant_app_modules WHERE module_key = 'recipes'");
      await patchAppModulesRoute(tenant, { modules: { movies: true } });
      events.length = 0;

      await patchAppModulesRoute(tenant, { modules: { books: false, movies: true, recipes: false } });

      expect(events).toEqual([]);
      expect((await getAppModulesRoute(tenant)).body).toEqual({
        modules: [
          { key: "books", enabled: false },
          { key: "movies", enabled: true },
          { key: "recipes", enabled: false },
          { key: "transcripts", enabled: false },
        ],
      });
    });

    it("announces nothing before the commit, and nothing at all when the transaction rolls back", async () => {
      const tenant = getTenantZeroId();
      await seedTenant(tenant);

      await expect(
        runInTenant(tenant, () =>
          withTransaction(runtimePool, async (client) => {
            await setAppModules(client, { books: true });
            expect(events).toEqual([]);
            throw new Error("force rollback");
          }),
        ),
      ).rejects.toThrow("force rollback");

      expect(events).toEqual([]);
      expect((await getAppModulesRoute(tenant)).body).toEqual({ modules: ALL_OFF });
    });
  });

  describe("concurrent changes", () => {
    // A row that is not there has nothing to lock, so a missing row is a case of its own: the second change must still
    // compare against what the first one committed.
    it.each([
      { row: "seeded", first: true, second: true, announced: 1, finalEnabled: true },
      { row: "seeded", first: true, second: false, announced: 2, finalEnabled: false },
      { row: "missing", first: true, second: true, announced: 1, finalEnabled: true },
      { row: "missing", first: true, second: false, announced: 2, finalEnabled: false },
    ])(
      "makes a second change of an app module with a $row row wait for the first (books $first, then $second) and announces the $announced flip(s) that happened",
      async ({ row, first, second, announced, finalEnabled }) => {
        const tenant = getTenantZeroId();
        await seedTenant(tenant);
        if (row === "missing") await adminPool.query("DELETE FROM tenant_app_modules WHERE module_key = 'books'");
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        let firstWrote: () => void = () => {};
        const written = new Promise<void>((resolve) => {
          firstWrote = resolve;
        });

        const firstChange = runInTenant(tenant, () =>
          withTransaction(runtimePool, async (client) => {
            await setAppModules(client, { books: first });
            firstWrote();
            await gate;
          }),
        );
        await written;
        const secondChange = runInTenant(tenant, () =>
          withTransaction(runtimePool, (client) => setAppModules(client, { books: second })),
        );

        // The second change cannot finish while the first has not committed.
        const outcome = await Promise.race([
          secondChange.then(() => "finished"),
          new Promise((r) => setTimeout(r, 250, "waiting")),
        ]);
        expect(outcome).toBe("waiting");
        release();
        await Promise.all([firstChange, secondChange]);

        // Each announced flip is the appModules, overview and schema invalidations of the Books database.
        expect(events.filter((event) => event.scope === "appModules")).toHaveLength(announced);
        expect(events).toHaveLength(announced * 3);
        expect((await getAppModulesRoute(tenant)).body).toEqual({
          modules: [
            { key: "books", enabled: finalEnabled },
            { key: "movies", enabled: false },
            { key: "recipes", enabled: false },
            { key: "transcripts", enabled: false },
          ],
        });
      },
    );

    // The overlapping changes above cannot catch a missing row lock on a seeded row: the insert of a named key waits
    // for a concurrent update of its row anyway. A writer that holds the lock before it writes can only be built here.
    it("compares a change with the value a writer committed after it took the row lock, not with the value it read while waiting", async () => {
      const tenant = getTenantZeroId();
      await seedTenant(tenant);
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked: () => void = () => {};
      const lockTaken = new Promise<void>((resolve) => {
        locked = resolve;
      });

      const holder = inTenantTransaction(tenant, async (client) => {
        await client.query("SELECT 1 FROM tenant_app_modules WHERE module_key = 'books' FOR UPDATE");
        locked();
        await gate;
        await client.query("UPDATE tenant_app_modules SET enabled = true WHERE module_key = 'books'");
      });
      await lockTaken;
      const change = patchAppModulesRoute(tenant, { modules: { books: true } });

      const outcome = await Promise.race([
        change.then(() => "finished"),
        new Promise((r) => setTimeout(r, 250, "waiting")),
      ]);
      expect(outcome).toBe("waiting");
      release();
      await Promise.all([holder, change]);

      // The PATCH found books already on, so it flipped nothing and announces nothing.
      expect(events).toEqual([]);
      expect((await getAppModulesRoute(tenant)).body).toEqual({
        modules: [
          { key: "books", enabled: true },
          { key: "movies", enabled: false },
          { key: "recipes", enabled: false },
          { key: "transcripts", enabled: false },
        ],
      });
    });
  });

  describe("store", () => {
    it("takes a partial map, leaves the other rows alone and returns the state after the write", async () => {
      const tenant = getTenantZeroId();
      await seedTenant(tenant);
      const patch: AppModulesPatch = { movies: true };

      const state = await runInTenant(tenant, () =>
        withTransaction(runtimePool, (client) => setAppModules(client, patch)),
      );

      expect(state).toEqual([
        { key: "books", enabled: false },
        { key: "movies", enabled: true },
        { key: "recipes", enabled: false },
        { key: "transcripts", enabled: false },
      ]);
      expect(await runInTenant(tenant, () => getAppModules(runtimePool))).toEqual(state);
    });

    it("writes nothing and announces nothing for an empty map", async () => {
      const tenant = getTenantZeroId();
      await seedTenant(tenant);
      const before = await storedRows(tenant);

      const state = await runInTenant(tenant, () =>
        withTransaction(runtimePool, (client) => setAppModules(client, {})),
      );

      expect(state).toEqual(ALL_OFF);
      expect(await storedRows(tenant)).toEqual(before);
      expect(events).toEqual([]);
    });
  });
});
