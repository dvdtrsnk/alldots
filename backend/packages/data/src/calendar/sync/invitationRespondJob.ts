// Sends the answer to an invitation of a synced Event through the account's provider (task
// `calendarInvitationRespond`), which tells the organizer itself; no iTIP REPLY e-mail is sent. The respond routes
// queue it in the answer's own transaction. A short read transaction plans the call, the adapter call runs with no
// transaction open, and an answer the provider cannot take makes the invitation pending again, so it is not shown
// as answered when it was not. An answer to one occurrence of a series (`recurrenceId`) is not stored on the
// invitation: it neither checks nor withdraws the invitation's status, and one given up is only logged.
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { getItemById, lockItemById } from "../../chokePoint/itemsStore.js";
import { updateItemWithClient } from "../../chokePoint/itemWrites.js";
import { getPropertyByKey } from "../../chokePoint/propertiesStore.js";
import { getRelationDefinitionByPropertyId, listRelationsForItem, otherSide } from "../../chokePoint/relationsStore.js";
import { requireSingleRow, withTransaction, type Queryable } from "../../db/pool.js";
import { getCalendarClock } from "../../calendarTime.js";
import { INVITATIONS_MODULE_ID } from "../../seed/invitationsKeys.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import type { ItemRow } from "../../types.js";
import { CALENDAR_MODULE_ID } from "../calendarModuleId.js";
import { logger } from "../logger.js";
import {
  CalendarSyncWriteUnsupportedError,
  type CalendarSyncAdapterRegistry,
  type InvitationResponse,
  type RemoteEventRef,
  type SeriesOccurrence,
} from "./adapter.js";
import { CALENDAR_SYNC_ADAPTERS } from "./adapters/index.js";
import { enqueueCalendarAccountSync } from "./calendarAccountSyncEnqueue.js";
import { failureRecordOf, openCalendarSyncAdapter, recordCalendarAccountFailure } from "./calendarAccountSyncJob.js";
import { getEventRemoteState, resolveCalendarSyncIds } from "./calendarSyncStore.js";
import { endpointOf, type Endpoint } from "./eventPushEndpoint.js";
import { accountOwnAddresses } from "./syncedInvitations.js";

/** The deadline of the provider call. */
const INVITATION_RESPOND_TIMEOUT_MS = 60_000;
/** Attempts of one answer before it is given up and the invitation is pending again. */
const MAX_INVITATION_RESPOND_ATTEMPTS = 5;

const RESPONSES = ["accepted", "tentative", "declined"] as const satisfies readonly InvitationResponse[];

/** An occurrence's original start in its series' zone: `YYYY-MM-DDTHH:MM`, or `YYYY-MM-DD` for an all-day series. */
export const occurrenceRecurrenceIdSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/);

export const calendarInvitationRespondPayloadSchema = z.strictObject({
  invitationId: z.uuid(),
  response: z.enum(RESPONSES),
  respondedAt: z.iso.datetime(),
  recurrenceId: occurrenceRecurrenceIdSchema.optional(),
});
export type CalendarInvitationRespondPayload = z.infer<typeof calendarInvitationRespondPayloadSchema>;

/** One key per invitation, and one per answered occurrence of it. */
export function calendarInvitationRespondJobKey(invitationId: string, recurrenceId?: string): string {
  const base = `calendar-invitation-respond:${invitationId}`;
  return recurrenceId === undefined ? base : `${base}:${recurrenceId}`;
}

/** Queued in the answer's transaction; a newer answer replaces a queued one of the same key. */
export async function enqueueCalendarInvitationRespond(
  client: Queryable,
  input: CalendarInvitationRespondPayload,
): Promise<void> {
  const payload = calendarInvitationRespondPayloadSchema.parse(input);
  await enqueueJob(client, CORE_TASK_NAMES.CALENDAR_INVITATION_RESPOND, payload, {
    jobKey: calendarInvitationRespondJobKey(payload.invitationId, payload.recurrenceId),
    maxAttempts: MAX_INVITATION_RESPOND_ATTEMPTS,
  });
}

/**
 * Whether an answer to the invitation, or to one occurrence of it, waits, is being retried or runs. A job whose
 * attempts are used up keeps its row until it is pruned and is not on its way. Reads graphile-worker 0.17.3's `jobs`
 * view.
 */
