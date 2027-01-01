/** Tells who listens which items a run of writes created or brought back from the trash, as they are written. */
import { AsyncLocalStorage } from "node:async_hooks";

const collecting = new AsyncLocalStorage<Set<string>>();

export function noteBroughtItem(itemId: string): void {
  collecting.getStore()?.add(itemId);
}

/** `run`, adding to `items` every item it creates or restores. */
export function collectingBroughtItems<T>(items: Set<string>, run: () => Promise<T>): Promise<T> {
  return collecting.run(items, run);
}
