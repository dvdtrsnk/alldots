import type { Pool } from "pg";
import { z } from "zod";
import { lockItemTrashEpoch } from "../chokePoint/itemsStore.js";
import { assertMemberMayWrite, withTransaction } from "../db/pool.js";
import { NotFoundError } from "../errors.js";
import type { CustomRouteResult, RouteBody, RouteLocale, RouteParams } from "../customRoute.js";
import { requireUuidParam } from "../customRoute.js";
import { CORE_AGENT_RUN_ACTION_ID } from "./actions.js";
import { findProjectVisibleToPerson } from "./heartbeatRunScope.js";
import { loadHeartbeatRuleKinds, parseHeartbeatBody, type HeartbeatRouteDependencies } from "./heartbeatRouteInput.js";
import {
  heartbeatNameSchema,
  heartbeatRuleArgSchema,
  heartbeatTaskSchema,
  requireValidRule,
} from "./heartbeatFields.js";
import { loadRuleLabels, toProjectHeartbeatBody } from "./projectHeartbeatsRoute.js";
import { createHeartbeat } from "./schedulerStore.js";

const bodySchema = z
  .object({ name: heartbeatNameSchema, rule: heartbeatRuleArgSchema, task: heartbeatTaskSchema })
  .strict();

/**
 * `POST /api/projects/:id/heartbeats`: creates an enabled user automation that runs the project's agent with `task`
 * and answers it as the project's list does. The bounds and the rule checks are those of the `heartbeat.create` tool.
 * A project that the list answers 404 for, a trashed one included, is `not_found` and nothing is created.
 */
export function createCreateHeartbeatRouteHandler(pool: Pool, dependencies: HeartbeatRouteDependencies = {}) {
  return async (ctx: RouteParams & RouteBody & RouteLocale): Promise<CustomRouteResult> => {
    const projectId = requireUuidParam(ctx.params, "id");
    const body = parseHeartbeatBody(bodySchema, ctx.body);
    const ruleKinds = await loadHeartbeatRuleKinds(dependencies);
    requireValidRule(body.rule, ruleKinds);
    const label = await loadRuleLabels(ctx.identity.user.locale);
    const heartbeat = await withTransaction(pool, async (client) => {
      assertMemberMayWrite();
      const project = await findProjectVisibleToPerson(client, projectId);
      // The share lock makes a concurrent trash of the project wait until the heartbeat is committed.
      if (!project || (await lockItemTrashEpoch(client, project.databaseId, project.id)) !== null) {
        throw new NotFoundError("Project not found");
      }
      return createHeartbeat(
        client,
        {
          projectItemId: project.id,
          name: body.name,
          rule: body.rule,
          actionId: CORE_AGENT_RUN_ACTION_ID,
          actionConfig: { task: body.task },
          origin: "user",
        },
        ruleKinds,
        { hideClosedAppModules: true },
      );
    });
    return { status: 201, body: toProjectHeartbeatBody(heartbeat, label, null, null) };
  };
}
