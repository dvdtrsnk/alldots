import { collectItemLinks, type ParsedBlock } from "@alldots/block-model";
import type { Queryable } from "../db/pool.js";
import { ValidationError } from "../errors.js";

/**
 * `client` must be tenant-scoped (RLS hides other tenants' items), so unknown, trashed, foreign and malformed ids all
 * raise the same `ValidationError`, which never says which it was. `heldIds`, read only when a link names no live item,
 * are the links the written page holds already: a page whose linked item was trashed since stays writable.
 */
export async function assertItemLinksExist(
  client: Queryable,
  blocks: readonly Pick<ParsedBlock, "text">[],
  field: string,
  heldIds?: () => Promise<readonly string[]>,
): Promise<void> {
  const { ids, malformed } = collectItemLinks(blocks);
  let valid = !malformed;
  if (valid && ids.length > 0) {
    const { rows } = await client.query<{ id: string }>(
      `SELECT DISTINCT id FROM items WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`,
      [ids],
    );
    const live = new Set(rows.map((row) => row.id));
    const missing = ids.filter((id) => !live.has(id));
    const held = new Set(missing.length > 0 ? await heldIds?.() : []);
    valid = missing.every((id) => held.has(id));
  }
  if (!valid) {
    throw new ValidationError("Invalid item link", {
      issues: [{ path: field, code: "item_link_invalid", message: "links an item that does not exist" }],
    });
  }
}
