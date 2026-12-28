import { createLogger, type Logger } from "@alldots/shared";

export const logger: Logger = createLogger("projectTransfer");

/** A re-keying may find no row, so the number of rows it changed is logged. */
export function logRekeyed(rowCount: number | null, table: string, spaceTenantId: string): void {
  if (rowCount) logger.info({ table, spaceTenantId, rows: rowCount }, "Re-keyed rows to another space");
}
