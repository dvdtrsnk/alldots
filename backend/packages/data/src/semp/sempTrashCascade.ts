/** What trashing an item would take with it now, locked on the caller's transaction. */
import type { PoolClient } from "pg";
import { isCalendarsDatabase } from "../calendar/calendarRowHooks.js";
import { lockCalendarEvents } from "../calendar/calendarTrashHooks.js";
import { getDatabase, getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { runItemDeletePreLockHooks } from "../chokePoint/hooks.js";
import { collectCascadeRows } from "../chokePoint/itemSubtreeAccess.js";
import { lockItemById } from "../chokePoint/itemsStore.js";
import type { WriterIdentity } from "../chokePoint/writerKind.js";
import { lockLiveChildPageIds } from "../docs/pageTrash.js";
import { PAGES_MODULE_ID } from "../docs/pagesDatabase.js";
import type { ItemRow } from "../types.js";

/**
 * The live rows the trash of `root` would take, itself first: the rows of its cascade, and what the delete hooks of
 * those trash in turn, which are their subpages and a calendar's events, each with its own cascade. The root's delete
 * pre-lock hooks run first and every row is locked.
 */
export async function lockTrashCascade(
  client: PoolClient,
  root: { id: string; databaseId: string },
  writerKind: WriterIdentity["writerKind"],
): Promise<ItemRow[]> {
  const rootDatabase = await getDatabase(client, root.databaseId);
  if (rootDatabase?.ownerModuleId) {
    await runItemDeletePreLockHooks(rootDatabase.ownerModuleId, {
      client,
      database: rootDatabase,
      itemId: root.id,
      writerKind,
    });
  }
  const pages = await getDatabaseByModuleId(client, PAGES_MODULE_ID);
  const taken = new Map<string, ItemRow>();
  const trashedByOwnCall = [root];
  for (const call of trashedByOwnCall) {
    const start = await lockItemById(client, call.databaseId, call.id);
    if (!start || start.deletedAt !== null || taken.has(start.id)) continue;
    for (const row of await collectCascadeRows(client, start)) {
      const locked = await lockItemById(client, row.databaseId, row.id);
      if (!locked || locked.deletedAt !== null || taken.has(locked.id)) continue;
      taken.set(locked.id, locked);
      if (pages) {
        const childIds = await lockLiveChildPageIds(client, pages.id, locked.id);
        trashedByOwnCall.push(...childIds.map((id) => ({ id, databaseId: pages.id })));
      }
      const database = await getDatabase(client, locked.databaseId);
      if (database && isCalendarsDatabase(database)) {
        trashedByOwnCall.push(...(await lockCalendarEvents(client, database.id, locked.id, null)));
      }
    }
  }
  return [...taken.values()];
}
