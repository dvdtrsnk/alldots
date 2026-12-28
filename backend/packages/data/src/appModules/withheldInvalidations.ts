import type { PoolClient } from "pg";
import { listAppModuleHiddenItemIds } from "./appModuleHiddenItems.js";
import { listClosedAppModuleDatabaseIds } from "./closedAppModuleDatabases.js";

/**
 * An invalidation that names a database, and an item of it unless it is about its schema, or an `inboxCards` one, which
 * names a proposal card (an item of the open Processing proposals database) and no database.
 */
export type GatedInvalidation =
  | { scope: "schema"; databaseId: string }
  | { scope: "item"; databaseId: string; itemId: string }
  | { scope: "relation"; databaseId: string; counterpartDatabaseId: string; itemId: string }
  | { scope: "inboxCards"; cardId: string };

/** The item an invalidation names, in lower case: the card of an `inboxCards` one; a `schema` invalidation names none. */
function itemOf(message: GatedInvalidation): string | undefined {
  switch (message.scope) {
    case "schema":
      return undefined;
    case "inboxCards":
      return message.cardId.toLowerCase();
    default:
      return message.itemId.toLowerCase();
  }
}

/** The databases an invalidation names, which an `inboxCards` one does not. */
function databaseIdsOf(message: GatedInvalidation): string[] {
  switch (message.scope) {
    case "inboxCards":
      return [];
    case "relation":
      return [message.databaseId, message.counterpartDatabaseId];
    default:
      return [message.databaseId];
  }
}

/**
 * Whether each invalidation is withheld from the clients of the tenant in scope: when the database it names is closed
 * because its app module is off (a relation invalidation names both ends of its edge and is withheld when either is),
 * and when an `item` or `relation` invalidation names an item that a disabled app module hides although its own
 * database is open (`listAppModuleHiddenItemIds`): a Pages subpage under a hidden host, a satellite such as the system
 * project of a closed database or a Files item only it links to, and what hangs under a satellite. An `inboxCards`
 * invalidation names only its card, which is hidden when it targets a closed database or is a recording card or the
 * card of a transcript while Transcripts is off. The switches are read without a lock.
 */
export async function withheldInvalidations(
  client: PoolClient,
  messages: readonly GatedInvalidation[],
): Promise<boolean[]> {
  const closed = await listClosedAppModuleDatabaseIds(client, { lock: "" });
  const namesClosedDatabase = (message: GatedInvalidation): boolean =>
    databaseIdsOf(message).some((databaseId) => closed.has(databaseId));
  // Every way an item is hidden starts at a closed database, so no item is looked up while there is none.
  const itemIds =
    closed.size === 0
      ? []
      : messages.filter((message) => !namesClosedDatabase(message)).flatMap((message) => itemOf(message) ?? []);
  const hidden = await listAppModuleHiddenItemIds(client, itemIds, { lock: "" });
  return messages.map((message) => {
    const itemId = itemOf(message);
    return namesClosedDatabase(message) || (itemId !== undefined && hidden.has(itemId));
  });
}
