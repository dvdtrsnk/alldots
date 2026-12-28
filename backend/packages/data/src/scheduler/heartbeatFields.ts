import { z } from "zod";
import { ValidationError } from "../errors.js";
import { parseHeartbeatRule, type HeartbeatRuleKindRegistry } from "./rule.js";
import { HEARTBEAT_NAME_MAX_LENGTH, HEARTBEAT_TASK_MAX_LENGTH } from "./schedulerStore.js";

/* The bounds and rule checks of a user automation, for the agent tools and the routes that write one. */

export const heartbeatNameSchema = z.string().trim().min(1).max(HEARTBEAT_NAME_MAX_LENGTH);
export const heartbeatTaskSchema = z.string().trim().min(1).max(HEARTBEAT_TASK_MAX_LENGTH);

/** Module rule kinds are only known at run time; `parseHeartbeatRule` does the real validation. */
export const heartbeatRuleArgSchema = z
  .looseObject({ kind: z.string().min(1) })
  .describe(
    'The schedule of the automation, one of {"kind":"dailyTime","at":"HH:MM"}, ' +
      '{"kind":"weekly","days":["mon","tue","wed","thu","fri","sat","sun"],"at":"HH:MM"}, ' +
      '{"kind":"everyNDays","n":2,"at":"HH:MM"}, {"kind":"interval","minutes":60}, ' +
      '{"kind":"onItemEvent","databaseId":"<database id>","event":"create"|"update"|"delete"} ' +
      "or the rule kind of an active module.",
  );

export function requireValidRule(rule: unknown, moduleRuleKinds: HeartbeatRuleKindRegistry): void {
  try {
    parseHeartbeatRule(rule, moduleRuleKinds);
  } catch (err) {
    // `parseHeartbeatRule` is a pure validator whose every throw is a rejection of the rule.
    throw new ValidationError(`Invalid rule: ${err instanceof Error ? err.message : "rejected"}`, { field: "rule" });
  }
}
