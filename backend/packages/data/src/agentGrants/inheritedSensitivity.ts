import type { PoolClient } from "pg";
import { PAGES_MODULE_ID } from "../seed/pagesModuleKey.js";
import { SENSITIVITY_INHERITING_MODULE_IDS } from "../seed/sensitiveDatabaseKeys.js";

// An item of the Files, Transcripts or Inbox system database linked to an item of a sensitive database, and a Pages
// item below one, is treated as sensitive: an agent needs access to every such database too. This module only finds
// them; `agentDatabaseAccess.ts` decides.

interface LinkRow {
  item_id: string;
  database_id: string;
}

/** The item above a page, and above that, as long as the one below is a page. `itemIds` is where it starts. */
function pageAncestorsSql(itemIds: string, pagesModule: string): string {
  const parent = `lower(page.properties ->> 'parentItemId')`;
  const isId = `${parent} ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`;
  const pages = `JOIN databases page_db ON page_db.id = page.database_id AND page_db.system
    AND page_db.owner_module_id = ${pagesModule}`;
  return `WITH RECURSIVE page_above (item_id, ancestor) AS (
      SELECT page.id, ${parent}::uuid FROM items page ${pages} WHERE page.id = ${itemIds} AND ${isId}
      UNION
      SELECT page_above.item_id, ${parent}::uuid FROM page_above
        JOIN items page ON page.id = page_above.ancestor ${pages} WHERE ${isId}
    )`;
}

/** A Pages item with a sensitive item above it, of a database `where` keeps. */
export function sensitivePageSql(itemId: string, pagesModule: string, where: string): string {
  return `EXISTS (${pageAncestorsSql(itemId, pagesModule)}
    SELECT 1 FROM page_above JOIN items above_item ON above_item.id = page_above.ancestor
      JOIN databases d ON d.id = above_item.database_id AND d.sensitive AND ${where})`;
}

/**
 * For each inheriting item, the sensitive databases it is linked to (either edge direction, other endpoint not
 * soft-deleted). The items themselves are not filtered by `deleted_at`: a trashed file stays as sensitive, so trash
 * reads and restores decide like live reads.
 */
export async function sensitiveSourceDatabaseIdsByItem(
  client: PoolClient,
  itemIds: readonly string[],
): Promise<Map<string, string[]>> {
  const byItem = new Map<string, string[]>();
  if (itemIds.length === 0) return byItem;
  const { rows } = await client.query<LinkRow>(
    `SELECT DISTINCT self.id AS item_id, other_db.id AS database_id
     FROM items self
     JOIN databases self_db ON self_db.id = self.database_id AND self_db.system AND self_db.owner_module_id = ANY($2::text[])
     JOIN item_relations e ON e.item_a = self.id OR e.item_b = self.id
     JOIN items other ON other.id = CASE WHEN e.item_a = self.id THEN e.item_b ELSE e.item_a END AND other.deleted_at IS NULL
     JOIN databases other_db ON other_db.id = other.database_id AND other_db.sensitive
     WHERE self.id = ANY($1::uuid[])
     ORDER BY 1, 2`,
    [itemIds, SENSITIVITY_INHERITING_MODULE_IDS],
  );
  const below = await client.query<LinkRow>(
    `${pageAncestorsSql("ANY($1::uuid[])", "$2")}
     SELECT DISTINCT page_above.item_id, d.id AS database_id FROM page_above
       JOIN items above_item ON above_item.id = page_above.ancestor
       JOIN databases d ON d.id = above_item.database_id AND d.sensitive
      ORDER BY 1, 2`,
    [itemIds, PAGES_MODULE_ID],
  );
  for (const row of [...rows, ...below.rows]) {
    const databaseIds = byItem.get(row.item_id) ?? [];
    databaseIds.push(row.database_id);
    byItem.set(row.item_id, databaseIds);
  }
  return byItem;
}

export async function sensitiveSourceDatabaseIds(client: PoolClient, itemId: string): Promise<string[]> {
  return (await sensitiveSourceDatabaseIdsByItem(client, [itemId])).get(itemId.toLowerCase()) ?? [];
}

/** The ids among `itemIds` linked to one of `databaseIds` (typically the databases the project may not read). */
export async function itemIdsLinkedToDatabases(
  client: PoolClient,
  itemIds: readonly string[],
  databaseIds: ReadonlySet<string>,
): Promise<Set<string>> {
  if (databaseIds.size === 0) return new Set();
  const links = await sensitiveSourceDatabaseIdsByItem(client, itemIds);
  return new Set([...links].filter(([, sourceIds]) => sourceIds.some((id) => databaseIds.has(id))).map(([id]) => id));
}
