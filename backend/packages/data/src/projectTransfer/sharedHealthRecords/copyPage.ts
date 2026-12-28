// The page of a copy: the present state of the original with its subpage links leading to the copies and every other link
// to an item the space does not have taken out. The visible words stay.
import * as Y from "yjs";
import type { PoolClient } from "pg";
import { getBlocksMap } from "@alldots/block-model";
import { encodeDoc, repointPageBlocks, type EncodedState } from "../pageDocs.js";

const ITEM_LINK =
  /^alldots:\/\/(?:items|page)\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(.*)$/;

interface Link {
  text: Y.Text;
  index: number;
  length: number;
  href: string;
  target: string;
  /** The target as the href spells it. */
  written: string;
}

function itemLinks(doc: Y.Doc): Link[] {
  const links: Link[] = [];
  for (const block of getBlocksMap(doc).values()) {
    const text = block instanceof Y.Map ? block.get("text") : null;
    if (!(text instanceof Y.Text)) continue;
    let index = 0;
    const delta: unknown = text.toDelta();
    for (const op of Array.isArray(delta) ? (delta as unknown[]) : []) {
      if (typeof op !== "object" || op === null || !("insert" in op)) continue;
      const length = typeof op.insert === "string" ? op.insert.length : 1;
      const attributes = "attributes" in op && typeof op.attributes === "object" ? op.attributes : null;
      const link = attributes && "link" in attributes ? attributes.link : null;
      const href = typeof link === "object" && link !== null && "href" in link ? link.href : null;
      const match = typeof href === "string" ? ITEM_LINK.exec(href) : null;
      if (typeof href === "string" && match?.[1] !== undefined) {
        links.push({ text, index, length, href, target: match[1].toLowerCase(), written: match[1] });
      }
      index += length;
    }
  }
  return links;
}

/** `copies` maps the original page and record ids to the copies. A state of `null` is an empty page. */
export async function presentCopyPage(
  client: PoolClient,
  state: Uint8Array | null,
  copies: ReadonlyMap<string, string>,
): Promise<EncodedState> {
  const doc = new Y.Doc();
  // What this adds to the state is the same in every run, so an unchanged original gives the same bytes.
  doc.clientID = 1;
  try {
    if (state) Y.applyUpdate(doc, state);
    const links = itemLinks(doc);
    const targets = links.map((link) => copies.get(link.target) ?? link.target);
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND deleted_at IS NULL",
      [targets],
    );
    const there = new Set([...rows.map((row) => row.id), ...copies.values()]);
    doc.transact(() => {
      repointPageBlocks(doc, copies);
      for (const link of links) {
        const copy = copies.get(link.target);
        if (copy !== undefined) {
          link.text.format(link.index, link.length, { link: { href: link.href.replace(link.written, copy) } });
        } else if (!there.has(link.target)) {
          link.text.format(link.index, link.length, { link: null });
        }
      }
    });
    return encodeDoc(doc);
  } finally {
    doc.destroy();
  }
}
