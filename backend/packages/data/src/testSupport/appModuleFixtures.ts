import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { APP_MODULES, type AppModuleKey } from "../appModules/appModuleCatalog.js";
import { createPatchAppModulesRouteHandler } from "../appModules/appModulesRoutes.js";
import type { AppModulesPatch } from "../appModules/appModulesStore.js";

/**
 * Switches app modules through the production write, `PATCH /api/app-modules`. A new tenant starts with every app
 * module off, so a test that writes or reads a database of one as a person, an agent or an external client switches
 * it on first.
 *
 * Without a `tenantId` it uses the ambient tenant scope: call it inside `runInTenant` or `inTenantZero`. With a
 * `tenantId` it runs the write inside that tenant's scope, for a test that is not inside one.
 */
export function setAppModulesForTest(pool: Pool, modules: AppModulesPatch): Promise<void>;
export function setAppModulesForTest(pool: Pool, tenantId: string, modules: AppModulesPatch): Promise<void>;
export async function setAppModulesForTest(
  pool: Pool,
  tenantOrModules: string | AppModulesPatch,
  modulesOfTenant?: AppModulesPatch,
): Promise<void> {
  const patch = async (modules: AppModulesPatch): Promise<void> => {
    const answer = await createPatchAppModulesRouteHandler(pool)({ body: { modules } });
    if (answer.status !== 200) throw new Error(`PATCH /api/app-modules answered ${answer.status}`);
  };
  if (typeof tenantOrModules !== "string") return patch(tenantOrModules);
  if (modulesOfTenant === undefined) throw new Error("setAppModulesForTest needs the modules to switch");
  return runInTenant(tenantOrModules, () => patch(modulesOfTenant));
}

/** Switches on every app module of the catalog, or only the named ones. Uses the ambient tenant scope. */
export function enableAppModulesForTest(pool: Pool, ...keys: readonly AppModuleKey[]): Promise<void> {
  const named = keys.length > 0 ? keys : APP_MODULES.map(({ key }) => key);
  return setAppModulesForTest(pool, Object.fromEntries(named.map((key) => [key, true])));
}

/**
 * Every app module of the catalog set to `enabled`, for a test that switches all of them or compares the whole list.
 * The keys are written out so that an app module added to the catalog fails to compile here instead of being left out.
 */
export function allAppModules(enabled: boolean): Record<AppModuleKey, boolean> {
  return {
    books: enabled,
    movies: enabled,
    recipes: enabled,
    transcripts: enabled,
    finance: enabled,
    habits: enabled,
    appBlocking: enabled,
  };
}
