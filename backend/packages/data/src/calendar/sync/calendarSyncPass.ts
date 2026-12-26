// What the steps of one sync pass of an internet account share: the fetch it applies, what its prepare step decided and
// the check each later step starts with. `calendarSyncApply.ts` runs the steps; those of the space Events bound to the
// account's calendars are in `boundEventPass.ts`.
import { DateTime } from "luxon";
import type { Pool, PoolClient } from "pg";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { withTransaction } from "../../db/pool.js";
import type { ValidationError } from "../../errors.js";
import { areCalendarsEnabled } from "../../mail/mailboxServiceHooks.js";
import type { ItemRow } from "../../types.js";
import type { CalendarChanges, CalendarSyncWindow, RemoteCalendar, RemoteEvent, RemoteEventFields } from "./adapter.js";
import type { PairableEvent } from "./boundEventPairing.js";
import { seriesRemoteIdOf, type BoundChange } from "./boundEventSync.js";
import type { SyncRecord } from "./boundEventSyncRecord.js";
import { lockCalendarAccountSync } from "./calendarAccountSyncGuard.js";
import type { NotifiedCalendar } from "./calendarChangeNotifications.js";
import type { AppliedSeriesVersion } from "./seriesSplit.js";
import {
  getCalendarSyncPassClaim,
  type BoundRemoteEvent,
  type CalendarSyncIds,
  type StoredAccountCalendar,
} from "./calendarSyncStore.js";

/** The first sync's days: one year back to two years ahead of today in the tenant's zone. */
export function syncWindow(zone: string, at: Date): CalendarSyncWindow {
  const today = DateTime.fromJSDate(at, { zone }).startOf("day");
  return { start: today.minus({ years: 1 }).toISODate() ?? "", end: today.plus({ years: 2 }).toISODate() ?? "" };
}

export interface FetchedCalendar {
  calendar: RemoteCalendar;
  changes: CalendarChanges;
  /** Whether the calendar is stored without a cursor, so that the next pass fetches it in full again. */
  refetch: boolean;
  /**
   * The series of the deleted exceptions for which `changes` do not tell it, by the exception's remote id, as the
   * provider has it around the exception's days; `null` when it has none or one that cannot be read. It is not listed,
   * or a day lies outside the window, whose excluded days alone `changes` name. For an exception of a bound series whose
   * binding a new one takes over, it is the new one.
   */
  exceptionSeries?: ReadonlyMap<string, RemoteEventFields | null>;
  /** The remote ids of the calendar's Events that were stored when it was fetched. */
  knownIds?: ReadonlySet<string>;
}

/**
 * The changes without those of the series and single Events `seriesIds` and of their exceptions; `states` are the
 * calendar's bound ones, which tell the series of a deleted exception.
 */
export function withoutSeries(
  changes: CalendarChanges,
  seriesIds: ReadonlySet<string>,
  states: readonly BoundRemoteEvent[],
): CalendarChanges {
  if (seriesIds.size === 0) return changes;
  const seriesOf = new Map(states.map((state) => [state.remoteId, seriesRemoteIdOf(state) ?? state.remoteId]));
  return {
    ...changes,
    upserts: changes.upserts.filter((event) => !seriesIds.has(event.seriesRemoteId ?? event.remoteId)),
    deletions: changes.deletions.filter((remoteId) => !seriesIds.has(seriesOf.get(remoteId) ?? remoteId)),
  };
}

/** What the pass read before fetching; the apply goes ahead only while the tracked calendars still match it. */
export type TrackedCalendarsSnapshot = ReadonlyArray<
  Pick<StoredAccountCalendar, "calendarItemId" | "remoteId" | "syncToken" | "ctag">
>;

/** What a space has recorded of a version that no state names yet, for a run that stopped (`boundEventSyncRecord.ts`). */
export interface OpenSyncRecord extends SyncRecord {
  /** Whether its binding is active. */
  isLive: boolean;
}

export interface CalendarSyncApplyInput {
  accountItemId: string;
  ids: CalendarSyncIds;
  tracked: TrackedCalendarsSnapshot;
  /** The database's time before the pass read the first calendar. */
  readSince: string;
  fetched: readonly FetchedCalendar[];
  /** The open records of the account's bound states as they were before the fetch, by the nonce of the state. */
  openRecords?: ReadonlyMap<string, OpenSyncRecord>;
  /** How long each step waits for the account's guard before the pass is skipped. */
  guardWaitMs: number;
  /** Event operations per batch, `CALENDAR_SYNC_BATCH_EVENTS` by default. */
  batchEvents?: number;
  /** Called after each committed batch with its number from 1; tests end a pass between batches through it. */
  afterBatch?: (batch: number) => Promise<void> | void;
}

