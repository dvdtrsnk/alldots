import { serializeBlocks, type PageBlock } from "@alldots/block-model";
import type { SempBlockEdit, SempBlockState } from "@alldots/shared";
import { blockStateOf } from "../docs/pageEditRecorder.js";

/** The page body as the change review draws it: one block a segment, in the order of the page. */
export type SempReviewMark = "same" | "added" | "changed" | "removed";

export interface SempReviewSegment {
  mark: SempReviewMark;
  markdown: string;
}

/** How alike the text of a removed and an added block must be to be read as one changed block. */
const CHANGED_SIMILARITY = 0.4;

interface Row {
  id: string;
  mark: SempReviewMark;
  state: SempBlockState;
}

function plainText(state: SempBlockState): string {
  return state.text.map((run) => run.insert).join("");
}

function bigrams(text: string): Set<string> {
  const lower = text.toLowerCase();
  const pairs = new Set<string>();
  for (let index = 0; index + 1 < lower.length; index += 1) pairs.add(lower.slice(index, index + 2));
  return pairs;
}

function similarity(left: string, right: string): number {
  if (left === right) return 1;
  const first = bigrams(left);
  const second = bigrams(right);
  if (first.size === 0 || second.size === 0) return 0;
  let shared = 0;
  for (const pair of first) if (second.has(pair)) shared += 1;
  return (2 * shared) / (first.size + second.size);
}

/**
 * A replace writes an edited block as one removed and one added, so within a stretch of them the n-th removed block is
 * paired with the n-th added one and, when they read alike, only the new one is kept, as changed.
 */
function pairRewrites(rows: readonly Row[]): Row[] {
  const result: Row[] = [];
  let index = 0;
  while (index < rows.length) {
    let end = index;
    while (end < rows.length && (rows[end]?.mark === "removed" || rows[end]?.mark === "added")) end += 1;
    if (end === index) {
      result.push(rows[index]!);
      index += 1;
      continue;
    }
    const stretch = rows.slice(index, end);
    const removed = stretch.filter((row) => row.mark === "removed");
    const replaced = new Set<Row>();
    let position = 0;
    const added = stretch.filter((row) => row.mark === "added");
    const paired = new Map<Row, Row>();
    for (const row of added) {
      const old = removed[position];
      if (!old) break;
      if (
        old.state.type === row.state.type &&
        similarity(plainText(old.state), plainText(row.state)) >= CHANGED_SIMILARITY
      ) {
        paired.set(row, { ...row, mark: "changed" });
        replaced.add(old);
        position += 1;
      }
    }
    for (const row of stretch) {
      if (!replaced.has(row)) result.push(paired.get(row) ?? row);
    }
    index = end;
  }
  return result;
}

function markdownOf(row: Row): string {
  const { state } = row;
  return serializeBlocks([{ id: row.id, ...state, pageId: state.pageId ?? null }], {
    resolvePageTitle: () => plainText(state),
  });
}

/**
 * `blocks` is the page as it is now. A removed block is drawn after the block it followed; a block the person changed
 * since keeps the mark the reply gave it.
 */
export function buildReviewSegments(
  change: "created" | "updated" | "deleted" | "restored",
  blocks: readonly PageBlock[],
  edits: readonly SempBlockEdit[],
): SempReviewSegment[] {
  const editOf = new Map(edits.map((edit) => [edit.id, edit]));
  const rows: Row[] = [];
  for (const block of blocks) {
    if (block.synthetic || block.id === null) continue;
    const edit = editOf.get(block.id);
    let mark: SempReviewMark = "same";
    if (change === "created") mark = "added";
    else if (change === "deleted") mark = "removed";
    else if (edit) mark = edit.before === null ? "added" : "changed";
    rows.push({ id: block.id, mark, state: blockStateOf(block) });
  }
  const present = new Set(rows.map((row) => row.id));
  for (const edit of edits) {
    if (edit.after !== null || edit.before === null || present.has(edit.id)) continue;
    const after = edit.prevId === null ? -1 : rows.findIndex((row) => row.id === edit.prevId);
    const at = edit.prevId !== null && after === -1 ? rows.length : after + 1;
    rows.splice(at, 0, { id: edit.id, mark: "removed", state: edit.before });
  }
  return pairRewrites(rows).map((row) => ({ mark: row.mark, markdown: markdownOf(row) }));
}
