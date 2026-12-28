import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { getAppModules } from "../appModules/appModulesStore.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import * as databasesStore from "../chokePoint/databasesStore.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../db/pool.js";
import { DuplicateItemError, ForbiddenError, ValidationError } from "../errors.js";
import { APP_BLOCKING_PAUSES_MODULE_ID, APP_BLOCKING_SETTINGS_MODULE_ID } from "../seed/appBlockingModuleKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import { setAppModulesForTest } from "../testSupport/appModuleFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";

const USER = { writerKind: "user" } as const;

interface AppBlockingTenant {
  tenantId: string;
  settingsDatabaseId: string;
  pausesDatabaseId: string;
  settingsItemId: string;
}

interface StoredItem {
  id: string;
  properties: Record<string, unknown>;
}

let adminPool: Pool;
let dataPool: Pool;
let tenant: AppBlockingTenant;
let other: AppBlockingTenant;

function inTenant<T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return runInTenant(tenantId, () => withTransaction(dataPool, fn));
}

async function liveItems(tenantId: string, databaseId: string): Promise<StoredItem[]> {
  return inTenant(tenantId, async (client) => {
    const { rows } = await client.query<StoredItem>(
      "SELECT id, properties FROM items WHERE database_id = $1 AND deleted_at IS NULL ORDER BY id",
      [databaseId],
    );
    return rows;
  });
}

async function seededTenant(): Promise<AppBlockingTenant> {
  const tenantId = await createTestTenant(adminPool);
  await runInTenant(tenantId, () => seedSystem(dataPool, createViewTypeRegistry()));
  const databaseId = async (moduleId: string): Promise<string> => {
    const database = await inTenant(tenantId, (client) => databasesStore.getDatabaseByModuleId(client, moduleId));
    if (!database) throw new Error(`The tenant has no ${moduleId} database`);
    return database.id;
  };
  const settingsDatabaseId = await databaseId(APP_BLOCKING_SETTINGS_MODULE_ID);
  const [settingsItem] = await liveItems(tenantId, settingsDatabaseId);
  if (!settingsItem) throw new Error("The settings item was not seeded");
  return {
    tenantId,
    settingsDatabaseId,
    pausesDatabaseId: await databaseId(APP_BLOCKING_PAUSES_MODULE_ID),
    settingsItemId: settingsItem.id,
  };
}

function writes(t: AppBlockingTenant) {
  return {
    create: (databaseId: string, properties: Record<string, unknown>) =>
      runInTenant(t.tenantId, () =>
        createChokePoint(dataPool).createItem({ databaseId, properties }, undefined, undefined, USER),
      ),
    patch: (databaseId: string, itemId: string, propertiesPatch: Record<string, unknown>) =>
      runInTenant(t.tenantId, () =>
        createChokePoint(dataPool).updateItem({ databaseId, itemId, propertiesPatch }, undefined, undefined, USER),
      ),
    trash: (databaseId: string, itemId: string) =>
      runInTenant(t.tenantId, () => createChokePoint(dataPool).softDeleteItem(databaseId, itemId, undefined, USER)),
  };
}

async function refusal(write: Promise<unknown>): Promise<unknown> {
  return write.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
}

async function expectValidationFailure(write: Promise<unknown>, field: string): Promise<void> {
  const error = await refusal(write);
  expect(error).toBeInstanceOf(ValidationError);
  expect(error).toMatchObject({ status: 400, code: "validation_failed", details: { field } });
}

async function expectModuleOff(write: Promise<unknown>): Promise<void> {
  const error = await refusal(write);
  expect(error).toBeInstanceOf(ForbiddenError);
  expect(error).toMatchObject({ status: 403, code: "app_module_disabled" });
}

const PAUSE = { appName: "Instagram", day: "2026-12-18", waitedSeconds: 0, openedTarget: false };

beforeAll(async () => {
  adminPool = getTestPool();
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
});

