// The meetings reached by mail within the part `events`. Their mail stays with the owner (`shared_event_mail`): the
// move takes the invitations off the guests' edges and tells the space who is invited, and the return puts them back.
// No message is queued by either.
import type { PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { insertMailCalendarFacts, type CalendarParticipant } from "../../calendar/eventCalendarFactsStore.js";
import { EVENT_TIME_ZONE_PROPERTY_KEY } from "../../calendar/syncedEventKeys.js";
import { hasWaitingEventInvitation } from "../../calendar/eventInvitationJob.js";
import { hasWaitingInvitationReply } from "../../calendar/invitationReplyJob.js";
import { readEventParticipantMetadata } from "../../calendar/eventParticipantEdgeHook.js";
import { hasWaitingSharedMailJob, storedInvitationFields } from "../../calendar/sharedEventMailJob.js";
import { guestAttendees } from "../../calendar/sharedEventMailSpace.js";
import {
  insertSharedEventMail,
  listSharedEventMailOfSpace,
  takeSharedEventMail,
  type SharedEventMail,
  type SharedGuest,
} from "../../calendar/sharedEventMailStore.js";
import { getItemById, getItemsByIds } from "../../chokePoint/itemsStore.js";
import { parseAddressListProperty } from "../../mail/addressListParsing.js";
import type { ItemRow } from "../../types.js";
import type { TransferHalf } from "../moveBetweenOwnTenants.js";
import { requireRowCount } from "../movedRows.js";
import { readSystemSchema, requireDatabaseId, requireDefinition, type SystemSchema } from "../systemSchema.js";
import { NotPreparedError } from "../transferStorage.js";
import { insertEdges } from "./edges.js";
import type { EventKind } from "./eventKinds.js";

export type MailKind = Extract<EventKind, { kind: "mailOrganizer" | "mailGuest" }>;

export interface MailSeries {
  master: ItemRow;
  kind: MailKind;
}

/** What the space is told of a meeting reached by mail. */
export interface MovedMail {
  eventId: string;
  lock: "guestsInvited" | "organizedByOthers";
  organizer: CalendarParticipant | null;
  attendees: CalendarParticipant[];
  invitedBy: string | null;
  meetingUid: string | null;
}

const textOf = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/** The advisory lock every writer of a UID's invitation or answer takes; the move only tries it. */
export async function tryLockMeetingUid(client: PoolClient, uid: string): Promise<void> {
  const { rows } = await client.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_xact_lock(hashtextextended('invitationUid:' || app_tenant_default()::text || ':' || $1::text, 0)) AS locked",
    [uid],
  );
  if (rows[0]?.locked !== true) throw new NotPreparedError("the mail of a meeting is being applied");
}

/** The UID a meeting's mail names, which its lock is taken by. */
export function mailUidOf({ master, kind }: MailSeries): string | null {
  return kind.kind === "mailGuest" ? kind.meetingUid : textOf(master.properties.icalUid);
}

/** The guests invited by mail to the Event, with the person they are to the owner, and the Event's organizer. */
async function readGuests(
  client: PoolClient,
  schema: SystemSchema,
  eventId: string,
): Promise<{ guests: SharedGuest[]; organizerName: string | null }> {
  const { rows } = await client.query<{ other: string; metadata: Record<string, unknown> }>(
    `SELECT CASE WHEN item_a = $1 THEN item_b ELSE item_a END AS other, metadata FROM item_relations
      WHERE tenant_id = app_tenant_default() AND relation_definition_id = $2 AND (item_a = $1 OR item_b = $1)
      ORDER BY other`,
    [eventId, requireDefinition(schema, "events.people").id],
  );
  const people = new Map(
    (
      await getItemsByIds(
        client,
        rows.map((row) => row.other),
      )
    ).map((item) => [item.id, item]),
  );
  const nameOf = (id: string) => textOf(people.get(id)?.properties.name);
  const guests: SharedGuest[] = [];
  let organizerName: string | null = null;
  for (const { other, metadata } of rows) {
    const { role, invitation } = readEventParticipantMetadata(metadata);
    if (role === "organizer") organizerName = nameOf(other);
    if (invitation !== null) guests.push({ personId: other, name: nameOf(other), invitation });
  }
  return { guests, organizerName };
}

