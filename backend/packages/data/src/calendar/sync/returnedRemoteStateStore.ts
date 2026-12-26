// The writes to the personal tables of the sync when an Event that was bound to a space follows its calendar again.
import type { Queryable } from "../../db/pool.js";
import { baseSnapshotSchema } from "./calendarSyncSchemas.js";
import type { BoundRemoteEvent } from "./calendarSyncStore.js";

/**
 * The reverse of `bindEventRemoteStates`: the personal Event `eventItemId` follows the remote event again, without the
 * marks its binding put on the snapshot, but for a version of the provider that still waits for its merge, which the
 * personal sync knows. `false` when the Event or the remote event has a personal state already.
 */
export async function insertReturnedEventRemoteState(
  client: Queryable,
  eventItemId: string,
  state: BoundRemoteEvent,
): Promise<boolean> {
  const snapshot = Object.fromEntries(
    Object.entries(state.baseSnapshot).filter(
      ([key]) => Object.hasOwn(baseSnapshotSchema.shape, key) || key === "awaitsMerge" || key === "provided",
    ),
  );
  const result = await client.query(
    `INSERT INTO event_remote_state (event_item_id, calendar_item_id, remote_id, remote_href, etag, base_snapshot)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb) ON CONFLICT DO NOTHING`,
    [eventItemId, state.calendarItemId, state.remoteId, state.href, state.etag, JSON.stringify(snapshot)],
  );
  return result.rowCount === 1;
}

/** Makes the next pass read the calendar in full, when the calendar is still tracked. */
export async function clearCursorOfTrackedCalendar(client: Queryable, calendarItemId: string): Promise<void> {
  await client.query("UPDATE calendar_remote_state SET sync_token = NULL, ctag = NULL WHERE calendar_item_id = $1", [
    calendarItemId,
  ]);
}
