import type { Pool, PoolClient } from "pg";
import { createAgentGuidanceDriftAction, type AgentGuidanceDriftActionInput } from "@alldots/application";
import {
  agentGuidanceDriftFindingsStore,
  createGuidanceManifestPort,
  createGuidanceProblemWriter,
  createPoolClientTransactionRunner,
  guidanceReferenceStore,
  projectAgentGuidanceStore,
  projectToolCallUsageStore,
} from "@alldots/data";
import { createGuidanceNotificationWriter } from "@alldots/notifications";
import { createHttpAiGatewayClient } from "@alldots/ai-gateway-client";
import type { AiGatewayClientPort } from "@alldots/shared";
import type { ModuleRegistry } from "@alldots/module-registry";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** Throws unless `AI_GATEWAY_PORT` (default 3002) is an integer from 1 to 65535. */
export function resolveAiGatewayPort(): number {
  const raw = process.env.AI_GATEWAY_PORT ?? "3002";
  const port = Number(raw);
  if (!Number.isInteger(port) || port <= 0 || port > 65535)
    throw new Error(`AI_GATEWAY_PORT is not a valid port number: ${raw}`);
  return port;
}

/**
 * Throws when `AI_GATEWAY_INTERNAL_TOKEN` is unset or `AI_GATEWAY_PORT` is invalid, so `alldots-api` refuses to
 * start without them.
 */
export function createAiGatewayClientForApi(): AiGatewayClientPort {
  return createHttpAiGatewayClient({
    port: resolveAiGatewayPort(),
    token: requireEnv("AI_GATEWAY_INTERNAL_TOKEN"),
  });
}

/** Registered as the `core.agentGuidanceDrift` heartbeat handler by `createApiActionRegistry`. */
export function createAgentGuidanceDriftActionForApi(
  pool: Pool,
  gateway: AiGatewayClientPort,
  moduleRegistry?: ModuleRegistry,
): (input: AgentGuidanceDriftActionInput) => Promise<void> {
  return createAgentGuidanceDriftAction<PoolClient>({
    transactions: createPoolClientTransactionRunner(pool),
    guidance: projectAgentGuidanceStore,
    toolCallUsage: projectToolCallUsageStore,
    references: guidanceReferenceStore,
    findings: agentGuidanceDriftFindingsStore,
    notifications: createGuidanceNotificationWriter(),
    problems: createGuidanceProblemWriter(),
    manifest: createGuidanceManifestPort(moduleRegistry),
    gateway,
    clock: () => new Date(),
  });
}
