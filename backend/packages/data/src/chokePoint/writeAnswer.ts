import type { PoolClient } from "pg";
import {
  closedAggregationDatabasesOf,
  hideClosedRollupValues,
} from "../agentGrants/closedSensitiveAggregationAccess.js";
import { listUnreadableDatabaseIds, type DatabaseReader } from "../agentGrants/agentDatabaseAccess.js";
import { ConflictError } from "../errors.js";
import { storedItemSchema } from "../idempotency/idempotentTransaction.js";
import type { ItemRow } from "../types.js";
import { projectItemsForRead } from "./itemReadProjection.js";

/** `row` as `reader` may read it, for the answer of a write. `undefined` is the system, which is hidden no rollup. */
export async function itemShownTo<T extends ItemRow>(
  client: PoolClient,
  reader: DatabaseReader | undefined,
  row: T,
): Promise<T> {
  const closed = await closedAggregationDatabasesOf(client, reader);
  return (await hideClosedRollupValues(client, await projectItemsForRead(client, [row]), closed))[0]!;
}

/**
 * The refusal of a write made on an older state of `row`, which carries the row as `reader`, who wrote, may read it.
 */
export async function versionConflictOf(
  client: PoolClient,
  reader: DatabaseReader | undefined,
  message: string,
  row: ItemRow,
): Promise<ConflictError> {
  return new ConflictError(message, { current: await itemShownTo(client, reader, row) });
}

/** The keys under which the resource of an approval conflict holds rows of items. */
const CONFLICT_ROW_KEYS = ["item", "caller", "target"] as const;

/**
 * The resource of a conflict as the agent project that asked may read it: each row projected, and one of a database
 * the project may not read left out. A key that holds no row stays as it is.
 */
export async function conflictResourceShownTo(
  client: PoolClient,
  agentProjectItemId: string,
  currentResource: unknown,
): Promise<unknown> {
  if (typeof currentResource !== "object" || currentResource === null) return currentResource;
  const shown: Record<string, unknown> = { ...currentResource };
  const unreadable = await listUnreadableDatabaseIds(client, agentProjectItemId);
  for (const key of CONFLICT_ROW_KEYS) {
    if (shown[key] === undefined || shown[key] === null) continue;
    const row = storedItemSchema.parse(shown[key]);
    if (unreadable.has(row.databaseId)) delete shown[key];
    else shown[key] = await itemShownTo(client, agentProjectItemId, row);
  }
  return shown;
}
