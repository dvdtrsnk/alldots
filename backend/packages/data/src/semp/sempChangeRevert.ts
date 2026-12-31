/**
 * Undoing what a Semp reply wrote, as the person: every write goes through the choke point or the document writer, and
 * whatever the person changed since is left alone and reported.
 */
import type * as Y from "yjs";
import type { PoolClient } from "pg";
import {
  BLOCK_TYPE_RULES,
  deleteBlocks,
  insertBlocks,
  isBlockType,
  readPageBlocks,
  writeBlock,
  type BlockInput,
  type PageBlock,
} from "@alldots/block-model";
import {
  canonicalizeJson,
  type SempBlockEdit,
  type SempBlockState,
  type SempChangeEdit,
  type SempCreatedState,
} from "@alldots/shared";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { assertDatabaseAppModuleOpen, assertItemAppModuleOpen } from "../chokePoint/databaseGuards.js";
import { getItemsByIdsIncludingDeleted, lockItemById } from "../chokePoint/itemsStore.js";
import { itemDeleteWithClient, restoreItemWithClient } from "../chokePoint/itemTrash.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { listPropertiesByDatabase } from "../chokePoint/propertiesStore.js";
import { listLinkedItemIds } from "../chokePoint/relationsStore.js";
import { createRelationIfAbsentWithClient, deleteRelationWithClient } from "../chokePoint/relationOps.js";
import type { WriterIdentity } from "../chokePoint/writerKind.js";
import { withSavepoint } from "../db/pool.js";
import { loadDocWithClient, mutateDocWithClient } from "../docs/docPersistence.js";
import { getDocByItemId } from "../docs/docsStore.js";
import { lockLiveItem } from "../docs/lockLiveItem.js";
import { blockStateOf, pageBlockStates, sameBlockState } from "../docs/pageEditRecorder.js";
import { PAGES_MODULE_ID } from "../docs/pagesDatabase.js";
import { listLiveChildPageIds } from "../docs/pageTrash.js";
import { CardinalityViolationError, ChokePointError, ConflictError, NotFoundError } from "../errors.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import type { ItemRow } from "../types.js";
import type { SempReplyChange } from "./sempReplyChanges.js";
import { lockTrashCascade } from "./sempTrashCascade.js";

function blockInput(id: string, state: SempBlockState): BlockInput | null {
  if (!isBlockType(state.type)) return null;
  const rule = BLOCK_TYPE_RULES[state.type];
  return {
    id,
    type: state.type,
    indent: state.indent,
    ...(rule.hasDone ? { done: state.done ?? false } : {}),
    ...(rule.hasToggle ? { toggle: state.toggle ?? false } : {}),
    ...(rule.hasPageId && state.pageId !== undefined ? { pageId: state.pageId } : {}),
    text: state.text,
  };
}

function presentBlocks(doc: Y.Doc): Map<string, PageBlock> {
  return new Map(
    readPageBlocks(doc).flatMap((block) => (block.synthetic || block.id === null ? [] : [[block.id, block] as const])),
  );
}

type RemovedBlock = SempBlockEdit & { before: SempBlockState };

/**
 * The removed blocks in the order to put them back: each after the removed block it followed, and of two that followed
 * the same one, the later removal first.
 */
function removalOrder(edits: readonly SempBlockEdit[]): RemovedBlock[] {
  const pending = edits.filter((edit): edit is RemovedBlock => edit.after === null && edit.before !== null);
  const ordered: RemovedBlock[] = [];
  while (pending.length > 0) {
    const waiting = new Set(pending.map((edit) => edit.id));
    const ready = pending.map((edit) => edit.prevId === null || !waiting.has(edit.prevId)).lastIndexOf(true);
    ordered.push(...pending.splice(ready === -1 ? pending.length - 1 : ready, 1));
  }
  return ordered;
}

/** Whether a refused write means the person changed what it would write since. */
function isChangedSince(error: unknown): boolean {
  return error instanceof NotFoundError || error instanceof ConflictError || error instanceof CardinalityViolationError;
}

/**
 * `false` when part of it was changed since and is left as it is. A block that names a page of `staying` only since the
 * reply is left too, unless a block the reply did not add names that page as well: a page that no page names is swept
 * to the trash.
 */
