import type { PoolClient } from "pg";
import * as databasesStore from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import * as viewsStore from "../chokePoint/viewsStore.js";
import type { ViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { requireAffectedRows } from "../db/pool.js";
import { APP_BLOCKING_DATABASE_DESCRIPTORS } from "../appBlocking/appBlockingModuleManifest.js";
import {
  APP_BLOCKING_DEFAULT_ALLOW_SKIP,
  APP_BLOCKING_DEFAULT_LANDING_PAGE,
  APP_BLOCKING_DEFAULT_RETURN_MINUTES,
  APP_BLOCKING_DEFAULT_WAIT_SECONDS,
  APP_BLOCKING_LANDING_PAGES,
  APP_BLOCKING_PAUSES_MODULE_ID,
} from "./appBlockingModuleKeys.js";
import { createProps, selectConfig, type PropSpec } from "./propSpecs.js";

const SETTINGS_PROPERTIES: readonly PropSpec[] = [
  { key: "landingPage", type: "select", owner: "user", config: selectConfig(APP_BLOCKING_LANDING_PAGES) },
  { key: "waitSeconds", type: "number", owner: "user" },
  { key: "returnMinutes", type: "number", owner: "user" },
  { key: "allowSkip", type: "checkbox", owner: "user" },
  // True on the seeded settings item, which `chokePoint/itemTrash.ts` therefore refuses to delete.
  { key: "systemActive", type: "checkbox", owner: "system", locked: true },
];

/**
 * `day` is the local calendar day the pause started, `YYYY-MM-DD`; `openedTarget` false means the person resisted;
 * `appKey` is the stable key of the app (a catalog app's bundle id, otherwise the client's normalised name);
 * `openedAt` is the server time at which `openedTarget` became true.
 */
const PAUSE_PROPERTIES: readonly PropSpec[] = [
  { key: "appName", type: "title", owner: "user" },
  { key: "appKey", type: "text", owner: "user" },
  { key: "day", type: "date", owner: "user" },
  { key: "waitedSeconds", type: "number", owner: "user" },
  { key: "openedTarget", type: "checkbox", owner: "user" },
  {
    key: "openedAt",
    type: "date",
    owner: "system",
    ownerProcess: APP_BLOCKING_PAUSES_MODULE_ID,
    config: { includeTime: true },
  },
];

async function createAppBlockingDatabase(
  client: PoolClient,
  descriptor: { key: string; name: string },
  properties: readonly PropSpec[],
  ownerProjectItemId: string,
  viewTypeRegistry: ViewTypeRegistry,
): Promise<string> {
  const database = await databasesStore.createDatabase(client, {
    name: null,
    key: descriptor.key,
    system: true,
    ownerModuleId: descriptor.key,
    ownerProjectItemId,
  });
  await createProps(client, database.id, properties);
  await viewsStore.createView(
    client,
    { databaseId: database.id, type: "table", name: descriptor.name, isDefault: true, createdBy: "system" },
    viewTypeRegistry,
  );
  return database.id;
}

/**
 * Seeds the app blocking module into the caller's transaction: the "App blocking" system project;
 * `appBlockingSettings` and `appBlockingPauses` with properties and a `table` view; the schema locks; and the one
 * settings item holding the defaults. No pauses.
 *
 * Not idempotent: `seedSystem` calls it once per new tenant.
 */
export async function seedAppBlockingModuleInTransaction(
  client: PoolClient,
  projectsDatabaseId: string,
  viewTypeRegistry: ViewTypeRegistry,
): Promise<void> {
  const project = await itemsStore.insertItem(client, {
    databaseId: projectsDatabaseId,
    properties: { name: "App blocking", systemActive: true },
  });
  const create = (descriptor: { key: string; name: string }, properties: readonly PropSpec[]) =>
    createAppBlockingDatabase(client, descriptor, properties, project.id, viewTypeRegistry);
  const settingsId = await create(APP_BLOCKING_DATABASE_DESCRIPTORS.settings, SETTINGS_PROPERTIES);
  const pausesId = await create(APP_BLOCKING_DATABASE_DESCRIPTORS.pauses, PAUSE_PROPERTIES);
  for (const databaseId of [settingsId, pausesId]) {
    requireAffectedRows(
      await client.query("UPDATE databases SET schema_locked = true WHERE id = $1", [databaseId]),
      "app blocking schema lock",
    );
  }

  await itemsStore.insertItem(client, {
    databaseId: settingsId,
    properties: {
      landingPage: APP_BLOCKING_DEFAULT_LANDING_PAGE,
      waitSeconds: APP_BLOCKING_DEFAULT_WAIT_SECONDS,
      returnMinutes: APP_BLOCKING_DEFAULT_RETURN_MINUTES,
      allowSkip: APP_BLOCKING_DEFAULT_ALLOW_SKIP,
      systemActive: true,
    },
  });
}
