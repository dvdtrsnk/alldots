// Sends an attendee member's `response` on a space Event through the member's own account (task
// `calendarBoundEventReply`), queued by `boundEventReplyHooks.ts` in the transaction of the member's write. The job
// starts in the space: a short transaction reads the member's current `response` and the binding they answer
// through (`getActiveAnsweringBinding`).
// The provider is reached in the member's personal tenant, the only tenant whose scope can open the account's
// credential: a transaction there plans the call from the binding's `bound_event_remote_state`, and the adapter call
// runs with no transaction open. A series is answered as a whole, an occurrence item as that occurrence. The stored
// `response` is the member's and stays as they set it whatever the provider does.
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { currentTenantScope, errorName } from "@alldots/shared";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { getPropertyByKey } from "../../chokePoint/propertiesStore.js";
import { withTransaction } from "../../db/pool.js";
import { getCalendarClock } from "../../calendarTime.js";
import { listMemberValues } from "../../personalValues/memberPropertyValuesStore.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { hasActivePersonalTenant, inPersonalTenantScopeOf } from "../../tenancy/userTenants.js";
import { boundMasterIdOf } from "../boundEventWriteGuard.js";
import { getActiveAnsweringBinding } from "../calendarBindingStore.js";
import { originalStartOf } from "../cancelledOccurrences.js";
import { logger } from "../logger.js";
import { readEventTimeZone } from "../syncedEventFields.js";
import {
  CalendarSyncWriteUnsupportedError,
  type CalendarSyncAdapterRegistry,
  type InvitationResponse,
  type SeriesOccurrence,
} from "./adapter.js";
import { CALENDAR_SYNC_ADAPTERS } from "./adapters/index.js";
import { enqueueCalendarAccountSync } from "./calendarAccountSyncEnqueue.js";
import { failureRecordOf, openCalendarSyncAdapter, recordCalendarAccountFailure } from "./calendarAccountSyncJob.js";
import { getBoundEventRemoteStateOfSpaceEvent, resolveCalendarSyncIds } from "./calendarSyncStore.js";
import { BOUND_EVENT_RESPONSE_PROPERTY_KEY } from "./boundEventReplyHooks.js";
import { endpointOf } from "./eventPushEndpoint.js";
import { occurrenceRecurrenceIdSchema } from "./invitationRespondJob.js";
import { accountOwnAddresses } from "./syncedInvitations.js";

/** The deadline of the provider call. */
const BOUND_REPLY_TIMEOUT_MS = 60_000;

const payloadSchema = z.strictObject({ eventItemId: z.uuid(), userId: z.uuid() });

const RESPONSES: readonly InvitationResponse[] = ["accepted", "tentative", "declined"];

export type BoundEventReplyResult =
  | { kind: "nothing" }
  | { kind: "answered" }
  /** The answer cannot reach the provider; the member's stored `response` is unchanged. */
  | { kind: "failed"; reason: string };

export interface BoundEventReplyOptions {
  adapters?: CalendarSyncAdapterRegistry;
  /** graphile-worker's per-attempt job id, so a redelivered failure adds no Semp problem occurrence. */
  jobId?: string;
  /** The queue's last attempt gives the answer up instead of rethrowing. */
  isFinalAttempt?: boolean;
  timeoutMs?: number;
}

/** What the space transaction found: the answer, the binding it goes through and the occurrence it is for. */
interface ReplyTarget {
  spaceId: string;
  masterId: string;
  calendarItemId: string;
  response: InvitationResponse;
  /** The original start of the answered occurrence; `undefined` for a series or a single Event. */
  recurrenceId: string | undefined;
  /** The series' own zone, `null` for the member's tenant's. */
  seriesTimeZone: string | null;
}

function isResponse(value: unknown): value is InvitationResponse {
  return RESPONSES.some((response) => response === value);
}

/** `null` when there is nothing to send: the Event is gone, the member holds no binding to answer through or has no answer. */
async function readTarget(
  client: PoolClient,
  spaceId: string,
  eventItemId: string,
  userId: string,
): Promise<ReplyTarget | null> {
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) return null;
  const item = await getItemById(client, events.id, eventItemId);
  if (item === null || item.deletedAt !== null) return null;
  const masterId = boundMasterIdOf(item);
  const binding = await getActiveAnsweringBinding(client, spaceId, masterId, userId);
  const property = await getPropertyByKey(client, events.id, BOUND_EVENT_RESPONSE_PROPERTY_KEY);
  if (binding === null || property === null) return null;
  const [stored] = await listMemberValues(client, userId, [item.id], [property.id]);
  if (!isResponse(stored?.value)) return null;
  let recurrenceId: string | undefined;
  let seriesProperties = item.properties;
  if (masterId !== item.id) {
    seriesProperties = (await getItemById(client, events.id, masterId))?.properties ?? {};
    // An occurrence is answered by its original start; one without it cannot be named to the provider.
    const original = occurrenceRecurrenceIdSchema.safeParse(originalStartOf(item.properties, seriesProperties));
    if (!original.success) return null;
    recurrenceId = original.data;
  }
  return {
    spaceId,
    masterId,
    calendarItemId: binding.calendarItemId,
    response: stored.value,
    recurrenceId,
    seriesTimeZone: readEventTimeZone(seriesProperties) ?? null,
  };
}

