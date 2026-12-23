// What the pushes to a provider share, of a person's own Events and of bound Events: the account calendar they write to
// and what the provider has of the Event there.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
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
import { snapshotFields } from "./remoteEventPatch.js";

const participantSchema = z.object({
  email: z.string().nullable(),
  name: z.string().nullable(),
  role: z.string().nullable(),
  status: z.string().nullable(),
});
const snapshotParticipantsSchema = z.object({
  organizer: participantSchema.nullable().catch(null),
  attendees: z.array(participantSchema).catch([]),
  icalUid: z.string().nullable().optional().catch(undefined),
  sequence: z.number().int().nullable().optional().catch(undefined),
  selfStatus: z.string().nullable().optional().catch(undefined),
  guestsCanInviteOthers: z.boolean().nullable().optional().catch(undefined),
});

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

/** The participants and invitation identity of a stored snapshot, which a push of the fields leaves as they are. */
export function participantsOf(
  snapshot: Record<string, unknown>,
): Pick<RemoteEvent, "organizer" | "attendees" | "icalUid" | "sequence" | "selfStatus" | "guestsCanInviteOthers"> {
  const { icalUid, sequence, selfStatus, guestsCanInviteOthers, ...participants } =
    snapshotParticipantsSchema.parse(snapshot);
  return {
    ...participants,
    ...(icalUid === undefined ? {} : { icalUid }),
    ...(sequence === undefined ? {} : { sequence }),
    ...(selfStatus === undefined ? {} : { selfStatus }),
    ...(guestsCanInviteOthers === undefined ? {} : { guestsCanInviteOthers }),
  };
}

export function refOf(stored: { remoteId: string; href: string | null; etag: string | null }): RemoteEventRef {
  return { remoteId: stored.remoteId, href: stored.href, etag: stored.etag };
}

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
  series: { remoteId: string; href: string | null; etag: string | null } | undefined,
): Promise<"reset" | "cancelled" | "seriesGone"> {
  const base = snapshotFields(exception.baseSnapshot);
  const start = base.recurrenceId;
  if (typeof start !== "string" || series === undefined) return "cancelled";
  const read = await readSeriesOnDays(adapter, endpoint, refOf(series), exceptionDaysOf(base), signal);
  if (read === "gone") return "seriesGone";
  if (read === "unreadable") return "cancelled";
  const occurs = await withTransaction(pool, (client) => hasOccurrenceAt(client, { ...read }, start));
  return occurs ? "reset" : "cancelled";
}

/**
 * The provider's version of the Event a push changes; `null` when it was deleted. Fails while the account does not list
 * the calendar, which the next sync pass handles.
 */
export async function readPushedEvent(
  adapter: CalendarSyncAdapter,
  calendar: RemoteCalendar,
  ref: RemoteEventRef,
  options: { window: CalendarSyncWindow; signal: AbortSignal },
): Promise<RemoteEvent | null> {
  const remote = await adapter.getEvent(calendar, ref, { window: options.window, signal: options.signal });
  if (remote === null) await requireListedCalendar(adapter, calendar, options.signal);
  return remote;
}