function revertBlockEdits(doc: Y.Doc, edits: readonly SempBlockEdit[], staying: ReadonlySet<string>): boolean {
  let complete = true;
  const added = new Set(edits.filter((edit) => edit.before === null).map((edit) => edit.id));
  const isLastNameOfStaying = ({ id, before, after }: SempBlockEdit): boolean => {
    const pageId = after?.pageId;
    if (pageId === undefined || pageId === before?.pageId || !staying.has(pageId)) return false;
    return ![...presentBlocks(doc)].some(
      ([other, block]) => other !== id && !added.has(other) && block.pageId === pageId,
    );
  };
  // Removed blocks first, so that the added ones go last, as they may be what keeps the page from being empty.
  for (const edit of removalOrder(edits)) {
    const present = presentBlocks(doc);
    if (present.has(edit.id)) continue;
    const input = blockInput(edit.id, edit.before);
    if (!input) {
      complete = false;
      continue;
    }
    const anchor =
      edit.prevId === null ? null : present.has(edit.prevId) ? edit.prevId : ([...present.keys()].at(-1) ?? null);
    insertBlocks(doc, anchor, [input]);
  }
  for (const edit of edits) {
    if (edit.before === null || edit.after === null) continue;
    const block = presentBlocks(doc).get(edit.id);
    const state = block && blockStateOf(block);
    if (state && sameBlockState(state, edit.before)) continue;
    if (isLastNameOfStaying(edit)) {
      complete = false;
      continue;
    }
    const input = blockInput(edit.id, edit.before);
    if (!state || !input || !sameBlockState(state, edit.after)) complete = false;
    else writeBlock(doc, input);
  }
  const present = presentBlocks(doc);
  const unchanged: string[] = [];
  for (const edit of edits) {
    if (edit.before !== null || edit.after === null) continue;
    // A line the person rewrote is saved as a new block, so a missing one counts as changed since.
    const block = present.get(edit.id);
    if (block && sameBlockState(blockStateOf(block), edit.after) && !isLastNameOfStaying(edit)) unchanged.push(edit.id);
    else complete = false;
  }
  deleteBlocks(doc, unchanged);
  return complete;
}

/**
 * A block that left with its trashed subpage is not missed: one the reply added has nothing left to undo, and one it
 * made of an earlier block is undone as a removal, which puts the earlier block back.
 */
function withoutTrashedPages(
  doc: Y.Doc,
  edits: readonly SempBlockEdit[],
  trashed: ReadonlySet<string>,
): SempBlockEdit[] {
  const present = presentBlocks(doc);
  return edits.flatMap((edit) => {
    const pageId = edit.after?.pageId;
    if (present.has(edit.id) || pageId === undefined || !trashed.has(pageId)) return [edit];
    return edit.before === null ? [] : [{ ...edit, after: null }];
  });
}

export interface SempRevertContext {
  writer: WriterIdentity;
  userId: string;
  /** The items the reply linked with this one from their side. */
  linkedByReply: (itemId: string) => ReadonlySet<string>;
  /** The entries of what the reply created or restored in the tenant of the reverted item, by item. */
  madeByReply: ReadonlyMap<string, SempReplyChange>;
  /**
   * Every item the reply created or brought back from the trash in that tenant, with what it held; `null` where that
   * is not known.
   */
  broughtByReply: ReadonlyMap<string, SempCreatedState | null>;
  /** Of those, what came along with the write that created or restored another item, as it was right after it. */
  cameAlong: ReadonlyMap<string, SempCameAlong>;
}

export interface SempCameAlong {
  state: SempCreatedState;
  /** Whether it is part of a copy, so that the reply's own edits wrote all its blocks. */
  copied: boolean;
}

async function revertProperties(
  client: PoolClient,
  entry: SempReplyChange,
  properties: NonNullable<SempChangeEdit["properties"]>,
  context: SempRevertContext,
): Promise<boolean> {
  const item = await lockItemById(client, entry.databaseId, entry.itemId);
  if (!item) return false;
  let complete = true;
  const patch: Record<string, unknown> = {};
  for (const [key, { before, after }] of Object.entries(properties)) {
    const current = item.properties[key] ?? null;
    if (canonicalizeJson(current) === canonicalizeJson(before ?? null)) continue;
    if (canonicalizeJson(current) === canonicalizeJson(after ?? null)) patch[key] = before ?? null;
    else complete = false;
  }
  if (Object.keys(patch).length > 0) {
    await updateItemWithClient(
      client,
      { databaseId: entry.databaseId, itemId: entry.itemId, propertiesPatch: patch },
      { writer: context.writer, actingUserId: context.userId, queueAffinity: createActionQueueAffinity() },
    );
  }
  return complete;
}

