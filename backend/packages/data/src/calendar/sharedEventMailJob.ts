// The jobs of a meeting reached by mail that moved into a space. They cross between the owner's personal tenant and the
// space, one tenant at a time, and run as jobs of the pairing task:
// - a change of the owner's meeting in the space becomes the messages to its guests, queued in the owner's tenant;
// - a guest's answer, an organizer's update or cancellation and the owner's own answer, which all arrive in the owner's
//   tenant, are written into the space.
// Every job reads what holds now, so a job that runs again, or after a later one, ends with the same state.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { currentTenantScope } from "@alldots/shared";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { getTenantUserId } from "../auth/usersStore.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import { CALENDAR_SYNC_WRITER } from "../chokePoint/writerKind.js";
import { requireSingleRow, withTransaction, type Queryable } from "../db/pool.js";
import { INVITATIONS_MODULE_ID } from "../seed/invitationsKeys.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getSystemTimezone } from "../systemSettings.js";
import { listCopies } from "../projectTransfer/copiesStore.js";
import { hasActivePersonalTenant, inPersonalTenantOf } from "../tenancy/userTenants.js";
import { getMailFacts, writeMailAttendees } from "./eventCalendarFactsStore.js";
import { enqueueEventInvitation, eventInvitationSnapshotSchema } from "./eventInvitationJob.js";
import { deriveEventTimeProperties } from "./eventTime.js";
import { adoptedEventPatch, invitationEventFields } from "./invitationEventFields.js";
import { guestAttendees, inSharedSpace, readSharedSpaceRole } from "./sharedEventMailSpace.js";
import { addSharedAdoptedFields, getSharedEventMail, setSharedAdoptedFields } from "./sharedEventMailStore.js";
import { BOUND_EVENT_RESPONSE_PROPERTY_KEY } from "./sync/boundEventReplyHooks.js";
import { EVENT_CANCELLED_PROPERTY_KEY, EVENT_TIME_ZONE_PROPERTY_KEY } from "./syncedEventKeys.js";

const meetingSchema = z.strictObject({ spaceId: z.uuid(), eventId: z.uuid() });
const answerSchema = z.enum(["accepted", "tentative", "declined"]);

const changeSchema = z.discriminatedUnion("method", [
  z.strictObject({ method: z.literal("REQUEST"), sequence: z.number().int().nonnegative() }),
  z.strictObject({ method: z.literal("CANCEL"), snapshot: eventInvitationSnapshotSchema }),
]);

const payloadSchema = z.union([
  z.strictObject({ sharedMailChange: z.strictObject({ eventId: z.uuid(), change: changeSchema }) }),
  z.strictObject({ sharedFacts: meetingSchema }),
  z.strictObject({ sharedMeeting: meetingSchema }),
  z.strictObject({ sharedResponse: meetingSchema.extend({ response: answerSchema }) }),
]);

type Change = z.infer<typeof changeSchema>;
type Meeting = z.infer<typeof meetingSchema>;

const jobKeyPrefix = (spaceId: string): string => `shared-mail:${spaceId}:`;

/** The jobs of one meeting run one at a time. */
async function enqueue(
  client: PoolClient,
  { spaceId, eventId }: Meeting,
  name: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const meeting = `${jobKeyPrefix(spaceId)}${eventId}`;
  await enqueueJob(client, CORE_TASK_NAMES.CALENDAR_SPACE_EVENT_PAIRING, payload, {
    jobKey: `${meeting}:${name}`,
    queueName: meeting,
    maxAttempts: 10,
  });
}

/** In the transaction of the space that changed or trashed the owner's meeting. */
export async function enqueueSharedMailChange(client: PoolClient, eventId: string, change: Change): Promise<void> {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw new Error("A change of a shared meeting is queued in its space");
  const sequence = change.method === "REQUEST" ? change.sequence : change.snapshot.sequence;
  await enqueue(client, { spaceId: scope.tenantId, eventId }, `change:${change.method}:${sequence}`, {
    sharedMailChange: { eventId, change },
  });
}

