// The pages of a project on its way back. A page that has an original of this share gets it back with what was written
// in the space appended to it, one update per update there; an original of an earlier share gets the whole present state
// of the space's page merged into it. A page that has no original moves as it is, with its history.
import { randomUUID } from "node:crypto";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import type { PoolClient } from "pg";
import * as Y from "yjs";
import { z } from "zod";
import { requireAffectedRows } from "../db/pool.js";
import { resolveDocHistoryRetentionDays, retentionHours } from "../docs/docHistoryConfig.js";
import { assertKnownValue } from "../dbRowValidation.js";
import type { CreatedBy, DocKind } from "../types.js";
import { insertRows, requireRowCount, takeRows } from "./movedRows.js";
import { listSharedSourceDocIds, readPreparedPages, type PreparedPage } from "./transferPagesStore.js";
import { NotPreparedError } from "./transferStorage.js";
import {
  encodeDoc,
  loadFullDoc,
  lockPageDocs,
  MAX_PAGES_WRITTEN_IN_MOVE,
  readPageSources,
  repointPageBlocks,
  restoreTrashedPageEntry,
  trashedPageEntries,
  enqueuePageText,
} from "./pageDocs.js";

const CREATED_BY: readonly CreatedBy[] = ["user", "ai_agent", "system"];

/** A page whose original waits detached with the owner. */
export interface WaitingOriginal {
  /** What `mergedThrough` gives for it. */
  since: string | undefined;
  earlierShare: boolean;
}

/** A document of the space, as far as the owner needs it: in full, unless an original waits for it. */
export interface SpacePage {
  docId: string;
  itemId: string;
  kind: DocKind;
  /** The greatest id of an update the document has had; `0` for one nobody wrote to. */
  lastUpdateId: string;
  /** `updates` holds those after this id. */
  updatesAfter: string;
  updates: readonly { id: string; update: Buffer; createdBy: CreatedBy; createdAt: string }[];
  /** Whether somebody, not the system, wrote to it in the space. */
  written: boolean;
  /**
   * The whole document, set for a page its original does not hold as it is now when the history was cut, so `updates`
   * does not say everything, or when that original is of an earlier share, which is merged with the whole.
   */
  wholeState: Buffer | null;
  /** Whether the rows of the document cross to the owner with the move; not so when an original waits there. */
  documentCarried: boolean;
}

export async function readSpacePages(
  client: PoolClient,
  itemIds: readonly string[],
  waiting: ReadonlyMap<string, WaitingOriginal> = new Map(),
): Promise<SpacePage[]> {
  // The lock of the documents' writers first, so what is read here is all there is.
  await lockPageDocs(client, itemIds);
  const pages: SpacePage[] = [];
  for (const source of await readPageSources(client, itemIds)) {
    const original = waiting.get(source.itemId);
    const unchanged = original?.since === source.lastUpdateId;
    // An original of an earlier share takes the whole state in place of the updates.
    const updatesAfter = unchanged || original?.earlierShare ? source.lastUpdateId : (original?.since ?? "0");
    const updates = await client.query<{ id: string; update: Buffer; created_by: string; created_at: string }>(
      `SELECT update_id::text AS id, update, created_by, created_at::text FROM doc_history_updates
        WHERE tenant_id = app_tenant_default() AND doc_id = $1 AND update_id > $2::bigint ORDER BY update_id`,
      [source.docId, updatesAfter],
    );
    // A re-baselined history keeps the updates it folded in no row but a baseline without an expiry.
    const folded = await client.query(
      `SELECT 1 FROM doc_snapshot_history
        WHERE tenant_id = app_tenant_default() AND doc_id = $1 AND expires_at IS NULL AND through_update_id > 0 LIMIT 1`,
      [source.docId],
    );
    const needsWhole = !unchanged && (folded.rows.length > 0 || original?.earlierShare === true);
    const wholeState = needsWhole ? await readWholeState(client, source.docId) : null;
    const written = await client.query(
      "SELECT 1 FROM docs WHERE tenant_id = app_tenant_default() AND id = $1 AND written_at IS NOT NULL",
      [source.docId],
    );
    pages.push({
      written: written.rows.length > 0,
      docId: source.docId,
      itemId: source.itemId,
      kind: source.kind,
      lastUpdateId: source.lastUpdateId,
      updatesAfter,
      documentCarried: original === undefined,
      updates: updates.rows.map((row) => ({
        id: row.id,
        update: row.update,
        createdBy: assertKnownValue(CREATED_BY, row.created_by, "doc update created by"),
        createdAt: row.created_at,
      })),
      wholeState,
    });
  }
  return pages;
}

