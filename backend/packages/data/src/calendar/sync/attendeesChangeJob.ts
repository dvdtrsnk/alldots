// Invites and removes attendees of a synced Event through the account's provider (task `calendarAttendeesChange`),
// which sends the invitations and cancellations itself. The invitees route queues it in its own transaction; the
// changes of one Event run in order on the queue `calendar-attendees:<eventItemId>`. A short read transaction plans
// the call, the adapter call runs with no transaction open, and the next sync pass brings the provider's attendee
// list back. Nothing here stores attendees: a change given up is only logged.
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { requireSingleRow, withTransaction, type Queryable } from "../../db/pool.js";
import { logger } from "../logger.js";
import {
  CalendarSyncWriteUnsupportedError,
  type CalendarSyncAdapterRegistry,
  type RemoteEventRef,
  type SeriesOccurrence,
} from "./adapter.js";
import { CALENDAR_SYNC_ADAPTERS } from "./adapters/index.js";
import { attendeeRights } from "./attendeeRights.js";
import { enqueueCalendarAccountSync } from "./calendarAccountSyncEnqueue.js";
import { failureRecordOf, openCalendarSyncAdapter, recordCalendarAccountFailure } from "./calendarAccountSyncJob.js";
import { baseSnapshotSchema } from "./calendarSyncSchemas.js";
import { getEventRemoteState, resolveCalendarSyncIds } from "./calendarSyncStore.js";
import { endpointOf, type Endpoint } from "./eventPushEndpoint.js";
import { occurrenceOf, occurrenceRecurrenceIdSchema } from "./invitationRespondJob.js";
import { accountOwnAddresses } from "./syncedInvitations.js";

/** The deadline of the provider call. */
const ATTENDEES_CHANGE_TIMEOUT_MS = 60_000;
/** Attempts of one change before it is given up. */
const MAX_ATTENDEES_CHANGE_ATTEMPTS = 5;
/** The most addresses one change adds or removes; the route refuses more. */
export const MAX_ATTENDEES_PER_CHANGE = 50;

const addressSchema = z.email().max(320);

export const calendarAttendeesChangePayloadSchema = z.strictObject({
  /** The series or single Event; one occurrence is named by `recurrenceId`. */
  eventItemId: z.uuid(),
  add: z
    .array(z.strictObject({ email: addressSchema, name: z.string().min(1).max(200).nullable() }))
    .max(MAX_ATTENDEES_PER_CHANGE),
  remove: z.array(addressSchema).max(MAX_ATTENDEES_PER_CHANGE),
  recurrenceId: occurrenceRecurrenceIdSchema.optional(),
});
export type CalendarAttendeesChangePayload = z.infer<typeof calendarAttendeesChangePayloadSchema>;

function attendeesQueueName(eventItemId: string): string {
  return `calendar-attendees:${eventItemId}`;
}

/** Queued in the change's transaction, after the changes of the same Event queued before it. */
export async function enqueueCalendarAttendeesChange(
  client: Queryable,
  input: CalendarAttendeesChangePayload,
): Promise<void> {
  const payload = calendarAttendeesChangePayloadSchema.parse(input);
  await enqueueJob(client, CORE_TASK_NAMES.CALENDAR_ATTENDEES_CHANGE, payload, {
    queueName: attendeesQueueName(payload.eventItemId),
    maxAttempts: MAX_ATTENDEES_CHANGE_ATTEMPTS,
  });
}

/**
 * Whether a change of the guests of the series or single Event waits, is being retried or runs. A job whose attempts
 * are used up keeps its row until it is pruned and is not on its way. Reads graphile-worker 0.17.3's `jobs` view.
 */