/** In the owner's tenant, in the transaction that changed the guests of the row. */
export function enqueueSharedFacts(client: PoolClient, meeting: Meeting): Promise<void> {
  return enqueue(client, meeting, "facts", { sharedFacts: { spaceId: meeting.spaceId, eventId: meeting.eventId } });
}

/** In the owner's tenant, in the transaction that changed the received meeting's invitation. */
export function enqueueSharedMeeting(client: PoolClient, meeting: Meeting): Promise<void> {
  return enqueue(client, meeting, "meeting", {
    sharedMeeting: { spaceId: meeting.spaceId, eventId: meeting.eventId },
  });
}

/** In the answering user's tenant, in the transaction of their answer. */
export async function enqueueSharedResponse(
  client: PoolClient,
  meeting: Meeting,
  response: z.infer<typeof answerSchema>,
): Promise<void> {
  const userId = await getTenantUserId(client);
  await enqueue(client, meeting, `response:${userId}`, {
    sharedResponse: { spaceId: meeting.spaceId, eventId: meeting.eventId, response },
  });
}

/** Whether a job of one of the space's meetings reached by mail is queued, being retried or runs. */
export async function hasWaitingSharedMailJob(client: Queryable, spaceId: string): Promise<boolean> {
  const { rows } = await client.query<{ waiting: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM graphile_worker.jobs
        WHERE starts_with(key, $1) AND (locked_at IS NOT NULL OR attempts < max_attempts)
     ) AS waiting`,
    [jobKeyPrefix(spaceId)],
  );
  return requireSingleRow(rows, "shared meeting job lookup").waiting;
}

/** The messages to the guests of the owner's meeting, queued in the owner's tenant while they are still a member. */
async function sendChange(pool: Pool, spaceId: string, eventId: string, change: Change): Promise<void> {
  const { invitedBy } = await withTransaction(pool, (client) => getMailFacts(client, eventId));
  if (invitedBy === null || (await readSharedSpaceRole(pool, spaceId, invitedBy)) === null) return;
  if (!(await hasActivePersonalTenant(pool, invitedBy))) return;
  await inPersonalTenantOf(pool, invitedBy, async (client) => {
    const row = await getSharedEventMail(client, spaceId, eventId, { lock: "update" });
    if (row === null) return;
    for (const { personId, invitation } of row.guests) {
      const target = { eventId, personId, mailboxId: invitation.mailboxId, attendeeEmail: invitation.email, spaceId };
      if (change.method === "CANCEL") {
        await enqueueEventInvitation(client, { method: "CANCEL", ...target, snapshot: change.snapshot });
      } else if (invitation.sentAt !== undefined && invitation.status !== "declined") {
        await enqueueEventInvitation(client, { method: "REQUEST", ...target, sequence: change.sequence });
      }
    }
  });
}

async function writeFacts(pool: Pool, { spaceId, eventId }: Meeting): Promise<void> {
  const read = await withTransaction(pool, async (client) => ({
    userId: await getTenantUserId(client),
    row: await getSharedEventMail(client, spaceId, eventId),
    copies: await listCopies(client, spaceId, "person"),
  }));
  const { userId, row, copies } = read;
  if (userId === null || row === null) return;
  await inSharedSpace(pool, spaceId, userId, (client) =>
    writeMailAttendees(client, eventId, guestAttendees(row.guests, copies), row.revision),
  );
}

/** The invitation's fields as the Event stores them, its wall clock in `zone`. */
export function storedInvitationFields(
  invitation: { id: string; properties: Record<string, unknown> },
  zone: string,
): Record<string, unknown> {
  return deriveEventTimeProperties(null, invitationEventFields(invitation, zone), zone);
}

const textOf = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/**
 * Brings the space's Event in step with the received invitation: a cancellation marks it `cancelled`, and an update is
 * adopted into each field that still holds what the invitation gave it. Nothing is written for a viewer.
 */
async function adoptMeeting(pool: Pool, { spaceId, eventId }: Meeting): Promise<void> {
  const read = await withTransaction(pool, async (client) => {
    const row = await getSharedEventMail(client, spaceId, eventId);
    if (row === null || row.invitationItemId === null) return null;
    const invitations = await getDatabaseByModuleId(client, INVITATIONS_MODULE_ID);
    const invitation =
      invitations === null ? null : await itemsStore.getItemById(client, invitations.id, row.invitationItemId);
    const userId = await getTenantUserId(client);
    return invitation === null || invitation.deletedAt !== null || userId === null ? null : { invitation, userId };
  });
  if (read === null) return;
  const { invitation, userId } = read;
  const zone = await inSharedSpace(pool, spaceId, userId, async (client, role) => {
    if (role === "viewer") return null;
    const target = await lockLiveEvent(client, eventId);
    if (target === null) return null;
    const { events, event } = target;
    if (invitation.properties.status === "cancelled") {
      if (event.properties[EVENT_CANCELLED_PROPERTY_KEY] !== true) {
        await updateItemWithClient(
          client,
          { databaseId: events.id, itemId: eventId, propertiesPatch: { [EVENT_CANCELLED_PROPERTY_KEY]: true } },
          { writer: CALENDAR_SYNC_WRITER, allowedSystemKeys: [EVENT_CANCELLED_PROPERTY_KEY] },
        );
      }
      return null;
    }
    return textOf(event.properties[EVENT_TIME_ZONE_PROPERTY_KEY]) ?? (await getSystemTimezone(client));
  });
  if (zone === null) return;
  const next = storedInvitationFields(invitation, zone);
  // Stored beside the earlier fields before the Event is written, so whichever of them the Event holds after a failure
  // between the commits is still taken for the invitation's.
  const given = await withTransaction(pool, (client) => addSharedAdoptedFields(client, spaceId, eventId, next));
  const written = await inSharedSpace(pool, spaceId, userId, async (client, role) => {
    if (role === "viewer") return false;
    const target = await lockLiveEvent(client, eventId);
    if (target === null) return false;
    const patch = adoptedEventPatch(given, next, target.event.properties);
    if (Object.keys(patch).length > 0) {
      await updateItemWithClient(client, { databaseId: target.events.id, itemId: eventId, propertiesPatch: patch });
    }
    return true;
  });
  if (written !== true) return;
  await withTransaction(pool, (client) => setSharedAdoptedFields(client, spaceId, eventId, [next]));
}

async function lockLiveEvent(client: PoolClient, eventId: string) {
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  const event = events === null ? null : await itemsStore.lockItemById(client, events.id, eventId);
  return events === null || event === null || event.deletedAt !== null ? null : { events, event };
}

async function writeResponse(
  pool: Pool,
  { spaceId, eventId, response }: Meeting & { response: string },
): Promise<void> {
  const userId = await withTransaction(pool, (client) => getTenantUserId(client));
  if (userId === null) return;
  await inSharedSpace(pool, spaceId, userId, async (client) => {
    if ((await lockLiveEvent(client, eventId)) === null) return;
    await setPersonalValuesWithClient(client, {
      itemId: eventId,
      values: { [BOUND_EVENT_RESPONSE_PROPERTY_KEY]: response },
    });
  });
}

/** Whether `payload` was one of this module's, which it then handled. */
export async function handleSharedMailPayload(pool: Pool, payload: unknown): Promise<boolean> {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) return false;
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw new Error("A shared meeting job runs in the scope of a tenant");
  const job = parsed.data;
  if ("sharedMailChange" in job) {
    await sendChange(pool, scope.tenantId, job.sharedMailChange.eventId, job.sharedMailChange.change);
  } else if ("sharedFacts" in job) {
    await writeFacts(pool, job.sharedFacts);
  } else if ("sharedMeeting" in job) {
    await adoptMeeting(pool, job.sharedMeeting);
  } else {
    await writeResponse(pool, job.sharedResponse);
  }
  return true;
}
