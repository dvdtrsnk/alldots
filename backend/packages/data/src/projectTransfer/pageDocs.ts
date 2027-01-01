// The documents of pages as a transfer reads and writes them. It alone writes a detached document, and in the move it
// writes directly: neither a member nor a hook is in it.
import type { PoolClient } from "pg";
import * as Y from "yjs";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { getBlocksMap, readPageBlocks } from "@alldots/block-model";
import { requireAffectedRows } from "../db/pool.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { PAGES_MODULE_ID } from "../docs/pagesDatabase.js";
import { TRASHED_PAGES_MAP_NAME } from "../docs/pageTrash.js";
import { notReturnedPageSql } from "./returnedPagesStore.js";
import { assertKnownValue } from "../dbRowValidation.js";
import { enqueueSearchLaneJob } from "../search/searchLaneEnqueue.js";
import type { CreatedBy, DocKind } from "../types.js";

/** Holds nothing: what is written into it and deleted again only changes the version of the document. */
const TRANSFER_MAP_NAME = "transfer";

const DOC_KINDS: readonly DocKind[] = ["page", "canvas"];
const CREATED_BY: readonly CreatedBy[] = ["user", "ai_agent", "system"];

/** A move writes at most this many pages that changed since they were prepared; more are prepared again. */
export const MAX_PAGES_WRITTEN_IN_MOVE = 50;

/** An attached document and what tells whether it changed. */
export interface PageSource {
  docId: string;
  itemId: string;
  kind: DocKind;
  createdAt: string;
  lastEditedAt: string | null;
  lastEditedBy: CreatedBy | null;
  lastEditedByUser: string | null;
  /** The greatest id of an update the document has had; `0` without one. */
  lastUpdateId: string;
}

export interface EncodedState {
  state: Buffer;
  stateVector: Buffer;
}

/** The move deletes the search rows, which hold the text of the page, and writes documents without their jobs. */
export function enqueuePageText(client: PoolClient, itemId: string): void {
  enqueueSearchLaneJob(
    client,
    CORE_TASK_NAMES.ITEM_SEARCH_PAGE_TEXT,
    { itemId },
    { jobKey: itemId, jobKeyMode: "preserve_run_at" },
  );
}