/**
 * Undoes the entry of a subpage the reply created or restored before the page above it is written, on the same
 * transaction, so that nobody can write in the subpage between the two. Whether it is in the trash afterwards. An entry
 * that is marked already is not undone again, and a refused one is reported when its own turn comes.
 */
async function trashedWithUndo(
  client: PoolClient,
  entry: SempReplyChange,
  context: SempRevertContext,
): Promise<boolean> {
  const { edit } = entry;
  if (edit && !edit.irreversible && entry.revertedAt === undefined) {
    try {
      await withSavepoint(client, () => revertSempChange(client, { ...entry, edit }, context));
    } catch (error) {
      if (!(error instanceof ChokePointError)) throw error;
    }
  }
  const item = await lockItemById(client, entry.databaseId, entry.itemId);
  return item !== null && item.deletedAt !== null;
}

/**
 * Of `blocks`, the subpages the reply created or restored that are in the trash, by the id of the page. The trash of a
 * page takes its block out of the page above, so such a block is not missed where it is gone. The rows stay locked, so
 * no restore brings one back before the caller's transaction ends.
 */
async function trashedPagesOfReply(
  client: PoolClient,
  blocks: readonly (SempBlockState | null)[],
  context: SempRevertContext,
): Promise<Set<string>> {
  const trashed = new Set<string>();
  for (const block of blocks) {
    if (block?.type !== "page" || block.pageId === undefined) continue;
    const entry = context.madeByReply.get(block.pageId);
    if (!entry) continue;
    const item = await lockItemById(client, entry.databaseId, block.pageId);
    if (item && item.deletedAt !== null) trashed.add(block.pageId);
  }
  return trashed;
}

/**
 * Whether an item still holds what the reply left in it. The values of system-owned properties follow from other
 * writes and are not compared.
 */
async function holdsWhatWasLeft(
  client: PoolClient,
  { id: itemId, databaseId, properties }: ItemRow,
  state: SempCreatedState,
  context: SempRevertContext,
): Promise<boolean> {
  const linkedByReply = context.linkedByReply(itemId);
  const empty = (value: unknown) => value === null || value === undefined || value === "";
  const schema = await listPropertiesByDatabase(client, databaseId);
  const derived = new Set(schema.filter((property) => property.owner === "system").map((property) => property.key));
  const keys = new Set([...Object.keys(properties), ...Object.keys(state.properties)]);
  for (const key of keys) {
    const now = properties[key];
    const then = state.properties[key];
    if (derived.has(key) || (empty(now) && empty(then))) continue;
    if (canonicalizeJson(now ?? null) !== canonicalizeJson(then ?? null)) return false;
  }
  const left = new Set(state.links);
  const linked = await listLinkedItemIds(client, itemId);
  if (linked.some((other) => !left.has(other) && !linkedByReply.has(other))) return false;
  const doc = await getDocByItemId(client, itemId);
  if (doc?.kind !== "page") return state.blocks.length === 0;
  const gone = await trashedPagesOfReply(
    client,
    state.blocks.map((block) => block.state),
    context,
  );
  const loaded = await loadDocWithClient(client, doc.id);
  try {
    const blocks = pageBlockStates(readPageBlocks(loaded));
    const present = new Set(blocks.map((block) => block.id));
    const written = new Map(
      state.blocks
        .filter(({ id, state: was }) => present.has(id) || was.pageId === undefined || !gone.has(was.pageId))
        .map((block) => [block.id, block.state]),
    );
    return (
      blocks.length === written.size &&
      blocks.every(({ id, state: now }) => {
        const was = written.get(id);
        return was !== undefined && sameBlockState(was, now);
      })
    );
  } finally {
    loaded.destroy();
  }
}

