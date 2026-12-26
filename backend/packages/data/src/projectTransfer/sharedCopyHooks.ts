// Write hooks that queue the copies of a shared project's people, companies and health records after a write of an
// original. Each only
// queues inside the triggering write's transaction. A space has no rows of copies, so a write of a copy queues nothing.
import type { PoolClient } from "pg";
import type {
  ItemDeleteHook,
  ItemPurgeHook,
  ItemRestoreHook,
  ItemUpdateHook,
  RelationEdgeChangedHook,
} from "../chokePoint/hooks.js";
import type { DatabaseRow } from "../types.js";
import { PAGES_MODULE_ID } from "../seed/pagesModuleKey.js";
import {
  COMPANIES_MODULE_ID,
  FILES_MODULE_ID,
  HEALTH_RECORDS_MODULE_ID,
  PEOPLE_MODULE_ID,
} from "../seed/tenDatabaseKeys.js";
import { hasFollowedOriginals } from "./copiesStore.js";
import { queueCopiesOfWrittenItems } from "./sharedCopyQueue.js";

/** The system databases whose items an original can be, or hold: a record's files and the subpages of its notes. */
const FOLLOWED_MODULE_IDS: readonly string[] = [
  PEOPLE_MODULE_ID,
  COMPANIES_MODULE_ID,
  HEALTH_RECORDS_MODULE_ID,
  FILES_MODULE_ID,
  PAGES_MODULE_ID,
];

function holdsOriginals(database: DatabaseRow): boolean {
  return database.system && database.ownerModuleId !== null && FOLLOWED_MODULE_IDS.includes(database.ownerModuleId);
}

export const sharedCopyItemUpdateHook: ItemUpdateHook = async ({ client, database, item }) => {
  if (holdsOriginals(database)) await queueCopiesOfWrittenItems(client, [item.id]);
};

/** An original that comes back from the trash is followed again. */
export const sharedCopyItemRestoreHook: ItemRestoreHook = async ({ client, database, item }) => {
  if (!holdsOriginals(database) || !(await hasFollowedOriginals(client))) return;
  // A company that was in the trash as a person was copied has no copy yet, so its people are followed too.
  const linked = database.ownerModuleId === COMPANIES_MODULE_ID ? await listLinkedItemIds(client, item.id) : [];
  await queueCopiesOfWrittenItems(client, [item.id, ...linked]);
};

async function listLinkedItemIds(client: PoolClient, itemId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT CASE WHEN item_a = $1 THEN item_b ELSE item_a END AS id FROM item_relations
      WHERE tenant_id = app_tenant_default() AND $1 IN (item_a, item_b)`,
    [itemId],
  );
  return rows.map((row) => row.id);
}

/** A company linked to or unlinked from a person. */
export const sharedCopyEdgeChangedHook: RelationEdgeChangedHook = async ({ client, itemA, itemB }) => {
  if (!(await hasFollowedOriginals(client))) return;
  await queueCopiesOfWrittenItems(client, [itemA, itemB]);
};

/** A record or a file that goes to the trash, or for good, leaves the copy. */
export const sharedCopyItemDeleteHook: ItemDeleteHook = async ({ client, database, item }) => {
  if (holdsOriginals(database)) await queueCopiesOfWrittenItems(client, [item.id]);
};

export const sharedCopyItemPurgeHook: ItemPurgeHook = async ({ client, database, item }) => {
  if (holdsOriginals(database)) await queueCopiesOfWrittenItems(client, [item.id]);
};