/** The document with all its content as one state; locks it. */
export async function readWholeState(client: PoolClient, docId: string): Promise<Buffer> {
  const doc = await loadFullDoc(client, docId);
  try {
    return encodeDoc(doc).state;
  } finally {
    doc.destroy();
  }
}

async function insertUpdate(
  client: PoolClient,
  docId: string,
  update: Uint8Array,
  createdBy: CreatedBy,
  createdAt: string | null,
): Promise<string> {
  const bytes = Buffer.from(update);
  const { rows } = await client.query<{ id: string; created_at: string }>(
    `INSERT INTO doc_updates (doc_id, update, created_by, created_at)
     VALUES ($1, $2, $3, coalesce($4::timestamptz, now())) RETURNING id::text, created_at::text`,
    [docId, bytes, createdBy, createdAt],
  );
  const row = rows[0];
  if (!row) throw new Error("A document update was not inserted");
  await client.query(
    `INSERT INTO doc_history_updates (update_id, doc_id, update, created_by, created_at, expires_at)
     VALUES ($1, $2, $3, $4, $5::timestamptz, $5::timestamptz + make_interval(hours => $6::int))`,
    [row.id, docId, bytes, createdBy, row.created_at, retentionHours(resolveDocHistoryRetentionDays())],
  );
  return row.id;
}

async function hasUpdate(client: PoolClient, docId: string, update: Buffer, createdAt: string): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1 FROM doc_history_updates
      WHERE tenant_id = app_tenant_default() AND doc_id = $1 AND created_at = $2::timestamptz AND update = $3 LIMIT 1`,
    [docId, createdAt, update],
  );
  return rows.length > 0;
}

/**
 * The update of the space's document up to which an original has it already, out of what a preparation recorded for it.
 * `undefined` for an original of an earlier share nothing was merged into: it lacks even a page nobody wrote to there.
 */
export function mergedThrough(recorded: string | undefined, earlierShare: boolean): string | undefined {
  return recorded ?? (earlierShare ? undefined : "0");
}

/** `mergedThrough` of what a preparation recorded for `original`, or nothing when it recorded another document. */
function originalHolds(made: PreparedPage | undefined, original: string, earlierShare: boolean): string | undefined {
  return mergedThrough(made?.preparedDocId === original ? made.sourceLastUpdateId : undefined, earlierShare);
}

/**
 * The originals that wait detached in the tenant in scope for the return of the space, by item, and what each holds of
 * the space's page. The move reads this before its halves begin, to take no more of the space than these lack.
 */
export async function readWaitingOriginals(
  client: PoolClient,
  transfer: { id: string; spaceTenantId: string },
): Promise<Map<string, WaitingOriginal>> {
  const shared = await listSharedSourceDocIds(client, transfer.spaceTenantId);
  const prepared = await readPreparedPages(client, transfer.id);
  const { rows } = await client.query<{ id: string; detached_item_id: string }>(
    "SELECT id, detached_item_id FROM docs WHERE tenant_id = app_tenant_default() AND detached_item_id IS NOT NULL",
  );
  return new Map(
    rows.map((row) => {
      const earlierShare = !shared.has(row.id);
      const since = originalHolds(prepared.get(row.detached_item_id), row.id, earlierShare);
      return [row.detached_item_id, { since, earlierShare }];
    }),
  );
}

export interface AppendOptions {
  /** Updates up to this id of the space's document are in the original already. */
  since: string;
  /**
   * For an original of an earlier share: the whole present state of the space's page, merged as one update in place of
   * the updates there.
   */
  wholeState?: Buffer;
  /** By the copy's id, the id of what the `page` blocks of the original named before. */
  originalsOfCopies: ReadonlyMap<string, string>;
  /** Keeps the version from before the return in the history: for an original its owner could edit meanwhile. */
  keepVersion: boolean;
}

/** Of the entries of `trashedPages`, those of the pages that are in the trash of the tenant in scope. */
async function stillTrashed(client: PoolClient, entries: ReadonlyMap<string, unknown>): Promise<Map<string, unknown>> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id::text FROM items
      WHERE tenant_id = app_tenant_default() AND id::text = ANY($1::text[]) AND deleted_at IS NOT NULL`,
    [[...entries.keys()].map((pageId) => pageId.toLowerCase())],
  );
  const trashed = new Set(rows.map((row) => row.id));
  return new Map([...entries].filter(([pageId]) => trashed.has(pageId.toLowerCase())));
}

