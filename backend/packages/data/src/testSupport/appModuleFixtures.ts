import type { Pool } from "pg";
import { APP_MODULES, type AppModuleKey } from "../appModules/appModuleCatalog.js";
import { createPatchAppModulesRouteHandler } from "../appModules/appModulesRoutes.js";
import type { AppModulesPatch } from "../appModules/appModulesStore.js";

/**
 * Switches app modules through the production write, `PATCH /api/app-modules`. A new tenant starts with every app
 * module off, so a test that writes or reads a database of one as a person, an agent or an external client switches
 * it on first. Uses the ambient tenant scope: call it inside `runInTenant` or `inTenantZero`.
 */
export async function setAppModulesForTest(pool: Pool, modules: AppModulesPatch): Promise<void> {
  const answer = await createPatchAppModulesRouteHandler(pool)({ body: { modules } });
  if (answer.status !== 200) throw new Error(`PATCH /api/app-modules answered ${answer.status}`);
}

/** Switches on every app module of the catalog, or only the named ones. */
export function enableAppModulesForTest(pool: Pool, ...keys: readonly AppModuleKey[]): Promise<void> {
  const named = keys.length > 0 ? keys : APP_MODULES.map(({ key }) => key);
  return setAppModulesForTest(pool, Object.fromEntries(named.map((key) => [key, true])));
}
