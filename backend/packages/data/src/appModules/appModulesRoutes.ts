import type { Pool } from "pg";
import { withTransaction } from "../db/pool.js";
import { ValidationError } from "../errors.js";
import { requireBodyObject, type CustomRouteResult, type RouteBody } from "../customRoute.js";
import { isAppModuleKey } from "./appModuleCatalog.js";
import { getAppModules, setAppModules, type AppModulesPatch, type AppModuleState } from "./appModulesStore.js";

interface AppModulesBody {
  modules: AppModuleState[];
}

/** Runs before the store is called, so an invalid body writes nothing. */
export function parseAppModulesPatch(body: unknown): AppModulesPatch {
  const fields = requireBodyObject(body);
  if (Object.keys(fields).some((field) => field !== "modules")) {
    throw new ValidationError("Unknown field in request body", { field: "body" });
  }
  const { modules } = fields;
  if (typeof modules !== "object" || modules === null || Array.isArray(modules)) {
    throw new ValidationError("'modules' must be an object", { field: "modules" });
  }
  const entries = Object.entries(modules);
  if (entries.length === 0) {
    throw new ValidationError("'modules' must name at least one app module", { field: "modules" });
  }
  const patch: AppModulesPatch = {};
  for (const [key, enabled] of entries) {
    if (!isAppModuleKey(key)) {
      throw new ValidationError("Unknown app module in 'modules'", { field: "modules" });
    }
    if (typeof enabled !== "boolean") {
      throw new ValidationError(`'modules.${key}' must be a boolean`, { field: `modules.${key}` });
    }
    patch[key] = enabled;
  }
  return patch;
}

/** `GET /api/app-modules`: a single-consumer read of the caller's tenant. */
export function createGetAppModulesRouteHandler(pool: Pool) {
  return async (): Promise<CustomRouteResult<AppModulesBody>> => ({
    status: 200,
    body: { modules: await getAppModules(pool) },
  });
}

/** `PATCH /api/app-modules`: the write and the answer's read share one transaction. */
export function createPatchAppModulesRouteHandler(pool: Pool) {
  return async (ctx: RouteBody): Promise<CustomRouteResult<AppModulesBody>> => {
    const patch = parseAppModulesPatch(ctx.body);
    const modules = await withTransaction(pool, (client) => setAppModules(client, patch));
    return { status: 200, body: { modules } };
  };
}
