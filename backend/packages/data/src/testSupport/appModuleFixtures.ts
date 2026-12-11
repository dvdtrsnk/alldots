import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { createPatchAppModulesRouteHandler } from "../appModules/appModulesRoutes.js";
import type { AppModulesPatch } from "../appModules/appModulesStore.js";

/**
 * Switches app modules of `tenantId` through the production `PATCH /api/app-modules` handler. A new tenant starts
 * with every app module off, so a test that needs Books, Movies/TV or Recipes calls this first with `true`.
 */
export async function setAppModulesForTest(pool: Pool, tenantId: string, modules: AppModulesPatch): Promise<void> {
  const answer = await runInTenant(tenantId, () => createPatchAppModulesRouteHandler(pool)({ body: { modules } }));
  if (answer.status !== 200) throw new Error(`PATCH /api/app-modules answered ${answer.status}`);
}
