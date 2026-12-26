// The states of remote events a pass reads for the first time, and of those that take the place of another: a provider
// writes an event or an exception anew under another remote id, and the new one is the next version of the old.
import type { Pool, PoolClient } from "pg";
import { currentTenantScope } from "@alldots/shared";
import { lockItemForShare } from "../../chokePoint/itemsStore.js";
import { withTransaction } from "../../db/pool.js";
import { hasOccurrenceAt } from "../occurrenceReset.js";
import { dayOfStart } from "../syncedEventFields.js";
import type { RemoteEvent, RemoteEventFields } from "./adapter.js";
import { uidOf, type PairableEvent } from "./boundEventPairing.js";
import { exceptionsByDay, fieldsOf, pairedCopyOf, takenOver } from "./boundEventCopy.js";
import { newDayBase, ownSeriesFieldsOn, withDayBase } from "./boundEventDay.js";
import {
  isLeftBehind,
  leftBehindSnapshot,
  seriesRemoteIdOf,
  type BoundChange,
  type LiveBoundEvent,
} from "./boundEventSync.js";
import { enterClaimedStep, type CalendarSyncApplyInput, type PassEnd, type PassTarget } from "./calendarSyncPass.js";
import {
  deleteBoundEventRemoteStates,
  deleteBoundEventRemoteStatesOfSeries,
  insertBoundEventRemoteState,
  listBoundEventRemoteStates,
  newSyncNonce,
  type BoundRemoteEvent,
} from "./calendarSyncStore.js";
import { snapshotFields, snapshotOf, withSeriesDetails, withStoredDetails } from "./remoteEventPatch.js";

/** The state of `remote` as the provider holds it, for `spaceEventId` of `spaceTenantId`. */
export function newState(
  calendarItemId: string,
  remote: RemoteEvent,
  spaceTenantId: string,
  spaceEventId: string,
): BoundRemoteEvent {
  return {
    calendarItemId,
    remoteId: remote.remoteId,
    href: remote.href,
    etag: remote.etag,
    baseSnapshot: snapshotOf(remote),
    spaceTenantId,
    spaceEventId,
    nonce: newSyncNonce(),
  };
}

/**
 * The state of a new exception of the space series `spaceEventId` that no item is joined to yet, with the base of its day:
 * what the member's own series gives it, whose versions `series` are the one read with the exception and the one before it.
 */
export function newUnjoinedState(
  calendarItemId: string,
  exception: RemoteEvent,
  series: readonly RemoteEventFields[],
  spaceEventId: string,
): BoundRemoteEvent {
  const state = newState(calendarItemId, exception, ownTenantId(), spaceEventId);
  const base = newDayBase(series.map((fields) => ownDayOf(fields, exception)));
  return { ...state, baseSnapshot: withDayBase(state.baseSnapshot, base) };
}

/** What the member's series with the fields `series` gives the day of the exception. */
export function ownDayOf(series: RemoteEventFields, { fields }: RemoteEvent): RemoteEventFields {
  return fields.recurrenceId === null ? series : ownSeriesFieldsOn(series, fields.recurrenceId);
}

/** The member's own tenant, in whose scope the bound states are written. */
export function ownTenantId(): string {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw new Error("Bound states are written in the scope of a tenant");
  return scope.tenantId;
}

/**
 * Gives the binding of `deleted`, whose remote event the provider deleted in this pass, the new remote event: its state
 * replaces the old one, and so do its overrides' states those of the exceptions of the same days. Returns what the pass
 * then applies instead of the deletion: the event and each such override as a change of the deleted one, every other
 * override as a new exception, and an exception the new series has none for as deleted. What the provider hides of them
 * is that of the versions they replace. `null` when the state is gone.
 */
