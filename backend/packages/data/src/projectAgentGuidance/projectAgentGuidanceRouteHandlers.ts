import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { isAppModuleSatellite } from "../appModules/closedAppModuleDatabases.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { loadGuidanceSections, saveGuidanceSections } from "./projectAgentGuidanceSections.js";
import type { RouteParams, RouteBody, RouteUser } from "../customRoute.js";

const requestSchema = z
  .object({
    sections: z
      .object({ purpose: z.string(), allowed: z.string(), notAllowed: z.string(), generalInstructions: z.string() })
      .strict(),
    expectedUpdatedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();
function projectId(ctx: RouteParams & RouteBody & RouteUser): string {
  const result = z.string().uuid().safeParse(ctx.params.id);
  if (!result.success) throw new ValidationError("Project id must be a UUID", { field: "id" });
  return result.data;
}
/**
 * The system project of a disabled app module answers as a project that does not exist. `isAppModuleSatellite` holds
 * the switch rows `FOR SHARE` until the transaction ends, so a `PATCH /api/app-modules` that disables the app module
 * waits for a request that found the project open.
 */
async function requireProjectOpenToPerson(tx: PoolClient, id: string): Promise<void> {
  if (await isAppModuleSatellite(tx, id)) throw new NotFoundError("Project not found");
}
async function loadGuidanceForPerson(tx: PoolClient, id: string) {
  await requireProjectOpenToPerson(tx, id);
  return loadGuidanceSections(tx, id);
}
export function createProjectAgentGuidanceReadRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteBody & RouteUser) => ({
    status: 200,
    body: await withTransaction(pool, (tx) => loadGuidanceForPerson(tx, projectId(ctx))),
  });
}
export function createProjectAgentGuidanceSaveRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteBody & RouteUser) => {
    const id = projectId(ctx);
    const parsed = requestSchema.safeParse(ctx.body);
    if (!parsed.success) throw new ValidationError("Invalid guidance request", { field: "sections" });
    try {
      const body = await withTransaction(
        pool,
        async (tx) => {
          await requireProjectOpenToPerson(tx, id);
          return saveGuidanceSections(tx, {
            projectItemId: id,
            actorUserId: ctx.identity.user.id,
            ...parsed.data,
          });
        },
        { isolation: "serializable" },
      );
      return { status: 200, body };
    } catch (error) {
      if (error instanceof ConflictError)
        return { status: 409, body: { error: { code: "version_conflict", details: error.details } } };
      if (typeof error === "object" && error !== null && "code" in error && error.code === "40001") {
        const current = await withTransaction(pool, (tx) => loadGuidanceForPerson(tx, id));
        return { status: 409, body: { error: { code: "version_conflict", details: { current } } } };
      }
      throw error;
    }
  };
}
