// Invites and removes the guests of a space Event through the account of the member who asked for it (task
// `calendarBoundAttendeesChange`), queued by the invitees route in the transaction that made their binding the Event's
// `sourceOfTruth`. It runs as a job of the space: a short transaction reads the Event and the binding, then the call is
// planned in the member's personal tenant from that binding's `bound_event_remote_state` and made with no transaction
// open (`attendeesChangeJob.ts`). The change goes through no other account: it is given up when the member, their
// binding or their account no longer allows it. Nothing here stores attendees.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { currentTenantScope } from "@alldots/shared";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { withTransaction, type Queryable } from "../../db/pool.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { hasActivePersonalTenant, inPersonalTenantScopeOf } from "../../tenancy/userTenants.js";
import { getWritersBinding } from "../boundEventWriteGuard.js";
import { readEventTimeZone } from "../syncedEventFields.js";
import {
  calendarAttendeesChangePayloadSchema,
  giveUpAttendeesChange,
  runAttendeesChange,
  type AttendeesChangeOptions,
  type AttendeesChangePlan,
  type AttendeesChangeResult,
} from "./attendeesChangeJob.js";
import { attendeeRights } from "./attendeeRights.js";
import { boundAttendeesQueueName } from "./boundAttendeesChangeQueue.js";
import { storedEvent } from "./boundEventCopy.js";
import { getBoundEventRemoteStateOfSpaceEvent, resolveCalendarSyncIds } from "./calendarSyncStore.js";
import { endpointOf, refOf } from "./eventPushEndpoint.js";
import { seriesOccurrence } from "./invitationRespondJob.js";
import { accountOwnAddresses } from "./syncedInvitations.js";

/** Attempts of one change before it is given up. */
const MAX_BOUND_ATTENDEES_CHANGE_ATTEMPTS = 5;

/** `eventItemId` is the space's series or single Event; `bindingId` the member's binding it was queued through. */
const payloadSchema = z.strictObject({
  ...calendarAttendeesChangePayloadSchema.shape,
  userId: z.uuid(),
  bindingId: z.uuid(),
});
export type CalendarBoundAttendeesChangePayload = z.infer<typeof payloadSchema>;

/** Queued in the change's transaction in the space, after the changes of the same Event queued before it. */
export async function enqueueCalendarBoundAttendeesChange(
  client: Queryable,
  input: CalendarBoundAttendeesChangePayload,
): Promise<void> {
  const payload = payloadSchema.parse(input);
  await enqueueJob(client, CORE_TASK_NAMES.CALENDAR_BOUND_ATTENDEES_CHANGE, payload, {
    queueName: boundAttendeesQueueName(payload.eventItemId),
    maxAttempts: MAX_BOUND_ATTENDEES_CHANGE_ATTEMPTS,
  });
}

/** What the space transaction found: the binding's calendar and the series' own zone. */
interface ChangeTarget {
  spaceId: string;
  calendarItemId: string;
  seriesTimeZone: string | null;
}

/** Why the change is given up, or what it goes through. */
async function readTarget(
  client: PoolClient,
  spaceId: string,
  payload: CalendarBoundAttendeesChangePayload,
): Promise<ChangeTarget | "eventGone" | "notAllowed"> {
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  const item = events === null ? null : await getItemById(client, events.id, payload.eventItemId);
  if (item === null || item.deletedAt !== null) return "eventGone";
  const binding = await getWritersBinding(client, spaceId, item.id, payload.userId);
  if (binding?.id !== payload.bindingId || binding.role !== "sourceOfTruth") return "notAllowed";
  return {
    spaceId,
    calendarItemId: binding.calendarItemId,
    seriesTimeZone: readEventTimeZone(item.properties) ?? null,
  };
}

/** Runs in the member's personal tenant; the account's rights are asked again, as the route asked them. */
async function planChange(
  client: PoolClient,
  target: ChangeTarget,
  payload: CalendarBoundAttendeesChangePayload,
): Promise<AttendeesChangePlan> {
  const ids = await resolveCalendarSyncIds(client);
  if (ids === null) return { kind: "failed", reason: "accountUnavailable" };
  const state = await getBoundEventRemoteStateOfSpaceEvent(
    client,
    target.spaceId,
    payload.eventItemId,
    target.calendarItemId,
  );
  // The source's own waiting push may still have to create the Event at the provider.
  if (state === null) return { kind: "notSynced" };
  const [version] = storedEvent(state);
  if (version === undefined) return { kind: "failed", reason: "snapshotUnreadable" };
  const endpoint = await endpointOf(client, ids, state.calendarItemId);
  if (endpoint === null) return { kind: "failed", reason: "accountUnavailable" };
  const account = await getItemById(client, ids.mailboxesDatabaseId, endpoint.account.accountItemId);
  const ownAddresses = await accountOwnAddresses(client, endpoint.account.accountItemId, account?.properties ?? {});
  const calendar = await getItemById(client, ids.calendarsDatabaseId, state.calendarItemId);
  const rights = attendeeRights({
    ...version,
    ownAddresses,
    syncMode: endpoint.account.syncMode,
    readOnly: calendar === null || calendar.properties.readOnly === true,
  });
  if ((payload.add.length > 0 && !rights.canInvite) || (payload.remove.length > 0 && !rights.canRemove)) {
    return { kind: "failed", reason: "notAllowed" };
  }
  return {
    kind: "change",
    endpoint,
    ref: refOf(state),
    ownAddresses,
    asGuest: rights.asGuest,
    occurrence:
      payload.recurrenceId === undefined
        ? undefined
        : await seriesOccurrence(client, payload.recurrenceId, target.seriesTimeZone),
  };
}

export async function handleCalendarBoundAttendeesChangeTask(
  pool: Pool,
  rawPayload: unknown,
  options: AttendeesChangeOptions = {},
): Promise<AttendeesChangeResult> {
  const payload = payloadSchema.parse(rawPayload);
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw new Error("The bound attendees change runs in the scope of a space");
  const target = await withTransaction(pool, (client) => readTarget(client, scope.tenantId, payload));
  if (typeof target === "string") return giveUpAttendeesChange(payload, target);
  if (!(await hasActivePersonalTenant(pool, payload.userId))) {
    return giveUpAttendeesChange(payload, "memberSuspended");
  }
  return inPersonalTenantScopeOf(pool, payload.userId, async () => {
    const plan = await withTransaction(pool, (client) => planChange(client, target, payload));
    return runAttendeesChange(pool, payload, plan, options);
  });
}
