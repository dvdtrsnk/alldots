// Invites, withdraws and sends again the guests of a meeting of a space whose guests were invited by mail
// (`event_calendar_facts.invited_by`): the participant routes do it for the inviter alone. The guests, the mailbox and
// the messages are the inviter's: their row and jobs commit in their personal tenant first, then the space gets the
// `people` edges and the facts. A request repeated after a failure between the two adds no message.
import type { Pool, PoolClient } from "pg";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getItemById, lockItemById } from "../chokePoint/itemsStore.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { createRelationWithClient, deleteRelationWithClient } from "../chokePoint/relationOps.js";
import { getRelationDefinitionByPropertyId, listRelationsForItem, otherSide } from "../chokePoint/relationsStore.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { parseAddressListProperty } from "../mail/addressListParsing.js";
import { normalizeEmailAddress } from "../mail/personEmailIndexStore.js";
import { listCopies } from "../projectTransfer/copiesStore.js";
import { MAILBOXES_MODULE_ID } from "../seed/emailModuleKeys.js";
import { EVENTS_MODULE_ID, PEOPLE_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { currentTenantScope } from "@alldots/shared";
import { inPersonalTenantOf } from "../tenancy/userTenants.js";
import { assertBoundEventWritable } from "./boundEventWriteGuard.js";
import { outsideSpaceScope } from "./calendarSpaceScope.js";
import { getEventCalendarFacts, listMailGuestPersonIds } from "./eventCalendarFactsStore.js";
import {
  enqueueEventInvitation,
  readEventInvitationSnapshot,
  type EventInvitationSnapshot,
} from "./eventInvitationJob.js";
import { EVENT_PEOPLE_PROPERTY_KEY, readEventParticipantMetadata } from "./eventParticipantEdgeHook.js";
import { enqueueSharedFacts } from "./sharedEventMailJob.js";
import { getSharedEventMail, updateSharedGuests, type SharedGuest } from "./sharedEventMailStore.js";

interface SpacePerson {
  personId: string;
  name: string | null;
  /** Normalized, in stored order. */
  emails: string[];
}

interface SpaceMeeting {
  spaceId: string;
  eventId: string;
  peopleDatabaseId: string;
  relationPropertyId: string;
  relationDefinitionId: string;
  sequence: number;
  snapshot: EventInvitationSnapshot;
  /** The linked people, the organizer left out. */
  linked: Set<string>;
  organizerId: string | null;
}

async function readMeeting(client: PoolClient, eventId: string): Promise<SpaceMeeting> {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw new Error("The guests of a shared meeting are changed in its space");
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  const event = events === null ? null : await lockItemById(client, events.id, eventId);
  if (events === null || event === null || event.deletedAt !== null) throw new NotFoundError("Event not found");
  // Only the inviter gets past this.
  await assertBoundEventWritable(client, event.id, "user");
  const property = await getPropertyByKey(client, events.id, EVENT_PEOPLE_PROPERTY_KEY);
  const reldef = property === null ? null : await getRelationDefinitionByPropertyId(client, property.id);
  const people = await getDatabaseByModuleId(client, PEOPLE_MODULE_ID);
  if (property === null || reldef === null || people === null) {
    throw new Error("The space's Events or People schema is incomplete");
  }
  const linked = new Set<string>();
  let organizerId: string | null = null;
  for (const edge of await listRelationsForItem(client, reldef.id, event.id)) {
    const personId = otherSide(edge, event.id);
    if (readEventParticipantMetadata(edge.metadata).role === "organizer") organizerId = personId;
    else linked.add(personId);
  }
  const snapshot = await readEventInvitationSnapshot(client, event);
  return {
    spaceId: scope.tenantId,
    eventId: event.id,
    peopleDatabaseId: people.id,
    relationPropertyId: property.id,
    relationDefinitionId: reldef.id,
    sequence: snapshot.sequence,
    snapshot,
    linked,
    organizerId,
  };
}

async function readPerson(client: PoolClient, peopleDatabaseId: string, personId: string): Promise<SpacePerson | null> {
  const person = await getItemById(client, peopleDatabaseId, personId);
  if (person === null || person.deletedAt !== null) return null;
  const { name, emails } = person.properties;
  return {
    personId,
    name: typeof name === "string" && name !== "" ? name : null,
    emails: parseAddressListProperty(emails).map(normalizeEmailAddress),
  };
}

interface Invited {
  personId: string;
  name: string | null;
  email: string;
}

/** The id the inviter knows the person of the space by: the original of a copy, else the person itself. */
function originalOf(copies: ReadonlyMap<string, string>, personId: string): string {
  for (const [original, copy] of copies) if (copy === personId) return original;
  return personId;
}

async function requireOwnMailbox(client: PoolClient, mailboxId: string | undefined): Promise<string> {
  if (mailboxId === undefined) {
    throw new ValidationError("'mailboxId' is required to send an invitation", { field: "mailboxId" });
  }
  const mailboxes = await getDatabaseByModuleId(client, MAILBOXES_MODULE_ID);
  const mailbox = mailboxes === null ? null : await lockItemById(client, mailboxes.id, mailboxId);
  if (mailbox === null || mailbox.deletedAt !== null) {
    throw new ValidationError("'mailboxId' must name a mailbox of the tenant", { field: "mailboxId" });
  }
  return mailbox.id;
}

/** Changes the guests of the inviter's row and queues their messages, in one transaction of their personal tenant. */
function changeRow(
  pool: Pool,
  userId: string,
  meeting: SpaceMeeting,
  change: {
    invite: readonly Invited[];
    /** A guest is withdrawn by their address or by the person of the space, whose addresses may have changed since. */
    withdraw: { emails: readonly string[]; personIds: readonly string[] };
    resend: readonly string[];
    mailboxId?: string;
  },
): Promise<void> {
  const { spaceId, eventId } = meeting;
  return inPersonalTenantOf(pool, userId, async (client) => {
    const row = await getSharedEventMail(client, spaceId, eventId, { lock: "update" });
    if (row === null) throw new NotFoundError("Event not found");
    const copies = await listCopies(client, spaceId, "person");
    const addressesOut = new Set(change.withdraw.emails);
    const peopleOut = new Set(change.withdraw.personIds.map((personId) => originalOf(copies, personId)));
    const isOut = (guest: SharedGuest) => addressesOut.has(guest.invitation.email) || peopleOut.has(guest.personId);
    const removed = row.guests.filter(isOut);
    const kept = row.guests.filter((guest) => !isOut(guest));
    const addresses = new Set(kept.map((guest) => guest.invitation.email));
    // A person is one guest: the queued messages are keyed by the person.
    const invitedPeople = new Set(kept.map((guest) => guest.personId));
    const added = change.invite.filter(
      (invited) => !addresses.has(invited.email) && !invitedPeople.has(originalOf(copies, invited.personId)),
    );
    const mailboxId =
      added.length === 0 ? null : await requireOwnMailbox(client, change.mailboxId ?? row.mailboxItemId ?? undefined);
    let guests: SharedGuest[] = [...kept];
    for (const invited of added) {
      if (mailboxId === null) continue;
      guests.push({
        personId: originalOf(copies, invited.personId),
        name: invited.name,
        invitation: { status: "pending", email: invited.email, mailboxId },
      });
    }
    for (const guest of removed) {
      await enqueueEventInvitation(client, {
        method: "CANCEL",
        eventId,
        personId: guest.personId,
        mailboxId: guest.invitation.mailboxId,
        attendeeEmail: guest.invitation.email,
        snapshot: meeting.snapshot,
        spaceId,
      });
    }
    const again = new Set(change.resend);
    const unsent = (guest: SharedGuest) => again.has(guest.invitation.email) && guest.invitation.sentAt === undefined;
    // An invitation sent again leaves from the mailbox the request names.
    let moved = false;
    if (change.mailboxId !== undefined && guests.some(unsent)) {
      const from = await requireOwnMailbox(client, change.mailboxId);
      moved = guests.some((guest) => unsent(guest) && guest.invitation.mailboxId !== from);
      guests = guests.map((guest) =>
        unsent(guest) ? { ...guest, invitation: { ...guest.invitation, mailboxId: from } } : guest,
      );
    }
    for (const guest of guests) {
      const isNew = added.some((invited) => invited.email === guest.invitation.email);
      if (!isNew && !unsent(guest)) continue;
      await enqueueEventInvitation(client, {
        method: "REQUEST",
        eventId,
        personId: guest.personId,
        mailboxId: guest.invitation.mailboxId,
        attendeeEmail: guest.invitation.email,
        sequence: meeting.sequence,
        spaceId,
      });
    }
    if (moved || added.length + removed.length > 0) {
      await updateSharedGuests(client, spaceId, eventId, guests);
      await enqueueSharedFacts(client, { spaceId, eventId });
    }
  });
}

/** Links and unlinks the people of the space, without any invitation. */
async function changeEdges(
  client: PoolClient,
  meeting: SpaceMeeting,
  { link, unlink, actingUserId }: { link: readonly string[]; unlink: readonly string[]; actingUserId: string },
): Promise<void> {
  const edge = (targetItemId: string) => ({
    relationPropertyId: meeting.relationPropertyId,
    callerItemId: meeting.eventId,
    targetItemId,
    actingUserId,
  });
  for (const personId of unlink) {
    await deleteRelationWithClient(client, edge(personId), undefined, { writerKind: "user" });
  }
  for (const personId of link) {
    await createRelationWithClient(client, edge(personId), undefined, { writerKind: "user" });
  }
}

interface SharedRequest {
  eventId: string;
  actingUserId: string;
}

/** `PUT /api/events/:id/people` for the inviter: the people listed are linked, a guest left out is withdrawn. */
export async function replaceSharedEventPeople(
  pool: Pool,
  input: SharedRequest & { personIds: readonly string[]; sendInvites: boolean; mailboxId?: string },
): Promise<{ invited: number; linkedOnly: number }> {
  const read = await withTransaction(pool, async (client) => {
    const meeting = await readMeeting(client, input.eventId);
    const wanted = [...new Set(input.personIds)];
    if (wanted.includes(meeting.organizerId ?? "")) {
      throw new ValidationError("The organizer and the tenant's own person are not added to the list of people", {
        field: "people",
        reason: "organizerInPeople",
      });
    }
    const people = new Map<string, SpacePerson>();
    for (const personId of [...new Set([...wanted, ...meeting.linked])].sort()) {
      const person = await readPerson(client, meeting.peopleDatabaseId, personId);
      if (person === null && wanted.includes(personId)) {
        throw new ValidationError("A person in the list does not exist", { field: "people", reason: "unknownPerson" });
      }
      if (person !== null) people.set(personId, person);
    }
    return { meeting, wanted, people };
  });
  const { meeting, wanted, people } = read;
  const added = wanted.filter((personId) => !meeting.linked.has(personId));
  const removed = [...meeting.linked].filter((personId) => !wanted.includes(personId));
  const invite = input.sendInvites
    ? added.flatMap((personId): Invited[] => {
        const person = people.get(personId);
        const email = person?.emails[0];
        return person === undefined || email === undefined ? [] : [{ personId, name: person.name, email }];
      })
    : [];
  await changeRow(pool, input.actingUserId, meeting, {
    invite,
    withdraw: { emails: [], personIds: removed },
    resend: [],
    mailboxId: input.mailboxId,
  });
  await withTransaction(pool, (client) =>
    changeEdges(client, meeting, { link: added, unlink: removed, actingUserId: input.actingUserId }),
  );
  return { invited: invite.length, linkedOnly: added.length - invite.length };
}

/**
 * `POST /api/events/:id/people/:personId/invite` for the inviter: a linked person is invited, or their invitation that
 * was never sent is sent again. A guest whose invitation was sent is a 409 `conflict`.
 */
export async function inviteSharedEventPerson(
  pool: Pool,
  input: SharedRequest & { personId: string; mailboxId: string },
): Promise<void> {
  const read = await withTransaction(pool, async (client) => {
    const meeting = await readMeeting(client, input.eventId);
    const person = await readPerson(client, meeting.peopleDatabaseId, input.personId);
    if (person === null) throw new NotFoundError("Person not found");
    if (person.personId === meeting.organizerId) {
      throw new ValidationError("The organizer of an Event and the tenant's own person are not invited", {
        field: "personId",
        reason: "organizerInvite",
      });
    }
    if (!meeting.linked.has(person.personId)) throw new NotFoundError("The person is not linked to the Event");
    return { meeting, person };
  });
  const { meeting, person } = read;
  const [email] = person.emails;
  if (email === undefined) {
    throw new ValidationError("The person has no email address", { field: "personId", reason: "noEmailAddress" });
  }
  const sent = await inPersonalTenantOf(pool, input.actingUserId, async (client) => {
    const row = await getSharedEventMail(client, meeting.spaceId, meeting.eventId);
    const original = originalOf(await listCopies(client, meeting.spaceId, "person"), person.personId);
    return row?.guests.find((guest) => guest.personId === original || person.emails.includes(guest.invitation.email));
  });
  if (sent?.invitation.sentAt !== undefined) {
    throw new ConflictError(
      "The person already has an invitation to the Event",
      { personId: person.personId },
      "conflict",
    );
  }
  await changeRow(pool, input.actingUserId, meeting, {
    invite: sent === undefined ? [{ personId: person.personId, name: person.name, email }] : [],
    withdraw: { emails: [], personIds: [] },
    resend: sent === undefined ? [] : [sent.invitation.email],
    mailboxId: input.mailboxId,
  });
}

/** `POST /api/calendar/events/:id/attendance/invitees` for the inviter. */
export async function changeSharedEventInvitees(
  pool: Pool,
  input: SharedRequest & {
    add: readonly { personId: string; email: string }[];
    remove: readonly string[];
    mailboxId?: string;
  },
): Promise<void> {
  const read = await withTransaction(pool, async (client) => {
    const meeting = await readMeeting(client, input.eventId);
    const invite: Invited[] = [];
    for (const { personId, email } of input.add) {
      const address = normalizeEmailAddress(email);
      const person = await readPerson(client, meeting.peopleDatabaseId, personId);
      if (person === null || !person.emails.includes(address)) {
        throw new ValidationError("Each invited address must belong to the person named with it", {
          field: "add",
          reason: "personRequired",
        });
      }
      if (personId === meeting.organizerId) {
        throw new ValidationError("The organizer of an Event and the tenant's own person are not invited", {
          field: "add",
          reason: "organizerInvite",
        });
      }
      const earlier = invite.find((invited) => invited.personId === personId);
      if (earlier !== undefined && earlier.email !== address) {
        throw new ValidationError("A person is invited at one address", {
          field: "add",
          reason: "oneAddressPerPerson",
        });
      }
      if (earlier === undefined) invite.push({ personId, name: person.name, email: address });
    }
    return { meeting, invite };
  });
  const { meeting, invite } = read;
  const removed = new Set(input.remove.map(normalizeEmailAddress));
  // The people of the guests withdrawn here; somebody linked without an invitation stays linked.
  const withdrawn = await inPersonalTenantOf(pool, input.actingUserId, async (client) => {
    const row = await getSharedEventMail(client, meeting.spaceId, meeting.eventId);
    if (row === null) return [];
    const copies = await listCopies(client, meeting.spaceId, "person");
    const kept = row.guests.filter((guest) => !removed.has(guest.invitation.email));
    const adds = invite.some(
      ({ personId, email }) =>
        !kept.some((guest) => guest.invitation.email === email || guest.personId === originalOf(copies, personId)),
    );
    // A request that names no mailbox to invite from is refused before it unlinks anybody.
    if (adds) await requireOwnMailbox(client, input.mailboxId ?? row.mailboxItemId ?? undefined);
    return row.guests
      .filter((guest) => removed.has(guest.invitation.email))
      .map((guest) => copies.get(guest.personId) ?? guest.personId);
  });
  const invited = invite.map(({ personId }) => personId);
  const unlink = [...new Set(withdrawn)].filter(
    (personId) => meeting.linked.has(personId) && !invited.includes(personId),
  );
  // The edges first: a request repeated after a failure still finds the guest to withdraw by their address.
  await withTransaction(pool, (client) =>
    changeEdges(client, meeting, { link: [], unlink, actingUserId: input.actingUserId }),
  );
  await changeRow(pool, input.actingUserId, meeting, {
    invite,
    withdraw: { emails: [...removed], personIds: [] },
    resend: [],
    mailboxId: input.mailboxId,
  });
  await withTransaction(pool, (client) =>
    changeEdges(client, meeting, {
      link: invited.filter((personId) => !meeting.linked.has(personId)),
      unlink: [],
      actingUserId: input.actingUserId,
    }),
  );
}

/** Whether the request of somebody else than the inviter changes the guests: it withdraws one or invites one. */
export async function assertGuestsUntouched(
  client: PoolClient,
  eventId: string,
  change: { removed: readonly { personId: string; emails: readonly string[] }[]; invites: boolean },
): Promise<void> {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw outsideSpaceScope();
  const facts = await getEventCalendarFacts(client, scope.tenantId, eventId);
  const addresses = new Set(facts?.attendees.map((attendee) => attendee.email));
  const people = await listMailGuestPersonIds(client, eventId);
  const isGuest = ({ personId, emails }: { personId: string; emails: readonly string[] }) =>
    people.has(personId) || emails.some((email) => addresses.has(email));
  if (change.invites || change.removed.some(isGuest)) {
    await assertBoundEventWritable(client, eventId, "user");
  }
}