beforeEach(async () => {
  await resetDatabase(adminPool);
  tenant = await seededTenant();
  other = await seededTenant();
});

afterAll(async () => {
  await dataPool?.end();
  await adminPool?.end();
});

describe("app blocking seed", () => {
  it("creates two schema-locked system databases with the contract's properties", async () => {
    const { rows } = await inTenant(tenant.tenantId, (client) =>
      client.query<{ key: string; system: boolean; schema_locked: boolean; props: string[] }>(
        `SELECT d.key, d.system, d.schema_locked,
                ARRAY(SELECT p.key FROM properties p WHERE p.database_id = d.id ORDER BY p.key) AS props
           FROM databases d
          WHERE d.key LIKE 'appBlocking%'
          ORDER BY d.key`,
      ),
    );

    expect(rows).toEqual([
      {
        key: "appBlockingPauses",
        system: true,
        schema_locked: true,
        props: ["appKey", "appName", "day", "openedAt", "openedTarget", "waitedSeconds"],
      },
      {
        key: "appBlockingSettings",
        system: true,
        schema_locked: true,
        props: ["allowSkip", "landingPage", "returnMinutes", "systemActive", "waitSeconds"],
      },
    ]);
  });

  it("offers the three landing pages as the options of landingPage", async () => {
    const { rows } = await inTenant(tenant.tenantId, (client) =>
      client.query<{ config: { options: Array<{ key: string }> } }>(
        "SELECT config FROM properties WHERE database_id = $1 AND key = 'landingPage'",
        [tenant.settingsDatabaseId],
      ),
    );

    expect(rows[0]?.config.options.map((option) => option.key)).toEqual(["overview", "calendar", "journal"]);
  });

  it("seeds exactly one settings item with the defaults and no pauses", async () => {
    expect(await liveItems(tenant.tenantId, tenant.settingsDatabaseId)).toEqual([
      {
        id: tenant.settingsItemId,
        properties: { landingPage: "overview", waitSeconds: 15, returnMinutes: 0, allowSkip: true, systemActive: true },
      },
    ]);
    expect(await liveItems(tenant.tenantId, tenant.pausesDatabaseId)).toEqual([]);
  });

  it("gives a new tenant the appBlocking module row, off", async () => {
    const modules = await inTenant(tenant.tenantId, (client) => getAppModules(client));

    expect(modules.find((module) => module.key === "appBlocking")).toEqual({ key: "appBlocking", enabled: false });
  });

  it("refuses to trash the seeded settings item even while the module is on", async () => {
    await setAppModulesForTest(dataPool, tenant.tenantId, { appBlocking: true });

    const error = await refusal(writes(tenant).trash(tenant.settingsDatabaseId, tenant.settingsItemId));

    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error).toMatchObject({ status: 403, details: { field: "systemActive" } });
  });
});

describe("the settings database holds exactly one item", () => {
  it("refuses a second settings item, also while the module is on, and keeps the seeded one", async () => {
    await setAppModulesForTest(dataPool, tenant.tenantId, { appBlocking: true });

    const error = await refusal(writes(tenant).create(tenant.settingsDatabaseId, { waitSeconds: 20 }));

    expect(error).toBeInstanceOf(DuplicateItemError);
    expect((await liveItems(tenant.tenantId, tenant.settingsDatabaseId)).map((item) => item.id)).toEqual([
      tenant.settingsItemId,
    ]);
  });

  it("refuses two concurrent creators of a settings item", async () => {
    await setAppModulesForTest(dataPool, tenant.tenantId, { appBlocking: true });

    const results = await Promise.allSettled([
      writes(tenant).create(tenant.settingsDatabaseId, { waitSeconds: 20 }),
      writes(tenant).create(tenant.settingsDatabaseId, { waitSeconds: 25 }),
    ]);

    expect(results.every((result) => result.status === "rejected")).toBe(true);
    expect(await liveItems(tenant.tenantId, tenant.settingsDatabaseId)).toHaveLength(1);
  });
});

