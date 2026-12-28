// Meetings reached by mail move into a shared project: the guests of the owner's own meeting and a meeting somebody
// else organizes. The mail stays with the owner; only the owner's own change of the meeting mails anybody.
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runAsSystem, runDetachedAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import {
  createInviteEventPersonRouteHandler,
  createReplaceEventPeopleRouteHandler,
} from "../calendar/eventParticipantsRouteHandlers.js";
import {
  createChangeEventInviteesRouteHandler,
  createEventAttendanceRouteHandler,
} from "../calendar/eventAttendanceRouteHandlers.js";
import { listCalendarLocks } from "../calendar/calendarLockRead.js";
import { setEventInvitationDelivery } from "../calendar/eventInvitationJob.js";
import { handleSharedMailPayload } from "../calendar/sharedEventMailJob.js";
import { createInvitationReplyAction } from "../calendar/invitationReplyAction.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { withTransaction } from "../db/pool.js";
import { findProjectMeeting, takeProjectEventOfInvitation } from "../projectTransfer/projectEventLinks.js";
import { moveItemToProject } from "../projectTransfer/moveItemToProject.js";
import { startProjectShareEnd } from "../projectTransfer/startProjectShareEnd.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { createSession, markSessionReauthenticated } from "../auth/sessionsStore.js";
import { deleteOwnAccount } from "../tenancy/deleteAccount.js";
import {
  changeSpaceMemberRole,
  leaveSpace,
  removeSpaceMember,
  transferSpaceOwnership,
} from "../tenancy/spaceMembers.js";
import { createInvitationMail, ics, type MailTenant } from "../calendar/__tests__/invitationMailFixtures.js";
import { runQueuedPairingJobs } from "../testSupport/accountCalendarFixture.js";
import { guestMails, inviteGuestByEmail, recordGuestAnswer, type Guest } from "../testSupport/eventGuestFixture.js";
import { beforeStatementsAfter, failingStatement, losingAnswerOfCommitAfter } from "../testSupport/lostConnection.js";
import { recordingTransport, transportFor } from "../testSupport/mailSendFakes.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import { purgeDeletedTenants } from "../testSupport/projectReturnFixtures.js";
import { setupMailAttachmentWorld } from "../testSupport/mailAttachmentFixtures.js";
import {
  clearQueue,
  letLeaseRunOut,
  MOVE_MARK,
  newShareOwner,
  prepareShare,
  queuedJobs,
  runTransfer,
  runTransferStrictly,
  startShare,
  transfersOf,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

type Row = Record<string, unknown>;

let admin: Pool;
let pool: Pool;
let mails: ReturnType<typeof guestMails>;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  mails = guestMails(admin, pool);
});

afterAll(async () => {
  mails?.close();
  await pool?.end();
  await admin?.end();
});

const rows = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await admin.query<Row>(sql, params)).rows;

const eventsDb = async (tenantId: string): Promise<string> =>
  (await rows("SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = 'events'", [tenantId]))[0]!
    .id as string;

const propertiesOf = async (tenantId: string, id: string): Promise<Row> =>
  (await rows("SELECT properties FROM items WHERE tenant_id = $1 AND id = $2", [tenantId, id]))[0]!.properties as Row;

const invitationsOnEdges = async (tenantId: string, eventId: string): Promise<Row[]> =>
  rows(
    `SELECT metadata -> 'invitation' AS invitation FROM item_relations
      WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND metadata ? 'invitation'`,
    [tenantId, eventId],
  );

/** The mails and calendar answers that wait in the queue. */
const outbound = async (): Promise<string[]> =>
  (await queuedJobs(admin)).map((job) => job.task).filter((task) => /Invitation|mailSend|Reply/i.test(task));

async function addMember(spaceId: string): Promise<ShareOwner> {
  const member = await newShareOwner(admin, pool);
  await runInTenant(spaceId, () =>
    withTransaction(pool, (client) => activateMembership(client, spaceId, member.userId, "editor")),
  );
  return member;
}

async function move(owner: ShareOwner, projectId: string): Promise<string> {
  const share = await prepareShare(admin, pool, owner, projectId);
  await runTransferStrictly(pool, share.id);
  return share.spaceTenantId;
}

/** A move that failed twice at its first statement and then goes through. */
async function moveAfterTwoFailures(owner: ShareOwner, projectId: string): Promise<string> {
  const share = await prepareShare(admin, pool, owner, projectId);
  for (let failure = 0; failure < 2; failure += 1) {
    const broken = beforeStatementsAfter(pool, MOVE_MARK, async (statement) => {
      if (statement !== "ROLLBACK") throw new Error("The connection was lost");
    });
    await expect(runTransferStrictly(broken, share.id)).rejects.toThrow("The connection was lost");
    await letLeaseRunOut(admin, share.id);
  }
  await runTransferStrictly(pool, share.id);
  return share.spaceTenantId;
}

/** A recording, a file, a task and text, added to the space's Event by a member. */
async function addContent(spaceId: string, actor: Actor, eventId: string): Promise<void> {
  await inSpace(spaceId, actor, async () => {
    const cp = createChokePoint(pool);
    const databases = await cp.listDatabases();
    const idOf = (moduleId: string) => databases.find((database) => database.ownerModuleId === moduleId)!.id;
    const relate = async (moduleId: string, key: string, properties: Row) => {
      const item = await cp.createItem({ databaseId: idOf(moduleId), properties });
      const property = await cp.getPropertyByKey(idOf(moduleId), key);
      await cp.createRelation({ relationPropertyId: property!.id, callerItemId: item.id, targetItemId: eventId });
    };
    await relate("files", "events", { name: "Minutes.pdf" });
    await relate("transcripts", "event", { name: "Recording" });
    await relate("tasks", "sourceEvents", { name: "Follow up" });
    await writePageTextBlocks(pool, eventId, ["Notes"]);
  });
}

async function bringBack(owner: ShareOwner, projectId: string): Promise<void> {
  const back = await runAsSystem("test", () =>
    startProjectShareEnd(pool, { userId: owner.userId, projectId, trash: false }),
  );
  await runTransferStrictly(pool, back.id);
}

async function newMeeting(owner: ShareOwner, projectId: string, name: string) {
  const eventId = await owner.world.newLinkedItem("events", "project", projectId, {
    name,
    date: "2027-01-07",
    timeFrom: "10:00",
  });
  const guest = await runInTenant(owner.tenantId, () =>
    withTransaction(pool, (client) => inviteGuestByEmail(client, eventId)),
  );
  return { eventId, guest };
}

type Actor = { userId: string; role: "owner" | "editor" | "viewer" };

/** A write of a member on the space's Event, as a route makes it. */
const inSpace = <T>(spaceId: string, actor: Actor, work: () => Promise<T>): Promise<T> =>
  runInSpace(spaceId, actor, work);

const edit = async (spaceId: string, actor: Actor, eventId: string, patch: Row) => {
  const databaseId = await eventsDb(spaceId);
  return inSpace(spaceId, actor, () =>
    createChokePoint(pool).updateItem(
      { databaseId, itemId: eventId, propertiesPatch: patch },
      actor.userId,
      actor.userId,
      {
        writerKind: "user",
      },
    ),
  );
};

