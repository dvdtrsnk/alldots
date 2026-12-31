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

/** The shortest text whose reappearance inside another block still says it is the same block. */
const CONTAINED_LENGTH = 3;

function similarity(left: string, right: string): number {
  if (left === right) return 1;
  const [shorter, longer] = left.length < right.length ? [left, right] : [right, left];
  // A word or two added around a short line keeps too few pairs of letters in common to be told by them.
  if (shorter.length >= CONTAINED_LENGTH && longer.toLowerCase().includes(shorter.toLowerCase())) return 1;
  const first = bigrams(left);
  const second = bigrams(right);
  if (first.size === 0 || second.size === 0) return 0;
  let shared = 0;
  for (const pair of first) if (second.has(pair)) shared += 1;
  return (2 * shared) / (first.size + second.size);
}

/** Where in `removed`, from `from` on, stands the block `row` reads most like; -1 when none is alike enough. */
function rewrittenFrom(row: Row, removed: readonly Row[], from: number): number {
  let best = -1;
  let score = 0;
  for (let index = from; index < removed.length; index += 1) {
    const old = removed[index]!;
    if (old.state.type !== row.state.type) continue;
    const alike = similarity(plainText(old.state), plainText(row.state));
    if (alike >= CHANGED_SIMILARITY && alike > score) {
      best = index;
      score = alike;
    }
  }
  return best;
}

/**
 * A replace writes an edited block as one removed and one added, so within a stretch of them each added block takes the
 * removed one it reads most like, in the order of the page, and only the new one is kept, as changed.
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
    const paired = new Map<Row, Row>();
    let from = 0;
    for (const row of stretch) {
      if (row.mark !== "added") continue;
      const match = rewrittenFrom(row, removed, from);
      if (match === -1) continue;
      paired.set(row, { ...row, mark: "changed" });
      replaced.add(removed[match]!);
      from = match + 1;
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
