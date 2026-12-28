import type { PoolClient } from "pg";
import * as databasesStore from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { deleteCredential } from "../credentials/externalCredentialsStore.js";
import { MCP_SERVERS_MODULE_ID } from "../seed/mcpModuleKeys.js";
import { resetMcpToolPermissions } from "./mcpGrantsAdminStore.js";

/**
 * Deletes the stored credential and the address of every MCP server of the space in scope, trashed ones included,
 * switches the servers off and resets the permissions of their tools (`resetMcpToolPermissions`). In the transaction of
 * an ownership transfer: the credentials, the addresses, which can carry a key too, the grants and the classifications
 * are the previous owner's.
 */
export async function disconnectSpaceMcpServers(client: PoolClient): Promise<void> {
  const database = await databasesStore.getDatabaseByModuleId(client, MCP_SERVERS_MODULE_ID);
  if (!database) return;
  // Held, so the purge sweep deletes none of them between this read and the writes.
  const servers = await itemsStore.lockAllItemsInDatabaseForShare(client, database.id);
  for (const server of servers) {
    await deleteCredential(client, server.id);
    if (server.deletedAt === null) {
      await updateItemWithClient(client, {
        databaseId: database.id,
        itemId: server.id,
        propertiesPatch: { active: false, connectionConfig: null },
      });
    } else {
      await itemsStore.setTrashedItemProperty(client, database.id, server.id, "active", false);
      await itemsStore.setTrashedItemProperty(client, database.id, server.id, "connectionConfig", null);
    }
  }
  await resetMcpToolPermissions(
    client,
    servers.map((server) => server.id),
  );
}