/**
 * Brings the content of the space's page into the original. An update or a state the original holds already changes
 * nothing, so this may run at any time before the move and again in it.
 */
export async function appendToOriginal(
  client: PoolClient,
  docId: string,
  page: Pick<SpacePage, "updates" | "wholeState">,
  options: AppendOptions,
): Promise<void> {
  const doc = await loadFullDoc(client, docId);
  try {
    const before = encodeDoc(doc);
    const { wholeState } = options;
    // A page of an original of an earlier share may have left the trash since. What the space's page lists itself comes
    // with the merge.
    const trashedBefore = wholeState ? await stillTrashed(client, trashedPageEntries(doc)) : trashedPageEntries(doc);
    let last: string | null = null;
    let lastEdit: { at: string; by: CreatedBy } | null = null;
    for (const row of wholeState ? [] : page.updates) {
      if (BigInt(row.id) <= BigInt(options.since)) continue;
      if (await hasUpdate(client, docId, row.update, row.createdAt)) continue;
      Y.applyUpdate(doc, row.update);
      last = await insertUpdate(client, docId, row.update, row.createdBy, row.createdAt);
      lastEdit = { at: row.createdAt, by: row.createdBy };
    }
    const captured: Uint8Array[] = [];
    doc.on("update", (update: Uint8Array) => captured.push(update));
    const state = wholeState ?? page.wholeState;
    if (state !== null) Y.applyUpdate(doc, Y.diffUpdate(state, Y.encodeStateVector(doc)));
    doc.transact(() => {
      repointPageBlocks(doc, options.originalsOfCopies);
      // Entries the preparation took out of the space's page come back with the sync of a whole state.
      for (const [pageId, entry] of trashedBefore) restoreTrashedPageEntry(doc, pageId, entry);
    });
    for (const update of captured) last = await insertUpdate(client, docId, update, "system", null);
    if (last === null) return;
    if (options.keepVersion) await keepVersions(client, docId, before.state, encodeDoc(doc).state, last);
    requireAffectedRows(
      await client.query(
        `UPDATE docs SET last_edited_at = GREATEST(last_edited_at, coalesce($2::timestamptz, now())),
                last_edited_by = coalesce($3, last_edited_by)
          WHERE tenant_id = app_tenant_default() AND id = $1`,
        [docId, lastEdit?.at ?? null, lastEdit?.by ?? null],
      ),
      "docs last edit",
    );
  } finally {
    doc.destroy();
  }
}

/**
 * Two checkpoints around the appended updates, which carry earlier times than the owner's own edits: a version just
 * before now is the original as it was, one from now on holds both.
 */
async function keepVersions(
  client: PoolClient,
  docId: string,
  before: Buffer,
  after: Buffer,
  throughUpdateId: string,
): Promise<void> {
  for (const [state, ago] of [
    [before, "1 millisecond"],
    [after, "0"],
  ] as const) {
    await client.query(
      `INSERT INTO doc_snapshot_history (doc_id, state, through_update_id, represented_at, expires_at, created_by)
       VALUES ($1, $2, $3, now() - $4::interval, now() + make_interval(hours => $5::int), 'system')`,
      [docId, state, throughUpdateId, ago, retentionHours(resolveDocHistoryRetentionDays())],
    );
  }
}

/** The rows of the documents of the space's items, which are deleted from it before the items are. */
export interface TakenDocs {
  docs: readonly string[];
  snapshots: readonly string[];
  updates: readonly string[];
  history: readonly string[];
  versions: readonly string[];
}

/**
 * Deletes the documents of the pages from the space and returns the rows of those that cross. With `leaveDetached` each
 * document leaves a detached one behind, which says whose it was.
 */
