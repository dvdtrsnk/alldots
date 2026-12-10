import type { Pool } from "pg";
import { APP_MODULES, type AppModuleKey } from "../appModules/appModuleCatalog.js";
import { setAppModules, type AppModulesPatch } from "../appModules/appModulesStore.js";
import { withTransaction } from "../db/pool.js";

/**
 * Switches app modules on through the production write, for a test whose subject needs one of them open (a new tenant
 * starts with every app module off). Names every catalog key unless `keys` narrows it. Uses the ambient tenant scope.
 */
export async function enableAppModules(
  pool: Pool,
  keys: readonly AppModuleKey[] = APP_MODULES.map(({ key }) => key),
): Promise<void> {
  const patch: AppModulesPatch = {};
  for (const key of keys) patch[key] = true;
  await withTransaction(pool, (client) => setAppModules(client, patch));
}