export async function hasWaitingAttendeesChange(client: Queryable, eventItemId: string): Promise<boolean> {
  const { rows } = await client.query<{ waiting: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM graphile_worker.jobs
        WHERE queue_name = $1 AND (locked_at IS NOT NULL OR attempts < max_attempts)
     ) AS waiting`,
    [attendeesQueueName(eventItemId)],
  );
  return requireSingleRow(rows, "attendees change job lookup").waiting;
}

export type AttendeesChangeResult = { kind: "changed" } | { kind: "failed"; reason: string };

export interface AttendeesChangeOptions {
  adapters?: CalendarSyncAdapterRegistry;
  /** graphile-worker's job id, so a redelivered failure adds no Semp problem occurrence. */
  jobId?: string;
  /** The queue's last attempt gives the change up instead of rethrowing. */
  isFinalAttempt?: boolean;
  timeoutMs?: number;
}

/** The Event is here but not yet at the provider (created here, its push still queued): the change waits for it. */
export class AttendeesChangeEventNotSyncedError extends Error {
  constructor() {
    super("The Event is not at the provider yet");
    this.name = "AttendeesChangeEventNotSyncedError";
  }
}

/** What a job that changes guests found it is to do. */
export type AttendeesChangePlan =
  | { kind: "failed"; reason: string }
  | { kind: "notSynced" }
  | {
      kind: "change";
      endpoint: Endpoint;
      ref: RemoteEventRef;
      ownAddresses: string[];
      asGuest: boolean;
      occurrence: SeriesOccurrence | undefined;
    };

/** The part of a change's payload that the call, the log and giving up need. */
export type AttendeesChange = Pick<CalendarAttendeesChangePayload, "eventItemId" | "add" | "remove" | "recurrenceId">;

async function planChange(client: PoolClient, payload: CalendarAttendeesChangePayload): Promise<AttendeesChangePlan> {
  const ids = await resolveCalendarSyncIds(client);
  if (ids === null) return { kind: "failed", reason: "eventGone" };
  const event = await getItemById(client, ids.eventsDatabaseId, payload.eventItemId);
  if (event === null || event.deletedAt !== null) return { kind: "failed", reason: "eventGone" };
  const stored = await getEventRemoteState(client, payload.eventItemId);
  if (stored === null) return { kind: "notSynced" };
  const snapshot = baseSnapshotSchema.safeParse(stored.baseSnapshot);
  if (!snapshot.success) return { kind: "failed", reason: "snapshotUnreadable" };
  const endpoint = await endpointOf(client, ids, stored.calendarItemId);
  if (endpoint === null) return { kind: "failed", reason: "accountUnavailable" };
  const account = await getItemById(client, ids.mailboxesDatabaseId, endpoint.account.accountItemId);
  const ownAddresses = await accountOwnAddresses(client, endpoint.account.accountItemId, account?.properties ?? {});
  const calendar = await getItemById(client, ids.calendarsDatabaseId, stored.calendarItemId);
  const rights = attendeeRights({
    ...snapshot.data,
    ownAddresses,
    syncMode: endpoint.account.syncMode,
    readOnly: calendar === null || calendar.properties.readOnly === true,
  });
  // Checked again: the rights can change between the route and this job (the organizer turned guest invitations
  // off, the calendar became read-only).
  if ((payload.add.length > 0 && !rights.canInvite) || (payload.remove.length > 0 && !rights.canRemove)) {
    return { kind: "failed", reason: "notAllowed" };
  }
  return {
    kind: "change",
    endpoint,
    ref: { remoteId: stored.remoteId, href: stored.href, etag: stored.etag },
    ownAddresses,
    asGuest: rights.asGuest,
    occurrence:
      payload.recurrenceId === undefined
        ? undefined
        : await occurrenceOf(client, payload.eventItemId, payload.recurrenceId),
  };
}

export function giveUpAttendeesChange(payload: AttendeesChange, reason: string): AttendeesChangeResult {
  logger.warn(
    {
      eventItemId: payload.eventItemId,
      added: payload.add.length,
      removed: payload.remove.length,
      occurrence: payload.recurrenceId !== undefined,
      reason,
    },
    "An attendee change did not reach the provider",
  );
  return { kind: "failed", reason };
}

export async function handleCalendarAttendeesChangeTask(
  pool: Pool,
  rawPayload: unknown,
  options: AttendeesChangeOptions = {},
): Promise<AttendeesChangeResult> {
  const payload = calendarAttendeesChangePayloadSchema.parse(rawPayload);
  const plan = await withTransaction(pool, (client) => planChange(client, payload));
  return runAttendeesChange(pool, payload, plan, options);
}

/**
 * What follows the plan of a change, in the scope of the tenant that has the account. A refused credential or grant also
 * records the account's calendar status and Semp problem. A provider or unexpected failure is rethrown so the queue
 * retries it, and so is an Event not yet at the provider, until the last attempt gives the change up; a change the
 * provider does not allow, or an Event it no longer has, is given up at once.
 */
export async function runAttendeesChange(
  pool: Pool,
  payload: AttendeesChange,
  plan: AttendeesChangePlan,
  options: AttendeesChangeOptions,
): Promise<AttendeesChangeResult> {
  if (plan.kind === "failed") return giveUpAttendeesChange(payload, plan.reason);
  if (plan.kind === "notSynced") {
    if (options.isFinalAttempt === true) return giveUpAttendeesChange(payload, "eventNotSynced");
    throw new AttendeesChangeEventNotSyncedError();
  }

  const accountItemId = plan.endpoint.account.accountItemId;
  const signal = AbortSignal.timeout(options.timeoutMs ?? ATTENDEES_CHANGE_TIMEOUT_MS);
  let outcome: "changed" | "gone";
  try {
    const adapter = await openCalendarSyncAdapter(
      pool,
      plan.endpoint.account,
      options.adapters ?? CALENDAR_SYNC_ADAPTERS,
    );
    outcome = await adapter.changeAttendees(
      plan.endpoint.remote,
      plan.ref,
      {
        add: payload.add,
        remove: payload.remove,
        ownAddresses: plan.ownAddresses,
        asGuest: plan.asGuest,
        ...(plan.occurrence === undefined ? {} : { occurrence: plan.occurrence }),
      },
      signal,
    );
  } catch (error) {
    if (error instanceof CalendarSyncWriteUnsupportedError) return giveUpAttendeesChange(payload, "unsupported");
    const failure = failureRecordOf(error, signal);
    // Provider errors can carry request details: only ids, the error's name and the fixed code are logged.
    logger.error(
      {
        eventItemId: payload.eventItemId,
        accountItemId,
        errorName: error instanceof Error ? error.name : typeof error,
        code: failure.code,
      },
      "An attendee change attempt failed",
    );
    if (failure.status !== "error") {
      try {
        await recordCalendarAccountFailure(pool, accountItemId, failure, options.jobId ?? randomUUID());
      } catch (recordError) {
        // The change's own failure is what the queue must see.
        logger.error(
          { accountItemId, errorName: recordError instanceof Error ? recordError.name : typeof recordError },
          "An attendee change could not record the account's failure",
        );
      }
    }
    if (options.isFinalAttempt === true) return giveUpAttendeesChange(payload, failure.code);
    throw error;
  }
  if (outcome === "gone") return giveUpAttendeesChange(payload, "eventGone");
  // The next pass brings the provider's attendee list, with the change, here.
  await withTransaction(pool, (client) => enqueueCalendarAccountSync(client, accountItemId));
  logger.info(
    { eventItemId: payload.eventItemId, added: payload.add.length, removed: payload.remove.length },
    "An Event's attendees were changed",
  );
  return { kind: "changed" };
}
