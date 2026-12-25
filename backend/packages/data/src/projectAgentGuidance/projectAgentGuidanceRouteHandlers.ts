import type { Pool } from "pg";
import { z } from "zod";
import { withTransaction } from "../db/pool.js";
import { ConflictError, ValidationError } from "../errors.js";
import { decideGuidanceProposal, loadGuidanceSections, saveGuidanceSections } from "./projectAgentGuidanceSections.js";
import type { RouteParams, RouteBody, RouteUser } from "../customRoute.js";

const requestSchema = z
  .object({
    sections: z
      .object({ purpose: z.string(), allowed: z.string(), notAllowed: z.string(), generalInstructions: z.string() })
      .strict(),
    expectedUpdatedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();
const decisionSchema = z.object({ proposed: z.enum(["accept", "discard"]) }).strict();
const bodySchema = z.union([requestSchema, decisionSchema]);
function projectId(ctx: RouteParams & RouteBody & RouteUser): string {
  const result = z.string().uuid().safeParse(ctx.params.id);
  if (!result.success) throw new ValidationError("Project id must be a UUID", { field: "id" });
  return result.data;
}
export function createProjectAgentGuidanceReadRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteBody & RouteUser) => ({
    status: 200,
    body: await withTransaction(pool, (tx) => loadGuidanceSections(tx, projectId(ctx))),
  });
}
export function createProjectAgentGuidanceSaveRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteBody & RouteUser) => {
    const id = projectId(ctx);
    const parsed = bodySchema.safeParse(ctx.body);
    if (!parsed.success) throw new ValidationError("Invalid guidance request", { field: "sections" });
    try {
      const body = await withTransaction(
        pool,
        (tx) => {
          const author = { projectItemId: id, actorUserId: ctx.identity.user.id };
          return "proposed" in parsed.data
            ? decideGuidanceProposal(tx, { ...author, decision: parsed.data.proposed })
            : saveGuidanceSections(tx, { ...author, ...parsed.data });
        },
        { isolation: "serializable" },
      );
      return { status: 200, body };
    } catch (error) {
      if (error instanceof ConflictError)
        return { status: 409, body: { error: { code: "version_conflict", details: error.details } } };
      if (typeof error === "object" && error !== null && "code" in error && error.code === "40001") {
        const current = await withTransaction(pool, (tx) => loadGuidanceSections(tx, id));
        return { status: 409, body: { error: { code: "version_conflict", details: { current } } } };
      }
      throw error;
    }
  };
}