const trash = async (spaceId: string, actor: Actor, eventId: string) => {
  const databaseId = await eventsDb(spaceId);
  return inSpace(spaceId, actor, () =>
    createChokePoint(pool).softDeleteItem(databaseId, eventId, actor.userId, { writerKind: "user" }),
  );
};

/** The space's jobs, then the messages they queued in the owner's tenant. */
async function deliverChanges(spaceId: string): Promise<void> {
  await runQueuedPairingJobs(admin, pool, spaceId);
  await mails.send();
}

describe("guests of the owner's meeting", () => {
  let owner: ShareOwner;
  let member: ShareOwner;
  let projectId: string;
  let spaceId: string;
  let meeting: { eventId: string; guest: Guest };
  let unsent: { eventId: string; guest: Guest };
  let answered: { eventId: string; guest: Guest };
  const asOwner = (): Actor => ({ userId: owner.userId, role: "owner" });
  const asMember = (): Actor => ({ userId: member.userId, role: "editor" });
  const factsOf = async (eventId: string) =>
    (
      await rows(
        "SELECT lock, attendees, invited_by FROM event_calendar_facts WHERE tenant_id = $1 AND event_id = $2",
        [spaceId, eventId],
      )
    )[0];

  beforeAll(async () => {
    owner = await newShareOwner(admin, pool);
    projectId = (await owner.world.newChain(1))[0]!;
    meeting = await newMeeting(owner, projectId, "Review");
    await mails.send();
    answered = await newMeeting(owner, projectId, "Answered");
    await mails.send();
    await runInTenant(owner.tenantId, () =>
      withTransaction(pool, (client) => recordGuestAnswer(client, answered.eventId, answered.guest, "tentative")),
    );
    unsent = await newMeeting(owner, projectId, "Unsent");
    await clearQueue(admin);
    spaceId = await moveAfterTwoFailures(owner, projectId);
    member = await addMember(spaceId);
  });

  it("moves them without a mail, keeping the invitations and the mailbox with the owner", async () => {
    expect(await outbound()).toEqual([]);
    expect(mails.sentTo(meeting.guest)).toEqual(["REQUEST"]);
    expect(await invitationsOnEdges(spaceId, meeting.eventId)).toEqual([]);
    expect(await factsOf(meeting.eventId)).toMatchObject({
      lock: "guestsInvited",
      invited_by: owner.userId,
      attendees: [{ email: meeting.guest.email, status: "needsAction" }],
    });
    expect(
      await rows("SELECT event_id FROM shared_event_mail WHERE tenant_id = $1 ORDER BY event_id", [owner.tenantId]),
    ).toEqual([meeting.eventId, unsent.eventId, answered.eventId].sort().map((event_id) => ({ event_id })));
    expect(
      await rows(
        "SELECT 1 FROM items WHERE tenant_id = $1 AND database_id IN (SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = 'mailboxes')",
        [spaceId],
      ),
    ).toEqual([]);
  });

  it("lets no other member change or trash it, and mails nobody", async () => {
    await expect(edit(spaceId, asMember(), meeting.eventId, { timeFrom: "09:00" })).rejects.toMatchObject({
      code: "calendar_event_locked",
      details: { reason: "guestsInvited" },
    });
    await expect(trash(spaceId, asMember(), meeting.eventId)).rejects.toMatchObject({
      code: "calendar_event_locked",
    });
    await edit(spaceId, asMember(), meeting.eventId, { type: "meeting" });
    await deliverChanges(spaceId);
    expect(mails.sentTo(meeting.guest)).toEqual(["REQUEST"]);
  });

  it("stores a guest's answer by mail in the space, and mails nobody", async () => {
    const uid = (await propertiesOf(spaceId, meeting.eventId)).icalUid as string;
    const world = await setupMailAttachmentWorld(pool, owner.tenantId);
    const reply = ics({ method: "REPLY", uid }).replace(
      "ATTENDEE;CN=Me;PARTSTAT=NEEDS-ACTION:mailto:me@example.test",
      `ATTENDEE;CN=Guest;PARTSTAT=ACCEPTED:mailto:${meeting.guest.email}`,
    );
    const replies = createInvitationMail(pool);
    const emailId = await replies.receive(world, "reply-1", reply, meeting.guest.email);
    await runInTenant(owner.tenantId, () =>
      createInvitationReplyAction(pool, { storage: replies.storage })(
        {
          emailsDatabaseId: world.databases.emails,
          eventsDatabaseId: world.databases.events,
          peopleDatabaseId: world.databases.people,
        },
        { heartbeatId: "test", projectItemId: "test", itemId: emailId },
      ),
    );
    await runQueuedPairingJobs(admin, pool, owner.tenantId);
    expect(await factsOf(meeting.eventId)).toMatchObject({
      attendees: [{ email: meeting.guest.email, status: "accepted" }],
    });
    expect(await outbound()).toEqual([]);
  });

  it("mails each sent guest one update when the owner moves it, and nothing for a change of its name", async () => {
    await edit(spaceId, asOwner(), meeting.eventId, { name: "Review renamed" });
    await deliverChanges(spaceId);
    expect(mails.sentTo(meeting.guest)).toEqual(["REQUEST"]);

    await edit(spaceId, asOwner(), meeting.eventId, { timeFrom: "09:00" });
    await edit(spaceId, asOwner(), unsent.eventId, { timeFrom: "09:00" });
    await deliverChanges(spaceId);
    expect(mails.sentTo(meeting.guest)).toEqual(["REQUEST", "REQUEST"]);
    expect(mails.sentTo(unsent.guest)).toEqual([]);
  });

  it("lets only the owner invite, resend and withdraw through the participant routes", async () => {
    const email = "new-guest@example.test";
    const personId = await inSpace(spaceId, asOwner(), async () => {
      const cp = createChokePoint(pool);
      const people = (await cp.listDatabases()).find((database) => database.ownerModuleId === "people")!;
      return (await cp.createItem({ databaseId: people.id, properties: { name: "New guest", emails: email } })).id;
    });
    const [{ mailbox_item_id: mailboxId }] = (await rows(
      "SELECT mailbox_item_id FROM shared_event_mail WHERE event_id = $1",
      [meeting.eventId],
    )) as [{ mailbox_item_id: string }];
    const before = await rows("SELECT guests FROM shared_event_mail WHERE event_id = $1", [meeting.eventId]);
    const current = (before[0]!.guests as { personId: string }[]).map((guest) => guest.personId);
    const linked = await rows(
      `SELECT CASE WHEN item_a = $2 THEN item_b ELSE item_a END AS id FROM item_relations r
         JOIN relation_definitions d ON d.id = r.relation_definition_id
         JOIN items person ON person.id = CASE WHEN item_a = $2 THEN item_b ELSE item_a END
         JOIN databases db ON db.id = person.database_id AND db.owner_module_id = 'people'
        WHERE r.tenant_id = $1 AND $2 IN (item_a, item_b)`,
      [spaceId, meeting.eventId],
    );
    const spaceGuests = linked.map((row) => row.id as string);
    expect(current).toHaveLength(1);
    const put = (actor: Actor, personIds: string[]) =>
      inSpace(spaceId, actor, () =>
        createReplaceEventPeopleRouteHandler(pool)({
          params: { id: meeting.eventId },
          body: { people: personIds.map((id) => ({ personId: id })), sendInvites: true, mailboxId },
          identity: { user: { id: actor.userId, locale: "en" } },
        }),
      );
    const invite = (actor: Actor) =>
      inSpace(spaceId, actor, () =>
        createInviteEventPersonRouteHandler(pool)({
          params: { id: meeting.eventId, personId },
          body: { mailboxId },
          identity: { user: { id: actor.userId, locale: "en" } },
        }),
      );
    const sent = () => mails.sentTo({ personId, email });

    await expect(put(asMember(), [...spaceGuests, personId])).rejects.toMatchObject({
      code: "calendar_event_locked",
    });
    await expect(put(asMember(), [])).rejects.toMatchObject({ code: "calendar_event_locked" });
    await put(asOwner(), [...spaceGuests, personId]);
    await deliverChanges(spaceId);
    await runQueuedPairingJobs(admin, pool, owner.tenantId);
    expect(sent()).toEqual(["REQUEST"]);
    expect((await factsOf(meeting.eventId))!.attendees).toHaveLength(2);
    await expect(invite(asOwner())).rejects.toMatchObject({ code: "conflict" });
    await expect(invite(asMember())).rejects.toMatchObject({ code: "calendar_event_locked" });
    await deliverChanges(spaceId);
    expect(sent()).toEqual(["REQUEST"]);

    await inSpace(spaceId, asMember(), async () => {
      const cp = createChokePoint(pool);
      const people = (await cp.listDatabases()).find((database) => database.ownerModuleId === "people")!;
      await cp.updateItem(
        { databaseId: people.id, itemId: personId, propertiesPatch: { emails: "moved@example.test" } },
        member.userId,
        member.userId,
        { writerKind: "user" },
      );
    });
    await put(asOwner(), spaceGuests);
    await deliverChanges(spaceId);
    await runQueuedPairingJobs(admin, pool, owner.tenantId);
    expect(sent()).toEqual(["REQUEST", "CANCEL"]);
    expect((await factsOf(meeting.eventId))!.attendees).toHaveLength(1);
    expect(mails.sentTo(meeting.guest)).toEqual(["REQUEST", "REQUEST"]);
  });

  it("mails one cancellation when the owner trashes it", async () => {
    await trash(spaceId, asOwner(), meeting.eventId);
    await deliverChanges(spaceId);
    expect(mails.sentTo(meeting.guest)).toEqual(["REQUEST", "REQUEST", "CANCEL"]);
  });

  it("mails nobody when a member leaves or is removed, a mailbox goes or the project is handed over", async () => {
    const other = await addMember(spaceId);
    await runAsSystem("test", () => leaveSpace(pool, spaceId, other.userId));
    const [gone] = await rows("SELECT mailbox_item_id AS id FROM shared_event_mail WHERE event_id = $1", [
      unsent.eventId,
    ]);
    const mailboxes = await rows("SELECT database_id AS id FROM items WHERE id = $1", [gone!.id]);
    await runInTenant(owner.tenantId, () =>
      createChokePoint(pool).softDeleteItem(mailboxes[0]!.id as string, gone!.id as string),
    );
    const handOver = (actorUserId: string, newOwnerUserId: string) =>
      runAsSystem("test", () => transferSpaceOwnership(pool, { spaceId, actorUserId, newOwnerUserId }));
    await handOver(owner.userId, member.userId);
    await handOver(member.userId, owner.userId);
    await runAsSystem("test", () =>
      removeSpaceMember(pool, { spaceId, actorUserId: owner.userId, memberUserId: member.userId }),
    );
    await deliverChanges(spaceId);
    expect(await outbound()).toEqual([]);
    expect(mails.sentTo(meeting.guest)).toHaveLength(3);
  });

  it("brings the invitations back to the edges without a mail, and mails the next change once", async () => {
    await bringBack(owner, projectId);
    expect(await outbound()).toEqual([]);
    expect(await invitationsOnEdges(owner.tenantId, unsent.eventId)).toMatchObject([
      { invitation: { email: unsent.guest.email, status: "pending" } },
    ]);
    expect(await rows("SELECT 1 FROM shared_event_mail WHERE tenant_id = $1", [owner.tenantId])).toEqual([]);
    expect(await invitationsOnEdges(owner.tenantId, answered.eventId)).toMatchObject([
      { invitation: { email: answered.guest.email, status: "tentative" } },
    ]);

    const eventsDatabaseId = await eventsDb(owner.tenantId);
    await runInTenant(owner.tenantId, () =>
      createChokePoint(pool).updateItem(
        { databaseId: eventsDatabaseId, itemId: answered.eventId, propertiesPatch: { timeFrom: "09:00" } },
        owner.userId,
        owner.userId,
        { writerKind: "user" },
      ),
    );
    await mails.send();
    expect(mails.sentTo(answered.guest)).toEqual(["REQUEST", "REQUEST"]);
  });
});