async function readMailboxAddress(client: PoolClient, schema: SystemSchema, mailboxId: string): Promise<string | null> {
  const mailbox = await getItemById(client, requireDatabaseId(schema, "mailboxes"), mailboxId);
  return mailbox === null ? null : (parseAddressListProperty(mailbox.properties.addresses)[0] ?? null);
}

/**
 * Writes the owner's row of each meeting and answers what the space is told of it. Waits while a message about one is
 * on its way: it is sent in the owner's tenant, where its Event still is. `responses` collects the owner's answers.
 */
export async function takeMailMeetings(
  { client, transfer }: TransferHalf,
  schema: SystemSchema,
  series: readonly MailSeries[],
  zone: string,
  responses: { eventId: string; response: string }[],
): Promise<MovedMail[]> {
  const moved: MovedMail[] = [];
  for (const { master, kind } of series) {
    const icalUid = mailUidOf({ master, kind });
    if (icalUid === null) throw new Error("A meeting reached by mail has no UID");
    const row: Omit<SharedEventMail, "revision"> = {
      spaceId: transfer.spaceTenantId,
      eventId: master.id,
      icalUid,
      kind: "organizer",
      mailboxItemId: null,
      invitationItemId: null,
      guests: [],
      adopted: null,
    };
    if (kind.kind === "mailOrganizer") {
      if (await hasWaitingEventInvitation(client, master.id, { requestsOnly: true })) {
        throw new NotPreparedError("an invitation to guests waits");
      }
      const { guests, organizerName } = await readGuests(client, schema, master.id);
      const mailboxId = guests[0]?.invitation.mailboxId ?? null;
      await insertSharedEventMail(client, { ...row, mailboxItemId: mailboxId, guests });
      const address = mailboxId === null ? null : await readMailboxAddress(client, schema, mailboxId);
      moved.push({
        eventId: master.id,
        lock: "guestsInvited",
        organizer: { name: organizerName, email: address, status: null },
        attendees: guestAttendees(guests),
        invitedBy: transfer.ownerUserId,
        meetingUid: null,
      });
      continue;
    }
    if (await hasWaitingInvitationReply(client, kind.invitationItemId)) {
      throw new NotPreparedError("an answer to an invitation waits");
    }
    const invitation = await getItemById(client, requireDatabaseId(schema, "invitations"), kind.invitationItemId);
    if (invitation === null) throw new Error("The invitation of a meeting is gone while it is held");
    const eventZone = textOf(master.properties[EVENT_TIME_ZONE_PROPERTY_KEY]) ?? zone;
    await insertSharedEventMail(client, {
      ...row,
      kind: "guest",
      mailboxItemId: kind.mailboxItemId,
      invitationItemId: kind.invitationItemId,
      adopted: [storedInvitationFields(invitation, eventZone)],
    });
    const { status, organizerName, organizerEmail } = invitation.properties;
    if (status === "accepted" || status === "tentative" || status === "declined") {
      responses.push({ eventId: master.id, response: status });
    }
    moved.push({
      eventId: master.id,
      lock: "organizedByOthers",
      organizer: { name: textOf(organizerName), email: textOf(organizerEmail), status: null },
      attendees: [],
      invitedBy: null,
      meetingUid: kind.meetingUid,
    });
  }
  return moved;
}

