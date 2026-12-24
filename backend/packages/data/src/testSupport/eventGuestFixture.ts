import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runOnce } from "@alldots/queue";
import {
  CALENDAR_SEND_EVENT_INVITATION_TASK,
  enqueueEventInvitation,
  setEventInvitationDelivery,
} from "../calendar/eventInvitationJob.js";
import { EVENT_PEOPLE_PROPERTY_KEY, readEventParticipantMetadata } from "../calendar/eventParticipantEdgeHook.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { lockItemById } from "../chokePoint/itemsStore.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { createRelationWithClient, updateRelationWithClient } from "../chokePoint/relationOps.js";
import { getRelationDefinitionByPropertyId, listRelationsForItem, otherSide } from "../chokePoint/relationsStore.js";
import { SYSTEM_WRITER } from "../chokePoint/writerKind.js";
import { writeMailboxAddresses } from "../mail/mailboxAddresses.js";
import { loadFullModuleRegistry } from "../manifest/fullModuleRegistry.js";
import { mergeModuleTaskListForAffinity } from "../moduleTasks.js";
import { MAILBOXES_MODULE_ID } from "../seed/emailModuleKeys.js";
import { EVENTS_MODULE_ID, PEOPLE_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { recordingTransport, transportFor } from "./mailSendFakes.js";

/** A person invited to an Event by e-mail, at an address no other guest has. */
export interface Guest {
  personId: string;
  email: string;
}

async function databaseIdOf(client: PoolClient, moduleId: string): Promise<string> {
  const database = await getDatabaseByModuleId(client, moduleId);
  if (database === null) throw new Error(`no ${moduleId} database`);
  return database.id;
}

async function peoplePropertyId(client: PoolClient): Promise<string> {
  const property = await getPropertyByKey(
    client,
    await databaseIdOf(client, EVENTS_MODULE_ID),
    EVENT_PEOPLE_PROPERTY_KEY,
  );
  if (property === null) throw new Error("no people relation");
  return property.id;
}

/**
 * Invites a new guest to the Event by e-mail from a new mailbox: the edge and the waiting `REQUEST` that the app leaves.
 * The app invites to an Event of a local calendar only, which the member may then move to an account's calendar; the
 * fixture invites to one that is in it already. Runs in the tenant's scope, like every function here.
 */
export async function inviteGuestByEmail(client: PoolClient, eventId: string): Promise<Guest> {
  const email = `guest-${randomUUID()}@example.test`;
  const mailboxesDatabaseId = await databaseIdOf(client, MAILBOXES_MODULE_ID);
  const mailbox = await createItemWithClient(client, {
    databaseId: mailboxesDatabaseId,
    properties: { name: "Mail", provider: "generic" },
  });
  await writeMailboxAddresses(client, { mailboxesDatabaseId, mailboxItemId: mailbox.id, address: "me@example.test" });
  const person = await createItemWithClient(client, {
    databaseId: await databaseIdOf(client, PEOPLE_MODULE_ID),
    properties: { name: "Guest", emails: email },
  });
  await createRelationWithClient(
    client,
    {
      relationPropertyId: await peoplePropertyId(client),
      callerItemId: eventId,
      targetItemId: person.id,
      metadata: { invitation: { status: "pending", email, mailboxId: mailbox.id } },
    },
    undefined,
    SYSTEM_WRITER,
  );
  await enqueueEventInvitation(client, {
    method: "REQUEST",
    eventId,
    personId: person.id,
    mailboxId: mailbox.id,
    attendeeEmail: email,
    sequence: 0,
  });
  return { personId: person.id, email };
}

/** Records the guest's answer on the edge as a reply by e-mail does: the Event's row is locked before the edge is read. */
export async function recordGuestAnswer(
  client: PoolClient,
  eventId: string,
  { personId }: Guest,
  status: "accepted" | "tentative" | "declined",
): Promise<void> {
  await lockItemById(client, await databaseIdOf(client, EVENTS_MODULE_ID), eventId);
  const relationPropertyId = await peoplePropertyId(client);
  const definition = await getRelationDefinitionByPropertyId(client, relationPropertyId);
  if (definition === null) throw new Error("no people relation definition");
  const edge = (await listRelationsForItem(client, definition.id, eventId)).find(
    (candidate) => otherSide(candidate, eventId) === personId,
  );
  const invitation = edge === undefined ? null : readEventParticipantMetadata(edge.metadata).invitation;
  if (edge === undefined || invitation === null) throw new Error("The guest has no invitation to the Event");
  const metadata = {
    ...edge.metadata,
    invitation: { ...invitation, status, respondedAt: new Date().toISOString() },
  };
  const target = { relationPropertyId, callerItemId: eventId, targetItemId: personId, metadata };
  await updateRelationWithClient(client, target, undefined, SYSTEM_WRITER);
}

const methodRow = z.object({ method: z.string() });

/** The mails to the guests: what waits in the queue, and what the production task handed to a recording transport. */
export function guestMails(admin: Pool, pool: Pool) {
  const transport = recordingTransport();
  setEventInvitationDelivery({ pool, transports: transportFor(transport) });
  return {
    /** The methods of the messages that wait to be sent to the guest, the oldest first. */
    async waitingFor({ email }: Guest): Promise<string[]> {
      const { rows } = await admin.query(
        `SELECT jobs.payload->'payload'->>'method' AS method
           FROM graphile_worker._private_jobs jobs
           JOIN graphile_worker._private_tasks tasks ON tasks.id = jobs.task_id
          WHERE tasks.identifier = $1 AND jobs.payload->'payload'->>'attendeeEmail' = $2 ORDER BY jobs.id`,
        [CALENDAR_SEND_EVENT_INVITATION_TASK, email],
      );
      return rows.map((row) => methodRow.parse(row).method);
    },

    /** Sends everything that waits. */
    async send(): Promise<void> {
      const tasks = await mergeModuleTaskListForAffinity({}, await loadFullModuleRegistry(), "api");
      const task = tasks[CALENDAR_SEND_EVENT_INVITATION_TASK];
      if (task === undefined) throw new Error("no task sends the invitations");
      await runOnce({ pgPool: admin }, { [CALENDAR_SEND_EVENT_INVITATION_TASK]: task });
    },

    /** The methods of the messages sent to the guest, the first first. */
    sentTo: ({ email }: Guest): string[] =>
      transport.sent
        .filter(({ envelope }) => envelope.recipients.includes(email))
        .map(({ raw }) => /^Content-Type: text\/calendar; method=(\w+)/im.exec(raw.toString("utf8"))?.[1] ?? "none"),

    close: (): void => setEventInvitationDelivery(null),
  };
}