describe("changes of the guests in the space", () => {
  let owner: ShareOwner;
  let member: ShareOwner;
  let spaceId: string;
  let sent: { eventId: string; guest: Guest };
  let unsent: { eventId: string; guest: Guest };
  const asOwner = (): Actor => ({ userId: owner.userId, role: "owner" });
  const asMember = (): Actor => ({ userId: member.userId, role: "editor" });
  const identity = (actor: Actor) => ({ user: { id: actor.userId, locale: "en" } });

  const newPerson = (emails: string): Promise<string> =>
    inSpace(spaceId, asOwner(), async () => {
      const cp = createChokePoint(pool);
      const people = (await cp.listDatabases()).find((database) => database.ownerModuleId === "people")!;
      return (await cp.createItem({ databaseId: people.id, properties: { name: "Person", emails } })).id;
    });
  const linkedPeople = async (eventId: string): Promise<string[]> =>
    (
      await rows(
        `SELECT person.id FROM item_relations r
           JOIN items person ON person.id = CASE WHEN r.item_a = $2 THEN r.item_b ELSE r.item_a END
           JOIN databases db ON db.id = person.database_id AND db.owner_module_id = 'people'
          WHERE r.tenant_id = $1 AND $2 IN (r.item_a, r.item_b)`,
        [spaceId, eventId],
      )
    ).map((row) => row.id as string);
  const guestsOf = async (eventId: string) =>
    (await rows("SELECT guests FROM shared_event_mail WHERE event_id = $1", [eventId]))[0]!.guests as {
      invitation: { email: string; mailboxId: string; sentAt?: string };
    }[];
  const invitees = (actor: Actor, eventId: string, body: Row) =>
    inSpace(spaceId, actor, () =>
      createChangeEventInviteesRouteHandler(pool)({ params: { id: eventId }, body, identity: identity(actor) }),
    );
  const put = (actor: Actor, eventId: string, personIds: string[]) =>
    inSpace(spaceId, actor, () =>
      createReplaceEventPeopleRouteHandler(pool)({
        params: { id: eventId },
        body: { people: personIds.map((personId) => ({ personId })), sendInvites: false },
        identity: identity(actor),
      }),
    );
  const settle = async () => {
    await deliverChanges(spaceId);
    await runQueuedPairingJobs(admin, pool, owner.tenantId);
  };

  beforeAll(async () => {
    owner = await newShareOwner(admin, pool);
    const projectId = (await owner.world.newChain(1))[0]!;
    sent = await newMeeting(owner, projectId, "Sent");
    await mails.send();
    unsent = await newMeeting(owner, projectId, "Unsent");
    await clearQueue(admin);
    spaceId = await move(owner, projectId);
    member = await addMember(spaceId);
  });

  it("locks the Event for every member but the one who invited", async () => {
    const lockOf = (actor: Actor) =>
      inSpace(spaceId, actor, () => listCalendarLocks(pool, spaceId, actor.userId, [sent.eventId]));
    expect(await lockOf(asOwner())).toEqual(new Map());
    expect(await lockOf(asMember())).toEqual(new Map([[sent.eventId, "guestsInvited"]]));

    for (const [actor, may] of [
      [asOwner(), true],
      [asMember(), false],
    ] as const) {
      const read = await inSpace(spaceId, actor, () =>
        createEventAttendanceRouteHandler(pool)({ params: { id: sent.eventId }, identity: identity(actor) }),
      );
      expect(read.body).toMatchObject({ canInvite: may, canRemove: may });
    }
  });

  it("refuses another member the unlinking of a guest through the relation write", async () => {
    const [guest] = await linkedPeople(sent.eventId);
    const unlink = () =>
      inSpace(spaceId, asMember(), async () => {
        const cp = createChokePoint(pool);
        const events = (await cp.listDatabases()).find((database) => database.ownerModuleId === "events")!;
        const property = (await cp.getPropertyByKey(events.id, "people"))!;
        await cp.deleteRelation(
          { relationPropertyId: property.id, callerItemId: sent.eventId, targetItemId: guest! },
          { writerKind: "user" },
          member.userId,
        );
      });
    await expect(unlink()).rejects.toMatchObject({ code: "calendar_event_locked" });
    expect(await linkedPeople(sent.eventId)).toEqual([guest]);
  });

  it("takes no invitation on a participant edge, from the server either", async () => {
    const personId = await newPerson("edge@example.test");
    const link = inSpace(spaceId, asOwner(), async () => {
      const cp = createChokePoint(pool);
      const events = (await cp.listDatabases()).find((database) => database.ownerModuleId === "events")!;
      const property = (await cp.getPropertyByKey(events.id, "people"))!;
      await cp.createRelation(
        {
          relationPropertyId: property.id,
          callerItemId: sent.eventId,
          targetItemId: personId,
          metadata: { invitation: { status: "pending", email: "edge@example.test", mailboxId: randomUUID() } },
        },
        { writerKind: "system" },
        owner.userId,
      );
    });
    await expect(link).rejects.toMatchObject({ details: { reason: "invitationReadOnly" } });
  });

  it("removes nobody when the request cannot invite whom it adds", async () => {
    const email = "no-mailbox@example.test";
    const personId = await newPerson(email);
    const before = await linkedPeople(sent.eventId);
    await expect(
      invitees(asOwner(), sent.eventId, {
        remove: [sent.guest.email],
        add: [{ personId, email }],
        mailboxId: randomUUID(),
      }),
    ).rejects.toMatchObject({ details: { field: "mailboxId" } });
    expect(await linkedPeople(sent.eventId)).toEqual(before);
  });

  it("offers a viewer who invited nothing to change", async () => {
    const heir = await addMember(spaceId);
    const hand = (actorUserId: string, newOwnerUserId: string) =>
      runAsSystem("test", () => transferSpaceOwnership(pool, { spaceId, actorUserId, newOwnerUserId }));
    await hand(owner.userId, heir.userId);
    await runAsSystem("test", () =>
      changeSpaceMemberRole(pool, { spaceId, actorUserId: heir.userId, memberUserId: owner.userId, role: "viewer" }),
    );
    const viewer: Actor = { userId: owner.userId, role: "viewer" };
    const read = await inSpace(spaceId, viewer, () =>
      createEventAttendanceRouteHandler(pool)({ params: { id: sent.eventId }, identity: identity(viewer) }),
    );
    expect(read.body).toMatchObject({ canInvite: false, canRemove: false });
    expect(
      await inSpace(spaceId, viewer, () => listCalendarLocks(pool, spaceId, viewer.userId, [sent.eventId])),
    ).toEqual(new Map([[sent.eventId, "guestsInvited"]]));
    await hand(heir.userId, owner.userId);
  });

  it("refuses to unlink a guest whose address a member has changed", async () => {
    const [guest] = await linkedPeople(sent.eventId);
    await inSpace(spaceId, asMember(), async () => {
      const cp = createChokePoint(pool);
      const people = (await cp.listDatabases()).find((database) => database.ownerModuleId === "people")!;
      await cp.updateItem(
        { databaseId: people.id, itemId: guest!, propertiesPatch: { emails: "elsewhere@example.test" } },
        member.userId,
        member.userId,
        { writerKind: "user" },
      );
    });
    await expect(put(asMember(), sent.eventId, [])).rejects.toMatchObject({ code: "calendar_event_locked" });
    expect(await linkedPeople(sent.eventId)).toEqual([guest]);
  });

  it("sends an unsent invitation from the mailbox the request names", async () => {
    const [person] = await linkedPeople(unsent.eventId);
    const { invitation } = (await guestsOf(sent.eventId))[0]!;
    await inSpace(spaceId, asOwner(), () =>
      createInviteEventPersonRouteHandler(pool)({
        params: { id: unsent.eventId, personId: person! },
        body: { mailboxId: invitation.mailboxId },
        identity: identity(asOwner()),
      }),
    );
    expect((await guestsOf(unsent.eventId))[0]!.invitation.mailboxId).toBe(invitation.mailboxId);
    expect((await queuedJobs(admin)).filter((job) => /Invitation/i.test(job.task)).map((job) => job.payload)).toEqual([
      expect.objectContaining({ mailboxId: invitation.mailboxId }),
    ]);
    await settle();
    expect(mails.sentTo(unsent.guest)).toEqual(["REQUEST"]);
  });

  it("changes the invitees for the inviter alone, refusing what the route does not take", async () => {
    const first = "first@example.test";
    const second = "second@example.test";
    const personId = await newPerson(`${first}, ${second}`);
    const add = (email: string) => ({ personId, email });
    await expect(invitees(asMember(), sent.eventId, { add: [add(first)] })).rejects.toMatchObject({
      code: "calendar_event_locked",
    });
    for (const [body, details] of [
      [{ add: [add("nobody@example.test")] }, { reason: "personRequired" }],
      [{ add: [{ email: first }] }, { reason: "personRequired" }],
      [{ add: [add(first), add(second)] }, { reason: "oneAddressPerPerson" }],
      [{ add: [add(first)], onlyOccurrence: true }, { field: "onlyOccurrence" }],
    ] as const) {
      await expect(invitees(asOwner(), sent.eventId, body)).rejects.toMatchObject({ details });
    }

    await invitees(asOwner(), sent.eventId, { add: [add(first)] });
    await settle();
    await invitees(asOwner(), sent.eventId, { remove: [first], add: [add(second)] });
    await settle();
    expect(mails.sentTo({ personId, email: first })).toEqual(["REQUEST", "CANCEL"]);
    expect(mails.sentTo({ personId, email: second })).toEqual(["REQUEST"]);
    expect(await linkedPeople(sent.eventId)).toContain(personId);
    expect((await guestsOf(sent.eventId)).map((guest) => guest.invitation.email)).toEqual([sent.guest.email, second]);
  });

  it("leaves somebody linked without an invitation when their address is removed", async () => {
    const email = "linked-only@example.test";
    const personId = await newPerson(email);
    await put(asOwner(), sent.eventId, [...(await linkedPeople(sent.eventId)), personId]);
    await invitees(asOwner(), sent.eventId, { remove: [email] });
    await settle();
    expect(await linkedPeople(sent.eventId)).toContain(personId);
    expect(mails.sentTo({ personId, email })).toEqual([]);
  });

  it("queues the update a change in flight needs, although recording the send lost its answer", async () => {
    const email = "in-flight@example.test";
    const personId = await newPerson(email);
    await clearQueue(admin);
    await invitees(asOwner(), sent.eventId, { add: [{ personId, email }] });
    let delivered = 0;
    const transport = recordingTransport({
      send: async () => {
        if (delivered++ === 0) {
          await runDetachedAsSystem("test", () => edit(spaceId, asOwner(), sent.eventId, { timeFrom: "08:00" }));
        }
        return {};
      },
    });
    setEventInvitationDelivery({
      pool: losingAnswerOfCommitAfter(pool, "UPDATE shared_event_mail SET guests"),
      transports: transportFor(transport),
      sentAtRetryDelaysMs: [0],
    });
    await mails.send();
    // The invitation and the update the change needs.
    expect(delivered).toBe(2);
    expect((await guestsOf(sent.eventId)).find((guest) => guest.invitation.email === email)!.invitation.sentAt).toEqual(
      expect.any(String),
    );
    mails.close();
    mails = guestMails(admin, pool);
    await clearQueue(admin);
  });
});

