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
import { CardinalityViolationError, ConflictError, NotFoundError } from "../errors.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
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
export function isChangedSince(error: unknown): boolean {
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

export interface SempRevertContext {
  writer: WriterIdentity;
  userId: string;
  /** The items the reply linked with the reverted one from their side. */
  linkedByReply: ReadonlySet<string>;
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
 * Whether a created item still holds what the reply left in it, so that trashing it takes nothing of the person's. The
 * values of system-owned properties follow from other writes and are not compared.
 */
async function isAsCreated(
  client: PoolClient,
  { databaseId, itemId }: { databaseId: string; itemId: string },
  properties: Record<string, unknown>,
  created: NonNullable<SempChangeEdit["created"]>,
  linkedByReply: ReadonlySet<string>,
): Promise<boolean> {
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
  const doc = await getDocByItemId(client, itemId);
  if (doc?.kind !== "page") return created.blocks.length === 0;
  const loaded = await loadDocWithClient(client, doc.id);
  try {
    const written = new Map(created.blocks.map((block) => [block.id, block.state]));
    const blocks = pageBlockStates(readPageBlocks(loaded));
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
 * Undoes one entry on the caller's transaction, in the tenant that holds the item. `false` when part of it was left in
 * place; a refused write throws.
 */
export async function revertSempChange(
  client: PoolClient,
  entry: SempReplyChange & { edit: SempChangeEdit },
  context: SempRevertContext,
): Promise<boolean> {
  const [item] = await getItemsByIdsIncludingDeleted(client, [entry.itemId]);
  if (!item || item.databaseId !== entry.databaseId) return false;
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
    if (locked && created && !(await isAsCreated(client, entry, locked.properties, created, context.linkedByReply))) {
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
  const complete = await revertContent(client, entry, context);
  if (entry.change === "restored") await trash();
  return complete;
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
    const reverted = await mutateDocWithClient(client, doc.id, "user", (live) => revertBlockEdits(live, blocks));
    complete = complete && reverted;
  }
  return complete;
}
