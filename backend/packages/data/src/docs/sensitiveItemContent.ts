import type { PoolClient } from "pg";
import { sensitiveSourceDatabaseIdsByItem } from "../agentGrants/inheritedSensitivity.js";
import { listDatabaseLabelsByIds } from "../chokePoint/databasesStore.js";
import { resolvePageOwner } from "./pageOwnerDatabase.js";

/**
 * Whether content of the item may not be kept in a reply's history: its database (for a subpage, the one of its root
 * host) is sensitive, or the item inherits sensitivity.
 */
export async function isSensitiveItemContent(client: PoolClient, itemId: string): Promise<boolean> {
  const owner = await resolvePageOwner(client, itemId);
  const [database] = await listDatabaseLabelsByIds(client, [owner.databaseId]);
  if (database === undefined || database.sensitive) return true;
  const inherited = await sensitiveSourceDatabaseIdsByItem(client, [...new Set([itemId, owner.hostItemId])]);
  return inherited.size > 0;
}
