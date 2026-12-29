// The part `pages` of a shared project: the documents of its items and of their subpages. A page crosses as a new
// document of its present content; the original stays with the owner, detached from the item that left. The notes of a
// copied person or company are copied with their subpages.
import { randomUUID } from "node:crypto";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import type { PoolClient } from "pg";
import * as Y from "yjs";
import { requireAffectedRows } from "../../db/pool.js";
import { ensurePagesDatabase } from "../../docs/pagesDatabase.js";
import { PAGES_MODULE_ID } from "../../seed/pagesModuleKey.js";
import { insertCopies } from "../copiesStore.js";
import type { TransferHalf } from "../moveBetweenOwnTenants.js";
import {
  attachPreparedDoc,
  deleteDoc,
  detachDocs,
  encodeDoc,
  insertDoc,
  listSubpageIds,
  listSubpageTree,
  loadFullDoc,
  MAX_PAGES_WRITTEN_IN_MOVE,
  lockPageDocs,
  presentState,
  readPageSources,
  repointPageBlocks,
  type EncodedState,
  type PageSource,
  enqueuePageText,
} from "../pageDocs.js";
import { copiedOwnerIds, listPageOwnerIds } from "../preparePages.js";
import type { ProjectSet } from "../projectSet.js";
import { requireDatabaseId, type SystemSchema } from "../systemSchema.js";
import { readPreparedPages, savePreparedPage, type PreparedPage } from "../transferPagesStore.js";
import { NotPreparedError } from "../transferStorage.js";
import type { PartInsert, TransferPart } from "./part.js";

interface SubpageCopy {
  originalId: string;
  parentId: string;
  /** JSON text. */
  title: string;
}

/** The subpages of copied people and companies, which are copied too. */
async function readSubpageCopies(client: PoolClient, set: ProjectSet): Promise<SubpageCopy[]> {
  const ids = await listSubpageTree(client, copiedOwnerIds(set));
  const { rows } = await client.query<{ id: string; parent_id: string; title: string }>(
    `SELECT id, lower(properties ->> 'parentItemId') AS parent_id, coalesce(properties -> 'title', '""')::text AS title
       FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) ORDER BY id`,
    [ids],
  );
  return rows.map((row) => ({ originalId: row.id, parentId: row.parent_id, title: row.title }));
}

/** The pages of copied people and companies, read for a tenant that writes them from memory. */
export interface CopiedPages {
  subpages: readonly SubpageCopy[];
  sources: readonly PageSource[];
  /** By the item of a source. */
  states: ReadonlyMap<string, EncodedState>;
}

/** Reads the pages of the originals that `set` copies, and records the copies of their subpages for `spaceTenantId`. */
export async function takeCopiedPages(
  client: PoolClient,
  set: ProjectSet,
  spaceTenantId: string,
): Promise<{ pages: CopiedPages; subpageCopies: ReadonlyMap<string, string> }> {
  const ownerIds = await listPageOwnerIds(client, set);
  await lockPageDocs(client, ownerIds);
  const sources = await readPageSources(client, ownerIds);
  const states = new Map<string, EncodedState>();
  for (const source of sources) states.set(source.itemId, await presentState(client, source.docId));
  const subpages = await readSubpageCopies(client, set);
  const subpageCopies = await insertCopies(
    client,
    spaceTenantId,
    "page",
    subpages.map((page) => ({ id: page.originalId, base: null })),
  );
  return { pages: { subpages, sources, states }, subpageCopies };
}

/** Writes those pages for the copies, `copies` naming the copy of every original they are of. */
export async function insertCopiedPages(
  client: PoolClient,
  { subpages, sources, states }: CopiedPages,
  copies: ReadonlyMap<string, string>,
  target: SystemSchema,
  ownerUserId: string,
): Promise<void> {
  if (sources.length === 0 && subpages.length === 0) return;
  await ensurePagesDatabase(client);
  await insertSubpageCopies(client, subpages, copies, target, ownerUserId);
  const repointed = new Map([...copies].filter(([original]) => subpages.some((page) => page.originalId === original)));
  for (const source of sources) {
    await writePage(client, source, {
      itemId: copies.get(source.itemId) ?? source.itemId,
      prepared: undefined,
      changed: states.get(source.itemId),
      ownerUserId,
      repointed,
    });
  }
}

