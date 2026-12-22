// How the owner of a space connects an MCP server to its agents: by copying a server of their personal tenant, with
// its credential, into the space.
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem, runInSpace } from "@alldots/shared";
import * as databasesStore from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { createItemWithClient, updateItemWithClient } from "../chokePoint/itemWrites.js";
import type { WriterIdentity } from "../chokePoint/writerKind.js";
import {
  deleteCredential,
  getCredentialType,
  getDecryptedCredential,
  storeCredential,
  type CredentialType,
} from "../credentials/externalCredentialsStore.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError, NotFoundError } from "../errors.js";
import { MCP_SERVERS_MODULE_ID } from "../seed/mcpModuleKeys.js";
import { assertOwnerRole, getActiveSpaceMembership } from "../tenancy/membershipsStore.js";
import { inPersonalTenantOf } from "../tenancy/userTenants.js";
import { mcpConnectionConfigSchema, type McpConnectionConfig } from "./mcpConnectionConfig.js";
import { enqueueMcpServerSync } from "./mcpSync.js";

export interface CopyMcpServerToSpaceInput {
  /** The session user. */
  userId: string;
  /** A server of the user's personal tenant. */
  mcpServerItemId: string;
  spaceId: string;
}

export interface CopyMcpServerToSpaceResult {
  spaceId: string;
  /** The server of the space. */
  mcpServerItemId: string;
  /** `false` when a server of the space with the same connection took the name and the credential. */
  created: boolean;
}

interface CopiedServer {
  /** Checked by the space write's title rules. */
  name: unknown;
  connectionConfig: McpConnectionConfig;
  credential: { credentialType: CredentialType; plaintext: string } | null;
}

/**
 * Reads the server in the user's personal tenant, then writes it in the space, one transaction each. The space gets
 * it switched on with its tool sync queued; a live server of the space with the same `connectionConfig` is updated
 * instead of copied twice. Refused before anything is written: 404 for an unknown server or a space the user is no
 * active member of, 403 `space_owner_required` for another member, 409 `mcp_server_not_copyable` for a server without
 * an `http` or `sse` connection (a `stdio` one included) or with an OAuth credential.
 */
export async function copyMcpServerToSpace(
  pool: Pool,
  input: CopyMcpServerToSpaceInput,
): Promise<CopyMcpServerToSpaceResult> {
  const { userId, spaceId } = input;
  const membership = await runDetachedAsSystem("mcp-server-copy", () =>
    getActiveSpaceMembership(pool, spaceId, userId),
  );
  if (membership === null) throw new NotFoundError("Not found");
  assertOwnerRole(membership.role);
  const server = await inPersonalTenantOf(pool, userId, (client) => readCopyableServer(client, input));
  const written = await runDetachedAsSystem("mcp-server-copy", () =>
    runInSpace(spaceId, { userId, role: "owner", ownerOnly: true }, () =>
      withTransaction(pool, (client) => writeSpaceServer(client, input, server)),
    ),
  );
  return { spaceId, ...written };
}

/** The credential is decrypted last, so a refused copy reads none; the read is recorded in the access log. */
async function readCopyableServer(client: PoolClient, input: CopyMcpServerToSpaceInput): Promise<CopiedServer> {
  const database = await databasesStore.getDatabaseByModuleId(client, MCP_SERVERS_MODULE_ID);
  if (!database) throw new Error("The personal tenant has no mcpServers database");
  // Locked, so the connection and the credential read below are those of one state of the server.
  const item = await itemsStore.lockItemById(client, database.id, input.mcpServerItemId);
  if (!item || item.deletedAt) throw new NotFoundError("Not found");
  const config = mcpConnectionConfigSchema.safeParse(item.properties.connectionConfig);
  const credentialType = await getCredentialType(client, item.id);
  if (!config.success || config.data.transport === "stdio" || credentialType === "oauth2_refresh_token") {
    throw new ConflictError("This MCP server cannot be copied to a space", undefined, "mcp_server_not_copyable");
  }
  const plaintext = await getDecryptedCredential(client, {
    itemId: item.id,
    actorType: "user",
    actorId: input.userId,
    purpose: "mcp_server_copy",
  });
  return {
    name: item.properties.name,
    connectionConfig: config.data,
    credential: credentialType === null || plaintext === null ? null : { credentialType, plaintext },
  };
}

/** The oldest live server with this connection, its row locked. */
async function lockLiveServerWithConfig(
  client: PoolClient,
  databaseId: string,
  connectionConfig: McpConnectionConfig,
): Promise<string | null> {
  const matches = (properties: Record<string, unknown>) =>
    isDeepStrictEqual(properties.connectionConfig, connectionConfig);
  const candidates = (await itemsStore.getAllItemsInDatabase(client, databaseId))
    .filter((item) => item.deletedAt === null && matches(item.properties))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  for (const candidate of candidates) {
    const locked = await itemsStore.lockItemById(client, databaseId, candidate.id);
    if (locked && locked.deletedAt === null && matches(locked.properties)) return locked.id;
  }
  return null;
}

async function writeSpaceServer(
  client: PoolClient,
  input: CopyMcpServerToSpaceInput,
  server: CopiedServer,
): Promise<{ mcpServerItemId: string; created: boolean }> {
  // Two copies of one server take turns, so the second one finds what the first one created.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
    `mcp-server-copy:v1:${input.spaceId.toLowerCase()}`,
  ]);
  const database = await databasesStore.getDatabaseByModuleId(client, MCP_SERVERS_MODULE_ID);
  if (!database) throw new Error("The space has no mcpServers database");
  const writer: WriterIdentity = { writerKind: "user" };
  const options = { writer, actingUserId: input.userId, humanWriterUserId: input.userId };

  const existingId = await lockLiveServerWithConfig(client, database.id, server.connectionConfig);
  let mcpServerItemId: string;
  if (existingId === null) {
    const item = await createItemWithClient(
      client,
      {
        databaseId: database.id,
        properties: { name: server.name, connectionConfig: server.connectionConfig, active: true },
      },
      options,
    );
    mcpServerItemId = item.id;
  } else {
    await updateItemWithClient(
      client,
      { databaseId: database.id, itemId: existingId, propertiesPatch: { name: server.name, active: true } },
      options,
    );
    mcpServerItemId = existingId;
  }
  if (server.credential === null) await deleteCredential(client, mcpServerItemId);
  else await storeCredential(client, { itemId: mcpServerItemId, ...server.credential });
  await enqueueMcpServerSync(client, { mcpServerItemId, actingUserId: input.userId });
  return { mcpServerItemId, created: existingId === null };
}