/** In the space: the edges of the meetings carry no invitation, and the facts say who is invited. */
export async function insertMailMeetings(
  client: PoolClient,
  target: SystemSchema,
  moved: readonly MovedMail[],
): Promise<void> {
  if (moved.length === 0) return;
  // Which person each guest is in the space, read before the edges lose the addresses.
  const { rows: invited } = await client.query<{ event_id: string; person_id: string; email: string }>(
    `SELECT e.id AS event_id, CASE WHEN r.item_a = e.id THEN r.item_b ELSE r.item_a END AS person_id,
            r.metadata->'invitation'->>'email' AS email
       FROM unnest($1::uuid[]) AS e(id)
       JOIN item_relations r ON r.tenant_id = app_tenant_default() AND r.relation_definition_id = $2
        AND (r.item_a = e.id OR r.item_b = e.id) AND r.metadata ? 'invitation'`,
    [moved.map((mail) => mail.eventId), requireDefinition(target, "events.people").id],
  );
  const stripped = await client.query(
    `UPDATE item_relations SET metadata = metadata - 'invitation'
      WHERE tenant_id = app_tenant_default() AND relation_definition_id = $2
        AND (item_a = ANY($1::uuid[]) OR item_b = ANY($1::uuid[])) AND metadata ? 'invitation'`,
    [moved.map((mail) => mail.eventId), requireDefinition(target, "events.people").id],
  );
  // A meeting of the owner's has one attendee per invitation on its edges; a received one has neither.
  const guests = moved.reduce((count, mail) => count + mail.attendees.length, 0);
  if (stripped.rowCount !== guests) {
    throw new Error(`Expected ${guests} invitations to stay behind, got ${stripped.rowCount ?? "null"}`);
  }
  for (const mail of moved) {
    await insertMailCalendarFacts(
      client,
      mail.eventId,
      {
        lock: mail.lock,
        organizer: mail.organizer,
        attendees: mail.attendees.map((attendee) => {
          const guest = invited.find((row) => row.event_id === mail.eventId && row.email === attendee.email);
          return guest === undefined ? attendee : { ...attendee, personId: guest.person_id };
        }),
      },
      { invitedBy: mail.invitedBy, meetingUid: mail.meetingUid, revision: mail.invitedBy === null ? null : 0 },
    );
  }
}

/** The return waits while a job of the space's meetings or a message to their guests is on its way. */
export async function requireNoWaitingMail(
  client: PoolClient,
  spaceId: string,
  eventIds: readonly string[],
): Promise<void> {
  if (await hasWaitingSharedMailJob(client, spaceId)) throw new NotPreparedError("the mail of a meeting waits");
  for (const eventId of eventIds) {
    if (await hasWaitingEventInvitation(client, eventId)) {
      throw new NotPreparedError("an invitation to guests waits");
    }
  }
}

/**
 * In the owner's tenant, once the items are back: the guests of each meeting get their invitations onto the `people`
 * edges again, linked anew where the space unlinked them, and the rows go.
 */
export async function returnMailMeetings(
  { client, transfer }: TransferHalf,
  only: readonly string[] | null,
): Promise<void> {
  const locked = await listSharedEventMailOfSpace(client, transfer.spaceTenantId, only);
  for (const row of locked) await tryLockMeetingUid(client, row.icalUid);
  // A change of guests writes only the owner's row: one that committed before the lock left its messages queued.
  await requireNoWaitingMail(
    client,
    transfer.spaceTenantId,
    locked.map((row) => row.eventId),
  );
  const rows = await takeSharedEventMail(client, transfer.spaceTenantId, only);
  if (rows.length === 0) return;
  const definition = requireDefinition(await readSystemSchema(client), "events.people");
  for (const row of rows) {
    for (const guest of row.guests) await restoreInvitation(client, definition, row.eventId, guest);
  }
}

async function restoreInvitation(
  client: PoolClient,
  definition: { id: string; side: "a" | "b" },
  eventId: string,
  { personId, invitation }: SharedGuest,
): Promise<void> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
    [[eventId, personId]],
  );
  // An Event or a person purged in the space takes the invitation with it.
  if (rows.length < 2) return;
  const [itemA, itemB] = definition.side === "a" ? [eventId, personId] : [personId, eventId];
  const metadata = JSON.stringify({ invitation });
  const updated = await client.query(
    `UPDATE item_relations SET metadata = metadata || $4::jsonb
      WHERE tenant_id = app_tenant_default() AND relation_definition_id = $1 AND item_a = $2 AND item_b = $3`,
    [definition.id, itemA, itemB, metadata],
  );
  if (updated.rowCount !== 0) {
    requireRowCount(updated, 1, "the return of a guest's invitation");
    return;
  }
  await insertEdges(client, [{ id: randomUUID(), definitionId: definition.id, itemA, itemB, metadata }]);
}
