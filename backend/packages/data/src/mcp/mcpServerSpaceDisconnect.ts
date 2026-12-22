import type { PoolClient } from "pg";
import * as databasesStore from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { deleteCredential } from "../credentials/externalCredentialsStore.js";
import { MCP_SERVERS_MODULE_ID } from "../seed/mcpModuleKeys.js";

/**
 * Deletes the stored credential of every MCP server of the space in scope, trashed ones included, and switches the
 * servers off. In the transaction of an ownership transfer: the credentials are the previous owner's.
 */
export async function disconnectSpaceMcpServers(client: PoolClient): Promise<void> {
  const database = await databasesStore.getDatabaseByModuleId(client, MCP_SERVERS_MODULE_ID);
  if (!database) throw new Error("The space has no mcpServers database");
  // Held, so the purge sweep deletes none of them between this read and the writes.
  for (const server of await itemsStore.lockAllItemsInDatabaseForShare(client, database.id)) {
    await deleteCredential(client, server.id);
    if (server.deletedAt === null) {
      await updateItemWithClient(client, {
        databaseId: database.id,
        itemId: server.id,
        propertiesPatch: { active: false },
      });
    } else {
      await itemsStore.setTrashedItemProperty(client, database.id, server.id, "active", false);
    }
  }
}
