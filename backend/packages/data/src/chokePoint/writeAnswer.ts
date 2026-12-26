import type { PoolClient } from "pg";
import {
  closedAggregationDatabasesOf,
  hideClosedRollupValues,
} from "../agentGrants/closedSensitiveAggregationAccess.js";
import type { DatabaseReader } from "../agentGrants/agentDatabaseAccess.js";
import { ConflictError } from "../errors.js";
import type { ItemRow } from "../types.js";
import { projectItemsForRead } from "./itemReadProjection.js";

/** `row` as `reader` may read it, for the answer of a write. `undefined` is the system, which is hidden no rollup. */
export async function itemShownTo(
  client: PoolClient,
  reader: DatabaseReader | undefined,
  row: ItemRow,
): Promise<ItemRow> {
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
