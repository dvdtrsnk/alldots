import type { PoolClient } from "pg";
import { activePageEditRecorder } from "../docs/pageEditRecorder.js";
import type { PropertyRow } from "../types.js";

/** Runs the put of a `relation.set` and tells a listening reply which edge it replaced. */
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
    await activePageEditRecorder()?.relationSet(client, {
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