/**
 * Whether trashing an item the reply created or restored takes nothing of anybody's: everything the trash would take
 * now was created or brought back by the reply and still holds what the reply left. An entry that did not record what
 * came with its item may only take the item alone.
 */
async function mayTrash(
  client: PoolClient,
  item: ItemRow,
  created: NonNullable<SempChangeEdit["created"]>,
  context: SempRevertContext,
): Promise<boolean> {
  const taken = await lockTrashCascade(client, item, context.writer.writerKind);
  if (taken.length > 1 && created.brought === undefined) return false;
  for (const row of taken) {
    const state = row.id === item.id ? created : context.broughtByReply.get(row.id);
    if (!state || !(await holdsWhatWasLeft(client, row, state, context))) return false;
  }
  return true;
}

/**
 * Whether what the reply restored may go back to the trash. In a shared project an item with subpages stays: they were
 * restored with it, and nothing tells what another member wrote in them since.
 */
async function isAsRestored(
  client: PoolClient,
  entry: SempReplyChange & { edit: SempChangeEdit },
  context: SempRevertContext,
): Promise<boolean> {
  const { created } = entry.edit;
  const locked = await lockItemById(client, entry.databaseId, entry.itemId);
  if (!locked || !created) return false;
  if (entry.spaceId !== undefined && created.blocks.some(({ state }) => state.pageId !== undefined)) return false;
  return mayTrash(client, locked, created, context);
}

/**
 * The block edits of an item that came along with another one, without the blocks that came with it: those stay in the
 * item, which goes to the trash with the other one or stays whole. What the reply wrote in them later is undone.
 */
function withoutCameAlong(edits: readonly SempBlockEdit[], { state, copied }: SempCameAlong): SempBlockEdit[] {
  const came = new Map(state.blocks.map((block) => [block.id, block.state]));
  const own = edits.flatMap((edit) => {
    const was = came.get(edit.id);
    if (edit.before !== null || edit.after === null || was === undefined) return [edit];
    return sameBlockState(was, edit.after) ? [] : [{ ...edit, before: was }];
  });
  if (!copied) return own;
  // A block the reply wrote with the copy and removed later has no edit left. That of a subpage follows the subpage.
  const edited = new Set(edits.map((edit) => edit.id));
  const removed = state.blocks.flatMap(({ id, state: before }, index): SempBlockEdit[] =>
    edited.has(id) || before.pageId !== undefined
      ? []
      : [{ id, prevId: state.blocks[index - 1]?.id ?? null, before, after: null }],
  );
  return [...own, ...removed];
}

/**
 * Undoes one entry on the caller's transaction, in the tenant that holds the item. `false` when part of it was left in
 * place, `"cameAlong"` when all that was left is what the undo of another entry takes to the trash or leaves, `"inTrash"`
 * when the item is in the trash and the reply did not delete it, `"gone"` when it is not in the tenant and database the reply
 * wrote to; a refused write throws.
 */
export async function revertSempChange(
  client: PoolClient,
  entry: SempReplyChange & { edit: SempChangeEdit },
  context: SempRevertContext,
): Promise<boolean | "cameAlong" | "inTrash" | "gone"> {
  const [item] = await getItemsByIdsIncludingDeleted(client, [entry.itemId]);
  if (!item || item.databaseId !== entry.databaseId) return "gone";
  const { writer, userId } = context;
  const trash = async () => {
    await itemDeleteWithClient(client, entry.databaseId, entry.itemId, {
      writer,
      actingUserId: userId,
      queueAffinity: createActionQueueAffinity(),
    });
  };
  if (entry.change === "created") {
    if (item.deletedAt !== null) return "inTrash";
    const locked = await lockItemById(client, entry.databaseId, entry.itemId);
    const { created } = entry.edit;
    if (locked && !(created && (await mayTrash(client, locked, created, context)))) {
      return false;
    }
    await trash();
    return true;
  }
  if (item.deletedAt !== null) {
    // What came along was in the trash or not there before the reply, so nothing brings it back.
    if (entry.change !== "restored" && context.cameAlong.has(entry.itemId)) return "cameAlong";
    if (entry.change !== "deleted") return "inTrash";
    await restoreItemWithClient(client, entry.databaseId, entry.itemId, createActionQueueAffinity(), userId, writer);
  }
  const cameAlong = entry.change === "restored" ? undefined : context.cameAlong.get(entry.itemId);
  const { blocks } = entry.edit;
  if (cameAlong && blocks) {
    const own = withoutCameAlong(blocks, cameAlong);
    const complete = await revertContent(client, { ...entry, edit: { ...entry.edit, blocks: own } }, context);
    const leavesBlocks = blocks.some((edit) => edit.before === null && !own.includes(edit));
    return complete && (leavesBlocks || entry.change === "deleted") ? "cameAlong" : complete;
  }
  const trashes = entry.change === "restored" && (await isAsRestored(client, entry, context));
  const complete = await revertContent(client, entry, context);
  if (trashes) await trash();
  return complete && (trashes || entry.change !== "restored");
}