export async function takeDocs(
  client: PoolClient,
  pages: readonly SpacePage[],
  { leaveDetached }: { leaveDetached: boolean },
): Promise<TakenDocs> {
  const docIds = pages.filter((page) => page.documentCarried).map((page) => page.docId);
  const of = (table: "doc_snapshots" | "doc_updates" | "doc_history_updates" | "doc_snapshot_history") =>
    takeRows(client, table, "x.doc_id = ANY($1::uuid[])", [docIds]);
  const snapshots = await of("doc_snapshots");
  const updates = await of("doc_updates");
  const history = await of("doc_history_updates");
  const versions = await of("doc_snapshot_history");
  const docs = await takeRows(client, "docs", "x.id = ANY($1::uuid[])", [docIds]);
  // Their other rows go with them, by the foreign keys, and none is sent back.
  const left = pages.filter((page) => !page.documentCarried).map((page) => page.docId);
  const leftDocs = await takeRows(client, "docs", "x.id = ANY($1::uuid[])", [left]);
  requireRowCount({ rowCount: leftDocs.length }, left.length, "the delete of documents that stay behind");
  const gone = [...docs, ...leftDocs];
  if (leaveDetached && gone.length > 0) {
    const detached = await client.query(
      `INSERT INTO docs (id, detached_item_id, kind, created_at)
       SELECT x.id, x.item_id, x.kind, x.created_at FROM jsonb_populate_recordset(null::docs, $1::jsonb) x`,
      [`[${gone.join(",")}]`],
    );
    requireRowCount(detached, gone.length, "the detached documents of moved items");
  }
  return { docs, snapshots, updates, history, versions };
}

/** Puts the documents of `docIds`, out of those taken, into the tenant in scope, each as the document of `itemOf`. */
export async function insertDocs(
  client: PoolClient,
  taken: TakenDocs,
  itemOf: ReadonlyMap<string, string>,
  ownerUserId: string,
  renamed: ReadonlyMap<string, string> = new Map(),
): Promise<void> {
  const only = (rows: readonly string[], column: "id" | "doc_id") =>
    rows.filter((row) => itemOf.has(idOf(row, column)));
  const names = JSON.stringify(Object.fromEntries(renamed));
  const insertOfDocs = (
    table: "doc_snapshots" | "doc_updates" | "doc_history_updates" | "doc_snapshot_history",
    rows: readonly string[],
  ) =>
    insertRows(
      client,
      table,
      only(rows, "doc_id"),
      { doc_id: "coalesce(($2::jsonb ->> x.doc_id::text)::uuid, x.doc_id)" },
      [names],
    );
  await insertRows(
    client,
    "docs",
    only(taken.docs, "id"),
    {
      id: "coalesce(($4::jsonb ->> x.id::text)::uuid, x.id)",
      item_id: "($2::jsonb ->> x.id::text)::uuid",
      last_edited_by_user: "CASE WHEN x.last_edited_by_user = $3::uuid THEN x.last_edited_by_user END",
    },
    [JSON.stringify(Object.fromEntries(itemOf)), ownerUserId, names],
  );
  await insertOfDocs("doc_snapshots", taken.snapshots);
  await insertOfDocs("doc_updates", taken.updates);
  await insertOfDocs("doc_history_updates", taken.history);
  await insertOfDocs("doc_snapshot_history", taken.versions);
}

function idOf(row: string, column: "id" | "doc_id"): string {
  return z.uuid().parse(z.record(z.string(), z.unknown()).parse(JSON.parse(row))[column]);
}

/**
 * The detached documents of the tenant in scope but those of `except`, by the item each was the document of; of two of
 * one item, the one whose history starts later. `withHistory` leaves out the bare rows a move to the person leaves,
 * which hold no page.
 */
export async function listDetachedDocs(
  client: PoolClient,
  itemIds: readonly string[],
  { except = new Set(), withHistory = false }: { except?: ReadonlySet<string>; withHistory?: boolean } = {},
): Promise<Map<string, string>> {
  const { rows } = await client.query<{ id: string; detached_item_id: string }>(
    `SELECT id, detached_item_id FROM docs
      WHERE tenant_id = app_tenant_default() AND detached_item_id = ANY($1::uuid[]) AND NOT id = ANY($2::uuid[])
        AND (NOT $3::boolean OR history_available_from IS NOT NULL)
      ORDER BY history_available_from NULLS FIRST, id`,
    [itemIds, [...except], withHistory],
  );
  return new Map(rows.map((row) => [row.detached_item_id, row.id]));
}

export interface ReturnedPages {
  pages: readonly SpacePage[];
  taken: TakenDocs;
  /** By the item of the space, the file it folds into. */
  folded: ReadonlyMap<string, string>;
  /** By the item of a copy, the returned page its document becomes the document of. */
  returnedPages: ReadonlyMap<string, string>;
  /** The items whose documents leave with the space. */
  leftBehind: ReadonlySet<string>;
  /** By the copy's id, the subpage it was copied from. */
  originalsOfPages: ReadonlyMap<string, string>;
  /** The items that came back under their own ids. */
  arrivingIds: readonly string[];
  prepared: ReadonlyMap<string, PreparedPage>;
  ownerUserId: string;
  spaceTenantId: string;
  /** A document left a detached one under its id behind, so it arrives under another. */
  renameDocs: boolean;
}

