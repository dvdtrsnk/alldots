import type { PoolClient } from "pg";
import type { ItemRow } from "../types.js";

// A derived value an item stores in `computed` can quote what a disabled app module hides: the Inbox entries of a
// Journal day carry the summary of the proposal of each, which names the item it targets. The cache is kept as it was
// computed, so that enabling the app module gives it back without a recompute, and the value is left out when it is
// read. A domain registers the hider of its own value here, so that the generic reads, which may not import a domain,
// hide it for every reader.

type ComputedValues = ItemRow["computed"];

export interface ClosedComputedValueHider {
  /** Whether `computed` holds a value this hider may have to hide. Synchronous, so an item that holds none costs nothing. */
  carries(computed: ComputedValues): boolean;
  /** `computed` of items that carry the value, each without what a closed app module hides; the same order and length. */
  hide(client: PoolClient, computed: readonly ComputedValues[]): Promise<ComputedValues[]>;
}

const hiders: ClosedComputedValueHider[] = [];

export function registerClosedComputedValueHider(hider: ClosedComputedValueHider): void {
  hiders.push(hider);
}

/**
 * `items` with the `computed` of each hidden what a disabled app module hides, by the hiders that were registered. An
 * item that carries no registered value is returned as it is. Reads the switches without a lock, as the listings do.
 */
export async function hideClosedComputedValues<T extends Pick<ItemRow, "computed">>(
  client: PoolClient,
  items: T[],
): Promise<T[]> {
  let shown = items;
  for (const hider of hiders) {
    const carrying = shown.flatMap((item, index) => (hider.carries(item.computed) ? [index] : []));
    if (carrying.length === 0) continue;
    const hidden = await hider.hide(
      client,
      carrying.map((index) => shown[index]!.computed),
    );
    const hiddenAt = new Map(carrying.map((index, position) => [index, hidden[position]!]));
    shown = shown.map((item, index) => {
      const computed = hiddenAt.get(index);
      return computed === undefined ? item : { ...item, computed };
    });
  }
  return shown;
}
