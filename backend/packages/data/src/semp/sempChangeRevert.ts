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
import { canonicalizeJson, type SempBlockEdit, type SempBlockState, type SempChangeEdit } from "@alldots/shared";
import { assertDatabaseAppModuleOpen, assertItemAppModuleOpen } from "../chokePoint/databaseGuards.js";
import { getItemsByIds, getItemsByIdsIncludingDeleted, lockItemById } from "../chokePoint/itemsStore.js";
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
import { CardinalityViolationError, ConflictError, NotFoundError } from "../errors.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { getTaskTreeDefinitionId, listSubtaskIds } from "../tasks/taskTree.js";
import type { SempReplyChange } from "./sempReplyChanges.js";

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

/** `false` when part of it was changed since and is left as it is. */
export function revertBlockEdits(doc: Y.Doc, edits: readonly SempBlockEdit[]): boolean {
  let complete = true;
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
    if (block && sameBlockState(blockStateOf(block), edit.after)) unchanged.push(edit.id);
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
  /** What the reply created in the tenant of the reverted item, by item. */
  createdByReply: ReadonlyMap<string, SempReplyChange>;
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

/** Whether an item the reply created is live and will stay so, as somebody has worked in it since. */
async function createdItemStays(client: PoolClient, itemId: string, context: SempRevertContext): Promise<boolean> {
  const entry = context.createdByReply.get(itemId);
  if (!entry) return false;
  const item = await lockItemById(client, entry.databaseId, itemId);
  if (!item || item.deletedAt !== null) return false;
  const { edit } = entry;
  if (!edit || edit.irreversible) return true;
  return edit.created !== undefined && !(await isAsLeft(client, entry, item.properties, edit.created, context));
}

/**
 * Of `blocks`, the subpages the reply created that are in the trash, by the id of the page. The trash of a page takes
 * its block out of the page above, so such a block is not missed where it is gone. The rows stay locked, so no restore
 * brings one back before the caller's transaction ends.
 */
async function trashedCreatedPages(
  client: PoolClient,
  blocks: readonly (SempBlockState | null)[],
  context: SempRevertContext,
): Promise<Set<string>> {
  const trashed = new Set<string>();
  for (const block of blocks) {
    if (block?.type !== "page" || block.pageId === undefined) continue;
    const entry = context.createdByReply.get(block.pageId);
    if (!entry) continue;
    const item = await lockItemById(client, entry.databaseId, block.pageId);
    if (item && item.deletedAt !== null) trashed.add(block.pageId);
  }
  return trashed;
}

/**
 * Whether trashing the task would take a task below it that is not going anyway, as the trash of a task takes all its
 * live subtasks: one the reply did not create and that did not come back with the task, or one it created that stays.
 */
async function keepsSubtask(
  client: PoolClient,
  taskId: string,
  context: SempRevertContext,
  cameBack: ReadonlySet<string>,
): Promise<boolean> {
  const definitionId = await getTaskTreeDefinitionId(client);
  if (definitionId === null) return false;
  for (const { id } of await getItemsByIds(client, await listSubtaskIds(client, definitionId, taskId))) {
    if (cameBack.has(id)) {
      if (await keepsSubtask(client, id, context, cameBack)) return true;
    } else if (!context.createdByReply.has(id) || (await createdItemStays(client, id, context))) return true;
  }
  return false;
}

/**
 * Whether an item the reply created or restored still holds what the reply left in it, the subpages and subtasks in it
 * included, so that trashing it takes nothing of anybody's. The values of system-owned properties follow from
 * other writes and are not compared.
 */
async function isAsLeft(
  client: PoolClient,
  { databaseId, itemId }: { databaseId: string; itemId: string },
  properties: Record<string, unknown>,
  created: NonNullable<SempChangeEdit["created"]>,
  context: SempRevertContext,
  /** The items that were restored with this one, whose trash with it takes back the restore. */
  cameBack: ReadonlySet<string> = new Set(),
): Promise<boolean> {
  const linkedByReply = context.linkedByReply(itemId);
  const empty = (value: unknown) => value === null || value === undefined || value === "";
  const schema = await listPropertiesByDatabase(client, databaseId);
  const derived = new Set(schema.filter((property) => property.owner === "system").map((property) => property.key));
  const keys = new Set([...Object.keys(properties), ...Object.keys(created.properties)]);
  for (const key of keys) {
    const now = properties[key];
    const then = created.properties[key];
    if (derived.has(key) || (empty(now) && empty(then))) continue;
    if (canonicalizeJson(now ?? null) !== canonicalizeJson(then ?? null)) return false;
  }
  const left = new Set(created.links);
  const linked = await listLinkedItemIds(client, itemId);
  if (linked.some((other) => !left.has(other) && !linkedByReply.has(other))) return false;
  if (await keepsSubtask(client, itemId, context, cameBack)) return false;
  for (const { state } of created.blocks) {
    if (state.pageId !== undefined && (await createdItemStays(client, state.pageId, context))) return false;
  }
  const doc = await getDocByItemId(client, itemId);
  if (doc?.kind !== "page") return created.blocks.length === 0;
  const gone = await trashedCreatedPages(
    client,
    created.blocks.map((block) => block.state),
    context,
  );
  const loaded = await loadDocWithClient(client, doc.id);
  try {
    const blocks = pageBlockStates(readPageBlocks(loaded));
    const present = new Set(blocks.map((block) => block.id));
    const written = new Map(
      created.blocks
        .filter(({ id, state }) => present.has(id) || state.pageId === undefined || !gone.has(state.pageId))
        .map((block) => [block.id, block.state]),
    );
    return (
      blocks.length === written.size &&
      blocks.every(({ id, state }) => {
        const was = written.get(id);
        return was !== undefined && sameBlockState(was, state);
      })
    );
  } finally {
    loaded.destroy();
  }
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
  // What it was linked to after the restore and the reply did not link came back with it.
  const linkedByReply = context.linkedByReply(entry.itemId);
  const put = new Set((entry.edit.relations ?? []).flatMap((link) => (link.op === "put" ? [link.targetItemId] : [])));
  const cameBack = new Set(created.links.filter((id) => !linkedByReply.has(id) && !put.has(id)));
  return isAsLeft(client, entry, locked.properties, created, context, cameBack);
}

/**
 * Undoes one entry on the caller's transaction, in the tenant that holds the item. `false` when part of it was left in
 * place, `"gone"` when the item is not in the tenant and database the reply wrote to; a refused write throws.
 */
export async function revertSempChange(
  client: PoolClient,
  entry: SempReplyChange & { edit: SempChangeEdit },
  context: SempRevertContext,
): Promise<boolean | "gone"> {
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
    if (item.deletedAt !== null) return true;
    const locked = await lockItemById(client, entry.databaseId, entry.itemId);
    const { created } = entry.edit;
    if (locked && created && !(await isAsLeft(client, entry, locked.properties, created, context))) {
      return false;
    }
    await trash();
    return true;
  }
  if (item.deletedAt !== null) {
    // What the reply restored is back in the trash already; what it only updated is left as it is there.
    if (entry.change !== "deleted") return entry.change === "restored";
    await restoreItemWithClient(client, entry.databaseId, entry.itemId, createActionQueueAffinity(), userId, writer);
  }
  const trashes = entry.change === "restored" && (await isAsRestored(client, entry, context));
  const complete = await revertContent(client, entry, context);
  if (trashes) await trash();
  return complete && (trashes || entry.change !== "restored");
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
    // A subpage that stays keeps its block here: one that no page names is swept to the trash.
    const undone: SempBlockEdit[] = [];
    for (const edit of blocks) {
      const pageId = edit.after?.pageId;
      // The restore of an item puts the blocks of its subpages back, which go to the trash and stay with it.
      if (entry.change === "restored" && edit.before === null && pageId !== undefined) continue;
      const stays =
        pageId !== undefined && edit.before?.pageId !== pageId && (await createdItemStays(client, pageId, context));
      if (stays) complete = false;
      else undone.push(edit);
    }
    const gone = await trashedCreatedPages(
      client,
      undone.map((edit) => edit.after),
      context,
    );
    const reverted = await mutateDocWithClient(client, doc.id, "user", (live) =>
      revertBlockEdits(live, withoutTrashedPages(live, undone, gone)),
    );
    complete = complete && reverted;
  }
  return complete;
}