describe("app blocking writes while the app module is off", () => {
  it("refuses a settings patch, a new pause, a pause patch and a pause trash, and stores nothing", async () => {
    await setAppModulesForTest(dataPool, tenant.tenantId, { appBlocking: true });
    const pause = await writes(tenant).create(tenant.pausesDatabaseId, PAUSE);
    await setAppModulesForTest(dataPool, tenant.tenantId, { appBlocking: false });

    await expectModuleOff(writes(tenant).patch(tenant.settingsDatabaseId, tenant.settingsItemId, { waitSeconds: 30 }));
    await expectModuleOff(writes(tenant).patch(tenant.settingsDatabaseId, tenant.settingsItemId, { allowSkip: false }));
    await expectModuleOff(writes(tenant).create(tenant.pausesDatabaseId, PAUSE));
    await expectModuleOff(writes(tenant).patch(tenant.pausesDatabaseId, pause.id, { waitedSeconds: 9 }));
    await expectModuleOff(writes(tenant).trash(tenant.pausesDatabaseId, pause.id));

    expect((await liveItems(tenant.tenantId, tenant.settingsDatabaseId))[0]?.properties).toMatchObject({
      waitSeconds: 15,
      allowSkip: true,
    });
    expect((await liveItems(tenant.tenantId, tenant.pausesDatabaseId)).map((item) => item.properties)).toEqual([PAUSE]);
  });

  it("accepts the same writes once the module is switched on, and refuses again when it is switched off", async () => {
    await setAppModulesForTest(dataPool, tenant.tenantId, { appBlocking: true });

    await writes(tenant).patch(tenant.settingsDatabaseId, tenant.settingsItemId, { waitSeconds: 30 });
    const pause = await writes(tenant).create(tenant.pausesDatabaseId, PAUSE);
    await writes(tenant).patch(tenant.pausesDatabaseId, pause.id, { waitedSeconds: 12, openedTarget: true });
    await writes(tenant).trash(tenant.pausesDatabaseId, pause.id);

    await setAppModulesForTest(dataPool, tenant.tenantId, { appBlocking: false });
    await expectModuleOff(writes(tenant).create(tenant.pausesDatabaseId, PAUSE));
  });

  it("switches per tenant: another tenant that is still off stays refused", async () => {
    await setAppModulesForTest(dataPool, tenant.tenantId, { appBlocking: true });

    await writes(tenant).create(tenant.pausesDatabaseId, PAUSE);

    await expectModuleOff(writes(other).create(other.pausesDatabaseId, PAUSE));
    expect(await liveItems(other.tenantId, other.pausesDatabaseId)).toEqual([]);
  });
});