export async function replaceMaster(
  pool: Pool,
  input: CalendarSyncApplyInput,
  passId: string,
  { target, event: answer, overrides }: PairableEvent<PassTarget>,
  { row: { remoteId }, binding: deletedBinding }: LiveBoundEvent,
): Promise<PassEnd | { stored: BoundRemoteEvent[]; changes: BoundChange[] } | null> {
  return withTransaction(pool, async (client) => {
    const entered = await enterClaimedStep(client, input, passId);
    if ("kind" in entered) return entered;
    const { calendarItemId } = target;
    await lockItemForShare(client, input.ids.calendarsDatabaseId, calendarItemId);
    const states = await listBoundEventRemoteStates(client, [calendarItemId]);
    const deleted = states.find((row) => row.remoteId === remoteId);
    if (deleted === undefined) return null;
    const event = withStoredDetails(answer, deleted.baseSnapshot);
    const binding = { ...deletedBinding, masterUid: uidOf(event) };
    const master = { row: takenOver(deleted, event), binding };
    const stored = [master.row];
    const changes: BoundChange[] = [{ kind: "update", live: master, event }];
    const byDay = new Map<string, RemoteEvent>();
    for (const override of overrides) {
      if (override.fields.recurrenceId !== null) byDay.set(dayOfStart(override.fields.recurrenceId), override);
    }
    for (const row of states.filter((state) => seriesRemoteIdOf(state) === remoteId)) {
      const start = snapshotFields(row.baseSnapshot).recurrenceId;
      const override = typeof start === "string" ? byDay.get(dayOfStart(start)) : undefined;
      if (typeof start === "string" && override !== undefined) {
        byDay.delete(dayOfStart(start));
        const exception = withStoredDetails(override, row.baseSnapshot);
        const live = { row: takenOver(row, exception), binding };
        stored.push(live.row);
        // A state that names the member's own tenant is of no item, which the override's creation looks for.
        if (row.spaceTenantId !== deleted.spaceTenantId) {
          changes.push({ kind: "create", live: master, event: exception, former: live.row });
          continue;
        }
        const isPairedSeries = pairedCopyOf(deleted) !== null;
        changes.push({ kind: "update", live, event: exception, isPairedSeries });
        continue;
      }
      const left = { ...row, baseSnapshot: leftBehindSnapshot(row, event.remoteId) };
      // Without a read of its own, every day of the exception lies in the window, whose excluded days `event` names.
      const read = target.exceptionSeries?.get(row.remoteId);
      const series = read === undefined ? event.fields : read;
      const isReset =
        typeof start === "string" && series !== null && (await hasOccurrenceAt(client, { ...series }, start));
      stored.push(left);
      changes.push({ kind: "cancel", live: { row: left, binding }, isReset });
    }
    for (const override of [...byDay.values()].map((each) => withSeriesDetails(each, snapshotOf(event)))) {
      const state = newUnjoinedState(calendarItemId, override, [fieldsOf(deleted), event.fields], deleted.spaceEventId);
      changes.push({ kind: "create", live: master, event: override, former: state });
      stored.push(state);
    }
    await deleteBoundEventRemoteStatesOfSeries(client, calendarItemId, remoteId);
    for (const row of stored) await insertBoundEventRemoteState(client, row);
    return { stored, changes };
  });
}

/**
 * `boundRows`, the states of the calendar, where each exception that the provider sent under another remote id takes over
 * the state of its day: a provider deletes and creates an exception that it writes anew, in one pass or in two. An
 * exception is another one of the same day when that of the state is deleted or was not sent. `replacedIds` are the
 * former remote ids, whose deletion says nothing any more.
 */
export async function takeOverNewIds(
  client: PoolClient,
  { calendarItemId, changes }: PassTarget,
  boundRows: BoundRemoteEvent[],
): Promise<{ rows: BoundRemoteEvent[]; replacedIds: Set<string> }> {
  const sentIds = new Set(changes.upserts.map(({ remoteId }) => remoteId));
  const rows = new Map(boundRows.map((row) => [row.remoteId, row]));
  const replacedIds = new Set<string>();
  for (const event of changes.upserts) {
    const { recurrenceId } = event.fields;
    if (event.seriesRemoteId === null || recurrenceId === null || rows.has(event.remoteId)) continue;
    const master = rows.get(event.seriesRemoteId);
    if (master === undefined || seriesRemoteIdOf(master) !== null) continue;
    const former = copyOfSeries(master, [...rows.values()]).get(dayOfStart(recurrenceId));
    if (former === undefined || sentIds.has(former.remoteId)) continue;
    const row = takenOver(former, withStoredDetails(event, former.baseSnapshot));
    if ((await deleteBoundEventRemoteStates(client, calendarItemId, [former.remoteId])) === 0) continue;
    await insertBoundEventRemoteState(client, row);
    rows.delete(former.remoteId);
    rows.set(row.remoteId, row);
    replacedIds.add(former.remoteId);
  }
  return { rows: [...rows.values()], replacedIds };
}

/** The exceptions of the series `master` among `states` by day, but those its end left behind. */
function copyOfSeries(master: BoundRemoteEvent, states: readonly BoundRemoteEvent[]): Map<string, BoundRemoteEvent> {
  return exceptionsByDay(states.filter((state) => seriesRemoteIdOf(state) === master.remoteId && !isLeftBehind(state)));
}
