/**
 * Collects what one operation wrote that its arguments and answer do not tell: the blocks its page writes added, changed
 * and removed, the edges a `relation.set` replaced and the items it created or restored, so a Semp reply can show and revert them. Only writes made inside
 * `recordPageEdits` are collected.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { PoolClient } from "pg";
import type { PageBlock } from "@alldots/block-model";
import { canonicalizeJson, type SempBlockEdit, type SempBlockState } from "@alldots/shared";
import { collectingBroughtItems } from "../chokePoint/broughtItems.js";
import { listeningToRelationSets, type ReplacedRelation } from "../chokePoint/recordRelationSet.js";
import { isSensitiveItemContent } from "./sensitiveItemContent.js";

/** The block edits one write made to the page of an item. */
export interface RecordedPageEdit {
  itemId: string;
  databaseId: string;
  /** No content may be kept for it. */
  sensitive: boolean;
  blocks: SempBlockEdit[];
}

export interface RecordedRelationSet extends ReplacedRelation {
  /** No content may be kept for it. */
  sensitive: boolean;
}

export interface PageEditRecorder {
  record(client: PoolClient, docId: string, before: PageBlock[], after: PageBlock[]): Promise<void>;
}

const storage = new AsyncLocalStorage<PageEditRecorder>();

export function activePageEditRecorder(): PageEditRecorder | undefined {
  return storage.getStore();
}

export function blockStateOf(block: PageBlock): SempBlockState {
  return {
    type: block.type,
    indent: block.indent,
    ...(block.done === undefined ? {} : { done: block.done }),
    ...(block.toggle === undefined ? {} : { toggle: block.toggle }),
    text: block.text.map((run) => ({
      insert: run.insert,
      ...(run.attributes === undefined ? {} : { attributes: { ...run.attributes } }),
    })),
    ...(block.pageId === null ? {} : { pageId: block.pageId }),
  };
}

/** The stored blocks of a page, each with its state. */
export function pageBlockStates(blocks: PageBlock[]): { id: string; state: SempBlockState }[] {
  return blocks.flatMap((block) =>
    block.synthetic || block.id === null ? [] : [{ id: block.id, state: blockStateOf(block) }],
  );
}

export function sameBlockState(left: SempBlockState, right: SempBlockState): boolean {
  return canonicalizeJson(left) === canonicalizeJson(right);
}

interface OrderedBlock {
  id: string;
  prevId: string | null;
  state: SempBlockState;
}

function ordered(blocks: PageBlock[]): Map<string, OrderedBlock> {
  const map = new Map<string, OrderedBlock>();
  let prevId: string | null = null;
  for (const block of blocks) {
    if (block.synthetic || block.id === null) continue;
    map.set(block.id, { id: block.id, prevId, state: blockStateOf(block) });
    prevId = block.id;
  }
  return map;
}

/** Removed blocks come first, in their old order, so each one's predecessor is reinserted before it. Moves are no edit. */
export function diffBlocks(before: PageBlock[], after: PageBlock[]): SempBlockEdit[] {
  const old = ordered(before);
  const next = ordered(after);
  const edits: SempBlockEdit[] = [];
  for (const block of old.values()) {
    if (!next.has(block.id)) edits.push({ id: block.id, before: block.state, after: null, prevId: block.prevId });
  }
  for (const block of next.values()) {
    const earlier = old.get(block.id);
    if (earlier === undefined) edits.push({ id: block.id, before: null, after: block.state, prevId: block.prevId });
    else if (!sameBlockState(earlier.state, block.state)) {
      edits.push({ id: block.id, before: earlier.state, after: block.state, prevId: earlier.prevId });
    }
  }
  return edits;
}

export async function recordPageEdits<T>(
  run: () => Promise<T>,
): Promise<{ result: T; pages: RecordedPageEdit[]; relationSets: RecordedRelationSet[]; brought: string[] }> {
  const brought = new Set<string>();
  const pages: RecordedPageEdit[] = [];
  const relationSets: RecordedRelationSet[] = [];
  const recordSet = async (client: PoolClient, set: ReplacedRelation) => {
    relationSets.push({ ...set, sensitive: await isSensitiveItemContent(client, set.itemId) });
  };
  const recorder: PageEditRecorder = {
    async record(client, docId, before, after) {
      const blocks = diffBlocks(before, after);
      if (blocks.length === 0) return;
      const { rows } = await client.query<{ item_id: string; database_id: string }>(
        `SELECT d.item_id, i.database_id FROM docs d JOIN items i ON i.id = d.item_id
          WHERE d.id = $1 AND d.kind = 'page'`,
        [docId],
      );
      const row = rows[0];
      if (!row) return;
      pages.push({
        itemId: row.item_id,
        databaseId: row.database_id,
        sensitive: await isSensitiveItemContent(client, row.item_id),
        blocks,
      });
    },
  };
  const result = await storage.run(recorder, () =>
    listeningToRelationSets(recordSet, () => collectingBroughtItems(brought, run)),
  );
  return { result, pages, relationSets, brought: [...brought] };
}
