import type { Pool } from "pg";
import { z } from "zod";
import { assertMemberMayWrite, withTransaction } from "../db/pool.js";
import { ForbiddenError, NotFoundError } from "../errors.js";
import { publishProjectAgentInvalidation } from "../projectAgent/projectAgentInvalidation.js";
import type { HeartbeatRuleKindRegistry } from "./rule.js";
import {
  lockHeartbeatForManualFire,
  setHeartbeatEnabled,
  updateHeartbeatName,
  updateHeartbeatRule,
  updateHeartbeatTask,
  type HeartbeatRow,
} from "./schedulerStore.js";
import type { RouteParams, RouteBody } from "../customRoute.js";
import { requireUuidParam } from "../customRoute.js";
import { loadHeartbeatRuleKinds, parseHeartbeatBody, type HeartbeatRouteDependencies } from "./heartbeatRouteInput.js";
import { announceTickThread } from "../semp/sempTickThreadStore.js";
import {
  heartbeatNameSchema,
  heartbeatRuleArgSchema,
  heartbeatTaskSchema,
  requireValidRule,
} from "./heartbeatFields.js";
import { heartbeatTaskOf } from "./projectHeartbeatsRoute.js";

const bodySchema = z
  .object({
    enabled: z.boolean().optional(),
    name: heartbeatNameSchema.optional(),
    rule: heartbeatRuleArgSchema.optional(),
    task: heartbeatTaskSchema.optional(),
  })
  .strict()
  .refine((body) => Object.values(body).some((value) => value !== undefined));

function requireStored(heartbeat: HeartbeatRow | null): HeartbeatRow {
  if (!heartbeat) throw new NotFoundError("Heartbeat not found");
  return heartbeat;
}

/**
 * `PATCH /api/heartbeats/:id`: changes any of `enabled`, `name`, `rule` and `task` of a user automation in one
 * transaction under its row lock. A system heartbeat is refused `owner_violation`.
 */
export function createSetHeartbeatEnabledRouteHandler(pool: Pool, dependencies: HeartbeatRouteDependencies = {}) {
  return async (ctx: RouteParams & RouteBody) => {
    const id = requireUuidParam(ctx.params, "id");
    const { enabled, name, rule, task } = parseHeartbeatBody(bodySchema, ctx.body);
    // Only switching on and a new rule need the rule kinds; the other changes work while the rule's module is inactive.
    let ruleKinds: HeartbeatRuleKindRegistry = new Map();
    if (enabled === true || rule !== undefined) ruleKinds = await loadHeartbeatRuleKinds(dependencies);
    if (rule !== undefined) requireValidRule(rule, ruleKinds);
    const heartbeat = await withTransaction(pool, async (client) => {
      assertMemberMayWrite();
      let current = requireStored(await lockHeartbeatForManualFire(client, id, null, ruleKinds));
      if (current.origin === "system")
        throw new ForbiddenError("System heartbeat cannot be changed", undefined, "owner_violation");
      if (name !== undefined) current = requireStored(await updateHeartbeatName(client, id, name, ruleKinds));
      if (task !== undefined) current = requireStored(await updateHeartbeatTask(client, id, task, ruleKinds));
      // The rule before the switch: switching on computes the next fire time from the stored rule.
      if (rule !== undefined) {
        current = await updateHeartbeatRule(client, id, rule, ruleKinds, { hideClosedAppModules: true });
      }
      if (enabled !== undefined) current = await setHeartbeatEnabled(client, id, enabled, ruleKinds);
      // The rule and the switch writers announce the project themselves; the name and the task writers do not.
      if (rule === undefined && enabled === undefined) {
        publishProjectAgentInvalidation(client, current.projectItemId);
      }
      await announceTickThread(client, id);
      return current;
    });
    return {
      status: 200,
      body: {
        id: heartbeat.id,
        enabled: heartbeat.enabled,
        nextFireAt: heartbeat.nextFireAt,
        name: heartbeat.name,
        rule: heartbeat.rule,
        task: heartbeatTaskOf(heartbeat),
      },
    };
  };
}
