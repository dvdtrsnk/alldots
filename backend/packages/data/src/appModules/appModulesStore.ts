import type { PoolClient } from "pg";
import { getDatabasesByModuleIds } from "../chokePoint/databasesStore.js";
import { requireAffectedRows, runAfterCommit, type Queryable } from "../db/pool.js";
import { notifyInvalidation } from "../realtimeHook.js";
import { APP_MODULES, type AppModuleKey } from "./appModuleCatalog.js";

export interface AppModuleState {
  key: AppModuleKey;
  enabled: boolean;
}

export type AppModulesPatch = Partial<Record<AppModuleKey, boolean>>;

interface AppModuleDbRow {
  module_key: string;
  enabled: boolean;
}

/** Every catalog key in catalog order. A key without a row is off. */
export async function getAppModules(client: Queryable): Promise<AppModuleState[]> {
  const { rows } = await client.query<AppModuleDbRow>("SELECT module_key, enabled FROM tenant_app_modules");
  const stored = new Map(rows.map((row) => [row.module_key, row.enabled]));
  return APP_MODULES.map(({ key }) => ({ key, enabled: stored.get(key) ?? false }));
}

/** One row per catalog key, off. An existing row keeps its value. */
export async function seedAppModules(client: PoolClient): Promise<void> {
  await client.query(
    `INSERT INTO tenant_app_modules (module_key, enabled)
     SELECT catalog.module_key, false FROM unnest($1::text[]) AS catalog(module_key)
     ON CONFLICT (tenant_id, module_key) DO NOTHING`,
    [APP_MODULES.map(({ key }) => key)],
  );
}

/**
 * Upserts the named app modules in the caller's transaction and returns the state after the write. The named rows
 * are locked first, so the value compared against is the one this call overwrites. After commit, a call that
 * changed a value announces it once (`appModules`, `overview`) and sends one `schema` invalidation per database of
 * each changed app module; a call that changes nothing, or whose transaction rolls back, announces nothing.
 */
export async function setAppModules(client: PoolClient, patch: AppModulesPatch): Promise<AppModuleState[]> {
  const named: { key: AppModuleKey; databaseModuleIds: readonly string[]; enabled: boolean }[] = [];
  for (const appModule of APP_MODULES) {
    const enabled = patch[appModule.key];
    if (enabled !== undefined) named.push({ ...appModule, enabled });
  }
  if (named.length === 0) return getAppModules(client);

  const { rows: previousRows } = await client.query<AppModuleDbRow>(
    "SELECT module_key, enabled FROM tenant_app_modules WHERE module_key = ANY($1::text[]) ORDER BY module_key FOR UPDATE",
    [named.map(({ key }) => key)],
  );
  const previous = new Map(previousRows.map((row) => [row.module_key, row.enabled]));

  const upsert = await client.query(
    `INSERT INTO tenant_app_modules (module_key, enabled)
     SELECT patch.module_key, patch.enabled FROM unnest($1::text[], $2::boolean[]) AS patch(module_key, enabled)
     ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`,
    [named.map(({ key }) => key), named.map(({ enabled }) => enabled)],
  );
  requireAffectedRows(upsert, "app modules upsert");

  const changed = named.filter(({ key, enabled }) => (previous.get(key) ?? false) !== enabled);
  if (changed.length > 0) {
    const databases = await getDatabasesByModuleIds(
      client,
      changed.flatMap(({ databaseModuleIds }) => databaseModuleIds),
    );
    const databaseIds = [...databases.values()].map((database) => database.id);
    runAfterCommit(client, () => {
      notifyInvalidation({ scope: "appModules" });
      notifyInvalidation({ scope: "overview" });
      for (const databaseId of databaseIds) notifyInvalidation({ scope: "schema", databaseId });
    });
  }
  return getAppModules(client);
}
