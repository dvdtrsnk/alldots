import type { TableClass } from "../projectTransfer/parts/part.js";
import { TRANSFER_TABLES } from "../projectTransfer/transferTables.js";

/** What the move does with the rows of each tenant table, for a test outside this package. */
export const TRANSFER_TABLE_CLASSES: ReadonlyMap<string, TableClass> = new Map(
  [...TRANSFER_TABLES].map(([table, entry]) => [table, entry.class]),
);
