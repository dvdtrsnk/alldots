import { describe, expect, it } from "vitest";
import type { PageBlock } from "@alldots/block-model";
import type { SempBlockEdit, SempBlockState } from "@alldots/shared";
import { buildReviewSegments } from "../sempReviewSegments.js";

function state(text: string): SempBlockState {
  return { type: "bullet", indent: 0, text: [{ insert: text }] };
}

function block(id: string, text: string): PageBlock {
  return {
    id,
    synthetic: false,
    type: "bullet",
    indent: 0,
    done: false,
    toggle: false,
    text: [{ insert: text }],
    pageId: null,
  };
}

describe("buildReviewSegments", () => {
  it.each([
    [
      "a short line with a word added",
      "mapa",
      "turistická mapa",
      [
        ["removed", "- čelovka"],
        ["changed", "- turistická mapa"],
      ],
    ],
    [
      "an unrelated line",
      "mapa",
      "zubní kartáček",
      [
        ["removed", "- čelovka"],
        ["removed", "- mapa"],
        ["added", "- zubní kartáček"],
      ],
    ],
  ])("marks a replace of %s", (_case, before, after, expected) => {
    const edits: SempBlockEdit[] = [
      { id: "old-torch", prevId: null, before: state("čelovka"), after: null },
      { id: "old", prevId: "old-torch", before: state(before), after: null },
      { id: "new", prevId: null, before: null, after: state(after) },
    ];

    const segments = buildReviewSegments("updated", [block("new", after)], edits);

    expect(segments.map((segment) => [segment.mark, segment.markdown.trim().split("\n").at(-1)]).sort()).toEqual(
      [...expected].sort(),
    );
  });
});