/**
 * Gives every returned item its page in the tenant in scope: the original with the content of the space's page, or the
 * document of the space when there is no original, or as the document of a returned page. Throws `NotPreparedError`
 * when too much is left to append.
 */
export async function bringPages(client: PoolClient, returned: ReturnedPages): Promise<void> {
  const { folded, originalsOfPages, arrivingIds, prepared, taken, returnedPages, leftBehind } = returned;
  const pages = returned.pages.filter((page) => !leftBehind.has(page.itemId));
  const detached = await listDetachedDocs(client, arrivingIds);
  const hosts = [...new Set(folded.values())];
  const attached = await client.query<{ id: string; item_id: string }>(
    "SELECT id, item_id FROM docs WHERE tenant_id = app_tenant_default() AND item_id = ANY($1::uuid[])",
    [hosts],
  );
  const originals = new Map([...detached, ...attached.rows.map((row) => [row.item_id, row.id] as const)]);
  const shared = await listSharedSourceDocIds(client, returned.spaceTenantId);
  const earlier = new Set([...detached.values()].filter((docId) => !shared.has(docId)));

  const moved = new Map<string, string>();
  const move = (page: SpacePage, itemId: string) => {
    // What was read in the space was decided by the originals that waited then.
    if (!page.documentCarried) throw new NotPreparedError("a page without an original was not read");
    moved.set(page.docId, itemId);
  };
  let changed = 0;
  for (const page of pages) {
    const returnedPage = returnedPages.get(page.itemId);
    if (returnedPage !== undefined) {
      move(page, returnedPage);
      continue;
    }
    const itemId = folded.get(page.itemId) ?? page.itemId;
    const original = originals.get(itemId);
    if (original === undefined) {
      move(page, itemId);
      continue;
    }
    const earlierShare = earlier.has(original);
    const since = originalHolds(prepared.get(page.itemId), original, earlierShare);
    if (since === page.lastUpdateId) continue;
    if (detached.has(itemId) && ++changed > MAX_PAGES_WRITTEN_IN_MOVE) throw new NotPreparedError("too many pages");
    const wholeState = earlierShare ? page.wholeState : undefined;
    if (wholeState === null || (!earlierShare && BigInt(since ?? "0") < BigInt(page.updatesAfter))) {
      throw new NotPreparedError("an original lacks more than was read");
    }
    await appendToOriginal(client, original, page, {
      since: since ?? "0",
      wholeState,
      originalsOfCopies: originalsOfPages,
      keepVersion: !detached.has(itemId),
    });
  }
  for (const [itemId, docId] of detached) await reattach(client, docId, itemId);
  const renamed = new Map(returned.renameDocs ? [...moved.keys()].map((docId) => [docId, randomUUID()]) : []);
  await insertDocs(client, taken, moved, returned.ownerUserId, renamed);
  for (const page of pages) {
    if (moved.has(page.docId) && originalsOfPages.size > 0) {
      await appendToOriginal(
        client,
        renamed.get(page.docId) ?? page.docId,
        { ...page, updates: [], wholeState: null },
        { since: "0", originalsOfCopies: originalsOfPages, keepVersion: false },
      );
    }
  }
  const titled = new Set(
    pages
      .filter((page) => page.kind === "page")
      .map((page) => returnedPages.get(page.itemId) ?? folded.get(page.itemId) ?? page.itemId),
  );
  for (const itemId of titled) {
    enqueuePageText(client, itemId);
    await enqueueJob(
      client,
      CORE_TASK_NAMES.PAGE_TITLE_MIRROR,
      { itemId },
      {
        jobKey: `page-title-mirror:${itemId}`,
        jobKeyMode: "preserve_run_at",
      },
    );
  }
}

export async function reattach(client: PoolClient, docId: string, itemId: string): Promise<void> {
  requireAffectedRows(
    await client.query(
      `UPDATE docs SET item_id = $2, detached_item_id = NULL
        WHERE tenant_id = app_tenant_default() AND id = $1 AND detached_item_id = $2`,
      [docId, itemId],
    ),
    "docs reattach",
  );
}
