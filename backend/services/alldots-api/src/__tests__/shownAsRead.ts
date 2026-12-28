import { expect } from "vitest";
import { z } from "zod";

// Every item an answer carries must be what the same member reads right after: a route that answers the stored row
// leaves out the member's own values and shows what is hidden from them.

const shownItem = z.object({
  id: z.string(),
  databaseId: z.string(),
  properties: z.record(z.string(), z.unknown()),
  computed: z.record(z.string(), z.unknown()),
  version: z.string(),
});
type ShownItem = z.infer<typeof shownItem>;

function itemsIn(value: unknown): ShownItem[] {
  if (Array.isArray(value)) return value.flatMap(itemsIn);
  if (typeof value !== "object" || value === null) return [];
  const item = shownItem.safeParse(value);
  return [...(item.success ? [item.data] : []), ...Object.values(value).flatMap(itemsIn)];
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    // A download or an empty answer carries no item.
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

const viewOf = ({ properties, computed, version }: ShownItem) => ({ properties, computed, version });

/** `read` is `GET /api/items/:id` of the member who got `answer`. An item it no longer finds is skipped. */
export async function expectItemsShownAsRead(
  answer: string,
  read: (itemId: string) => Promise<{ status: number; text: string }>,
): Promise<void> {
  for (const item of itemsIn(jsonOf(answer))) {
    const found = await read(item.id);
    if (found.status === 404) continue;
    expect(found.status, found.text).toBe(200);
    const stored = shownItem.parse(jsonOf(found.text));
    expect(viewOf(item), `item ${item.id} of the answer`).toEqual(viewOf(stored));
  }
}
