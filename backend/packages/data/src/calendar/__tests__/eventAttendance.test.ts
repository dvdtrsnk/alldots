import "../../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { countJobsByIdentifier, readJobPayloadsByIdentifier } from "@alldots/queue/testSupport";
import { runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createUser } from "../../auth/usersStore.js";
import { createChokePoint } from "../../chokePoint/chokePoint.js";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { storeCredential } from "../../credentials/externalCredentialsStore.js";
import { withTransaction } from "../../db/pool.js";
import { ConflictError, NotFoundError, ValidationError } from "../../errors.js";
import {
  ensureMailAccountSyncState,
  recordGrantedOauthScopes,
  type SyncMode,
} from "../../mail/mailAccountSyncStateStore.js";
import { writeMailboxAddresses } from "../../mail/mailboxAddresses.js";
import { reindexPersonEmails } from "../../mail/personEmailIndexStore.js";
import { setSelfPersonId } from "../../selfPerson.js";
import { seedSystem } from "../../seed/seedSystem.js";
import { FakeCalendarProvider, remoteFields } from "../../testSupport/fakeCalendarSyncAdapter.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import {
  createChangeEventInviteesRouteHandler,
  createEventAttendanceRouteHandler,
  createRespondToEventAttendanceRouteHandler,
} from "../eventAttendanceRouteHandlers.js";
import { CALENDAR_SEND_EVENT_INVITATION_TASK } from "../eventInvitationJob.js";
import {
  createInviteEventPersonRouteHandler,
  createReplaceEventPeopleRouteHandler,
} from "../eventParticipantsRouteHandlers.js";
import { AttendeesChangeEventNotSyncedError, handleCalendarAttendeesChangeTask } from "../sync/attendeesChangeJob.js";
import { CalendarSyncWriteUnsupportedError, type RemoteEvent } from "../sync/adapter.js";
import { calendarAccountSyncJobKey } from "../sync/calendarAccountSyncEnqueue.js";
import { handleCalendarAccountSyncTask } from "../sync/calendarAccountSyncJob.js";
import { resolveCalendarSyncIds, type CalendarSyncIds } from "../sync/calendarSyncStore.js";
import { handleCalendarInvitationRespondTask } from "../sync/invitationRespondJob.js";

const OWN_ADDRESS = "me@example.test";
const ORGANIZER = { email: "olga@example.test", name: "Olga Organizer", role: null, status: null };

let admin: Pool;
let runtime: Pool;
let tenant: string;
let userId: string;

function inTenant<T>(fn: (client: PoolClient) => Promise<T>, tenantId = tenant): Promise<T> {
  return runInTenant(tenantId, () => withTransaction(runtime, fn));
}

async function ids(): Promise<CalendarSyncIds> {
  const resolved = await inTenant((client) => resolveCalendarSyncIds(client));
  if (resolved === null) throw new Error("the tenant has no calendar databases");
  return resolved;
}

/** A meeting Olga organizes, Friday 2026-11-27 10:00-11:00 in Prague, as CalDAV reports it (no `selfStatus`). */
function meeting(overrides: Partial<RemoteEvent> = {}): RemoteEvent {
  return {
    remoteId: "review",
    href: null,
    etag: '"review-1"',
    seriesRemoteId: null,
    fields: remoteFields({
      name: "Design review",
      date: "2026-11-27",
      timeFrom: "10:00",
      timeTo: "11:00",
      timeZone: "Europe/Prague",
    }),
    organizer: ORGANIZER,
    attendees: [
      { email: ORGANIZER.email, name: ORGANIZER.name, role: "CHAIR", status: "ACCEPTED" },
      { email: OWN_ADDRESS, name: "Me", role: "REQ-PARTICIPANT", status: "ACCEPTED" },
      { email: "petr@example.test", name: "Petr", role: "REQ-PARTICIPANT", status: "DECLINED" },
      { email: "jana@example.test", name: "Jana", role: "REQ-PARTICIPANT", status: "TENTATIVE" },
      { email: "ivo@example.test", name: null, role: "REQ-PARTICIPANT", status: null },
      { email: null, name: "Delegated", role: "REQ-PARTICIPANT", status: "DELEGATED" },
    ],
    icalUid: "review-uid",
    sequence: 0,
    ...overrides,
  };
}