async function takePages(half: TransferHalf, set: ProjectSet, target: SystemSchema): Promise<PartInsert> {
  const { client, transfer } = half;
  const ownerIds = await listPageOwnerIds(client, set);
  await lockPageDocs(client, ownerIds);
  const sources = await readPageSources(client, ownerIds);
  const prepared = await readPreparedPages(client, transfer.id);

  const changed = new Map<string, EncodedState>();
  for (const source of sources) {
    if (prepared.get(source.itemId)?.sourceLastUpdateId === source.lastUpdateId) continue;
    if (changed.size === MAX_PAGES_WRITTEN_IN_MOVE) throw new NotPreparedError("too many changed pages");
    changed.set(source.itemId, await presentState(client, source.docId));
  }

  // The return finds the originals of a share by these rows, those of a page written only now included.
  for (const source of sources) {
    if (prepared.has(source.itemId)) continue;
    await savePreparedPage(client, {
      transferId: transfer.id,
      itemId: source.itemId,
      sourceDocId: source.docId,
      sourceLastUpdateId: "-1",
      preparedDocId: randomUUID(),
    });
  }

  const subpages = await readSubpageCopies(client, set);
  await insertCopies(
    client,
    transfer.spaceTenantId,
    "page",
    subpages.map((page) => ({ id: page.originalId, base: null })),
  );
  // Before the items go, whose key would delete the documents with them.
  await detachDocs(client, set.itemIds);

  return async ({ client: into, transfer: moving }, copies) => {
    await insertSubpageCopies(into, subpages, copies, target, moving.ownerUserId);
    const repointed = new Map(
      [...copies].filter(([original]) => subpages.some((page) => page.originalId === original)),
    );
    for (const source of sources) {
      await writePage(into, source, {
        itemId: copies.get(source.itemId) ?? source.itemId,
        prepared: prepared.get(source.itemId),
        changed: changed.get(source.itemId),
        ownerUserId: moving.ownerUserId,
        repointed,
      });
    }
    // What was prepared of a page that is gone since. A document a page left behind here says where it went, and stays.
    await deleteUnattachedPreparedDocs(into, prepared);
  };
}

/** Deletes the prepared documents that no item got, which may be none, and returns how many. */
export async function deleteUnattachedPreparedDocs(
  client: PoolClient,
  prepared: ReadonlyMap<string, PreparedPage>,
): Promise<number> {
  const { rowCount } = await client.query(
    "DELETE FROM docs WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND item_id IS NULL",
    [[...prepared.values()].map((page) => page.preparedDocId)],
  );
  return rowCount ?? 0;
}

async function insertSubpageCopies(
  client: PoolClient,
  subpages: readonly SubpageCopy[],
  copies: ReadonlyMap<string, string>,
  target: SystemSchema,
  ownerUserId: string,
): Promise<void> {
  if (subpages.length === 0) return;
  const databaseId = requireDatabaseId(target, PAGES_MODULE_ID);
  for (const page of subpages) {
    const id = copies.get(page.originalId);
    const parentId = copies.get(page.parentId);
    if (id === undefined || parentId === undefined) throw new Error("A subpage copy has no copy of its parent");
    requireAffectedRows(
      await client.query(
        `INSERT INTO items (id, database_id, properties, created_by, last_edited_by)
         VALUES ($1, $2, jsonb_build_object('title', $3::jsonb, 'parentItemId', $4::text), $5, $5)`,
        [id, databaseId, page.title, parentId, ownerUserId],
      ),
      "items subpage copy",
    );
  }
}

/**
 * Gives `itemId` the page of `source`: the prepared document, or with `changed` a new one of that state in its place.
 */
