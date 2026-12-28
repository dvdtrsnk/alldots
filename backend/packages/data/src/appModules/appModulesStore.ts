import type { PoolClient } from "pg";
import { getTenantOwnerUserId } from "../auth/usersStore.js";
import { ForbiddenError } from "../errors.js";
import { getDatabasesByModuleIds } from "../chokePoint/databasesStore.js";
import { requireAffectedRows, runAfterCommit, type Queryable } from "../db/pool.js";
import { publishBadgeCountsInvalidation } from "../notifications/notificationInvalidation.js";
import { enqueueBadgeRefresh } from "../push/badgeRefreshEnqueue.js";
import { enqueueTranscriptPeopleLastContactRecompute } from "../people/lastContact.js";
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

/** Whether the app module is on; a key without a row is off. */
export async function isAppModuleEnabled(client: Queryable, key: AppModuleKey): Promise<boolean> {
  const { rows } = await client.query<{ enabled: boolean }>(
    "SELECT enabled FROM tenant_app_modules WHERE module_key = $1",
    [key],
  );
  return rows[0]?.enabled === true;
}

/**
 * Refuses with 403 `app_module_disabled` while the app module is off. The switch row is read `FOR SHARE`, so a
 * `PATCH /api/app-modules` that switches it off waits for the caller's transaction instead of overtaking it.
 */
export async function requireAppModuleOn(client: PoolClient, key: AppModuleKey): Promise<void> {
  const { rows } = await client.query<{ enabled: boolean }>(
    "SELECT enabled FROM tenant_app_modules WHERE module_key = $1 FOR SHARE",
    [key],
  );
  if (rows[0]?.enabled !== true) {
    throw new ForbiddenError(`App module ${key} is switched off`, { field: "appModule" }, "app_module_disabled");
  }
}

/** One row per catalog key, off unless `enabled` names it. An existing row keeps its value. */
export async function seedAppModules(client: PoolClient, enabled: readonly AppModuleKey[] = []): Promise<void> {
  await client.query(
    `INSERT INTO tenant_app_modules (module_key, enabled)
     SELECT catalog.module_key, catalog.module_key = ANY($2::text[]) FROM unnest($1::text[]) AS catalog(module_key)
     ON CONFLICT (tenant_id, module_key) DO NOTHING`,
    [APP_MODULES.map(({ key }) => key), enabled],
  );
}

/**
 * Writes the named app modules in the caller's transaction and returns the state after the write. A named key
 * without a row gets one, off, before anything is read: that insert waits for a concurrent insert of the same key, so
 * every named row exists and is then locked, and the value compared against is the one this call overwrites. After
 * commit, a call that changed a value announces it once (`appModules`, `overview`) and sends one `schema`
 * invalidation per database of each changed app module (none for an app module that owns no database). When a changed
 * app module owns a database, it also refreshes the badge of the tenant's owner (the pending approvals it counts leave
 * out those of a disabled app module): a `badgeCounts` invalidation and the device badge job, queued in the same
 * transaction. A changed `transcripts` value also queues, in the same transaction, the recompute of the last contact of
 * the people a transcript names (it counts transcripts only while that app module is on). A call that changes nothing,
 * or whose transaction rolls back, announces and queues nothing.
 */
export async function setAppModules(client: PoolClient, patch: AppModulesPatch): Promise<AppModuleState[]> {
  const named: { key: AppModuleKey; databaseModuleIds: readonly string[]; enabled: boolean }[] = [];
  for (const appModule of APP_MODULES) {
    const enabled = patch[appModule.key];
    if (enabled !== undefined) named.push({ ...appModule, enabled });
  }
  if (named.length === 0) return getAppModules(client);

  // `FOR UPDATE` locks only rows that exist, so a key without a row is inserted off first. Every statement takes the
  // rows in `module_key` order, so two calls naming several keys cannot wait on each other in a cycle.
  const keys = named.map(({ key }) => key);
  await client.query(
    `INSERT INTO tenant_app_modules (module_key, enabled)
     SELECT missing.module_key, false FROM unnest($1::text[]) AS missing(module_key) ORDER BY missing.module_key
     ON CONFLICT (tenant_id, module_key) DO NOTHING`,
    [keys],
  );
  const { rows: previousRows } = await client.query<AppModuleDbRow>(
    "SELECT module_key, enabled FROM tenant_app_modules WHERE module_key = ANY($1::text[]) ORDER BY module_key FOR UPDATE",
    [keys],
  );
  const previous = new Map(previousRows.map((row) => [row.module_key, row.enabled]));

  const update = await client.query(
    `UPDATE tenant_app_modules SET enabled = patch.enabled, updated_at = now()
     FROM unnest($1::text[], $2::boolean[]) AS patch(module_key, enabled)
     WHERE tenant_app_modules.module_key = patch.module_key`,
    [keys, named.map(({ enabled }) => enabled)],
  );
  requireAffectedRows(update, "app modules update");

  const changed = named.filter(({ key, enabled }) => previous.get(key) !== enabled);
  if (changed.length > 0) {
    const databases = await getDatabasesByModuleIds(
      client,
      changed.flatMap(({ databaseModuleIds }) => databaseModuleIds),
    );
    const databaseIds = [...databases.values()].map((database) => database.id);
    // The pending approvals that the badge counts, on the device and in the app, leave out those of a disabled app
    // module, so a switch of an app module that owns a database changes the badge. One that owns none changes no approval.
    if (changed.some(({ databaseModuleIds }) => databaseModuleIds.length > 0)) {
      const userId = await getTenantOwnerUserId(client);
      if (userId !== null) {
        await enqueueBadgeRefresh(client, userId);
        publishBadgeCountsInvalidation(client, userId);
      }
    }
    if (changed.some(({ key }) => key === "transcripts")) await enqueueTranscriptPeopleLastContactRecompute(client);
    runAfterCommit(client, () => {
      notifyInvalidation({ scope: "appModules" });
      notifyInvalidation({ scope: "overview" });
      for (const databaseId of databaseIds) notifyInvalidation({ scope: "schema", databaseId, appModuleSwitch: true });
    });
  }
  return getAppModules(client);
}