export function refusedField(error: ValidationError): string | null {
  const details: unknown = error.details;
  if (typeof details !== "object" || details === null || !("field" in details)) return null;
  return typeof details.field === "string" ? details.field : null;
}

export interface PassTarget extends FetchedCalendar {
  calendarItemId: string;
  notify: boolean;
}

export type EventOperation =
  /** `isReset`: the remote event was an exception of a series that has the occurrence itself again. */
  | { kind: "delete"; target: PassTarget; remoteId: string; isReset: boolean }
  | { kind: "upsert"; target: PassTarget; event: RemoteEvent };

/** A change of a space Event bound to a remote event of `target`'s calendar. */
export interface BoundOperation {
  target: PassTarget;
  change: BoundChange;
}

export type PassEnd = { kind: "skipped" } | { kind: "superseded" };

export interface PreparedPass {
  initialSync: boolean;
  targets: PassTarget[];
  notifiedCalendars: NotifiedCalendar[];
  /** Per calendar: deletions, then masters, then overrides, so an override finds the item of its series. */
  operations: EventOperation[];
  /** Per calendar, the item of each remote id the pass may resolve a series by. */
  itemIds: Map<string, Map<string, string>>;
  /** The changes of bound space Events, applied before the Event operations: cancellations, then the rest. */
  boundOperations: BoundOperation[];
  /** The bound states the pass read when it was prepared or stored since (`boundStateKey`); any other is newer. */
  knownBoundStates: Set<string>;
  /** Those of `CalendarSyncApplyInput` that the pass takes up: not of an event whose deletion stays held. */
  openRecords: ReadonlyMap<string, OpenSyncRecord>;
  /** The bound states whose binding had ended when the pass was prepared. */
  endedBoundStates: BoundRemoteEvent[];
  /**
   * The series (`seriesKey`) whose binding ended during the pass, which applies no more bound changes of them. Their
   * remote events are Event operations then, but for a binding the pass made, whose copy the next pass looks up again.
   */
  releasedSeries: Set<string>;
  /** The bindings the pass made for the copies it paired. */
  pairedBindingIds: Set<string>;
  /**
   * The calendars whose cursor stays, so that the next pass fetches their changes again: a change of a bound Event was
   * left to a push, which may end without it, or met a state a push stored since the pass was prepared, or a personal
   * series was left to its pending push, or a new copy to the pass that reads the one it replaces, or an event was
   * listed whose deletion is held since the fetch, or had no state any more when the pass came to it.
   */
  heldCalendars: Set<string>;
  /** Changes of bound space Events that an Event rule refused. */
  refusedBoundChanges: number;
  /** The versions of series the pass applied to a space as those of its source of truth. */
  appliedSeries: AppliedSeriesVersion[];
  /** The remote events the pass may pair with a space Event instead of creating a personal Event of them. */
  pairable: PairableEvent<PassTarget>[];
  /** The account's addresses and the tenant's user; set when `pairable` is not empty. */
  pairing: { ownAddresses: ReadonlySet<string>; userId: string } | null;
  /** The tenant's user, whose spaces a created Event may be proposed to merge into. */
  memberUserId: string | null;
}

/** The guard, then the account and this pass's claim; the account when the step may go ahead. */
export async function enterClaimedStep(
  client: PoolClient,
  input: CalendarSyncApplyInput,
  passId: string,
): Promise<{ account: ItemRow } | PassEnd> {
  await lockCalendarAccountSync(client, input.accountItemId, { maxWaitMs: input.guardWaitMs });
  const account = await getItemById(client, input.ids.mailboxesDatabaseId, input.accountItemId);
  if (!account || account.deletedAt || !areCalendarsEnabled(account.properties)) return { kind: "skipped" };
  if ((await getCalendarSyncPassClaim(client, input.accountItemId)) !== passId) return { kind: "superseded" };
  return { account };
}

/** Runs `work` in a transaction of its own that starts with the check of the claim; `null` once it is done. */
export async function inClaimedStep(
  pool: Pool,
  input: CalendarSyncApplyInput,
  passId: string,
  work: (client: PoolClient) => Promise<unknown>,
): Promise<PassEnd | null> {
  return withTransaction(pool, async (client) => {
    const entered = await enterClaimedStep(client, input, passId);
    if ("kind" in entered) return entered;
    await work(client);
    return null;
  });
}