describe("app blocking settings values", () => {
  beforeEach(async () => {
    await setAppModulesForTest(dataPool, tenant.tenantId, { appBlocking: true });
  });

  it.each([
    ["landingPage overview", { landingPage: "overview" }],
    ["landingPage calendar", { landingPage: "calendar" }],
    ["landingPage journal", { landingPage: "journal" }],
    ["waitSeconds at the minimum", { waitSeconds: 5 }],
    ["waitSeconds at the maximum", { waitSeconds: 300 }],
    ["returnMinutes off", { returnMinutes: 0 }],
    ["returnMinutes one", { returnMinutes: 1 }],
    ["returnMinutes at the maximum", { returnMinutes: 720 }],
    ["allowSkip off", { allowSkip: false }],
    ["allowSkip on", { allowSkip: true }],
    ["both keys", { landingPage: "journal", waitSeconds: 60 }],
  ])("accepts %s", async (_name, patch) => {
    await writes(tenant).patch(tenant.settingsDatabaseId, tenant.settingsItemId, patch);

    expect((await liveItems(tenant.tenantId, tenant.settingsDatabaseId))[0]?.properties).toMatchObject(patch);
  });

  it.each([
    ["landingPage outside the options", "landingPage", "inbox"],
    ["landingPage as a number", "landingPage", 1],
    ["waitSeconds below the minimum", "waitSeconds", 4],
    ["waitSeconds above the maximum", "waitSeconds", 301],
    ["waitSeconds fractional", "waitSeconds", 15.5],
    ["waitSeconds as text", "waitSeconds", "15"],
    ["waitSeconds null", "waitSeconds", null],
    ["returnMinutes negative", "returnMinutes", -1],
    ["returnMinutes above the maximum", "returnMinutes", 721],
    ["returnMinutes fractional", "returnMinutes", 1.5],
    ["returnMinutes as text", "returnMinutes", "5"],
    ["returnMinutes null", "returnMinutes", null],
    ["allowSkip as text", "allowSkip", "yes"],
    ["allowSkip as a number", "allowSkip", 1],
    ["allowSkip null", "allowSkip", null],
  ])("refuses %s and keeps the stored value", async (_name, field, value) => {
    await expectValidationFailure(
      writes(tenant).patch(tenant.settingsDatabaseId, tenant.settingsItemId, { [field]: value }),
      field,
    );

    expect((await liveItems(tenant.tenantId, tenant.settingsDatabaseId))[0]?.properties).toMatchObject({
      landingPage: "overview",
      waitSeconds: 15,
      returnMinutes: 0,
      allowSkip: true,
    });
  });
});

describe("app blocking pause values", () => {
  beforeEach(async () => {
    await setAppModulesForTest(dataPool, tenant.tenantId, { appBlocking: true });
  });

  it.each([
    ["a started pause without an outcome", { appName: "TikTok", day: "2026-12-18" }],
    ["a resisted pause", PAUSE],
    ["a pause with its app key", { ...PAUSE, appKey: "com.burbn.instagram" }],
    ["an app key at the length cap", { ...PAUSE, appKey: "k".repeat(200) }],
  ])("accepts %s", async (_name, properties) => {
    await writes(tenant).create(tenant.pausesDatabaseId, properties);

    expect((await liveItems(tenant.tenantId, tenant.pausesDatabaseId)).map((item) => item.properties)).toEqual([
      properties,
    ]);
  });

  it.each([
    ["no appName", { ...PAUSE, appName: undefined }, "appName"],
    ["a blank appName", { ...PAUSE, appName: "   " }, "appName"],
    ["no day", { ...PAUSE, day: undefined }, "day"],
    ["a day that is not a calendar date", { ...PAUSE, day: "2026-02-30" }, "day"],
    ["a day with a time", { ...PAUSE, day: "2026-12-18T10:00" }, "day"],
    ["negative waitedSeconds", { ...PAUSE, waitedSeconds: -1 }, "waitedSeconds"],
    ["waitedSeconds above a day", { ...PAUSE, waitedSeconds: 86401 }, "waitedSeconds"],
    ["fractional waitedSeconds", { ...PAUSE, waitedSeconds: 1.5 }, "waitedSeconds"],
    ["openedTarget as text", { ...PAUSE, openedTarget: "yes" }, "openedTarget"],
    ["a blank appKey", { ...PAUSE, appKey: "  " }, "appKey"],
    ["an appKey as a number", { ...PAUSE, appKey: 7 }, "appKey"],
    ["an appKey above the length cap", { ...PAUSE, appKey: "k".repeat(201) }, "appKey"],
  ])("refuses %s on create and stores nothing", async (_name, properties, field) => {
    const defined = Object.fromEntries(Object.entries(properties).filter(([, value]) => value !== undefined));

    await expectValidationFailure(writes(tenant).create(tenant.pausesDatabaseId, defined), field);

    expect(await liveItems(tenant.tenantId, tenant.pausesDatabaseId)).toEqual([]);
  });

  it("ends a pause with a patch of its outcome, judging the patch against the stored row", async () => {
    const pause = await writes(tenant).create(tenant.pausesDatabaseId, { appName: "TikTok", day: "2026-12-18" });

    await writes(tenant).patch(tenant.pausesDatabaseId, pause.id, { waitedSeconds: 15, openedTarget: false });
    await expectValidationFailure(
      writes(tenant).patch(tenant.pausesDatabaseId, pause.id, { waitedSeconds: 86401 }),
      "waitedSeconds",
    );
    await expectValidationFailure(writes(tenant).patch(tenant.pausesDatabaseId, pause.id, { appName: "" }), "appName");

    expect((await liveItems(tenant.tenantId, tenant.pausesDatabaseId))[0]?.properties).toEqual({
      appName: "TikTok",
      day: "2026-12-18",
      waitedSeconds: 15,
      openedTarget: false,
    });
  });
});

