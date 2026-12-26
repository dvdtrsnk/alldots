// How a move keeps a calendar sync pass of an account from running beside it.
import type { PoolClient } from "pg";
import { CalendarAccountSyncBusyError, lockCalendarAccountSync } from "../../calendar/sync/calendarAccountSyncGuard.js";
import { NotPreparedError } from "../transferStorage.js";

/** How long the move waits for a sync pass of an account to end before it comes again. */
const SYNC_WAIT_MS = 2_000;

export async function lockAccountOrWait(client: PoolClient, accountItemId: string): Promise<void> {
  try {
    await lockCalendarAccountSync(client, accountItemId, { maxWaitMs: SYNC_WAIT_MS });
  } catch (error) {
    if (error instanceof CalendarAccountSyncBusyError) throw new NotPreparedError("a calendar sync pass runs");
    throw error;
  }
}
