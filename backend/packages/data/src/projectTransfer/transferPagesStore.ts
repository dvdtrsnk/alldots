// SQL for `project_transfer_pages`, the pages a transfer prepared. The rows are in the owner's personal tenant, so every
// call is made in its scope.
import type { PoolClient } from "pg";
import { requireAffectedRows } from "../db/pool.js";

export interface PreparedPage {
  sourceDocId: string;
  /** The last update of the source the prepared document holds; `-1` while it is being written. */
  sourceLastUpdateId: string;
  preparedDocId: string;
}

export async function readPreparedPages(client: PoolClient, transferId: string): Promise<Map<string, PreparedPage>> {
  const { rows } = await client.query<{
    item_id: string;
    source_doc_id: string;
    source_last_update_id: string;
    prepared_doc_id: string;
  }>(
    `SELECT item_id, source_doc_id, source_last_update_id, prepared_doc_id FROM project_transfer_pages
      WHERE tenant_id = app_tenant_default() AND transfer_id = $1`,
    [transferId],
  );
  return new Map(
    rows.map((row) => [
      row.item_id,
      {
        sourceDocId: row.source_doc_id,
        sourceLastUpdateId: row.source_last_update_id,
        preparedDocId: row.prepared_doc_id,
      },
    ]),
  );
}

/**
 * The documents any transfer of the tenant in scope names as prepared. One of them that is detached waits for no page.
 */
export async function listPreparedDocIds(client: PoolClient): Promise<Set<string>> {
  const { rows } = await client.query<{ prepared_doc_id: string }>(
    "SELECT prepared_doc_id FROM project_transfer_pages WHERE tenant_id = app_tenant_default()",
  );
  return new Set(rows.map((row) => row.prepared_doc_id));
}

export async function savePreparedPage(
  client: PoolClient,
  page: PreparedPage & { transferId: string; itemId: string },
): Promise<void> {
  requireAffectedRows(
    await client.query(
      `INSERT INTO project_transfer_pages
         (transfer_id, item_id, source_doc_id, source_last_update_id, prepared_doc_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, transfer_id, item_id) DO UPDATE
         SET source_doc_id = EXCLUDED.source_doc_id, source_last_update_id = EXCLUDED.source_last_update_id,
             prepared_doc_id = EXCLUDED.prepared_doc_id`,
      [page.transferId, page.itemId, page.sourceDocId, page.sourceLastUpdateId, page.preparedDocId],
    ),
    "project_transfer_pages save",
  );
}

export async function deletePreparedPages(client: PoolClient, transferId: string): Promise<void> {
  await client.query("DELETE FROM project_transfer_pages WHERE tenant_id = app_tenant_default() AND transfer_id = $1", [
    transferId,
  ]);
}

/** The documents of the tenant in scope that a share or an item move into `spaceTenantId` made pages from. */
export async function listSharedSourceDocIds(client: PoolClient, spaceTenantId: string): Promise<Set<string>> {
  const { rows } = await client.query<{ source_doc_id: string }>(
    `SELECT p.source_doc_id FROM project_transfer_pages p JOIN project_transfers t ON t.id = p.transfer_id
      WHERE p.tenant_id = app_tenant_default() AND t.space_tenant_id = $1 AND t.direction IN ('share', 'item')`,
    [spaceTenantId],
  );
  return new Set(rows.map((row) => row.source_doc_id));
}

/** Forgets what the shares and item moves into `spaceTenantId` prepared and returns the items whose pages they took. */
export async function takeSharedPageItems(client: PoolClient, spaceTenantId: string): Promise<string[]> {
  const { rows, rowCount } = await client.query<{ item_id: string }>(
    `DELETE FROM project_transfer_pages p USING project_transfers t
      WHERE p.tenant_id = app_tenant_default() AND t.id = p.transfer_id AND t.space_tenant_id = $1
        AND t.direction IN ('share', 'item')
     RETURNING p.item_id`,
    [spaceTenantId],
  );
  return rowCount === 0 ? [] : rows.map((row) => row.item_id);
}

/** Forgets what the shares into `spaceTenantId` prepared for items that left it, whose originals are theirs again. */
export async function deleteSharedPagesOfItems(
  client: PoolClient,
  spaceTenantId: string,
  itemIds: readonly string[],
): Promise<number> {
  const { rowCount } = await client.query(
    `DELETE FROM project_transfer_pages p USING project_transfers t
      WHERE p.tenant_id = app_tenant_default() AND t.id = p.transfer_id AND t.space_tenant_id = $1
        AND t.direction IN ('share', 'item') AND p.item_id = ANY($2::uuid[])`,
    [spaceTenantId, itemIds],
  );
  return rowCount ?? 0;
}