describe("a move of two Events reached by mail under one UID", () => {
  it("is refused", async () => {
    const owner = await newShareOwner(admin, pool);
    const projectId = (await owner.world.newChain(1))[0]!;
    const one = await newMeeting(owner, projectId, "One");
    const two = await newMeeting(owner, projectId, "Two");
    await mails.send();
    await admin.query(
      `UPDATE items SET properties = properties || jsonb_build_object('icalUid',
         (SELECT properties->>'icalUid' FROM items WHERE id = $1)) WHERE id = $2`,
      [one.eventId, two.eventId],
    );
    await expect(startShare(pool, owner, projectId)).rejects.toMatchObject({
      code: "project_not_shareable",
      details: {
        reason: "eventsNotSaved",
        events: expect.arrayContaining([
          expect.objectContaining({ id: one.eventId }),
          expect.objectContaining({ id: two.eventId }),
        ]),
      },
    });
  });
});

describe("the deletion of the inviter's account", () => {
  it("removes their rows and mails nobody", async () => {
    const owner = await newShareOwner(admin, pool);
    const projectId = (await owner.world.newChain(1))[0]!;
    const meeting = await newMeeting(owner, projectId, "Review");
    await mails.send();
    const spaceId = await move(owner, projectId);
    const heir = await addMember(spaceId);
    await runAsSystem("test", () =>
      transferSpaceOwnership(pool, { spaceId, actorUserId: owner.userId, newOwnerUserId: heir.userId }),
    );
    await clearQueue(admin);
    const session = await createSession(admin, {
      userId: owner.userId,
      tokenHash: randomUUID(),
      platform: "web",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    await runAsSystem("test", () =>
      withTransaction(admin, (client) =>
        markSessionReauthenticated(client, { userId: owner.userId, sessionId: session.id }),
      ),
    );

    await runAsSystem("test", () =>
      deleteOwnAccount(pool, { userId: owner.userId, tenantId: owner.tenantId, sessionId: session.id }),
    );
    await purgeDeletedTenants(pool);

    expect(await rows("SELECT 1 FROM shared_event_mail WHERE tenant_id = $1", [owner.tenantId])).toEqual([]);
    expect(
      await rows("SELECT lock, invited_by FROM event_calendar_facts WHERE event_id = $1", [meeting.eventId]),
    ).toEqual([{ lock: "guestsInvited", invited_by: null }]);
    await expect(
      inSpace(spaceId, { userId: heir.userId, role: "owner" }, () =>
        createReplaceEventPeopleRouteHandler(pool)({
          params: { id: meeting.eventId },
          body: { people: [], sendInvites: false },
          identity: { user: { id: heir.userId, locale: "en" } },
        }),
      ),
    ).rejects.toMatchObject({ code: "calendar_event_locked" });
    expect(
      await inSpace(spaceId, { userId: heir.userId, role: "owner" }, () =>
        listCalendarLocks(pool, spaceId, heir.userId, [meeting.eventId]),
      ),
    ).toEqual(new Map([[meeting.eventId, "guestsInvited"]]));
    await edit(spaceId, { userId: heir.userId, role: "owner" }, meeting.eventId, { type: "meeting" });
    await expect(
      edit(spaceId, { userId: heir.userId, role: "owner" }, meeting.eventId, { timeFrom: "09:00" }),
    ).rejects.toMatchObject({ code: "calendar_event_locked" });
    await deliverChanges(spaceId);
    expect(await outbound()).toEqual([]);
    expect(mails.sentTo(meeting.guest)).toEqual(["REQUEST"]);
  });
});

describe("a move with an invitation still on its way", () => {
  it("waits, and moves once the message is gone", async () => {
    const owner = await newShareOwner(admin, pool);
    const projectId = (await owner.world.newChain(1))[0]!;
    await newMeeting(owner, projectId, "Waiting");
    const share = await prepareShare(admin, pool, owner, projectId);

    await runTransfer(pool, share.id);
    expect(await transfersOf(admin, projectId)).toMatchObject([{ state: "preparing" }]);

    await mails.send();
    await letLeaseRunOut(admin, share.id);
    await runTransferStrictly(pool, share.id);
    expect(await transfersOf(admin, projectId)).toMatchObject([{ state: "done" }]);
  });
});

describe("a return with mail of a meeting still waiting", () => {
  it("waits, keeping what stays with the owner, and returns once it is gone", async () => {
    const owner = await newShareOwner(admin, pool);
    const projectId = (await owner.world.newChain(1))[0]!;
    const { eventId, guest } = await newMeeting(owner, projectId, "Returning");
    await mails.send();
    const spaceId = await move(owner, projectId);
    await edit(spaceId, { userId: owner.userId, role: "owner" }, eventId, { timeFrom: "09:00" });
    const back = await runAsSystem("test", () =>
      startProjectShareEnd(pool, { userId: owner.userId, projectId, trash: false }),
    );
    const kept = () => rows("SELECT 1 FROM shared_event_mail WHERE event_id = $1", [eventId]);

    // First the space's job waits, then the message it queued for the guest.
    for (const deliver of [() => runQueuedPairingJobs(admin, pool, spaceId), () => mails.send()]) {
      await runTransfer(pool, back.id);
      expect(await transfersOf(admin, projectId)).toContainEqual(
        expect.objectContaining({ id: back.id, state: "preparing" }),
      );
      expect(await kept()).toHaveLength(1);
      await deliver();
      await letLeaseRunOut(admin, back.id);
    }

    await runTransferStrictly(pool, back.id);
    expect(await kept()).toEqual([]);
    expect(mails.sentTo(guest)).toEqual(["REQUEST", "REQUEST"]);
  });
});

describe("an inviter who leaves with a change still on its way", () => {
  it.each([
    ["before the space's job runs", false],
    ["before the message is sent", true],
  ])("mails nobody when they leave %s", async (_, jobRanFirst) => {
    const owner = await newShareOwner(admin, pool);
    const projectId = (await owner.world.newChain(1))[0]!;
    const { eventId, guest } = await newMeeting(owner, projectId, "Leaving");
    await mails.send();
    const spaceId = await move(owner, projectId);
    const heir = await addMember(spaceId);
    await edit(spaceId, { userId: owner.userId, role: "owner" }, eventId, { timeFrom: "09:00" });
    if (jobRanFirst) await runQueuedPairingJobs(admin, pool, spaceId);
    await runAsSystem("test", () =>
      transferSpaceOwnership(pool, { spaceId, actorUserId: owner.userId, newOwnerUserId: heir.userId }),
    );
    await runAsSystem("test", () => leaveSpace(pool, spaceId, owner.userId));

    await deliverChanges(spaceId);

    expect(mails.sentTo(guest)).toEqual(["REQUEST"]);
  });
});

describe("a meeting somebody else organizes", () => {
  let owner: ShareOwner;
  let member: ShareOwner;
  let ownerMail: MailTenant;
  let memberMail: MailTenant;
  let spaceId: string;
  let projectId: string;
  let eventId: string;
  const uid = "sprint-review@example.test";
  let invitationMail: ReturnType<typeof createInvitationMail>;

  const invitationOf = async (tenantId: string): Promise<Row> =>
    (
      await rows(
        `SELECT i.id, i.properties FROM items i JOIN databases d ON d.id = i.database_id
          WHERE i.tenant_id = $1 AND d.owner_module_id = 'invitations' AND i.properties->>'uid' = $2`,
        [tenantId, uid],
      )
    )[0]!;

  const eventsOf = async (tenantId: string): Promise<string[]> =>
    (
      await rows(
        "SELECT i.id FROM items i JOIN databases d ON d.id = i.database_id WHERE i.tenant_id = $1 AND d.owner_module_id = 'events'",
        [tenantId],
      )
    ).map((row) => row.id as string);

  beforeAll(async () => {
    owner = await newShareOwner(admin, pool);
    projectId = (await owner.world.newChain(1))[0]!;
    invitationMail = createInvitationMail(pool);
    ownerMail = { userId: owner.userId, world: await setupMailAttachmentWorld(pool, owner.tenantId) };
    const mail = invitationMail;
    await mail.deliver(ownerMail.world, "invite-0", ics());
    await mail.respond(ownerMail, (await invitationOf(owner.tenantId)).id as string, "accepted");
    [eventId] = (await eventsOf(owner.tenantId)) as [string];
    await owner.world.link("events", "project", eventId, projectId);
    await clearQueue(admin);
    spaceId = await move(owner, projectId);
    member = await addMember(spaceId);
  });

  it("moves it without a mail as locked, with the owner's answer as their own", async () => {
    expect(await outbound()).toEqual([]);
    expect(
      await rows("SELECT lock, meeting_uid, invited_by, attendees FROM event_calendar_facts WHERE event_id = $1", [
        eventId,
      ]),
    ).toEqual([{ lock: "organizedByOthers", meeting_uid: uid, invited_by: null, attendees: [] }]);
    expect(
      await rows("SELECT value FROM member_property_values WHERE tenant_id = $1 AND item_id = $2 AND user_id = $3", [
        spaceId,
        eventId,
        owner.userId,
      ]),
    ).toContainEqual({ value: "accepted" });
  });

  it("puts the UID of the mail into no item or relation of the space", async () => {
    const stored = await rows(
      `SELECT properties::text AS text FROM items WHERE tenant_id = $1
       UNION ALL SELECT metadata::text FROM item_relations WHERE tenant_id = $1`,
      [spaceId],
    );
    expect(stored.map((row) => row.text).join("\n")).not.toContain(uid);
  });

  it("lets a member add a recording, a file, a task and text", async () => {
    await addContent(spaceId, { userId: member.userId, role: "editor" }, eventId);
    await runQueuedPairingJobs(admin, pool, spaceId);
    expect(await outbound()).toEqual([]);
  });

  it("takes the organizer's update once, and ignores one from another address", async () => {
    const mail = invitationMail;
    const update = ics({ sequence: 1, dtStart: "DTSTART:20261022T130000Z", dtEnd: "DTEND:20261022T140000Z" });
    await mail.deliver(ownerMail.world, "invite-other", update, "mallory@example.test");
    await runQueuedPairingJobs(admin, pool, owner.tenantId);
    expect((await propertiesOf(spaceId, eventId)).timeFrom).toBe("13:00");

    await mail.deliver(ownerMail.world, "invite-1", update);
    await runQueuedPairingJobs(admin, pool, owner.tenantId);
    await runQueuedPairingJobs(admin, pool, owner.tenantId);
    expect((await propertiesOf(spaceId, eventId)).timeFrom).toBe("15:00");
    expect(await outbound()).toEqual([]);
  });

  it.each([
    ["before the Event is written", failingStatement, "UPDATE items", 2],
    ["after the Event is written", losingAnswerOfCommitAfter, "UPDATE items", 4],
  ] as const)("follows the last update after a job stopped %s", async (_, breaking, statement, sequence) => {
    const deliverAt = (revision: number, hour: number) =>
      invitationMail.deliver(
        ownerMail.world,
        `invite-${revision}`,
        ics({ sequence: revision, dtStart: `DTSTART:20261022T${hour}0000Z`, dtEnd: `DTEND:20261022T${hour + 1}0000Z` }),
      );
    const job = { sharedMeeting: { spaceId, eventId } };
    await deliverAt(sequence, 10 + sequence);
    await expect(
      runInTenant(owner.tenantId, () => handleSharedMailPayload(breaking(pool, statement), job)),
    ).rejects.toThrow();
    await deliverAt(sequence + 1, 11 + sequence);
    await runQueuedPairingJobs(admin, pool, owner.tenantId);
    await runInTenant(owner.tenantId, () => handleSharedMailPayload(pool, job));
    expect((await propertiesOf(spaceId, eventId)).timeFrom).toBe(`${13 + sequence}:00`);
  });

  it("makes no second Event for a member with the same meeting, and sends their one answer", async () => {
    memberMail = { userId: member.userId, world: await setupMailAttachmentWorld(pool, member.tenantId) };
    const mail = invitationMail;
    await mail.deliver(memberMail.world, "member-invite", ics({ sequence: 1 }));
    await clearQueue(admin);
    await mail.respond(memberMail, (await invitationOf(member.tenantId)).id as string, "declined");

    expect(await eventsOf(member.tenantId)).toEqual([]);
    const jobs = await queuedJobs(admin);
    expect(jobs.filter(({ task }) => /InvitationReply/i.test(task))).toHaveLength(1);
    await runQueuedPairingJobs(admin, pool, member.tenantId);
    expect(
      await rows("SELECT value FROM member_property_values WHERE tenant_id = $1 AND item_id = $2 AND user_id = $3", [
        spaceId,
        eventId,
        member.userId,
      ]),
    ).toEqual([{ value: "declined" }]);
  });

  it("keeps apart a meeting of the same UID that somebody else organizes", async () => {
    const other = await addMember(spaceId);
    const otherMail = { userId: other.userId, world: await setupMailAttachmentWorld(pool, other.tenantId) };
    const organizer = "ORGANIZER;CN=Mallory:mailto:mallory@example.test";
    await invitationMail.deliver(otherMail.world, "other-invite", ics({ organizer }), "mallory@example.test");
    await invitationMail.respond(otherMail, (await invitationOf(other.tenantId)).id as string, "accepted");
    expect(await eventsOf(other.tenantId)).toHaveLength(1);
  });

  it.each([
    [
      "the member is removed",
      async (memberId: string) => {
        await runAsSystem("test", () =>
          removeSpaceMember(pool, { spaceId, actorUserId: owner.userId, memberUserId: memberId }),
        );
      },
    ],
    [
      "the space takes nothing any more",
      async () => {
        await rows("UPDATE tenants SET status = 'suspended' WHERE id = $1", [spaceId]);
      },
    ],
  ])("writes no pointer when %s between the lookup and the answer", async (_, change) => {
    const late = await addMember(spaceId);
    const lateMail = { userId: late.userId, world: await setupMailAttachmentWorld(pool, late.tenantId) };
    await invitationMail.deliver(lateMail.world, "late-invite", ics({ sequence: 1 }));
    const invitationId = (await invitationOf(late.tenantId)).id as string;
    const found = await runInTenant(late.tenantId, () => findProjectMeeting(pool, late.userId, invitationId));
    expect(found).toEqual({ spaceId, eventId });

    await change(late.userId);
    const taken = await runInTenant(late.tenantId, () =>
      withTransaction(pool, (client) => takeProjectEventOfInvitation(client, invitationId, found)),
    );

    expect(taken).toBeNull();
    expect(await rows("SELECT 1 FROM personal_space_links WHERE tenant_id = $1", [late.tenantId])).toEqual([]);
    await rows("UPDATE tenants SET status = 'active' WHERE id = $1", [spaceId]);
  });

  it("lets the member who left answer into their own calendar again", async () => {
    await runAsSystem("test", () =>
      removeSpaceMember(pool, { spaceId, actorUserId: owner.userId, memberUserId: member.userId }),
    );
    await invitationMail.respond(memberMail, (await invitationOf(member.tenantId)).id as string, "accepted");
    expect(await eventsOf(member.tenantId)).toHaveLength(1);
  });

  it("is marked cancelled when the organizer cancels it", async () => {
    await clearQueue(admin);
    const mail = invitationMail;
    await mail.deliver(ownerMail.world, "cancel-2", ics({ method: "CANCEL", sequence: 9 }));
    await runQueuedPairingJobs(admin, pool, owner.tenantId);
    expect((await propertiesOf(spaceId, eventId)).cancelled).toBe(true);
    expect(await outbound()).toEqual([]);
  });

  it("writes nothing for an owner of the mail who is now a viewer", async () => {
    const before = (await propertiesOf(spaceId, eventId)).timeFrom;
    const update = ics({ sequence: 6, dtStart: "DTSTART:20261022T190000Z", dtEnd: "DTEND:20261022T200000Z" });
    await invitationMail.deliver(ownerMail.world, "invite-6", update);
    await clearQueue(admin);
    const heir = await addMember(spaceId);
    await runAsSystem("test", () =>
      transferSpaceOwnership(pool, { spaceId, actorUserId: owner.userId, newOwnerUserId: heir.userId }),
    );
    await runAsSystem("test", () =>
      changeSpaceMemberRole(pool, { spaceId, actorUserId: heir.userId, memberUserId: owner.userId, role: "viewer" }),
    );
    await runInTenant(owner.tenantId, () => handleSharedMailPayload(pool, { sharedMeeting: { spaceId, eventId } }));
    expect((await propertiesOf(spaceId, eventId)).timeFrom).toBe(before);
    await runAsSystem("test", () =>
      transferSpaceOwnership(pool, { spaceId, actorUserId: heir.userId, newOwnerUserId: owner.userId }),
    );
  });

  it("lets the owner of the mail who left answer into their own calendar", async () => {
    const leaver = await newShareOwner(admin, pool);
    const chain = (await leaver.world.newChain(1))[0]!;
    const leaverMail = { userId: leaver.userId, world: await setupMailAttachmentWorld(pool, leaver.tenantId) };
    await invitationMail.deliver(leaverMail.world, "leaver-invite", ics());
    const invitationId = (await invitationOf(leaver.tenantId)).id as string;
    await invitationMail.respond(leaverMail, invitationId, "accepted");
    await leaver.world.link("events", "project", (await eventsOf(leaver.tenantId))[0]!, chain);
    await clearQueue(admin);
    const sharedId = await move(leaver, chain);
    const heir = await addMember(sharedId);
    await runAsSystem("test", () =>
      transferSpaceOwnership(pool, { spaceId: sharedId, actorUserId: leaver.userId, newOwnerUserId: heir.userId }),
    );
    await runAsSystem("test", () => leaveSpace(pool, sharedId, leaver.userId));

    await invitationMail.respond(leaverMail, invitationId, "tentative");
    const [own] = await eventsOf(leaver.tenantId);
    const update = ics({ sequence: 1, dtStart: "DTSTART:20261022T160000Z", dtEnd: "DTEND:20261022T170000Z" });
    await invitationMail.deliver(leaverMail.world, "leaver-update", update);
    expect((await propertiesOf(leaver.tenantId, own!)).timeFrom).toBe("18:00");
  });

  it("returns to the owner without a mail", async () => {
    await clearQueue(admin);
    await bringBack(owner, projectId);
    expect(await eventsOf(owner.tenantId)).toEqual([eventId]);
    expect(await outbound()).toEqual([]);
    expect(await rows("SELECT 1 FROM shared_event_mail WHERE tenant_id = $1", [owner.tenantId])).toEqual([]);
  });
});

describe("a member's meeting by mail that is moved out of the project that stays shared", () => {
  it("is answered in their own calendar, once, and can be moved into the project again", async () => {
    const owner = await newShareOwner(admin, pool);
    const projectId = (await owner.world.newChain(1))[0]!;
    const spaceId = await move(owner, projectId);
    const member = await addMember(spaceId);
    const memberMail = { userId: member.userId, world: await setupMailAttachmentWorld(pool, member.tenantId) };
    const invitationMail = createInvitationMail(pool);
    const uid = "sprint-review@example.test";
    const invitationId = async () =>
      (await rows("SELECT id FROM items WHERE tenant_id = $1 AND properties->>'uid' = $2", [member.tenantId, uid]))[0]!
        .id as string;
    const eventsOfMember = async () =>
      (
        await rows("SELECT id FROM items WHERE tenant_id = $1 AND database_id = $2", [
          member.tenantId,
          await eventsDb(member.tenantId),
        ])
      ).map((row) => row.id as string);
    const moveItem = async (person: ShareOwner, itemId: string, target: string | null) => {
      const moved = await runAsSystem("test", () =>
        moveItemToProject(pool, { userId: person.userId, itemId, projectId: target, dryRun: false }),
      );
      if (moved.kind === "transfer") await runTransferStrictly(pool, moved.transferId);
    };
    await invitationMail.deliver(memberMail.world, "invite-0", ics());
    await invitationMail.respond(memberMail, await invitationId(), "accepted");
    const [eventId] = (await eventsOfMember()) as [string];
    await clearQueue(admin);
    await moveItem(member, eventId, projectId);
    const stored = () => rows("SELECT 1 FROM shared_event_mail WHERE tenant_id = $1", [member.tenantId]);
    expect(await stored()).toHaveLength(1);

    await moveItem(owner, eventId, null);
    await clearQueue(admin);
    await invitationMail.respond(memberMail, await invitationId(), "tentative");

    const [own] = (await eventsOfMember()) as [string];
    expect(await stored()).toEqual([]);
    expect(own).toBeDefined();
    expect(own).not.toBe(eventId);
    const replies = (await queuedJobs(admin)).filter(({ task }) => /InvitationReply/i.test(task));
    expect(replies).toHaveLength(1);
    await clearQueue(admin);
    await moveItem(member, own, projectId);
    expect(await stored()).toHaveLength(1);
  });
});

describe("meetings by mail that are moved between two shared projects", () => {
  let owner: ShareOwner;
  let member: ShareOwner;
  let spaceId: string;
  let targetId: string;
  let target: string;
  let guests: { eventId: string; guest: Guest };
  let ownerMail: MailTenant;
  let invitationMail: ReturnType<typeof createInvitationMail>;
  let byMail: string;
  let theirs: string;
  const uid = "sprint-review@example.test";
  const theirUid = "their-meeting@example.test";

  const eventOfUid = async (tenantId: string, uid: string) =>
    (
      await rows("SELECT event_id AS id FROM event_calendar_facts WHERE tenant_id = $1 AND meeting_uid = $2", [
        tenantId,
        uid,
      ])
    )[0]?.id as string;

  beforeAll(async () => {
    owner = await newShareOwner(admin, pool);
    const projectId = (await owner.world.newChain(1))[0]!;
    target = (await owner.world.newChain(1))[0]!;
    guests = await newMeeting(owner, projectId, "Review");
    await mails.send();
    invitationMail = createInvitationMail(pool);
    ownerMail = { userId: owner.userId, world: await setupMailAttachmentWorld(pool, owner.tenantId) };
    await invitationMail.deliver(ownerMail.world, "invite-own", ics());
    const invitation = (
      await rows("SELECT id FROM items WHERE tenant_id = $1 AND properties->>'uid' = $2", [owner.tenantId, uid])
    )[0]!.id as string;
    await invitationMail.respond(ownerMail, invitation, "accepted");
    byMail = (
      await rows("SELECT id FROM items WHERE tenant_id = $1 AND database_id = $2 AND id <> $3", [
        owner.tenantId,
        await eventsDb(owner.tenantId),
        guests.eventId,
      ])
    )[0]!.id as string;
    await owner.world.link("events", "project", byMail, projectId);
    await clearQueue(admin);
    spaceId = await move(owner, projectId);
    targetId = await move(owner, target);
    member = await addMember(spaceId);
    const memberMail = { userId: member.userId, world: await setupMailAttachmentWorld(pool, member.tenantId) };
    await invitationMail.deliver(memberMail.world, "invite-theirs", ics({ uid: theirUid }));
    const memberInvitation = (
      await rows("SELECT id FROM items WHERE tenant_id = $1 AND properties->>'uid' = $2", [member.tenantId, theirUid])
    )[0]!.id as string;
    await invitationMail.respond(memberMail, memberInvitation, "accepted");
    theirs = (
      await rows("SELECT id FROM items WHERE tenant_id = $1 AND database_id = $2", [
        member.tenantId,
        await eventsDb(member.tenantId),
      ])
    )[0]!.id as string;
    const moveItem = async (person: ShareOwner, itemId: string, to: string) => {
      const moved = await runAsSystem("test", () =>
        moveItemToProject(pool, { userId: person.userId, itemId, projectId: to, dryRun: false }),
      );
      if (moved.kind === "transfer") await runTransferStrictly(pool, moved.transferId);
    };
    await clearQueue(admin);
    await moveItem(member, theirs, projectId);
    await runQueuedPairingJobs(admin, pool, spaceId);
    await mails.send();
    await clearQueue(admin);
    for (const id of [guests.eventId, byMail, theirs]) await moveItem(owner, id, target);
  });

  it("moves them without a mail, and keeps the mail the owner reaches them by", async () => {
    expect(await outbound()).toEqual([]);
    const kept = await rows("SELECT event_id, space_tenant_id FROM shared_event_mail WHERE tenant_id = $1", [
      owner.tenantId,
    ]);
    expect(kept.map((row) => row.space_tenant_id)).toEqual([targetId, targetId]);
  });

  it("makes another member's meeting a local one of the target", async () => {
    expect(
      await rows("SELECT 1 FROM event_calendar_facts WHERE tenant_id = $1 AND event_id = $2", [targetId, theirs]),
    ).toEqual([]);
    expect(await rows("SELECT 1 FROM items WHERE tenant_id = $1 AND id = $2", [targetId, theirs])).toHaveLength(1);
    expect(
      await rows("SELECT 1 FROM shared_event_mail WHERE tenant_id = $1 AND space_tenant_id = $2", [
        member.tenantId,
        spaceId,
      ]),
    ).toHaveLength(1);
  });

  it("takes a guest's answer and the organizer's update there, and gives the owner both after the end", async () => {
    const guestUid = (await propertiesOf(targetId, guests.eventId)).icalUid as string;
    const reply = ics({ method: "REPLY", uid: guestUid }).replace(
      "ATTENDEE;CN=Me;PARTSTAT=NEEDS-ACTION:mailto:me@example.test",
      `ATTENDEE;CN=Guest;PARTSTAT=ACCEPTED:mailto:${guests.guest.email}`,
    );
    const emailId = await invitationMail.receive(ownerMail.world, "reply-1", reply, guests.guest.email);
    await runInTenant(owner.tenantId, () =>
      createInvitationReplyAction(pool, { storage: invitationMail.storage })(
        {
          emailsDatabaseId: ownerMail.world.databases.emails,
          eventsDatabaseId: ownerMail.world.databases.events,
          peopleDatabaseId: ownerMail.world.databases.people,
        },
        { heartbeatId: "test", projectItemId: "test", itemId: emailId },
      ),
    );
    const update = ics({ sequence: 1, dtStart: "DTSTART:20261022T130000Z", dtEnd: "DTEND:20261022T140000Z" });
    await invitationMail.deliver(ownerMail.world, "invite-own-1", update);
    await runQueuedPairingJobs(admin, pool, owner.tenantId);
    await runQueuedPairingJobs(admin, pool, owner.tenantId);

    expect(await eventOfUid(targetId, uid)).toBe(byMail);
    expect((await propertiesOf(targetId, byMail)).timeFrom).toBe("15:00");
    expect(
      (
        await rows("SELECT attendees FROM event_calendar_facts WHERE tenant_id = $1 AND event_id = $2", [
          targetId,
          guests.eventId,
        ])
      )[0],
    ).toMatchObject({ attendees: [{ email: guests.guest.email, status: "accepted" }] });

    await bringBack(owner, target);

    expect(await invitationsOnEdges(owner.tenantId, guests.eventId)).toMatchObject([
      { invitation: { email: guests.guest.email, status: "accepted" } },
    ]);
    expect((await propertiesOf(owner.tenantId, byMail)).timeFrom).toBe("15:00");
  });
});
