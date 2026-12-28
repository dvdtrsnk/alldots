// The rules of an `mcpServers` item write, inside the write's transaction: in a space only its owner and the system
// write one, and one without a connection stays switched off; `connectionConfig` is validated, a `stdio` config is
// confined to a human writer in an admin's tenant, and a server that holds a stored credential is not re-pointed by an
// agent.
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { currentTenantScope } from "@alldots/shared";
import { getTenantKind } from "../auth/usersStore.js";
import type {
  ItemCreateHookContext,
  ItemDeleteApprovalRefusal,
  ItemDeleteHookContext,
  ItemRestoreHookContext,
  ItemTrashPreLockHookContext,
  ItemUpdateHookContext,
} from "../chokePoint/hooks.js";
import type { WriterKind } from "../chokePoint/writerKind.js";
import { ValidationError } from "../errors.js";
import { hasCredential } from "../credentials/externalCredentialsStore.js";
import { MCP_SERVERS_MODULE_ID } from "../seed/mcpModuleKeys.js";
import { lockActiveMembership, spaceOwnerRequiredError } from "../tenancy/membershipsStore.js";
import { assertStorableMcpConnectionConfig } from "./mcpConnectionConfig.js";
import { publishMcpServersInvalidation } from "./mcpServersInvalidation.js";
import { tenantAllowsStdio } from "./stdioTransportPolicy.js";

/**
 * In a space an MCP server is written by the system and by a request of the active owner, whose membership is held
 * until the transaction ends. Every agent write is refused, an approved call included.
 */
async function assertSystemOrSpaceOwner(client: PoolClient, writerKind: WriterKind): Promise<void> {
  if (writerKind === "system" || (await getTenantKind(client)) !== "space") return;
  const scope = currentTenantScope();
  if (writerKind === "user" && scope?.kind === "tenant" && scope.member) {
    const membership = await lockActiveMembership(client, scope.tenantId, scope.member.userId);
    if (membership?.role === "owner") return;
  }
  throw spaceOwnerRequiredError();
}

async function assertWrittenConfigStorable(
  client: PoolClient,
  written: Record<string, unknown>,
  humanWriterUserId: string | undefined,
  writerKind: WriterKind,
): Promise<void> {
  if (!Object.hasOwn(written, "connectionConfig")) return;
  // An ownership transfer clears it.
  if (written.connectionConfig === null && writerKind === "system") return;
  const config = assertStorableMcpConnectionConfig(written.connectionConfig);
  if (config.transport !== "stdio") return;
  // One message for every refusal: it must not reveal whether the writer was an agent, an /mcp client or a non-admin.
  if (humanWriterUserId === undefined || !(await tenantAllowsStdio(client, humanWriterUserId))) {
    throw new ValidationError("A stdio MCP server can only be configured by an administrator", {
      field: "connectionConfig",
    });
  }
}

/** In a space a server whose connection a transfer cleared, or that never had one, is not switched on. */
async function assertSwitchedOnWithConfig(
  client: PoolClient,
  written: Record<string, unknown>,
  stored: Record<string, unknown>,
): Promise<void> {
  if (written.active !== true || (stored.connectionConfig ?? null) !== null) return;
  if ((await getTenantKind(client)) !== "space") return;
  throw new ValidationError("An MCP server without a connection cannot be switched on", { field: "active" });
}

// The credential is decrypted and sent to whatever URL the config holds at call time, so only a person may change it.
async function assertAgentMayChangeConfig(
  client: PoolClient,
  { item, propertiesPatch, previous, writer }: ItemUpdateHookContext,
): Promise<void> {
  if (writer.writerKind !== "agent" || !Object.hasOwn(propertiesPatch, "connectionConfig")) return;
  if (previous !== undefined && isDeepStrictEqual(previous.connectionConfig, propertiesPatch.connectionConfig)) return;
  if (await hasCredential(client, item.id)) {
    throw new ValidationError("The connection of this MCP server can only be changed by a person", {
      field: "connectionConfig",
    });
  }
}

export async function mcpServerItemCreateHook({
  client,
  database,
  properties,
  humanWriterUserId,
  writer,
}: ItemCreateHookContext): Promise<void> {
  if (database.ownerModuleId !== MCP_SERVERS_MODULE_ID) return;
  await assertSystemOrSpaceOwner(client, writer.writerKind);
  await assertWrittenConfigStorable(client, properties, humanWriterUserId, writer.writerKind);
  await assertSwitchedOnWithConfig(client, properties, properties);
}

/** A patch naming `active` on an MCP servers item publishes one `mcpServers` invalidation after commit. */
export async function mcpServerItemUpdateHook(context: ItemUpdateHookContext): Promise<void> {
  const { client, database, item, propertiesPatch, humanWriterUserId, writer } = context;
  if (database.ownerModuleId !== MCP_SERVERS_MODULE_ID) return;
  await assertSystemOrSpaceOwner(client, writer.writerKind);
  await assertWrittenConfigStorable(client, propertiesPatch, humanWriterUserId, writer.writerKind);
  await assertSwitchedOnWithConfig(client, propertiesPatch, item.properties);
  await assertAgentMayChangeConfig(client, context);
  if (Object.hasOwn(propertiesPatch, "active")) publishMcpServersInvalidation(client);
}

/** The trash and the restore of a server. */
export async function mcpServerItemTrashHook({
  client,
  database,
  writerKind,
}: ItemDeleteHookContext | ItemRestoreHookContext): Promise<void> {
  if (database.ownerModuleId === MCP_SERVERS_MODULE_ID) await assertSystemOrSpaceOwner(client, writerKind);
}

/** A purge names no writer: without an acting member in scope it is the system's. */
export async function mcpServerItemPurgePreLockHook({ client }: ItemTrashPreLockHookContext): Promise<void> {
  const scope = currentTenantScope();
  if (scope?.kind === "tenant" && scope.member) await assertSystemOrSpaceOwner(client, "user");
}

/** An agent's trash of a space's server is refused when it is asked for, so no approval request is queued for it. */
export async function mcpServerDeleteApprovalGuard({
  client,
}: {
  client: PoolClient;
}): Promise<ItemDeleteApprovalRefusal | null> {
  if ((await getTenantKind(client)) !== "space") return null;
  const { message, code } = spaceOwnerRequiredError();
  return { message, code };
}
