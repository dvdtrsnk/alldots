// SQL for `project_returned_pages`: the subpages that ended sharings left at a person or company of the tenant in
// scope. No `page` block names them, and no copy of the original takes them along.
import type { Pool, PoolClient } from "pg";
import { assertReaderDatabaseAccess, PERSON_READER } from "../agentGrants/agentDatabaseAccess.js";
import { getItemsByIdsIncludingDeleted } from "../chokePoint/itemsStore.js";
import { withTransaction, type Queryable } from "../db/pool.js";
import { NotFoundError } from "../errors.js";
import { requireRowCount } from "./movedRows.js";

export async function insertReturnedPage(client: PoolClient, pageId: string, itemId: string): Promise<void> {
  requireRowCount(
    await client.query("INSERT INTO project_returned_pages (page_id, item_id) VALUES ($1, $2)", [pageId, itemId]),
    1,
    "project_returned_pages insert",
  );
}

export async function isReturnedPage(client: Queryable, pageId: string): Promise<boolean> {
  const { rows } = await client.query(
    "SELECT 1 FROM project_returned_pages WHERE tenant_id = app_tenant_default() AND page_id = $1",
    [pageId],
  );
  return rows.length > 0;
}

/** Gives the duplicate of a returned page a row of its own, at the same person or company. */
export async function copyReturnedPageRow(client: PoolClient, pageId: string, copyPageId: string): Promise<void> {
  requireRowCount(
    await client.query(
      `INSERT INTO project_returned_pages (page_id, item_id)
       SELECT $2, item_id FROM project_returned_pages WHERE tenant_id = app_tenant_default() AND page_id = $1`,
      [pageId, copyPageId],
    ),
    1,
    "project_returned_pages duplicate",
  );
}

export interface ReturnedPageSummary {
  id: string;
  title: string;
  createdAt: string;
}

/** The live returned pages of a person or company, newest first. */
export async function listLiveReturnedPages(client: Queryable, itemId: string): Promise<ReturnedPageSummary[]> {
  const { rows } = await client.query<{ id: string; title: string | null; created_at: Date }>(
    `SELECT r.page_id AS id, i.properties ->> 'title' AS title, r.created_at
       FROM project_returned_pages r
       JOIN items i ON i.tenant_id = r.tenant_id AND i.id = r.page_id AND i.deleted_at IS NULL
      WHERE r.tenant_id = app_tenant_default() AND r.item_id = $1
      ORDER BY r.created_at DESC, r.page_id`,
    [itemId],
  );
  return rows.map((row) => ({ id: row.id, title: row.title ?? "", createdAt: row.created_at.toISOString() }));
}

/** SQL that holds for a row of `items` called `alias` that is no returned page. Only a constant alias is interpolated. */
export function notReturnedPageSql(alias: string): string {
  return `NOT EXISTS (SELECT 1 FROM project_returned_pages r WHERE r.tenant_id = ${alias}.tenant_id AND r.page_id = ${alias}.id)`;
}

/** The returned pages of an item of the tenant in scope; none for an item no sharing ever left one at. */
export async function readReturnedPages(pool: Pool, itemId: string): Promise<ReturnedPageSummary[]> {
  return withTransaction(pool, async (client) => {
    const [item] = await getItemsByIdsIncludingDeleted(client, [itemId]);
    const notFound = () => new NotFoundError("Item not found", { itemId });
    if (!item) throw notFound();
    // An item of a database the person has closed does not exist for them.
    await assertReaderDatabaseAccess(client, PERSON_READER, item.databaseId, "read", undefined, item.id, notFound);
    return listLiveReturnedPages(client, itemId);
  });
}