/** A weekly gym series from Thursday 2026-11-26 07:30-09:00 in Prague, with its own override on 2026-12-03. */
function gymSeries(): { series: RemoteEvent; override: RemoteEvent } {
  const series = meeting({
    remoteId: "gym",
    etag: '"gym-1"',
    icalUid: "gym-uid",
    fields: remoteFields({
      name: "Gym",
      date: "2026-11-26",
      timeFrom: "07:30",
      timeTo: "09:00",
      timeZone: "Europe/Prague",
      recurrenceRule: "FREQ=WEEKLY",
    }),
  });
  const override = meeting({
    remoteId: "gym@2026-12-03T07:30",
    etag: '"gym-1"',
    seriesRemoteId: "gym",
    icalUid: "gym-uid",
    fields: remoteFields({
      name: "Gym",
      date: "2026-12-03",
      timeFrom: "07:30",
      timeTo: "09:00",
      timeZone: "Europe/Prague",
      recurrenceId: "2026-12-03T07:30",
    }),
    attendees: [
      { email: ORGANIZER.email, name: ORGANIZER.name, role: "CHAIR", status: "ACCEPTED" },
      { email: OWN_ADDRESS, name: "Me", role: "REQ-PARTICIPANT", status: "DECLINED" },
    ],
  });
  return { series, override };
}

function provider(readOnly = false): FakeCalendarProvider {
  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: null, name: "Work", color: null, readOnly, ctag: null });
  return fake;
}

/** An account with Calendars on whose pass has run over the provider's `events`. */
async function syncedAccount(
  fake: FakeCalendarProvider,
  events: RemoteEvent[],
  syncMode: SyncMode = "imap",
): Promise<string> {
  for (const event of events) fake.putEvent("work", event);
  const { mailboxesDatabaseId } = await ids();
  const accountId = await inTenant(async (client) => {
    const account = await createChokePoint(runtime).createItem({
      databaseId: mailboxesDatabaseId,
      properties: { name: "Work account", provider: "generic", mailEnabled: true, calendarsEnabled: true },
    });
    await writeMailboxAddresses(client, { mailboxesDatabaseId, mailboxItemId: account.id, address: OWN_ADDRESS });
    await storeCredential(client, { itemId: account.id, credentialType: "plain_password", plaintext: "s3cret" });
    await ensureMailAccountSyncState(client, { itemId: account.id, syncMode });
    if (syncMode !== "imap") await recordGrantedOauthScopes(client, account.id, CALENDAR_SCOPES[syncMode]);
    return account.id;
  });
  const pass = await runInTenant(tenant, () =>
    handleCalendarAccountSyncTask(runtime, { accountItemId: accountId }, { adapters: fake.registry() }),
  );
  expect(pass?.kind).toBe("applied");
  return accountId;
}

/** The calendar scopes each OAuth provider grants (`oauthServiceScopes.ts`). */
const CALENDAR_SCOPES = {
  gmail_api: ["https://www.googleapis.com/auth/calendar"],
  graph_api: ["Calendars.ReadWrite"],
} as const;

const idRow = z.object({ id: z.string() });

/** The live Event named `name` on `date`. */
async function eventId(name: string, date: string): Promise<string> {
  return inTenant(async (client) => {
    const { rows } = await client.query<Record<string, unknown>>(
      `SELECT i.id FROM items i JOIN databases d ON d.id = i.database_id
        WHERE d.owner_module_id = 'events' AND d.system AND i.deleted_at IS NULL
          AND i.properties->>'name' = $1 AND i.properties->>'date' = $2`,
      [name, date],
    );
    const [row] = z.array(idRow).parse(rows);
    if (row === undefined) throw new Error(`no Event ${name} on ${date}`);
    return row.id;
  });
}

const invitationRow = z.object({ id: z.string(), properties: z.record(z.string(), z.unknown()) });

async function invitations() {
  return inTenant(async (client) => {
    const { rows } = await client.query<Record<string, unknown>>(
      `SELECT i.id, i.properties FROM items i JOIN databases d ON d.id = i.database_id
        WHERE d.owner_module_id = 'invitations' AND d.system ORDER BY i.created_at, i.id`,
    );
    return z.array(invitationRow).parse(rows);
  });
}

async function notificationCount(): Promise<number> {
  return inTenant(async (client) => {
    const { rows } = await client.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM notifications WHERE kind = 'calendar_invitation'",
    );
    return Number(rows[0]?.count ?? "0");
  });
}

const jobRow = z.object({
  key: z.string().nullable(),
  payload: z.object({ payload: z.record(z.string(), z.unknown()) }),
});