describe("app blocking openedAt", () => {
  beforeEach(async () => {
    await setAppModulesForTest(dataPool, tenant.tenantId, { appBlocking: true });
  });

  async function storedPause(t: AppBlockingTenant): Promise<StoredItem> {
    const [pause] = await liveItems(t.tenantId, t.pausesDatabaseId);
    if (!pause) throw new Error("No pause was stored");
    return pause;
  }

  it("stamps the server time when a pause is ended as opened, and keeps the first stamp on a later patch", async () => {
    const before = Date.now();
    const pause = await writes(tenant).create(tenant.pausesDatabaseId, { appName: "TikTok", day: "2026-12-18" });
    expect((await storedPause(tenant)).properties).not.toHaveProperty("openedAt");

    await writes(tenant).patch(tenant.pausesDatabaseId, pause.id, { waitedSeconds: 15, openedTarget: true });
    const stamp = (await storedPause(tenant)).properties.openedAt;
    expect(typeof stamp).toBe("string");
    expect(Date.parse(String(stamp))).toBeGreaterThanOrEqual(before);
    expect(Date.parse(String(stamp))).toBeLessThanOrEqual(Date.now());

    await writes(tenant).patch(tenant.pausesDatabaseId, pause.id, { waitedSeconds: 16 });
    await writes(tenant).patch(tenant.pausesDatabaseId, pause.id, { openedTarget: true });
    expect((await storedPause(tenant)).properties.openedAt).toBe(stamp);
  });

  it("stamps a pause created already opened", async () => {
    await writes(tenant).create(tenant.pausesDatabaseId, { ...PAUSE, openedTarget: true });

    expect(typeof (await storedPause(tenant)).properties.openedAt).toBe("string");
  });

  it("does not stamp a pause that ended as resisted", async () => {
    const pause = await writes(tenant).create(tenant.pausesDatabaseId, { appName: "TikTok", day: "2026-12-18" });

    await writes(tenant).patch(tenant.pausesDatabaseId, pause.id, { waitedSeconds: 15, openedTarget: false });

    expect((await storedPause(tenant)).properties).not.toHaveProperty("openedAt");
  });

  it("refuses a client that writes openedAt itself", async () => {
    const pause = await writes(tenant).create(tenant.pausesDatabaseId, PAUSE);

    const error = await refusal(
      writes(tenant).patch(tenant.pausesDatabaseId, pause.id, { openedAt: "2026-12-18T10:00:00.000Z" }),
    );

    expect(error).toBeInstanceOf(ForbiddenError);
    expect((await storedPause(tenant)).properties).not.toHaveProperty("openedAt");
  });

  it("stamps per tenant and leaves another tenant's pauses alone", async () => {
    await setAppModulesForTest(dataPool, other.tenantId, { appBlocking: true });
    await writes(tenant).create(tenant.pausesDatabaseId, { ...PAUSE, appKey: "a", openedTarget: true });

    expect(await liveItems(other.tenantId, other.pausesDatabaseId)).toEqual([]);
    expect(typeof (await storedPause(tenant)).properties.openedAt).toBe("string");
  });
});
