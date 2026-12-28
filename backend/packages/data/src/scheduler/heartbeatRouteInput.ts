import type { z } from "zod";
import { ValidationError } from "../errors.js";
import { containsUnstorableText } from "../inbox/reviseInputChecks.js";
import type { HeartbeatRuleKindRegistry } from "./rule.js";

export interface HeartbeatRouteDependencies {
  heartbeatRuleKinds?: () => Promise<HeartbeatRuleKindRegistry>;
}

export async function loadHeartbeatRuleKinds(
  dependencies: HeartbeatRouteDependencies,
): Promise<HeartbeatRuleKindRegistry> {
  if (!dependencies.heartbeatRuleKinds) throw new Error("Heartbeat rule registry is not configured");
  return dependencies.heartbeatRuleKinds();
}

/** `validation_failed` naming the first refused field, or `body` when the body as a whole is refused. */
export function parseHeartbeatBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ValidationError("Invalid heartbeat", { field: String(parsed.error.issues[0]?.path[0] ?? "body") });
  }
  for (const [field, value] of Object.entries(body ?? {})) {
    if (containsUnstorableText(value)) throw new ValidationError("Invalid heartbeat", { field });
  }
  return parsed.data;
}