/** The queued respond jobs, by key, with the task's own payload (inside the queue's envelope). */
async function respondJobs() {
  const { rows } = await admin.query<Record<string, unknown>>(
    `SELECT j.key, j.payload FROM graphile_worker._private_jobs j
       JOIN graphile_worker._private_tasks t ON t.id = j.task_id
      WHERE t.identifier = 'calendarInvitationRespond' ORDER BY j.key`,
  );
  return z
    .array(jobRow)
    .parse(rows)
    .map((row) => ({ key: row.key, payload: row.payload.payload }));
}

function attendanceOf(id: string, tenantId = tenant) {
  return runInTenant(tenantId, () =>
    createEventAttendanceRouteHandler(runtime)({ params: { id }, identity: { user: { id: userId } } }),
  );
}

function respond(id: string, body: unknown) {
  return runInTenant(tenant, () =>
    createRespondToEventAttendanceRouteHandler(runtime)({
      params: { id },
      body,
      identity: { user: { id: userId } },
    }),
  );
}

describe("the attendance of a synced Event", () => {
  beforeAll(async () => {
    admin = getTestPool();
    runtime = await createRuntimeRolePool(admin, "alldots_data");
  });

  afterAll(async () => {
    await runtime.end();
  });

  beforeEach(async () => {
    await resetDatabase(admin);
    tenant = await createTestTenant(admin);
    const user = await createUser(admin, {
      tenantId: tenant,
      email: `${randomUUID()}@example.test`,
      passwordHash: "unused",
      locale: "en",
    });
    userId = user.id;
    await runInTenant(tenant, () => seedSystem(runtime));
  });

  describe("GET", () => {
    it("lists the organizer and the attendees without the organizer's own entry, each status mapped", async () => {
      await syncedAccount(provider(), [meeting()]);

      const result = await attendanceOf(await eventId("Design review", "2026-11-27"));

      expect(result).toEqual({
        status: 200,
        body: {
          organizer: { name: "Olga Organizer", email: ORGANIZER.email, isSelf: false },
          attendees: [
            { name: "Me", email: OWN_ADDRESS, isSelf: true, status: "accepted", personId: null },
            { name: "Petr", email: "petr@example.test", isSelf: false, status: "declined", personId: null },
            { name: "Jana", email: "jana@example.test", isSelf: false, status: "tentative", personId: null },
            { name: null, email: "ivo@example.test", isSelf: false, status: "needsAction", personId: null },
            { name: "Delegated", email: null, isSelf: false, status: null, personId: null },
          ],
          canRespond: true,
          canInvite: false,
          canRemove: false,
          recurring: false,
        },
      });
    });

    it("cannot respond when the account organizes the meeting", async () => {
      await syncedAccount(provider(), [
        meeting({ organizer: { email: OWN_ADDRESS, name: "Me", role: null, status: null } }),
      ]);

      const result = await attendanceOf(await eventId("Design review", "2026-11-27"));

      expect(result.body).toMatchObject({ organizer: { isSelf: true }, canRespond: false });
    });

    it("cannot respond when the account is no attendee", async () => {
      const petr = { email: "petr@example.test", name: "Petr", role: "REQ-PARTICIPANT", status: "DECLINED" };
      await syncedAccount(provider(), [meeting({ attendees: [petr] })]);

      const result = await attendanceOf(await eventId("Design review", "2026-11-27"));

      expect(result.body).toMatchObject({ attendees: [{ email: "petr@example.test" }], canRespond: false });
    });

    it("cannot respond in a read-only calendar", async () => {
      await syncedAccount(provider(true), [meeting()]);

      const result = await attendanceOf(await eventId("Design review", "2026-11-27"));

      expect(result.body).toMatchObject({ canRespond: false });
    });

    it("reads a virtual occurrence from the series' override of its day, else from the series", async () => {
      const { series, override } = gymSeries();
      await syncedAccount(provider(), [series, override]);
      const seriesId = await eventId("Gym", "2026-11-26");
      const overrideId = await eventId("Gym", "2026-12-03");

      const overridden = await attendanceOf(`${seriesId}@2026-12-03`);
      const plain = await attendanceOf(`${seriesId}@2026-12-10`);
      const byItem = await attendanceOf(overrideId);

      expect(overridden.body).toMatchObject({ recurring: true, attendees: [{ isSelf: true, status: "declined" }] });
      expect(overridden.body.attendees).toHaveLength(1);
      expect(plain.body.recurring).toBe(true);
      expect(plain.body.attendees).toHaveLength(5);
      expect(plain.body.attendees[0]).toMatchObject({ isSelf: true, status: "accepted" });
      expect(byItem.body).toEqual(overridden.body);
      expect((await attendanceOf(seriesId)).body.recurring).toBe(true);
    });

    it("answers 404 for a day the series does not have", async () => {
      const { series } = gymSeries();
      await syncedAccount(provider(), [series]);
      const seriesId = await eventId("Gym", "2026-11-26");

      await expect(attendanceOf(`${seriesId}@2026-12-04`)).rejects.toBeInstanceOf(NotFoundError);
    });

    it("returns no invitations for an Event outside an account calendar, which the tenant may invite to", async () => {
      const { eventsDatabaseId } = await ids();
      const event = await inTenant(() =>
        createChokePoint(runtime).createItem({
          databaseId: eventsDatabaseId,
          properties: { name: "Lunch", date: "2026-11-27" },
        }),
      );

      expect((await attendanceOf(event.id)).body).toEqual({
        organizer: null,
        attendees: [],
        canRespond: false,
        canInvite: true,
        canRemove: true,
        recurring: false,
      });
    });

    it("answers 404 for an unknown id, a malformed id and another tenant's Event", async () => {
      await syncedAccount(provider(), [meeting()]);
      const id = await eventId("Design review", "2026-11-27");
      const other = await createTestTenant(admin);
      await runInTenant(other, () => seedSystem(runtime));

      await expect(attendanceOf(randomUUID())).rejects.toBeInstanceOf(NotFoundError);
      await expect(attendanceOf("not-an-id")).rejects.toBeInstanceOf(NotFoundError);
      await expect(attendanceOf(id, other)).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe("POST respond", () => {
    it("answers a meeting already answered elsewhere: the invitation is created with no notification", async () => {
      await syncedAccount(provider(), [meeting()]);
      const id = await eventId("Design review", "2026-11-27");
      expect(await invitations()).toEqual([]);

      const result = await respond(id, { response: "declined" });

      expect(result).toEqual({ status: 202, body: { queued: true } });
      const [invitation, ...others] = await invitations();
      expect(others).toEqual([]);
      expect(invitation?.properties).toMatchObject({ status: "declined", kind: "invite", uid: "review-uid" });
      expect(await notificationCount()).toBe(0);
      expect(await respondJobs()).toEqual([
        {
          key: `calendar-invitation-respond:${invitation?.id}`,
          payload: expect.not.objectContaining({ recurrenceId: expect.anything() }),
        },
      ]);
    });

    it("sends nothing for the answer the provider already shows", async () => {
      await syncedAccount(provider(), [meeting()]);

      const result = await respond(await eventId("Design review", "2026-11-27"), { response: "accepted" });

      expect(result).toEqual({ status: 200, body: { queued: false } });
      expect(await respondJobs()).toEqual([]);
      expect((await invitations())[0]?.properties.status).toBe("accepted");
    });

    it("sends an answer again that the invitation holds but the provider no longer shows", async () => {
      const fake = provider();
      const accountId = await syncedAccount(fake, [meeting()]);
      const id = await eventId("Design review", "2026-11-27");
      expect(await respond(id, { response: "accepted" })).toEqual({ status: 200, body: { queued: false } });
      // The account declined in another app since; the invitation still holds the earlier answer.
      const declined = meeting({ etag: '"review-2"' });
      declined.attendees = declined.attendees.map((attendee) =>
        attendee.email === OWN_ADDRESS ? { ...attendee, status: "DECLINED" } : attendee,
      );
      fake.putEvent("work", declined);
      await runInTenant(tenant, () =>
        handleCalendarAccountSyncTask(runtime, { accountItemId: accountId }, { adapters: fake.registry() }),
      );
      expect((await invitations())[0]?.properties.status).toBe("accepted");

      const result = await respond(id, { response: "accepted" });

      expect(result).toEqual({ status: 202, body: { queued: true } });
      expect((await respondJobs()).map((job) => job.payload.response)).toEqual(["accepted"]);
    });

    it("refuses an Event the account cannot answer, with nothing written", async () => {
      await syncedAccount(provider(true), [meeting()]);

      await expect(
        respond(await eventId("Design review", "2026-11-27"), { response: "accepted" }),
      ).rejects.toBeInstanceOf(ConflictError);
      expect(await invitations()).toEqual([]);
      expect(await respondJobs()).toEqual([]);
    });

    it("refuses one occurrence of an Event that is no series, and a malformed body", async () => {
      await syncedAccount(provider(), [meeting()]);
      const id = await eventId("Design review", "2026-11-27");

      await expect(respond(id, { response: "accepted", onlyOccurrence: true })).rejects.toBeInstanceOf(ValidationError);
      await expect(respond(id, { response: "maybe" })).rejects.toBeInstanceOf(ValidationError);
      await expect(respond(id, { response: "accepted", extra: 1 })).rejects.toBeInstanceOf(ValidationError);
      expect(await invitations()).toEqual([]);
      expect(await respondJobs()).toEqual([]);
    });

    it("answers one occurrence through the provider without changing the invitation", async () => {
      const fake = provider();
      const { series } = gymSeries();
      await syncedAccount(fake, [series]);
      const seriesId = await eventId("Gym", "2026-11-26");

      const result = await respond(`${seriesId}@2026-12-10`, { response: "tentative", onlyOccurrence: true });

      expect(result).toEqual({ status: 202, body: { queued: true } });
      const [invitation] = await invitations();
      if (invitation === undefined) throw new Error("expected the series' invitation");
      expect(invitation.properties.status).toBe("accepted");
      const [job, ...others] = await respondJobs();
      expect(others).toEqual([]);
      expect(job?.key).toBe(`calendar-invitation-respond:${invitation.id}:2026-12-10T07:30`);
      expect(job?.payload).toMatchObject({ response: "tentative", recurrenceId: "2026-12-10T07:30" });

      const outcome = await runInTenant(tenant, () =>
        handleCalendarInvitationRespondTask(runtime, job?.payload, { adapters: fake.registry() }),
      );

      expect(outcome).toEqual({ kind: "answered" });
      expect(fake.responses).toEqual([
        {
          remoteId: "gym",
          response: "tentative",
          attendeeEmails: [OWN_ADDRESS],
          occurrence: { recurrenceId: "2026-12-10T07:30", timeZone: "Europe/Prague" },
        },
      ]);
      expect((await invitations())[0]?.properties.status).toBe("accepted");
    });

    it("shows and answers an occurrence set back to its series by its item", async () => {
      const fake = provider();
      const { series, override } = gymSeries();
      const accountItemId = await syncedAccount(fake, [series, override]);
      const seriesId = await eventId("Gym", "2026-11-26");
      const itemId = await eventId("Gym", "2026-12-03");
      fake.deleteEvent("work", override.remoteId);
      await runInTenant(tenant, () =>
        handleCalendarAccountSyncTask(runtime, { accountItemId }, { adapters: fake.registry() }),
      );
      const { eventsDatabaseId } = await ids();
      const item = await inTenant((client) => getItemById(client, eventsDatabaseId, itemId));
      expect(item).toMatchObject({ deletedAt: null, properties: { occurrenceDate: "2026-12-03" } });
      expect(item?.properties.recurrenceId ?? null).toBeNull();

      expect((await attendanceOf(itemId)).body).toEqual((await attendanceOf(`${seriesId}@2026-12-03`)).body);
      expect(await respond(itemId, { response: "tentative", onlyOccurrence: true })).toMatchObject({ status: 202 });
      expect((await respondJobs()).map((job) => job.payload)).toMatchObject([
        { response: "tentative", recurrenceId: "2026-12-03T07:30" },
      ]);
    });

    it("gives up an occurrence's answer without withdrawing the invitation's", async () => {
      const fake = provider();
      const { series } = gymSeries();
      await syncedAccount(fake, [series]);
      const seriesId = await eventId("Gym", "2026-11-26");
      await respond(`${seriesId}@2026-12-10`, { response: "declined", onlyOccurrence: true });
      const [job] = await respondJobs();
      fake.failNextWrite = new Error("provider down");

      const outcome = await runInTenant(tenant, () =>
        handleCalendarInvitationRespondTask(runtime, job?.payload, {
          adapters: fake.registry(),
          isFinalAttempt: true,
        }),
      );

      expect(outcome).toEqual({ kind: "failed", reason: "unexpected" });
      expect((await invitations())[0]?.properties.status).toBe("accepted");
    });
  });
  describe("inviting through the provider", () => {
    const ME = { email: OWN_ADDRESS, name: "Me", role: null, status: null };
    const own = (overrides: Partial<RemoteEvent> = {}) =>
      meeting({
        organizer: ME,
        attendees: [{ ...ORGANIZER, role: "REQ-PARTICIPANT", status: "ACCEPTED" }],
        ...overrides,
      });

    function invitees(id: string, body: unknown) {
      return runInTenant(tenant, () =>
        createChangeEventInviteesRouteHandler(runtime)({ params: { id }, body, identity: { user: { id: userId } } }),
      );
    }

    const changeJobSchema = z.object({ payload: z.record(z.string(), z.unknown()) });

    /** The task payloads of the queued attendee changes, unordered. */
    async function changeJobs() {
      const payloads = await readJobPayloadsByIdentifier(admin, "calendarAttendeesChange");
      return payloads.map((raw) => changeJobSchema.parse(raw).payload);
    }

    async function changeQueues() {
      const { rows } = await admin.query<{ queue_name: string | null }>(
        "SELECT queue_name FROM graphile_worker.jobs WHERE task_identifier = 'calendarAttendeesChange'",
      );
      return rows.map((row) => row.queue_name);
    }

    const syncJobs = () => countJobsByIdentifier(admin, "calendarAccountSync");

    const runChange = (payload: unknown, fake: FakeCalendarProvider, isFinalAttempt = false) =>
      runInTenant(tenant, () =>
        handleCalendarAttendeesChangeTask(runtime, payload, { adapters: fake.registry(), isFinalAttempt }),
      );

    describe("GET rights", () => {
      it("lets the organizer invite and remove", async () => {
        await syncedAccount(provider(), [own()]);

        expect((await attendanceOf(await eventId("Design review", "2026-11-27"))).body).toMatchObject({
          canInvite: true,
          canRemove: true,
          canRespond: false,
        });
      });

      it.each([
        ["a Google guest by default", "gmail_api", {}, true],
        ["a Google guest the organizer refuses", "gmail_api", { guestsCanInviteOthers: false }, false],
        ["a Microsoft guest", "graph_api", {}, true],
        ["a CalDAV guest", "imap", {}, false],
      ] as const)("lets %s invite as the provider does, never remove", async (_name, mode, overrides, canInvite) => {
        await syncedAccount(provider(), [meeting(overrides)], mode);

        expect((await attendanceOf(await eventId("Design review", "2026-11-27"))).body).toMatchObject({
          canInvite,
          canRemove: false,
        });
      });

      it("names the live person of an attendee's address", async () => {
        await syncedAccount(provider(), [meeting()]);
        const { peopleDatabaseId } = await inTenant(async (client) => {
          const { rows } = await client.query<{ id: string }>(
            "SELECT id FROM databases WHERE owner_module_id = 'people' AND system",
          );
          return { peopleDatabaseId: rows[0]?.id ?? "" };
        });
        const petr = await inTenant(() =>
          createChokePoint(runtime).createItem({
            databaseId: peopleDatabaseId,
            properties: { name: "Petr", emails: "petr@example.test" },
          }),
        );
        // The index is kept by a queued People action; written here as that action writes it.
        await inTenant((client) => reindexPersonEmails(client, petr.id, ["petr@example.test"]));

        const { attendees } = (await attendanceOf(await eventId("Design review", "2026-11-27"))).body;

        expect(attendees.map((attendee) => attendee.personId)).toEqual([null, petr.id, null, null, null]);
      });
    });

    describe("POST invitees", () => {
      it("queues the organizer's change for the Event and answers 202", async () => {
        await syncedAccount(provider(), [own()]);
        const id = await eventId("Design review", "2026-11-27");

        const result = await invitees(id, {
          add: [{ email: "Anna@Example.test", name: "Anna" }, { email: "jiri@example.test" }],
          remove: ["olga@example.test"],
        });

        expect(result).toEqual({ status: 202, body: { queued: true } });
        expect(await changeJobs()).toEqual([
          {
            eventItemId: id,
            add: [
              { email: "anna@example.test", name: "Anna" },
              { email: "jiri@example.test", name: null },
            ],
            remove: ["olga@example.test"],
          },
        ]);
        expect(await changeQueues()).toEqual([`calendar-attendees:${id}`]);
      });

      it("queues one occurrence's change for the series, with that occurrence", async () => {
        const { series } = gymSeries();
        await syncedAccount(provider(), [{ ...series, organizer: ME }]);
        const seriesId = await eventId("Gym", "2026-11-26");

        await invitees(`${seriesId}@2026-12-10`, { add: [{ email: "anna@example.test" }], onlyOccurrence: true });
        await invitees(`${seriesId}@2026-12-10`, { add: [{ email: "jiri@example.test" }] });

        const jobs = await changeJobs();
        expect(jobs).toHaveLength(2);
        expect(jobs).toEqual(
          expect.arrayContaining([
            {
              eventItemId: seriesId,
              add: [{ email: "anna@example.test", name: null }],
              remove: [],
              recurrenceId: "2026-12-10T07:30",
            },
            { eventItemId: seriesId, add: [{ email: "jiri@example.test", name: null }], remove: [] },
          ]),
        );
        expect(await changeQueues()).toEqual([`calendar-attendees:${seriesId}`, `calendar-attendees:${seriesId}`]);
      });

      it("refuses a change the account may not make with 409 and queues nothing", async () => {
        await syncedAccount(provider(), [meeting()], "gmail_api");
        const id = await eventId("Design review", "2026-11-27");

        await expect(invitees(id, { remove: ["petr@example.test"] })).rejects.toBeInstanceOf(ConflictError);
        expect(await invitees(id, { add: [{ email: "anna@example.test" }] })).toEqual({
          status: 202,
          body: { queued: true },
        });
        expect(await changeJobs()).toHaveLength(1);
      });

      it("refuses a guest's invitation on CalDAV and one occurrence of an Event that is no series", async () => {
        await syncedAccount(provider(), [meeting()]);
        const id = await eventId("Design review", "2026-11-27");

        await expect(invitees(id, { add: [{ email: "anna@example.test" }] })).rejects.toBeInstanceOf(ConflictError);
        await expect(
          invitees(id, { add: [{ email: "anna@example.test" }], onlyOccurrence: true }),
        ).rejects.toBeInstanceOf(ValidationError);
        await expect(invitees(id, { add: [{ email: "not an address" }] })).rejects.toBeInstanceOf(ValidationError);
        expect(await changeJobs()).toEqual([]);
      });

      it("answers 404 for another tenant's Event like an unknown id", async () => {
        await syncedAccount(provider(), [own()]);
        const id = await eventId("Design review", "2026-11-27");
        const other = await createTestTenant(admin);
        await runInTenant(other, () => seedSystem(runtime));

        const body = { add: [{ email: "anna@example.test" }] };
        await expect(
          runInTenant(other, () =>
            createChangeEventInviteesRouteHandler(runtime)({
              params: { id },
              body,
              identity: { user: { id: userId } },
            }),
          ),
        ).rejects.toBeInstanceOf(NotFoundError);
        await expect(invitees(randomUUID(), body)).rejects.toBeInstanceOf(NotFoundError);
        expect(await changeJobs()).toEqual([]);
      });

      it("refuses the mailbox invitations of people to an Event in an account calendar, and still links them", async () => {
        const accountId = await syncedAccount(provider(), [own()]);
        const id = await eventId("Design review", "2026-11-27");
        const linked = await inTenant(async (client) => {
          const databases = await createChokePoint(runtime).listDatabases();
          const dbOf = (key: string) => databases.find((database) => database.ownerModuleId === key)?.id ?? "";
          const cp = createChokePoint(runtime);
          const me = await cp.createItem({ databaseId: dbOf("people"), properties: { name: "Me" } });
          await setSelfPersonId(client, me.id);
          const petr = await cp.createItem({
            databaseId: dbOf("people"),
            properties: { name: "Petr", emails: "petr@example.test" },
          });
          const people = (await cp.listProperties(dbOf("events"))).find((property) => property.key === "people");
          await cp.createRelation(
            { relationPropertyId: people?.id ?? "", callerItemId: id, targetItemId: petr.id },
            { writerKind: "user" },
          );
          const jana = await cp.createItem({
            databaseId: dbOf("people"),
            properties: { name: "Jana", emails: "jana@example.test" },
          });
          return { petr: petr.id, jana: jana.id };
        });
        const result = linked.petr;

        await expect(
          runInTenant(tenant, () =>
            createInviteEventPersonRouteHandler(runtime)({
              params: { id, personId: result },
              body: { mailboxId: accountId },
              identity: { user: { id: userId, locale: "en" } },
            }),
          ),
        ).rejects.toMatchObject({ status: 409, code: "syncedEvent" });
        const replace = (sendInvites: boolean) =>
          runInTenant(tenant, () =>
            createReplaceEventPeopleRouteHandler(runtime)({
              params: { id },
              body: { people: [{ personId: result }, { personId: linked.jana }], sendInvites, mailboxId: accountId },
              identity: { user: { id: userId, locale: "en" } },
            }),
          );
        await expect(replace(true)).rejects.toMatchObject({ status: 409, code: "syncedEvent" });
        expect((await replace(false)).status).toBe(200);
        expect(await countJobsByIdentifier(admin, CALENDAR_SEND_EVENT_INVITATION_TASK)).toBe(0);
      });
    });

    describe("the provider change", () => {
      it("sends the organizer's change, which the next pass brings back", async () => {
        const fake = provider();
        const accountId = await syncedAccount(fake, [own()]);
        const id = await eventId("Design review", "2026-11-27");
        await invitees(id, { add: [{ email: "anna@example.test", name: "Anna" }] });
        const [payload] = await changeJobs();
        // The pass the account's set-up queued; the change must queue the next one.
        await admin.query("SELECT graphile_worker.remove_job($1)", [calendarAccountSyncJobKey(accountId)]);
        expect(await syncJobs()).toBe(0);

        expect(await runChange(payload, fake)).toEqual({ kind: "changed" });

        expect(fake.attendeeChanges).toEqual([
          {
            remoteId: "review",
            change: {
              add: [{ email: "anna@example.test", name: "Anna" }],
              remove: [],
              ownAddresses: [OWN_ADDRESS],
              asGuest: false,
            },
          },
        ]);
        expect(await syncJobs()).toBe(1);
        await runInTenant(tenant, () =>
          handleCalendarAccountSyncTask(runtime, { accountItemId: accountId }, { adapters: fake.registry() }),
        );
        expect((await attendanceOf(id)).body.attendees).toContainEqual(
          expect.objectContaining({ email: "anna@example.test", status: "needsAction" }),
        );
      });

      it("sends one occurrence's change with the occurrence in the series' zone", async () => {
        const fake = provider();
        const { series } = gymSeries();
        await syncedAccount(fake, [{ ...series, organizer: ME }]);
        const seriesId = await eventId("Gym", "2026-11-26");
        await invitees(`${seriesId}@2026-12-10`, { add: [{ email: "anna@example.test" }], onlyOccurrence: true });
        const [payload] = await changeJobs();

        expect(await runChange(payload, fake)).toEqual({ kind: "changed" });

        expect(fake.attendeeChanges[0]?.change.occurrence).toEqual({
          recurrenceId: "2026-12-10T07:30",
          timeZone: "Europe/Prague",
        });
      });

      it("sends a Google guest's invitation as a guest", async () => {
        const fake = provider();
        await syncedAccount(fake, [meeting()], "gmail_api");
        await invitees(await eventId("Design review", "2026-11-27"), { add: [{ email: "anna@example.test" }] });
        const [payload] = await changeJobs();

        expect(await runChange(payload, fake)).toEqual({ kind: "changed" });
        expect(fake.attendeeChanges[0]?.change.asGuest).toBe(true);
      });

      it("gives up a change the account may no longer make without calling the provider", async () => {
        const fake = provider();
        await syncedAccount(fake, [meeting()]);
        const id = await eventId("Design review", "2026-11-27");

        const outcome = await runChange(
          { eventItemId: id, add: [{ email: "anna@example.test", name: null }], remove: [] },
          fake,
        );

        expect(outcome).toEqual({ kind: "failed", reason: "notAllowed" });
        expect(fake.attendeeChanges).toEqual([]);
      });

      it("gives up a change the provider refuses, and one of an Event it no longer has, at once", async () => {
        const fake = provider();
        await syncedAccount(fake, [own()]);
        const id = await eventId("Design review", "2026-11-27");
        const payload = { eventItemId: id, add: [{ email: "anna@example.test", name: null }], remove: [] };
        fake.failNextWrite = new CalendarSyncWriteUnsupportedError("refused");

        expect(await runChange(payload, fake)).toEqual({ kind: "failed", reason: "unsupported" });

        fake.deleteEvent("work", "review");
        expect(await runChange(payload, fake)).toEqual({ kind: "failed", reason: "eventGone" });
      });

      it("retries a provider failure until the last attempt gives it up", async () => {
        const fake = provider();
        await syncedAccount(fake, [own()]);
        const id = await eventId("Design review", "2026-11-27");
        const payload = { eventItemId: id, add: [{ email: "anna@example.test", name: null }], remove: [] };

        fake.failNextWrite = new Error("provider down");
        await expect(runChange(payload, fake)).rejects.toThrow("provider down");
        fake.failNextWrite = new Error("provider down");
        expect(await runChange(payload, fake, true)).toEqual({ kind: "failed", reason: "unexpected" });
        expect(fake.attendeeChanges).toEqual([]);
      });

      it("waits for an Event that is not at the provider yet", async () => {
        const fake = provider();
        await syncedAccount(fake, [own()]);
        const id = await eventId("Design review", "2026-11-27");
        // The state of an Event created here whose push to the provider is still queued.
        await admin.query("DELETE FROM event_remote_state WHERE event_item_id = $1", [id]);
        const payload = { eventItemId: id, add: [{ email: "anna@example.test", name: null }], remove: [] };

        await expect(runChange(payload, fake)).rejects.toBeInstanceOf(AttendeesChangeEventNotSyncedError);
        expect(await runChange(payload, fake, true)).toEqual({ kind: "failed", reason: "eventNotSynced" });
        expect(fake.attendeeChanges).toEqual([]);
      });
    });
  });
});
