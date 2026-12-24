// What the pushes to a provider share, of a person's own Events and of bound Events: the account calendar they write to
// and what the provider has of the Event there.
import type { Pool, PoolClient } from "pg";
import { withTransaction } from "../../db/pool.js";
import { hasOccurrenceAt } from "../occurrenceReset.js";
import type {
  CalendarSyncAdapter,
  CalendarSyncWindow,
  RemoteCalendar,
  RemoteEvent,
  RemoteEventRef,
} from "./adapter.js";
import {
  exceptionDaysOf,
  readCalendarSyncAccount,
  readSeriesOnDays,
  requireListedCalendar,
  type CalendarSyncAccountContext,
} from "./calendarAccountSyncJob.js";
import { getAccountOfCalendar, getCalendarRemoteState, type CalendarSyncIds } from "./calendarSyncStore.js";
import { hasUnseenDetails, snapshotFields, withStoredDetails } from "./remoteEventPatch.js";

/** An account calendar the sync tracks, with what its adapter is opened with. */
export interface Endpoint {
  calendarItemId: string;
  account: CalendarSyncAccountContext;
  remote: RemoteCalendar;
}

export async function endpointOf(
  client: PoolClient,
  ids: CalendarSyncIds,
  calendarItemId: string,
): Promise<Endpoint | null> {
  const remote = await getCalendarRemoteState(client, calendarItemId);
  if (remote === null) return null;
  const accountItemId = await getAccountOfCalendar(client, ids, calendarItemId);
  if (accountItemId === null) return null;
  const account = await readCalendarSyncAccount(client, ids, accountItemId);
  if (account === null) return null;
  return {
    calendarItemId,
    account,
    remote: { remoteId: remote.remoteId, url: remote.remoteUrl, name: null, color: null, readOnly: false, ctag: null },
  };
}

export function refOf(stored: { remoteId: string; href: string | null; etag: string | null }): RemoteEventRef {
  return { remoteId: stored.remoteId, href: stored.href, etag: stored.etag };
}

/** The stored version of an Event at the provider. */
type StoredVersion = Parameters<typeof refOf>[0] & { baseSnapshot: Record<string, unknown> };

/**
 * What became of an exception the provider no longer has, by the series there, read around the exception's days: `reset`
 * when that still has the occurrence, `seriesGone` when the provider has no series either, else `cancelled`, also for a
 * series that cannot be read. `series` is the stored state of the series, if there is one.
 */
export async function exceptionFateOf(
  { pool, signal }: { pool: Pool; signal: AbortSignal },
  adapter: CalendarSyncAdapter,
  endpoint: Endpoint,
  exception: { baseSnapshot: Record<string, unknown> },
  series: StoredVersion | undefined,
): Promise<"reset" | "cancelled" | "seriesGone"> {
  const base = snapshotFields(exception.baseSnapshot);
  const start = base.recurrenceId;
  if (typeof start !== "string" || series === undefined) return "cancelled";
  const read = await readSeriesOnDays(adapter, endpoint, series, exceptionDaysOf(base), signal);
  if (read === "gone") return "seriesGone";
  if (read === "unreadable") return "cancelled";
  const occurs = await withTransaction(pool, (client) => hasOccurrenceAt(client, { ...read }, start));
  return occurs ? "reset" : "cancelled";
}

/**
 * Fails the attempt as a write the provider refused does, in place of one that would replace details which nobody has
 * seen and the provider still hides (`readPushedEvent` answers `detailsHidden` for those only).
 */
export function refuseHiddenWrite(): never {
  throw new Error("The write would replace details that the provider hides");
}

/**
 * The provider's version of the Event a push changes, with the details of the `stored` one when it hides them; `null`
 * when it was deleted. Fails while the account does not list the calendar, which the next sync pass handles.
 */
export async function readPushedEvent(
  adapter: CalendarSyncAdapter,
  calendar: RemoteCalendar,
  stored: StoredVersion,
  options: { window: CalendarSyncWindow; signal: AbortSignal },
): Promise<RemoteEvent | null> {
  const remote = await adapter.getEvent(calendar, refOf(stored), {
    window: options.window,
    signal: options.signal,
  });
  if (remote === null) await requireListedCalendar(adapter, calendar, options.signal);
  return remote === null ? null : withStoredDetails(remote, stored.baseSnapshot);
}

/**
 * Whether the provider has another version of a series stored with details that nobody has seen, or shows them by now: a
 * write of one of its days would be built from what is not there.
 */
export async function isSeenAnew(
  adapter: CalendarSyncAdapter,
  calendar: RemoteCalendar,
  stored: StoredVersion,
  options: { window: CalendarSyncWindow; signal: AbortSignal },
): Promise<boolean> {
  if (!hasUnseenDetails(stored)) return false;
  const remote = await readPushedEvent(adapter, calendar, stored, options);
  return remote?.detailsHidden !== true || remote.etag !== stored.etag;
}
