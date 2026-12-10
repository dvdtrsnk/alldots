import type { Pool } from "pg";
import type { AppModulesPatch } from "../appModules/appModulesStore.js";
import { createPatchAppModulesRouteHandler } from "../appModules/appModulesRoutes.js";

/**
 * Switches app modules on or off the way a person does, through `PATCH /api/app-modules`, and fails the test when the
 * route does not answer 200. Uses the ambient tenant scope. A new tenant starts with every app module off.
 */
export async function setTestAppModules(pool: Pool, modules: AppModulesPatch): Promise<void> {
  const answer = await createPatchAppModulesRouteHandler(pool)({ body: { modules } });
  if (answer.status !== 200) throw new Error(`PATCH /api/app-modules answered ${answer.status}`);
}
