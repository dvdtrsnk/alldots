// Write hooks that queue the copies of a shared project's people and companies after a write of an original. Each only
// queues inside the triggering write's transaction. A space has no rows of copies, so a write of a copy queues nothing.
import type { ItemRestoreHook, ItemUpdateHook, RelationEdgeChangedHook } from "../chokePoint/hooks.js";
import type { DatabaseRow } from "../types.js";
import { COMPANIES_MODULE_ID, PEOPLE_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { hasFollowedOriginals } from "./copiesStore.js";
import { queueCopiesOfWrittenItems } from "./sharedCopyQueue.js";

function holdsOriginals(database: DatabaseRow): boolean {
  return (
    database.system && (database.ownerModuleId === PEOPLE_MODULE_ID || database.ownerModuleId === COMPANIES_MODULE_ID)
  );
}

export const sharedCopyItemUpdateHook: ItemUpdateHook = async ({ client, database, item }) => {
  if (holdsOriginals(database)) await queueCopiesOfWrittenItems(client, [item.id]);
};

/** An original that comes back from the trash is followed again. */
export const sharedCopyItemRestoreHook: ItemRestoreHook = async ({ client, database, item }) => {
  if (holdsOriginals(database)) await queueCopiesOfWrittenItems(client, [item.id]);
};

/** A company linked to or unlinked from a person. */
export const sharedCopyEdgeChangedHook: RelationEdgeChangedHook = async ({ client, itemA, itemB }) => {
  if (!(await hasFollowedOriginals(client))) return;
  await queueCopiesOfWrittenItems(client, [itemA, itemB]);
};