/**
 * Locks the live subpages of an item and the pages of `named`, live or in the trash, in id order. The trash and the
 * restore of a subpage end in the document of the item, so every row comes before the first of them is trashed.
 */
async function lockSubpages(
  client: PoolClient,
  pagesDatabaseId: string,
  itemId: string,
  named: readonly string[],
): Promise<void> {
  await client.query(
    `SELECT id FROM items
      WHERE database_id = $1
        AND (id = ANY($3::uuid[]) OR (properties->>'parentItemId' = $2 AND deleted_at IS NULL))
      ORDER BY id
      FOR NO KEY UPDATE`,
    [pagesDatabaseId, itemId, named],
  );
}

/** The values, links and blocks the reply wrote to a live item. */
async function revertContent(
  client: PoolClient,
  entry: SempReplyChange & { edit: SempChangeEdit },
  context: SempRevertContext,
): Promise<boolean> {
  const { writer, userId } = context;
  const { properties, relations, blocks } = entry.edit;
  let complete = true;
  if (properties) complete = await revertProperties(client, entry, properties, context);
  // Backwards, so a single-valued relation is emptied before what it held returns.
  for (const { relationPropertyId, targetItemId, op, metadata } of [...(relations ?? [])].reverse()) {
    const edge = { relationPropertyId, callerItemId: entry.itemId, targetItemId };
    try {
      // Each link on its own, so one that no longer fits leaves the other writes of the item undone.
      await withSavepoint(client, async () => {
        if (op === "put") await deleteRelationWithClient(client, edge, undefined, writer, userId);
        else await createRelationIfAbsentWithClient(client, { ...edge, metadata }, undefined, writer, userId);
      });
    } catch (error) {
      if (!isChangedSince(error)) throw error;
      complete = false;
    }
  }
  if (blocks) {
    // The document writer does not check the app module switches, unlike the choke point writes above.
    await assertDatabaseAppModuleOpen(client, entry.databaseId);
    await assertItemAppModuleOpen(client, entry.itemId);
    await lockLiveItem(client, entry.itemId);
    const doc = await getDocByItemId(client, entry.itemId);
    if (doc?.kind !== "page") return false;
    // The restore of an item puts the blocks of its subpages back, which go to the trash and stay with it.
    const undone =
      entry.change === "restored"
        ? blocks.filter((edit) => edit.before !== null || edit.after?.pageId === undefined)
        : blocks;
    const named = undone.flatMap(({ before, after }) =>
      after?.pageId === undefined || after.pageId === before?.pageId ? [] : [after.pageId],
    );
    const pages = await getDatabaseByModuleId(client, PAGES_MODULE_ID);
    if (pages) await lockSubpages(client, pages.id, entry.itemId, named);
    const staying = new Set<string>();
    for (const pageId of named) {
      const made = context.madeByReply.get(pageId);
      if (made && !(await trashedWithUndo(client, made, context))) staying.add(pageId);
    }
    // Without locks, as the document is locked by now. A subpage whose trash waits for it takes its block out itself.
    if (pages) for (const id of await listLiveChildPageIds(client, pages.id, [entry.itemId])) staying.add(id);
    const gone = await trashedPagesOfReply(
      client,
      undone.map((edit) => edit.after),
      context,
    );
    const reverted = await mutateDocWithClient(client, doc.id, "user", (live) =>
      revertBlockEdits(live, withoutTrashedPages(live, undone, gone), staying),
    );
    complete = complete && reverted;
  }
  return complete;
}
