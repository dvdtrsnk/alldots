import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import { setProjectMcpGrant } from "../mcp/mcpGrantsAdminStore.js";
import { upsertMcpToolRegistration } from "../mcp/mcpToolRegistrationsStore.js";
import { saveGuidanceSections } from "../projectAgentGuidance/projectAgentGuidanceSections.js";
import { createHeartbeat } from "../scheduler/schedulerStore.js";
import { MCP_SERVERS_MODULE_ID } from "../seed/mcpModuleKeys.js";
import type { ShareOwner } from "./projectTransferFixtures.js";

export const OWNER_INSTRUCTIONS = "Water the beds in the morning.";

export const sections = (purpose: string) => ({ purpose, allowed: "", notAllowed: "", generalInstructions: "" });

/** What the owner does in a signed-in request of their own tenant. */
export function asOwner<T>(pool: Pool, owner: ShareOwner, work: (client: PoolClient) => Promise<T>): Promise<T> {
  return runInTenant(owner.tenantId, () => withTransaction(pool, work), owner.userId);
}

export interface AgentSetup {
  dailyId: string;
  watchingId: string;
  toolId: string;
}

/**
 * Instructions, a daily heartbeat, one that watches the tasks, and a granted tool of an MCP server, all made by the
 * owner.
 */
export async function addAgentSetup(pool: Pool, owner: ShareOwner, projectId: string): Promise<AgentSetup> {
  const server = await owner.world.run(async () => {
    const servers = (await owner.world.cp.listDatabases()).find(
      (database) => database.ownerModuleId === MCP_SERVERS_MODULE_ID,
    );
    if (!servers) throw new Error("There is no database of MCP servers");
    return owner.world.cp.createItem({ databaseId: servers.id, properties: { name: "Weather" } });
  });
  return asOwner(pool, owner, async (client) => {
    await saveGuidanceSections(client, {
      actorUserId: owner.userId,
      projectItemId: projectId,
      sections: sections(OWNER_INSTRUCTIONS),
      expectedUpdatedAt: null,
    });
    const heartbeat = (name: string, rule: unknown) =>
      createHeartbeat(client, {
        projectItemId: projectId,
        name,
        rule,
        actionId: "core.agentRun",
        actionConfig: { task: `${name}: report` },
        origin: "user",
      });
    const daily = await heartbeat("Daily", { kind: "dailyTime", at: "07:00" });
    const watching = await heartbeat("Watching", {
      kind: "onItemEvent",
      databaseId: owner.world.databaseId("tasks"),
      event: "create",
    });
    const tool = await upsertMcpToolRegistration(client, {
      mcpServerItemId: server.id,
      toolName: "forecast",
      toolSchema: { type: "object" },
    });
    await setProjectMcpGrant(client, { projectItemId: projectId, mcpToolRegistrationId: tool.id, granted: true });
    return { dailyId: daily.id, watchingId: watching.id, toolId: tool.id };
  });
}
