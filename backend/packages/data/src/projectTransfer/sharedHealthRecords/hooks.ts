// Write hooks of a shared project that decide where a copy of a health record is still shown. Each runs in the space's
// own write, so what nobody shows any more is erased with it. A tenant with no copy has no row, and nothing happens.
import type { PoolClient } from "pg";
import type {
  ItemDeleteHook,
  ItemPurgeHook,
  ItemRestoreHook,
  RelationEdgeChangedHook,
} from "../../chokePoint/hooks.js";
import { PROJECTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import type { DatabaseRow } from "../../types.js";
import { queueSharedHealthRecords, removeRecordFromProject, settleSharedHealthRecords } from "./lifecycle.js";

function isProjects(database: DatabaseRow): boolean {
  return database.system && database.ownerModuleId === PROJECTS_MODULE_ID;
}

export const sharedHealthItemDeleteHook: ItemDeleteHook = async ({ client, database }) => {
  if (isProjects(database)) await settleSharedHealthRecords(client);
};

export const sharedHealthItemPurgeHook: ItemPurgeHook = async ({ client, database }) => {
  if (isProjects(database)) await settleSharedHealthRecords(client);
};

export const sharedHealthItemRestoreHook: ItemRestoreHook = async ({ client, database }) => {
  if (isProjects(database)) await queueSharedHealthRecords(client);
};

async function isProject(client: PoolClient, itemId: string): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1 FROM items i JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
      WHERE i.tenant_id = app_tenant_default() AND i.id = $1 AND d.system AND d.owner_module_id = $2`,
    [itemId, PROJECTS_MODULE_ID],
  );
  return rows.length > 0;
}

export const sharedHealthEdgeChangedHook: RelationEdgeChangedHook = async ({ client, op, itemA, itemB }) => {
  if (op !== "delete") return;
  if (await isProject(client, itemA)) await removeRecordFromProject(client, itemB, itemA);
  else if (await isProject(client, itemB)) await removeRecordFromProject(client, itemA, itemB);
};
