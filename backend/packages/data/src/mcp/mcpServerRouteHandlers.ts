import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import * as databasesStore from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import {
  requireUuidParam,
  type CustomRouteResult,
  type RouteBody,
  type RouteParams,
  type RouteUser,
} from "../customRoute.js";
import { withTransaction } from "../db/pool.js";
import { ValidationError } from "../errors.js";
import { MCP_SERVERS_MODULE_ID } from "../seed/mcpModuleKeys.js";
import { mcpConnectionConfigSchema, type McpConnectionConfig } from "./mcpConnectionConfig.js";
import { copyMcpServerToSpace } from "./mcpServerSpaceCopy.js";

export interface McpServerSummary {
  id: string;
  name: string;
  active: boolean;
  /** `null` for a server without a valid `connectionConfig`. */
  transport: McpConnectionConfig["transport"] | null;
  /** `null` for `stdio` too. */
  url: string | null;
  syncStatus: "ok" | "error" | "never";
}

const syncStatusSchema = z.enum(["ok", "error", "never"]).nullish();

async function listLiveMcpServers(client: PoolClient): Promise<McpServerSummary[]> {
  const database = await databasesStore.getDatabaseByModuleId(client, MCP_SERVERS_MODULE_ID);
  if (!database) return [];
  const items = (await itemsStore.getAllItemsInDatabase(client, database.id))
    .filter((item) => item.deletedAt === null)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return items.map(({ id, properties }) => {
    const config = mcpConnectionConfigSchema.safeParse(properties.connectionConfig).data;
    return {
      id,
      name: typeof properties.name === "string" ? properties.name : "",
      active: properties.active === true,
      transport: config?.transport ?? null,
      url: config === undefined || config.transport === "stdio" ? null : config.url,
      syncStatus: syncStatusSchema.parse(properties.syncStatus) ?? "never",
    };
  });
}

/** `GET /api/mcp-servers`: the live servers of the tenant in scope, oldest first, never with a credential. */
export function createMcpServerListRouteHandler(pool: Pool) {
  return async (): Promise<CustomRouteResult<McpServerSummary[]>> => ({
    status: 200,
    body: await withTransaction(pool, listLiveMcpServers),
  });
}

const copyBodySchema = z.strictObject({ spaceId: z.uuid() });

/**
 * `POST /api/mcp-servers/:id/copy-to-space` with `{ spaceId }`, in the personal form only: answers `{ spaceId,
 * mcpServerItemId }`, 201 for a new server of the space and 200 for an updated one. See `copyMcpServerToSpace` for the
 * refusals.
 */
export function createCopyMcpServerToSpaceRouteHandler(pool: Pool) {
  return async (
    ctx: RouteParams & RouteBody & RouteUser,
  ): Promise<CustomRouteResult<{ spaceId: string; mcpServerItemId: string }>> => {
    const body = copyBodySchema.safeParse(ctx.body);
    if (!body.success) throw new ValidationError("The body must be { spaceId }", { field: "spaceId" });
    const { spaceId, mcpServerItemId, created } = await copyMcpServerToSpace(pool, {
      userId: ctx.identity.user.id,
      mcpServerItemId: requireUuidParam(ctx.params, "id"),
      spaceId: body.data.spaceId,
    });
    return { status: created ? 201 : 200, body: { spaceId, mcpServerItemId } };
  };
}
