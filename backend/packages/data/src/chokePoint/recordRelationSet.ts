import { AsyncLocalStorage } from "node:async_hooks";
import type { PoolClient } from "pg";
import type { PropertyRow } from "../types.js";

/** What one `relation.set` took off a single-valued relation of an item and what it put there. */
export interface ReplacedRelation {
  itemId: string;
  databaseId: string;
  relationPropertyId: string;
  propertyKey: string;
  removed: { targetItemId: string; metadata: Record<string, unknown> } | null;
  addedTargetItemId: string | null;
}

export type RelationSetListener = (client: PoolClient, set: ReplacedRelation) => Promise<void>;

const listening = new AsyncLocalStorage<RelationSetListener>();

/** Tells `listener` of every `relation.set` that `run` makes. */
export function listeningToRelationSets<T>(listener: RelationSetListener, run: () => Promise<T>): Promise<T> {
  return listening.run(listener, run);
}

/** Runs the put of a `relation.set` and tells the listener which edge it replaced. */
export async function recordRelationSet<T>(
  client: PoolClient,
  property: PropertyRow,
  input: { callerItemId: string; targetItemId: string | null },
  replaced: { targetItemId: string | null; metadata: Record<string, unknown> | undefined },
  put: (targetItemId: string) => Promise<T>,
): Promise<T | null> {
  const added = input.targetItemId === null ? null : await put(input.targetItemId);
  const { targetItemId, metadata } = replaced;
  const removed = targetItemId !== null && metadata !== undefined ? { targetItemId, metadata } : null;
  if (removed !== null || input.targetItemId !== null) {
    await listening.getStore()?.(client, {
      itemId: input.callerItemId,
      databaseId: property.databaseId,
      relationPropertyId: property.id,
      propertyKey: property.key,
      removed,
      addedTargetItemId: input.targetItemId,
    });
  }
  return added;
}
