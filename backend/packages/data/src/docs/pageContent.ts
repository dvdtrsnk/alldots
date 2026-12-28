// Whether the page of an item holds something that would be lost with the item, for a caller that removes it for good.
import * as Y from "yjs";
import type { PoolClient } from "pg";
import { getBlocksMap, readPageBlocks } from "@alldots/block-model";
import { getDatabaseByModuleId, listInlineDatabaseIds } from "../chokePoint/databasesStore.js";
import { loadDocWithClient } from "./docPersistence.js";
import { getDocByItemId, readPageStatesForItems } from "./docsStore.js";
import { PAGES_MODULE_ID } from "./pagesDatabase.js";

/** Any block but an empty `text` one; a block of a type unknown here is read as a `text` block, and counts. */
function holdsContent(doc: Y.Doc): boolean {
  const stored = getBlocksMap(doc);
  return readPageBlocks(doc).some(
    (block) => block.id !== null && (block.text.length > 0 || stored.get(block.id)?.get("sys:flavour") !== "text"),
  );
}

/**
 * A trashed inline database counts, because the removal of its item would delete it or be refused. A subpage trashed before its host does
 * not, because it stays in the trash; one that shares the host's `deleted_at` was live until the host was trashed.
 */
async function hasInlineDatabaseOrSubpage(client: PoolClient, itemIds: readonly string[]): Promise<boolean> {
  if ((await listInlineDatabaseIds(client, itemIds)).length > 0) return true;
  const pages = await getDatabaseByModuleId(client, PAGES_MODULE_ID);
  if (pages === null) return false;
  const { rows } = await client.query<{ id: string }>(
    `SELECT page.id FROM items page JOIN items host ON host.id::text = page.properties->>'parentItemId'
      WHERE page.database_id = $1 AND host.id = ANY($2::uuid[])
        AND (page.deleted_at IS NULL OR page.deleted_at = host.deleted_at)
      LIMIT 1`,
    [pages.id, itemIds],
  );
  return rows.length > 0;
}

/**
 * Whether the page of any item has content: a block other than an empty text placeholder, an inline database or a
 * subpage. An item without a document, or with an empty one, has none. Takes no lock, so it does not decide a removal.
 */
export async function hasPageContent(client: PoolClient, itemIds: readonly string[]): Promise<boolean> {
  if (await hasInlineDatabaseOrSubpage(client, itemIds)) return true;
  return (await readPageStatesForItems(client, [...itemIds])).some((state) => {
    const doc = new Y.Doc();
    try {
      if (state.snapshot) Y.applyUpdate(doc, state.snapshot);
      for (const update of state.updates) Y.applyUpdate(doc, update);
      return holdsContent(doc);
    } finally {
      doc.destroy();
    }
  });
}

/**
 * `hasPageContent` of one item whose row the caller holds `FOR UPDATE`, so no first document, inline database or subpage
 * can commit for it. Also holds the document's stored rows: an open append is waited for and read, a later one waits.
 */
export async function hasPageContentLocked(client: PoolClient, itemId: string): Promise<boolean> {
  if (await hasInlineDatabaseOrSubpage(client, [itemId])) return true;
  const row = await getDocByItemId(client, itemId);
  if (row === null) return false;
  const doc = await loadDocWithClient(client, row.id);
  try {
    return holdsContent(doc);
  } finally {
    doc.destroy();
  }
}