/**
 * Runs in the space's scope, as a queue job of the space. A refused credential or grant also records the account's
 * status and Semp problem. A provider or unexpected failure is rethrown so the queue retries it, until the last attempt
 * gives the answer up; an Event the provider no longer has, or one the account is no attendee of, gives it up at once,
 * and so does a member whose personal tenant is not active, before the account is opened.
 */
export async function handleCalendarBoundEventReplyTask(
  pool: Pool,
  rawPayload: unknown,
  options: BoundEventReplyOptions = {},
): Promise<BoundEventReplyResult> {
  const { eventItemId, userId } = payloadSchema.parse(rawPayload);
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw new Error("The bound event reply runs in the scope of a space");
  const target = await withTransaction(pool, (client) => readTarget(client, scope.tenantId, eventItemId, userId));
  if (target === null) return { kind: "nothing" };
  if (!(await hasActivePersonalTenant(pool, userId))) return giveUp(eventItemId, target, "memberSuspended");
  return inPersonalTenantScopeOf(pool, userId, () => sendReply(pool, eventItemId, target, options));
}

async function sendReply(
  pool: Pool,
  eventItemId: string,
  target: ReplyTarget,
  options: BoundEventReplyOptions,
): Promise<BoundEventReplyResult> {
  const plan = await withTransaction(pool, (client) => planReply(client, target));
  if (plan === null) return { kind: "nothing" };
  const { endpoint } = plan;
  const accountItemId = endpoint.account.accountItemId;
  const signal = AbortSignal.timeout(options.timeoutMs ?? BOUND_REPLY_TIMEOUT_MS);
  let outcome: "answered" | "gone";
  try {
    const adapter = await openCalendarSyncAdapter(pool, endpoint.account, options.adapters ?? CALENDAR_SYNC_ADAPTERS);
    outcome = await adapter.respondToInvitation(
      endpoint.remote,
      plan.ref,
      {
        response: target.response,
        attendeeEmails: plan.attendeeEmails,
        ...(plan.occurrence === undefined ? {} : { occurrence: plan.occurrence }),
      },
      signal,
    );
  } catch (error) {
    if (error instanceof CalendarSyncWriteUnsupportedError) return giveUp(eventItemId, target, "unsupported");
    const failure = failureRecordOf(error, signal);
    // Provider errors can carry request details: only ids, the error's name and the fixed code are logged.
    logger.error(
      { eventItemId, accountItemId, errorName: errorName(error), code: failure.code },
      "A bound event reply attempt failed",
    );
    if (failure.status !== "error") {
      try {
        await recordCalendarAccountFailure(pool, accountItemId, failure, options.jobId ?? randomUUID());
      } catch (recordError) {
        // The answer's own failure is what the queue must see.
        logger.error(
          { accountItemId, errorName: errorName(recordError) },
          "A bound event reply could not record the account's failure",
        );
      }
    }
    if (options.isFinalAttempt === true) return giveUp(eventItemId, target, failure.code);
    throw error;
  }
  if (outcome === "gone") return giveUp(eventItemId, target, "eventGone");
  // The next pass brings the provider's version of the Event, with the account's answer, into the member's state.
  await withTransaction(pool, (client) => enqueueCalendarAccountSync(client, accountItemId));
  logger.info({ eventItemId, response: target.response }, "A bound event reply was sent");
  return { kind: "answered" };
}

/** The member's stored `response` is theirs and stays; the answer is only logged as not delivered. */
function giveUp(eventItemId: string, target: ReplyTarget, reason: string): BoundEventReplyResult {
  logger.warn(
    { eventItemId, response: target.response, reason, occurrence: target.recurrenceId !== undefined },
    "A bound event reply did not reach the provider",
  );
  return { kind: "failed", reason };
}

async function planReply(client: PoolClient, target: ReplyTarget) {
  const ids = await resolveCalendarSyncIds(client);
  if (ids === null) return null;
  const state = await getBoundEventRemoteStateOfSpaceEvent(
    client,
    target.spaceId,
    target.masterId,
    target.calendarItemId,
  );
  if (state === null) return null;
  const endpoint = await endpointOf(client, ids, state.calendarItemId);
  if (endpoint === null) return null;
  const account = await getItemById(client, ids.mailboxesDatabaseId, endpoint.account.accountItemId);
  return {
    endpoint,
    ref: { remoteId: state.remoteId, href: state.href, etag: state.etag },
    attendeeEmails: await accountOwnAddresses(client, endpoint.account.accountItemId, account?.properties ?? {}),
    occurrence: await occurrenceOf(client, target),
  };
}

/** The occurrence in its series' zone: the series Event's own, else the member's tenant's; none for an all-day series. */
async function occurrenceOf(client: PoolClient, target: ReplyTarget): Promise<SeriesOccurrence | undefined> {
  const { recurrenceId, seriesTimeZone } = target;
  if (recurrenceId === undefined) return undefined;
  if (!recurrenceId.includes("T")) return { recurrenceId, timeZone: null };
  return { recurrenceId, timeZone: seriesTimeZone ?? (await getCalendarClock(client)).zone };
}