export async function writePage(
  client: PoolClient,
  source: PageSource,
  page: {
    itemId: string;
    prepared: PreparedPage | undefined;
    changed: EncodedState | undefined;
    ownerUserId: string;
    repointed: ReadonlyMap<string, string>;
  },
): Promise<void> {
  let docId = page.prepared?.preparedDocId;
  if (page.changed === undefined && docId !== undefined) {
    await attachPreparedDoc(client, docId, page.itemId);
  } else {
    if (page.changed === undefined) throw new NotPreparedError("a page");
    if (docId !== undefined) await deleteDoc(client, docId);
    docId = crypto.randomUUID();
    await insertDoc(client, {
      id: docId,
      itemId: page.itemId,
      attached: true,
      source,
      lastEditedByUser: source.lastEditedByUser === page.ownerUserId ? source.lastEditedByUser : null,
      content: page.changed,
    });
  }
  if (page.repointed.size > 0) await repointPreparedDoc(client, docId, page.repointed);
  await requeuePage(client, source, page.itemId);
}

/** Queues what a write to the document of a page leaves behind, which a transfer does not run. */
export async function requeuePage(client: PoolClient, { kind }: PageSource, itemId: string): Promise<void> {
  if (kind !== "page") return;
  enqueuePageText(client, itemId);
  await enqueueJob(
    client,
    CORE_TASK_NAMES.PAGE_TITLE_MIRROR,
    { itemId },
    { jobKey: `page-title-mirror:${itemId}`, jobKeyMode: "preserve_run_at" },
  );
}

/** Changes the state the document starts with, so the change is no part of its history. */
async function repointPreparedDoc(client: PoolClient, docId: string, ids: ReadonlyMap<string, string>): Promise<void> {
  const doc = await loadFullDoc(client, docId, { gc: true });
  try {
    const before = Y.encodeStateVector(doc);
    repointPageBlocks(doc, ids);
    if (Buffer.from(Y.encodeStateVector(doc)).equals(before)) return;
    const { state, stateVector } = encodeDoc(doc);
    requireAffectedRows(
      await client.query(
        "UPDATE doc_snapshots SET state = $2, state_vector = $3 WHERE tenant_id = app_tenant_default() AND doc_id = $1",
        [docId, state, stateVector],
      ),
      "doc_snapshots repoint",
    );
    requireAffectedRows(
      await client.query(
        "UPDATE doc_snapshot_history SET state = $2 WHERE tenant_id = app_tenant_default() AND doc_id = $1",
        [docId, state],
      ),
      "doc_snapshot_history repoint",
    );
  } finally {
    doc.destroy();
  }
}

export const pagesPart: TransferPart = {
  name: "pages",
  classes: {
    tables: {
      docs: {
        class: "rebuilt",
        columns: {
          id: "row",
          item_id: "item",
          detached_item_id: { holds: ["item"], never: "no route reads a detached document" },
          last_edited_by_user: "user",
        },
        keys: { docs_pkey: "part" },
      },
      doc_updates: { class: "rebuilt", columns: { doc_id: "row" }, keys: { doc_updates_pkey: "part" } },
      doc_snapshots: { class: "rebuilt", columns: { doc_id: "row" }, keys: { doc_snapshots_pkey: "part" } },
      doc_snapshot_history: {
        class: "rebuilt",
        columns: { id: "row", doc_id: "row" },
        keys: { doc_snapshot_history_pkey: "part" },
      },
      doc_history_updates: { class: "rebuilt", columns: { doc_id: "row" }, keys: { doc_history_updates_pkey: "part" } },
      project_transfer_pages: {
        class: "stays",
        columns: { transfer_id: [], item_id: [], source_doc_id: [], prepared_doc_id: [] },
      },
    },
    properties: {
      "pages.parentItemId": { holds: ["item"], writer: "docs/lockLiveItem.ts#lockLiveItem" },
    },
    tasks: {
      [CORE_TASK_NAMES.ITEM_SEARCH_PAGE_TEXT]: "requeued",
      [CORE_TASK_NAMES.PAGE_TITLE_MIRROR]: "requeued",
      [CORE_TASK_NAMES.DOC_COMPACTION_SWEEP]: "none",
      [CORE_TASK_NAMES.DOC_HISTORY_CLEANUP]: "none",
      [CORE_TASK_NAMES.PAGE_ORPHAN_SWEEP]: "none",
    },
  },
  related: (client, { itemIds }) => listSubpageIds(client, itemIds),
  take: takePages,
};