/** The live Pages items under any of `parentIds`, without those below them. */
export async function listSubpageIds(
  client: PoolClient,
  parentIds: readonly string[],
  { withoutReturned = false }: { withoutReturned?: boolean } = {},
): Promise<string[]> {
  if (parentIds.length === 0) return [];
  const database = await getDatabaseByModuleId(client, PAGES_MODULE_ID);
  if (!database) return [];
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE tenant_id = app_tenant_default() AND database_id = $1 AND deleted_at IS NULL
        AND lower(properties ->> 'parentItemId') = ANY($2::text[])
        AND (NOT $3::boolean OR ${notReturnedPageSql("items")})
      ORDER BY id`,
    [database.id, parentIds, withoutReturned],
  );
  return rows.map((row) => row.id);
}

/**
 * Every live subpage below `rootIds`, at any depth, that a copy of those takes along: a page a sharing left there, and
 * what is below it, is not one of them.
 */
export async function listSubpageTree(client: PoolClient, rootIds: readonly string[]): Promise<string[]> {
  const found = new Set<string>();
  let frontier = [...rootIds];
  while (frontier.length > 0) {
    const level = await listSubpageIds(client, frontier, { withoutReturned: true });
    frontier = level.filter((id) => !found.has(id) && !rootIds.includes(id));
    for (const id of frontier) found.add(id);
  }
  return [...found];
}

export async function readPageSources(client: PoolClient, itemIds: readonly string[]): Promise<PageSource[]> {
  const { rows } = await client.query<{
    id: string;
    item_id: string;
    kind: string;
    created_at: string;
    last_edited_at: string | null;
    last_edited_by: string | null;
    last_edited_by_user: string | null;
    last_update_id: string;
  }>(
    `SELECT d.id, d.item_id, d.kind, d.created_at::text, d.last_edited_at::text, d.last_edited_by, d.last_edited_by_user,
            GREATEST(
              coalesce((SELECT max(id) FROM doc_updates WHERE tenant_id = d.tenant_id AND doc_id = d.id), 0),
              coalesce((SELECT max(update_id) FROM doc_history_updates WHERE tenant_id = d.tenant_id AND doc_id = d.id), 0),
              coalesce((SELECT max(through_update_id) FROM doc_snapshot_history WHERE tenant_id = d.tenant_id AND doc_id = d.id), 0)
            )::text AS last_update_id
       FROM docs d WHERE d.tenant_id = app_tenant_default() AND d.item_id = ANY($1::uuid[]) ORDER BY d.id`,
    [itemIds],
  );
  return rows.map((row) => ({
    docId: row.id,
    itemId: row.item_id,
    kind: assertKnownValue(DOC_KINDS, row.kind, "doc kind"),
    createdAt: row.created_at,
    lastEditedAt: row.last_edited_at,
    lastEditedBy:
      row.last_edited_by === null ? null : assertKnownValue(CREATED_BY, row.last_edited_by, "doc last edited by"),
    lastEditedByUser: row.last_edited_by_user,
    lastUpdateId: row.last_update_id,
  }));
}

/**
 * Unties the documents of the items from them; each says whose it was and keeps its rows. Returns how many there were,
 * which may be none.
 */
export async function detachDocs(client: PoolClient, itemIds: readonly string[]): Promise<number> {
  const { rowCount } = await client.query(
    `UPDATE docs SET detached_item_id = item_id, item_id = NULL
      WHERE tenant_id = app_tenant_default() AND item_id = ANY($1::uuid[])`,
    [itemIds],
  );
  return rowCount ?? 0;
}

/**
 * Locks the documents of the items as their writers do, `doc_snapshots` before `docs`, so no update is confirmed into
 * one of them between its read and the commit.
 */
export async function lockPageDocs(client: PoolClient, itemIds: readonly string[]): Promise<void> {
  await client.query(
    `SELECT s.doc_id FROM doc_snapshots s JOIN docs d ON d.tenant_id = s.tenant_id AND d.id = s.doc_id
      WHERE s.tenant_id = app_tenant_default() AND d.item_id = ANY($1::uuid[]) ORDER BY s.doc_id FOR UPDATE OF s`,
    [itemIds],
  );
  await client.query(
    "SELECT id FROM docs WHERE tenant_id = app_tenant_default() AND item_id = ANY($1::uuid[]) ORDER BY id FOR UPDATE",
    [itemIds],
  );
}

/** The document with all its content, deleted text included; locks it. */
export async function loadFullDoc(client: PoolClient, docId: string, options = { gc: false }): Promise<Y.Doc> {
  const snapshot = await client.query<{ state: Buffer }>(
    "SELECT state FROM doc_snapshots WHERE tenant_id = app_tenant_default() AND doc_id = $1 FOR UPDATE",
    [docId],
  );
  const updates = await client.query<{ update: Buffer }>(
    "SELECT update FROM doc_updates WHERE tenant_id = app_tenant_default() AND doc_id = $1 ORDER BY id",
    [docId],
  );
  const doc = new Y.Doc();
  doc.gc = options.gc;
  for (const row of snapshot.rows) Y.applyUpdate(doc, row.state);
  for (const row of updates.rows) Y.applyUpdate(doc, row.update);
  return doc;
}

export function encodeDoc(doc: Y.Doc): EncodedState {
  return { state: Buffer.from(Y.encodeStateAsUpdate(doc)), stateVector: Buffer.from(Y.encodeStateVector(doc)) };
}

/**
 * The present content alone, as another tenant may read it: garbage collection drops every deleted text and keeps the
 * blocks, their ids and what a device merges against. The page's version differs from that of the source.
 */
export async function presentState(
  client: PoolClient,
  docId: string,
  { marked = true }: { marked?: boolean } = {},
): Promise<EncodedState> {
  const doc = await loadFullDoc(client, docId, { gc: true });
  try {
    const trashed = doc.getMap<unknown>(TRASHED_PAGES_MAP_NAME);
    for (const pageId of [...trashed.keys()]) trashed.delete(pageId);
    // Unmarked for a copy that follows the page: a mark of its own would be new to the copy on every run.
    if (marked) {
      doc.transact(() => {
        const transfer = doc.getMap<boolean>(TRANSFER_MAP_NAME);
        transfer.set("moved", true);
        transfer.delete("moved");
      });
    }
    return encodeDoc(doc);
  } finally {
    doc.destroy();
  }
}

/** Makes the `page` blocks of the document that name a key of `ids` name its value. */
export function repointPageBlocks(doc: Y.Doc, ids: ReadonlyMap<string, string>): void {
  const blocks = getBlocksMap(doc);
  for (const block of readPageBlocks(doc)) {
    if (block.id === null || block.pageId === null) continue;
    const next = ids.get(block.pageId.toLowerCase());
    if (next !== undefined) blocks.get(block.id)?.set("pageId", next);
  }
}

export function trashedPageEntries(doc: Y.Doc): Map<string, unknown> {
  return new Map(doc.getMap<unknown>(TRASHED_PAGES_MAP_NAME).entries());
}

export function restoreTrashedPageEntry(doc: Y.Doc, pageId: string, entry: unknown): void {
  const trashed = doc.getMap<unknown>(TRASHED_PAGES_MAP_NAME);
  if (!trashed.has(pageId)) trashed.set(pageId, entry);
}

/**
 * A document of one state and no update, whose history starts at this transaction. `itemId` is detached when `attached`
 * is false. `lastEditedByUser` must be a member of the tenant or `null`.
 */
export async function insertDoc(
  client: PoolClient,
  doc: {
    id: string;
    itemId: string;
    attached: boolean;
    source: Pick<PageSource, "kind" | "createdAt" | "lastEditedAt" | "lastEditedBy">;
    lastEditedByUser: string | null;
    content: EncodedState;
  },
): Promise<void> {
  requireAffectedRows(
    await client.query(
      `INSERT INTO docs (id, item_id, detached_item_id, kind, created_at, history_available_from, last_edited_at,
                         last_edited_by, last_edited_by_user)
       VALUES ($1, CASE WHEN $3 THEN $2::uuid END, CASE WHEN $3 THEN NULL ELSE $2::uuid END, $4, $5::timestamptz, now(),
               $6::timestamptz, $7, $8)`,
      [
        doc.id,
        doc.itemId,
        doc.attached,
        doc.source.kind,
        doc.source.createdAt,
        doc.source.lastEditedAt,
        doc.source.lastEditedBy,
        doc.lastEditedByUser,
      ],
    ),
    "docs insert",
  );
  await client.query("INSERT INTO doc_snapshots (doc_id, state, state_vector) VALUES ($1, $2, $3)", [
    doc.id,
    doc.content.state,
    doc.content.stateVector,
  ]);
  await client.query(
    `INSERT INTO doc_snapshot_history (doc_id, state, through_update_id, represented_at, expires_at, created_by)
     VALUES ($1, $2, 0, now(), NULL, 'system')`,
    [doc.id, doc.content.state],
  );
}

/** Ties a prepared document to its item; its history starts now. */
export async function attachPreparedDoc(client: PoolClient, docId: string, itemId: string): Promise<void> {
  requireAffectedRows(
    await client.query(
      `UPDATE docs SET item_id = $2, detached_item_id = NULL, history_available_from = now()
        WHERE tenant_id = app_tenant_default() AND id = $1 AND item_id IS NULL`,
      [docId, itemId],
    ),
    "docs attach",
  );
  requireAffectedRows(
    await client.query(
      "UPDATE doc_snapshot_history SET represented_at = now() WHERE tenant_id = app_tenant_default() AND doc_id = $1",
      [docId],
    ),
    "doc_snapshot_history attach",
  );
}

export async function deleteDoc(client: PoolClient, docId: string): Promise<void> {
  await client.query("DELETE FROM docs WHERE tenant_id = app_tenant_default() AND id = $1", [docId]);
}