export async function hasWaitingInvitationRespond(client: Queryable, invitationId: string): Promise<boolean> {
  const key = calendarInvitationRespondJobKey(invitationId);
  const { rows } = await client.query<{ waiting: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM graphile_worker.jobs
        WHERE (key = $1 OR starts_with(key, $2)) AND (locked_at IS NOT NULL OR attempts < max_attempts)
     ) AS waiting`,
    [key, `${key}:`],
  );
  return requireSingleRow(rows, "invitation answer job lookup").waiting;
}

const storedAnswerSchema = z.object({ status: z.string(), respondedAt: z.string().nullish() });

export type InvitationRespondResult =
  | { kind: "answered" }
  /** The invitation was answered again, removed, or is no longer pending this answer. */
  | { kind: "superseded" }
  /** The answer cannot reach the provider; the invitation is pending again. */
  | { kind: "failed"; reason: string };

export interface InvitationRespondOptions {
  adapters?: CalendarSyncAdapterRegistry;
  /** graphile-worker's job id, so a redelivered failure adds no Semp problem occurrence. */
  jobId?: string;
  /** The queue's last attempt gives the answer up instead of rethrowing. */
  isFinalAttempt?: boolean;
  timeoutMs?: number;
}

type Plan =
  | { kind: "superseded" }
  | { kind: "failed"; reason: string }
  | {
      kind: "respond";
      endpoint: Endpoint;
      ref: RemoteEventRef;
      attendeeEmails: string[];
      occurrence: SeriesOccurrence | undefined;
    };

/** An occurrence's answer needs only a live invitation that was not cancelled. */
function stillAnswerable(invitation: ItemRow | null): boolean {
  if (invitation === null || invitation.deletedAt !== null) return false;
  const stored = storedAnswerSchema.safeParse(invitation.properties);
  return stored.success && stored.data.status !== "cancelled";
}

/** Whether the stored invitation still holds the payload's answer. */
function holdsAnswer(invitation: ItemRow | null, payload: CalendarInvitationRespondPayload): boolean {
  if (invitation === null || invitation.deletedAt !== null) return false;
  const stored = storedAnswerSchema.safeParse(invitation.properties);
  return (
    stored.success &&
    stored.data.status === payload.response &&
    stored.data.respondedAt != null &&
    new Date(stored.data.respondedAt).getTime() === new Date(payload.respondedAt).getTime()
  );
}

async function linkedEventId(client: PoolClient, invitationsDatabaseId: string, invitationId: string) {
  const property = await getPropertyByKey(client, invitationsDatabaseId, "event");
  if (!property) throw new Error("The invitations database has no 'event' relation");
  const definition = await getRelationDefinitionByPropertyId(client, property.id);
  if (!definition) throw new Error("The invitations 'event' relation has no definition");
  const [edge] = await listRelationsForItem(client, definition.id, invitationId);
  return edge === undefined ? null : otherSide(edge, invitationId);
}

async function planRespond(client: PoolClient, payload: CalendarInvitationRespondPayload): Promise<Plan> {
  const invitations = await getDatabaseByModuleId(client, INVITATIONS_MODULE_ID);
  const ids = await resolveCalendarSyncIds(client);
  if (invitations === null || ids === null) return { kind: "superseded" };
  const invitation = await getItemById(client, invitations.id, payload.invitationId);
  const current = payload.recurrenceId === undefined ? holdsAnswer(invitation, payload) : stillAnswerable(invitation);
  if (!current) return { kind: "superseded" };
  const eventItemId = await linkedEventId(client, invitations.id, payload.invitationId);
  const stored = eventItemId === null ? null : await getEventRemoteState(client, eventItemId);
  if (eventItemId === null || stored === null) return { kind: "failed", reason: "eventNotSynced" };
  const endpoint = await endpointOf(client, ids, stored.calendarItemId);
  if (endpoint === null) return { kind: "failed", reason: "accountUnavailable" };
  const account = await getItemById(client, ids.mailboxesDatabaseId, endpoint.account.accountItemId);
  return {
    kind: "respond",
    endpoint,
    ref: { remoteId: stored.remoteId, href: stored.href, etag: stored.etag },
    attendeeEmails: await accountOwnAddresses(client, endpoint.account.accountItemId, account?.properties ?? {}),
    occurrence:
      payload.recurrenceId === undefined ? undefined : await occurrenceOf(client, eventItemId, payload.recurrenceId),
  };
}

/** The occurrence in its series' zone: the series Event's own, else the tenant's; none for an all-day series. */
export async function occurrenceOf(
  client: PoolClient,
  seriesItemId: string,
  recurrenceId: string,
): Promise<SeriesOccurrence> {
  if (!recurrenceId.includes("T")) return { recurrenceId, timeZone: null };
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  const series = events === null ? null : await getItemById(client, events.id, seriesItemId);
  const own = series?.properties.timeZone;
  return seriesOccurrence(client, recurrenceId, typeof own === "string" ? own : null);
}

/** The occurrence in its series' own zone, else the current tenant's; none for an all-day series. */
export async function seriesOccurrence(
  client: PoolClient,
  recurrenceId: string,
  seriesTimeZone: string | null,
): Promise<SeriesOccurrence> {
  if (!recurrenceId.includes("T")) return { recurrenceId, timeZone: null };
  return { recurrenceId, timeZone: seriesTimeZone ?? (await getCalendarClock(client)).zone };
}

/**
 * Only while the invitation still holds this answer, which is then withdrawn. An occurrence's answer is not stored
 * on the invitation, so giving it up withdraws nothing.
 */
async function giveUp(
  pool: Pool,
  payload: CalendarInvitationRespondPayload,
  reason: string,
): Promise<InvitationRespondResult> {
  if (payload.recurrenceId !== undefined) {
    logger.warn(
      { invitationId: payload.invitationId, response: payload.response, reason, occurrence: true },
      "An occurrence answer did not reach the provider",
    );
    return { kind: "failed", reason };
  }
  const withdrawn = await withTransaction(pool, async (client) => {
    const invitations = await getDatabaseByModuleId(client, INVITATIONS_MODULE_ID);
    if (invitations === null) return false;
    const invitation = await lockItemById(client, invitations.id, payload.invitationId);
    if (!holdsAnswer(invitation, payload)) return false;
    await updateItemWithClient(
      client,
      {
        databaseId: invitations.id,
        itemId: payload.invitationId,
        propertiesPatch: { status: "pending", respondedAt: null },
      },
      { allowedSystemKeys: ["status", "respondedAt"], systemOwnerProcess: CALENDAR_MODULE_ID },
    );
    return true;
  });
  logger.warn(
    { invitationId: payload.invitationId, response: payload.response, reason, withdrawn },
    "An invitation answer did not reach the provider",
  );
  return withdrawn ? { kind: "failed", reason } : { kind: "superseded" };
}

/**
 * A refused credential or grant also records the account's calendar status and Semp problem. A provider or
 * unexpected failure is rethrown so the queue retries it, until the last attempt gives the answer up; an Event the
 * provider no longer has, or one without the account as an attendee, gives it up at once.
 */
export async function handleCalendarInvitationRespondTask(
  pool: Pool,
  rawPayload: unknown,
  options: InvitationRespondOptions = {},
): Promise<InvitationRespondResult> {
  const payload = calendarInvitationRespondPayloadSchema.parse(rawPayload);
  const plan = await withTransaction(pool, (client) => planRespond(client, payload));
  if (plan.kind === "superseded") return plan;
  if (plan.kind === "failed") return giveUp(pool, payload, plan.reason);

  const { endpoint } = plan;
  const accountItemId = endpoint.account.accountItemId;
  const signal = AbortSignal.timeout(options.timeoutMs ?? INVITATION_RESPOND_TIMEOUT_MS);
  let outcome: "answered" | "gone";
  try {
    const adapter = await openCalendarSyncAdapter(pool, endpoint.account, options.adapters ?? CALENDAR_SYNC_ADAPTERS);
    outcome = await adapter.respondToInvitation(
      endpoint.remote,
      plan.ref,
      {
        response: payload.response,
        attendeeEmails: plan.attendeeEmails,
        ...(plan.occurrence === undefined ? {} : { occurrence: plan.occurrence }),
      },
      signal,
    );
  } catch (error) {
    if (error instanceof CalendarSyncWriteUnsupportedError) return giveUp(pool, payload, "unsupported");
    const failure = failureRecordOf(error, signal);
    // Provider errors can carry request details: only ids, the error's name and the fixed code are logged.
    logger.error(
      {
        invitationId: payload.invitationId,
        accountItemId,
        errorName: error instanceof Error ? error.name : typeof error,
        code: failure.code,
      },
      "An invitation answer attempt failed",
    );
    if (failure.status !== "error") {
      try {
        await recordCalendarAccountFailure(pool, accountItemId, failure, options.jobId ?? randomUUID());
      } catch (recordError) {
        // The answer's own failure is what the queue must see.
        logger.error(
          { accountItemId, errorName: recordError instanceof Error ? recordError.name : typeof recordError },
          "An invitation answer could not record the account's failure",
        );
      }
    }
    if (options.isFinalAttempt === true) return giveUp(pool, payload, failure.code);
    throw error;
  }
  if (outcome === "gone") return giveUp(pool, payload, "eventGone");
  // The next pass brings the provider's version of the Event, with the account's answer, here.
  await withTransaction(pool, (client) => enqueueCalendarAccountSync(client, accountItemId));
  logger.info({ invitationId: payload.invitationId, response: payload.response }, "An invitation was answered");
  return { kind: "answered" };
}
