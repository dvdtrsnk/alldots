// The versions that a run brought into the spaces of the member and stopped before it stored them with the state of the
// remote event (`boundEventSyncRecord.ts`): a pass asks for them before it reads the calendars, for the provider need not
// list these events again.
import type { Pool } from "pg";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { getTenantUserId } from "../../auth/usersStore.js";
import { withTransaction } from "../../db/pool.js";
import { getActiveSpaceMembership } from "../../tenancy/membershipsStore.js";
import { getSourceOfTruthBinding } from "../calendarBindingStore.js";
import { ownTenantId } from "./boundEventReplacement.js";
import { seriesRemoteIdOf } from "./boundEventSync.js";
import { syncTagOf } from "./boundEventSyncRecord.js";
import { listSyncRecordsByTag } from "./boundEventSyncRecordStore.js";
import type { OpenSyncRecord } from "./calendarSyncPass.js";
import { listBoundEventRemoteStates, type BoundRemoteEvent } from "./calendarSyncStore.js";

/** The open records of the calendars' bound states, by the nonce of the state; none of a space the member left. */
export async function readOpenSyncRecords(
  pool: Pool,
  calendarItemIds: readonly string[],
): Promise<Map<string, OpenSyncRecord>> {
  const open = new Map<string, OpenSyncRecord>();
  const { userId, states } = await withTransaction(pool, async (client) => ({
    userId: await getTenantUserId(client),
    states: await listBoundEventRemoteStates(client, calendarItemIds),
  }));
  if (userId === null) return open;
  for (const [spaceId, ofSpace] of statesBySpace(states)) {
    const nonces = new Map(ofSpace.map((state) => [syncTagOf(state), state.nonce]));
    const records = await runDetachedAsSystem("calendar-bound-sync", () =>
      runInTenant(spaceId, () =>
        withTransaction(pool, async (client) =>
          (await getActiveSpaceMembership(client, spaceId, userId)) === null
            ? []
            : listSyncRecordsByTag(client, userId, [...nonces.keys()]),
        ),
      ),
    );
    for (const record of records) {
      const nonce = nonces.get(record.tag);
      if (nonce !== undefined) open.set(nonce, record);
    }
  }
  return open;
}

/** The open records of the user's calendar that the space Event follows; none when it follows another user's. */
export async function readOwnSourceRecords(
  pool: Pool,
  { spaceId, eventId }: { spaceId: string; eventId: string },
  userId: string,
): Promise<ReadonlyMap<string, OpenSyncRecord>> {
  const source = await withTransaction(pool, (client) => getSourceOfTruthBinding(client, spaceId, eventId));
  return source?.userId === userId ? readOpenSyncRecords(pool, [source.calendarItemId]) : new Map();
}

/**
 * The space of the Event of `state`, which an exception that no item is joined to has from its series in the same
 * calendar, one of `states`; `null` when none tells it.
 */
export function spaceOfState(state: BoundRemoteEvent, states: readonly BoundRemoteEvent[]): string | null {
  const own = ownTenantId();
  if (state.spaceTenantId !== own) return state.spaceTenantId;
  const { calendarItemId } = state;
  const series = states.find(
    (row) => row.calendarItemId === calendarItemId && row.remoteId === seriesRemoteIdOf(state),
  );
  return series === undefined || series.spaceTenantId === own ? null : series.spaceTenantId;
}

function statesBySpace(states: readonly BoundRemoteEvent[]): Map<string, BoundRemoteEvent[]> {
  const spaces = new Map<string, BoundRemoteEvent[]>();
  for (const state of states) {
    const spaceId = spaceOfState(state, states);
    if (spaceId !== null) spaces.set(spaceId, [...(spaces.get(spaceId) ?? []), state]);
  }
  return spaces;
}
