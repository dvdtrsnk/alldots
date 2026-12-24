# Proofs of sp-ae90ef97-aab2-4e3d-b95e-da83b04001ff

The temporary tests that proved the findings of the last isolation pass at `433e73624`. None of them is part of a test suite.
Each states what the code did on that commit, and a comment says what it should do, so a fix turns the marked expectations
around. An implementer takes over the setup and the cases, not the file: the committed test follows the `testing` skill and
names the behavior, not the finding.

| Section | Finding | Where the file ran | Result |
| --- | --- | --- | --- |
| SP-1, SP-2 | A CANCEL to guests invited by e-mail, and a lost answer by e-mail, when a personal Event joins a space Event | `backend/services/alldots-api/src/__tests__/` | 10 of 10 passed |
| MV-1 | A move between own calendars cancels the Event of another space | `backend/packages/data/src/__tests__/` | 11 of 11 passed |
| A-1 | A day trashed after a move deletes a changed meeting unseen | the same | 11 of 11 passed |
| DAY-1 | The first change of a day of a CalDAV series drops its guests | `backend/services/alldots-api/src/__tests__/` | 6 of 6 passed |
| DAY-2 | A pushed day replaces the member's own unread change of it | `backend/packages/data/src/__tests__/` | 10 of 10 passed |

They ran with `vitest.integration.config.ts` on the runtime-role pool, the last time together on 2026-12-24.

Two of the repairs were tried in a copy of the repository. The one of A-1 left 506 of 510 tests of eight suites of bound
calendars passing, and the four that failed are the marked expectations below. The one of DAY-2 is the patch at the end of its
section; with it 966 of 966 tests of 18 calendar suites passed, its own included. Four of the cases of DAY-2 were also run on a copy of `develop` for a
personal calendar, and all four show the same loss there or its control.

## SP-1, SP-2

```ts
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runOnce } from "@alldots/queue";
import { runInTenant } from "@alldots/shared";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import {
  FakeCalendarProvider,
  remoteEvent,
  runAccountSyncPass,
  runQueuedMergeProposalJobs,
  runQueuedPairingJobs,
  syncAccountCalendars,
} from "@alldots/data/testSupport/accountCalendarFixture";
import {
  createSpace,
  createUser,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  provisionTenant,
  setEventInvitationDelivery,
  setInvitationReplyDelivery,
  setSelfPersonId,
  withTransaction,
  type MailTransportFactory,
  type PasswordResetMailer,
  type SpaceInvitationMailer,
} from "@alldots/data";
import { mergeModuleTaskListForAffinity } from "../../../../packages/data/src/moduleTasks.js";
import { handleCalendarEventPushTask } from "../../../../packages/data/src/calendar/sync/eventPushJob.js";
import { handleCalendarAccountCleanupTask } from "../../../../packages/data/src/calendar/sync/calendarAccountCleanupJob.js";
import { createInvitationMail, ics } from "../../../../packages/data/src/calendar/__tests__/invitationMailFixtures.js";
import { setupMailAttachmentWorld } from "../../../../packages/data/src/testSupport/mailAttachmentFixtures.js";
import { createDispatcher } from "../app.js";

// TEMPORARY PROOF. Every act of a person goes over HTTP through the real dispatcher on a runtime-role pool; the mail jobs
// run by graphile-worker with the production handlers; only the mail transport and the calendar provider are fakes.

const PASSWORD = "s3cret-password";
const GUEST = "guest@example.net";
const REQUEST_TASK = "calendarSendEventInvitation";
const REPLY_TASK = "calendarSendInvitationReply";
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const spaceMailer: SpaceInvitationMailer = { async sendSpaceInvitationEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();

const idRow = z.object({ id: z.string() });
const attached = z.object({ spaceId: z.string(), eventId: z.string() });
const offers = z.object({ invitations: z.array(z.object({ id: z.string() })) });
const item = z.object({ id: z.string(), version: z.string(), properties: z.record(z.string(), z.unknown()) });
const people = z.object({
  people: z.array(
    z.object({ personId: z.string(), invitation: z.looseObject({ sentAt: z.string().optional() }).nullable() }),
  ),
});
const errorBody = z.object({ error: z.object({ code: z.string(), details: z.unknown() }) });

interface Sent {
  mailboxId: string;
  to: string[];
  method: string | undefined;
  uid: string | undefined;
  partstat: string | undefined;
}

interface Caller {
  userId: string;
  tenantId: string;
  email: string;
  headers: Record<string, string>;
  fake: FakeCalendarProvider;
  accountId: string;
  work: string;
}

let admin: Pool;
let pool: Pool;
let server: Server;
let baseUrl: string;
let mailIsDown = false;
const sent: Sent[] = [];

const transports: MailTransportFactory = {
  forMailbox: async (mailboxId) => ({
    async send({ raw, envelope }) {
      if (mailIsDown) throw new Error("SMTP is down");
      const text = raw.toString("utf8");
      const encoded = /Content-Type: text\/calendar[\s\S]*?\r\n\r\n([\s\S]*?)\r\n--/i.exec(text);
      const part = encoded?.[1] ?? "";
      const body = (part.includes("BEGIN:VCALENDAR") ? part : Buffer.from(part, "base64").toString("utf8"))
        .replace(/=\r\n/g, "")
        .replace(/=3D/g, "=")
        .replace(/\r\n[ \t]/g, "");
      sent.push({
        mailboxId,
        to: envelope.recipients,
        method: /^METHOD:(\w+)/m.exec(body)?.[1],
        uid: /^UID:(\S+)/m.exec(body)?.[1],
        partstat: /PARTSTAT=([A-Z-]+)/.exec(body)?.[1],
      });
      return {};
    },
  }),
};

const call = (caller: Caller, method: string, path: string, body?: unknown): Promise<Response> =>
  fetch(`${baseUrl}${path}`, {
    method,
    headers: caller.headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function ok(response: Response): Promise<unknown> {
  const body: unknown = await response.json();
  if (response.status >= 300) throw new Error(`${response.status} ${JSON.stringify(body)}`);
  return body;
}

async function databaseId(caller: Caller, moduleId: string): Promise<string> {
  const { rows } = await admin.query(
    "SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = $2 AND system",
    [caller.tenantId, moduleId],
  );
  return idRow.parse(rows[0]).id;
}

const create = async (caller: Caller, moduleId: string, properties: Record<string, unknown>) =>
  item.parse(
    await ok(await call(caller, "POST", `/api/databases/${await databaseId(caller, moduleId)}/items`, { properties })),
  ).id;

const read = async (caller: Caller, id: string) => item.parse(await ok(await call(caller, "GET", `/api/items/${id}`)));

const patch = async (caller: Caller, id: string, properties: Record<string, unknown>) =>
  ok(await call(caller, "PATCH", `/api/items/${id}`, { properties, ifVersion: (await read(caller, id)).version }));

async function newCaller(): Promise<Caller> {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  const email = `${randomUUID()}@example.test`;
  const user = await createUser(admin, { tenantId, email, passwordHash: await hashPassword(PASSWORD), locale: "en" });
  await provisionTenant(pool, tenantId);
  const { token } = await runInTenant(tenantId, () =>
    login(admin, { email, password: PASSWORD, platform: "ios", ip: "127.0.0.1" }),
  );
  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
  const accountId = await syncAccountCalendars(pool, tenantId, user.id, fake);
  const { rows } = await admin.query(
    "SELECT calendar_item_id AS id FROM calendar_remote_state WHERE tenant_id = $1 AND remote_id = 'work'",
    [tenantId],
  );
  const caller: Caller = {
    userId: user.id,
    tenantId,
    email,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    fake,
    accountId,
    work: idRow.parse(rows[0]).id,
  };
  const me = await create(caller, "people", { name: "Me" });
  await runInTenant(tenantId, () => withTransaction(pool, (client) => setSelfPersonId(client, me)));
  return caller;
}

async function joinSpace(owner: Caller, member: Caller, spaceId: string): Promise<void> {
  await ok(await call(owner, "POST", `/api/spaces/${spaceId}/invitations`, { email: member.email, role: "editor" }));
  const offer = offers.parse(await ok(await call(member, "GET", "/api/space-invitations"))).invitations[0];
  await ok(await call(member, "POST", `/api/space-invitations/${offer?.id}/accept`));
}

/** The queued mail jobs run once, those waiting for a retry included. */
async function runMail(task: string): Promise<void> {
  await admin.query(
    `UPDATE graphile_worker._private_jobs SET run_at = now() WHERE task_id = (SELECT id FROM graphile_worker._private_tasks WHERE identifier = $1)`,
    [task],
  );
  const handler = (await mergeModuleTaskListForAffinity({}, moduleRegistry, "api"))[task];
  if (handler === undefined) throw new Error(`No handler of ${task}`);
  await runOnce({ pgPool: admin }, { [task]: handler });
}

const push = (caller: Caller, eventItemId: string) =>
  runInTenant(caller.tenantId, () =>
    handleCalendarEventPushTask(pool, { eventItemId }, { adapters: caller.fake.registry() }),
  );

const pass = (caller: Caller) => runAccountSyncPass(pool, caller.tenantId, caller.accountId, caller.fake);

const personalIdOf = async (caller: Caller, remoteId: string) => {
  const { rows } = await admin.query(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [caller.tenantId, remoteId],
  );
  return idRow.parse(rows[0]).id;
};

const attach = async (caller: Caller, eventId: string, spaceId: string) =>
  attached.parse(
    await ok(
      await call(caller, "POST", `/api/events/${eventId}/attach-to-space`, {
        spaceId,
        projectId: null,
        privateDetails: false,
      }),
    ),
  ).eventId;

const methods = () => sent.map(({ method, to }) => `${method} ${to.join()}`);

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  setEventInvitationDelivery({ pool, transports });
  setInvitationReplyDelivery({ pool, transports });
  server = createServer(
    await createDispatcher(pool, {
      passwordResetMailer: noopMailer,
      spaceInvitationMailer: spaceMailer,
      appBaseUrl: "https://alldots.example.test",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-test-blobs-${randomUUID()}`)),
      maxFileSizeBytes: 10 * 1024 * 1024,
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
  baseUrl = `http://127.0.0.1:${address.port}`;
}, 180_000);

beforeEach(() => {
  sent.length = 0;
  mailIsDown = false;
});

afterAll(async () => {
  setEventInvitationDelivery(null);
  setInvitationReplyDelivery(null);
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  await pool?.end();
});

interface Meeting {
  owner: Caller;
  member: Caller;
  eventId: string;
  uid: string;
  personId: string;
}

/** `member` makes a meeting in a local calendar, invites the guest by e-mail and moves it to their account's calendar. */
async function movedMeeting(options: { requestWaits?: boolean; providerUid?: string } = {}): Promise<Meeting> {
  const [owner, member] = [await newCaller(), await newCaller()];
  const eventId = await create(member, "events", {
    name: "Review",
    date: "2027-01-14",
    timeFrom: "12:00",
    timeTo: "13:00",
  });
  const personId = await create(member, "people", { name: "Guest", emails: GUEST });
  mailIsDown = options.requestWaits === true;
  await ok(
    await call(member, "PUT", `/api/events/${eventId}/people`, {
      people: [{ personId }],
      sendInvites: true,
      mailboxId: member.accountId,
    }),
  );
  await runMail(REQUEST_TASK);
  await ok(await call(member, "PUT", `/api/items/${eventId}/relations/calendar`, { targetItemId: member.work }));
  const { providerUid } = options;
  if (providerUid !== undefined) member.fake.assignIcalUid = () => providerUid;
  expect(await push(member, eventId)).toEqual({ kind: "sent", operation: "create" });
  await pass(member);
  const uid = z.string().parse((await read(member, eventId)).properties.icalUid);
  return { owner, member, eventId, uid, personId };
}

/** The same shared calendar event in the other member's account, as Google or iCloud lists a shared calendar's. */
async function shareFromOther(owner: Caller, uid: string, spaceId: string): Promise<string> {
  const remoteId = `shared-${randomUUID()}`;
  owner.fake.putEvent(
    "work",
    remoteEvent(remoteId, { name: "Review", date: "2027-01-14", timeFrom: "12:00", timeTo: "13:00" }, { icalUid: uid }),
  );
  await pass(owner);
  return attach(owner, await personalIdOf(owner, remoteId), spaceId);
}

const invitationOfGuest = async ({ member, eventId, personId }: Meeting) =>
  people
    .parse(await ok(await call(member, "GET", `/api/events/${eventId}/people`)))
    .people.find((person) => person.personId === personId)?.invitation;

const isGone = async (caller: Caller, id: string) => (await call(caller, "GET", `/api/items/${id}`)).status === 404;

describe("SP-1: a guest invited by e-mail gets a cancellation when the meeting becomes a space's", () => {
  it("control: the move keeps the UID and the invitation, sends no CANCEL, and the guest still gets changes by mail", async () => {
    const meeting = await movedMeeting();
    const { member, eventId, uid } = meeting;
    expect(sent).toEqual([
      { mailboxId: member.accountId, to: [GUEST], method: "REQUEST", uid, partstat: expect.anything() as unknown },
    ]);
    expect(await invitationOfGuest(meeting)).toMatchObject({ email: GUEST, sentAt: expect.any(String) });
    expect(member.fake.event("work", uid).icalUid).toBe(uid);

    await patch(member, eventId, { place: "Room B" });
    await push(member, eventId);
    await pass(member);
    await runMail(REQUEST_TASK);

    expect(methods()).toEqual([`REQUEST ${GUEST}`, `REQUEST ${GUEST}`]);
    expect(await isGone(member, eventId)).toBe(false);
  });

  it("(a) the member's own attach cancels the meeting for the guest, and a later change reaches nobody", async () => {
    const { member, eventId, uid } = await movedMeeting();
    const spaceId = await createSpace(pool, { ownerUserId: member.userId, name: "Family" });

    const spaceEventId = await attach(member, eventId, spaceId);
    await runMail(REQUEST_TASK);

    expect(sent.map(({ method, to, uid: of, mailboxId }) => ({ method, to, of, mailboxId }))).toEqual([
      { method: "REQUEST", to: [GUEST], of: uid, mailboxId: member.accountId },
      { method: "CANCEL", to: [GUEST], of: uid, mailboxId: member.accountId },
    ]);
    // The meeting goes on, at the provider and in the space.
    expect(member.fake.event("work", uid).fields.name).toBe("Review");
    const inSpace = item.parse(await ok(await call(member, "GET", `/api/spaces/${spaceId}/api/items/${spaceEventId}`)));
    expect(inSpace.properties).toMatchObject({ name: "Review", icalUid: uid });
    expect(inSpace.properties.cancelled ?? null).toBeNull();

    await ok(
      await call(member, "PATCH", `/api/spaces/${spaceId}/api/items/${spaceEventId}`, {
        properties: { timeFrom: "15:00", timeTo: "16:00" },
        ifVersion: inSpace.version,
      }),
    );
    await runMail(REQUEST_TASK);
    expect(sent).toHaveLength(2);
  });

  it("(b) another member's attach of the same UID sends the CANCEL from the member's mailbox, who did nothing", async () => {
    const { owner, member, eventId, uid } = await movedMeeting();
    const spaceId = await createSpace(pool, { ownerUserId: owner.userId, name: "Family" });
    await joinSpace(owner, member, spaceId);
    await runQueuedPairingJobs(admin, pool, spaceId);
    await runMail(REQUEST_TASK);
    expect(methods()).toEqual([`REQUEST ${GUEST}`]);

    await shareFromOther(owner, uid, spaceId);
    await runQueuedPairingJobs(admin, pool, spaceId);
    await runMail(REQUEST_TASK);

    expect(await isGone(member, eventId)).toBe(true);
    expect(sent.at(-1)).toMatchObject({ mailboxId: member.accountId, to: [GUEST], method: "CANCEL", uid });
    expect(sent).toHaveLength(2);
    expect(member.fake.event("work", uid).fields.name).toBe("Review");
  });

  it("(b) the member's joining of a space that has the event sends the CANCEL too", async () => {
    const { owner, member, eventId, uid } = await movedMeeting();
    const spaceId = await createSpace(pool, { ownerUserId: owner.userId, name: "Family" });
    await shareFromOther(owner, uid, spaceId);
    await runQueuedPairingJobs(admin, pool, spaceId);
    expect(await isGone(member, eventId)).toBe(false);

    await joinSpace(owner, member, spaceId);
    await runQueuedPairingJobs(admin, pool, spaceId);
    await runMail(REQUEST_TASK);

    expect(await isGone(member, eventId)).toBe(true);
    expect(methods()).toEqual([`REQUEST ${GUEST}`, `CANCEL ${GUEST}`]);
  });

  it("(c) an accepted merge sends the CANCEL", async () => {
    const { owner, member, eventId } = await movedMeeting({ providerUid: "given-by-provider" });
    const spaceId = await createSpace(pool, { ownerUserId: owner.userId, name: "Family" });
    await joinSpace(owner, member, spaceId);
    await shareFromOther(owner, "another-uid@provider.example", spaceId);
    await runQueuedPairingJobs(admin, pool, spaceId);
    const [proposal] = z
      .array(idRow)
      .parse(await ok(await call(member, "GET", `/api/events/${eventId}/merge-proposals`)));
    await ok(await call(member, "POST", `/api/calendar/merge-proposals/${proposal?.id}/accept`));
    await runMail(REQUEST_TASK);

    expect(methods()).toEqual([`REQUEST ${GUEST}`, `CANCEL ${GUEST}`]);
  });

  it("a REQUEST that still waits is never sent: the guest gets a CANCEL of a meeting they never heard of", async () => {
    const meeting = await movedMeeting({ requestWaits: true });
    const { member, eventId } = meeting;
    expect((await invitationOfGuest(meeting))?.sentAt).toBeUndefined();
    const spaceId = await createSpace(pool, { ownerUserId: member.userId, name: "Family" });
    await attach(member, eventId, spaceId);

    mailIsDown = false;
    await runMail(REQUEST_TASK);

    expect(methods()).toEqual([`CANCEL ${GUEST}`]);
  });

  it("control: the waiting REQUEST of a meeting that is not shared arrives", async () => {
    await movedMeeting({ requestWaits: true });
    mailIsDown = false;
    await runMail(REQUEST_TASK);
    expect(methods()).toEqual([`REQUEST ${GUEST}`]);
  });

  it("as on develop, without a space: switching the account's Calendars off cancels the meeting for the guest as well", async () => {
    const { member } = await movedMeeting();
    await patch(member, member.accountId, { calendarsEnabled: false });
    await runInTenant(member.tenantId, () =>
      handleCalendarAccountCleanupTask(pool, { accountItemId: member.accountId }),
    );
    await runMail(REQUEST_TASK);
    expect(methods()).toEqual([`REQUEST ${GUEST}`, `CANCEL ${GUEST}`]);
  });
});

describe("SP-2: an answer by e-mail that still waits is lost with an accepted merge", () => {
  /** The member answers an invitation of their mail-only mailbox into the account's calendar while SMTP is down. */
  async function answered() {
    const [owner, member] = [await newCaller(), await newCaller()];
    const mail = createInvitationMail(pool);
    const world = await setupMailAttachmentWorld(pool, member.tenantId);
    await mail.deliver(
      world,
      `<${randomUUID()}@example.test>`,
      ics({ uid: "review@boss.example", dtStart: "DTSTART:20270114T110000Z", dtEnd: "DTEND:20270114T120000Z" }),
    );
    const { rows } = await admin.query("SELECT id FROM items WHERE database_id = $1", [
      await databaseId(member, "invitations"),
    ]);
    const invitationId = idRow.parse(rows[0]).id;
    mailIsDown = true;
    await ok(
      await call(member, "POST", `/api/calendar/invitations/${invitationId}/respond`, {
        response: "accepted",
        calendarId: member.work,
      }),
    );
    await runMail(REPLY_TASK);
    const { rows: events } = await admin.query(
      "SELECT id FROM items WHERE database_id = $1 AND properties->>'name' = 'Sprint review'",
      [await databaseId(member, "events")],
    );
    const eventId = idRow.parse(events[0]).id;
    expect(await push(member, eventId)).toEqual({ kind: "sent", operation: "create" });
    const spaceId = await createSpace(pool, { ownerUserId: owner.userId, name: "Team" });
    await joinSpace(owner, member, spaceId);
    const { date, timeFrom, timeTo } = z
      .object({ date: z.string(), timeFrom: z.string(), timeTo: z.string() })
      .parse((await read(member, eventId)).properties);
    owner.fake.putEvent(
      "work",
      remoteEvent("review", { name: "Sprint review", date, timeFrom, timeTo }, { icalUid: "review@boss.example" }),
    );
    await pass(owner);
    const spaceEventId = await attach(owner, await personalIdOf(owner, "review"), spaceId);
    await runQueuedPairingJobs(admin, pool, spaceId);
    await runQueuedMergeProposalJobs(admin, pool, member.tenantId);
    const [proposal] = z
      .array(idRow)
      .parse(await ok(await call(member, "GET", `/api/events/${eventId}/merge-proposals`)));
    return { member, eventId, invitationId, spaceId, spaceEventId, proposalId: proposal?.id ?? "none" };
  }

  const waiting = async () =>
    (
      await admin.query("SELECT attempts, max_attempts FROM graphile_worker.jobs WHERE task_identifier = $1", [
        REPLY_TASK,
      ])
    ).rows;

  it("the space shows `accepted`, and the organizer never gets the answer", async () => {
    const { member, eventId, invitationId, spaceId, spaceEventId, proposalId } = await answered();
    expect(await waiting()).toEqual([{ attempts: 1, max_attempts: 25 }]);

    await ok(await call(member, "POST", `/api/calendar/merge-proposals/${proposalId}/accept`));
    mailIsDown = false;
    await runMail(REPLY_TASK);

    expect(sent).toEqual([]);
    expect(await waiting()).toEqual([]);
    for (const id of [eventId, invitationId]) expect(await isGone(member, id)).toBe(true);
    const inSpace = item.parse(await ok(await call(member, "GET", `/api/spaces/${spaceId}/api/items/${spaceEventId}`)));
    expect(inSpace.properties.response).toBe("accepted");
  });

  it("control: without the merge the retry brings it, and the attach refuses the Event as an invitation", async () => {
    const { member, eventId, spaceId, proposalId } = await answered();
    const refused = await call(member, "POST", `/api/events/${eventId}/attach-to-space`, {
      spaceId,
      projectId: null,
      privateDetails: false,
    });
    expect([refused.status, errorBody.parse(await refused.json()).error]).toMatchObject([
      409,
      { code: "event_not_attachable", details: { reason: "invitation" } },
    ]);
    mailIsDown = false;
    await runMail(REPLY_TASK);
    expect(sent).toMatchObject([
      { method: "REPLY", to: ["olga@example.test"], uid: "review@boss.example", partstat: "ACCEPTED" },
    ]);

    await ok(await call(member, "POST", `/api/calendar/merge-proposals/${proposalId}/accept`));
    expect(sent).toHaveLength(1);
  });
});
```

## MV-1

```ts
import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runAsSystem } from "@alldots/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { withTransaction } from "../db/pool.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import {
  remoteEvent,
  runAccountSyncPass,
  runQueuedMergeProposalJobs,
  runQueuedPairingJobs,
} from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// MV-1: a move between the source member's own calendars while an Event with the same UID is in another space of theirs.
// The cases state the behavior as it is, but those of the sketched fix, which is a stand-in for the lookup.

const mocks = vi.hoisted((): { prefersOwnBinding: boolean; admin: Pool | null } => ({
  prefersOwnBinding: false,
  admin: null,
}));

vi.mock("../calendar/sync/boundEventPairing.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventPairing.js")>();
  return {
    ...original,
    findSpaceEventsByUid: async (...args: Parameters<typeof original.findSpaceEventsByUid>) => {
      const found = await original.findSpaceEventsByUid(...args);
      if (!mocks.prefersOwnBinding || mocks.admin === null) return found;
      const [pool, userId, lookups] = args;
      for (const { uid } of lookups) {
        const matches = await original.listSpaceEventsInEverySpace(pool, userId, [uid]);
        const { rows } = await mocks.admin.query<{ event_id: string }>(
          `SELECT event_id FROM space_event_bindings
            WHERE user_id = $1 AND state = 'active' AND event_id = ANY($2::uuid[])
            ORDER BY (role = 'sourceOfTruth') DESC, created_at, id LIMIT 1`,
          [userId, matches.map(({ eventId }) => eventId)],
        );
        const own = matches.find(({ eventId }) => eventId === rows[0]?.event_id);
        if (own !== undefined) found.set(uid, own);
      }
      return found;
    },
  };
});

pinServerDay("2026-12-01");

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;

const lunch = (remoteId: string, fields: Partial<Parameters<typeof remoteEvent>[1]> = {}, etag = remoteId) =>
  remoteEvent(
    remoteId,
    {
      name: "Lunch",
      date: "2026-12-10",
      timeFrom: "12:00",
      timeTo: "13:00",
      timeZone: "Europe/Prague",
      ...fields,
    },
    { icalUid: "lunch@provider.example", etag: `"${etag}"` },
  );

type MembershipOrder = "other space first" | "shared space first";

/**
 * M (`a` of `shared`) is an editor of two spaces; `other` is that of C (its `b`), who is in no space of M's but this.
 * `order` says which membership of M is older.
 */
async function twoSpaces(order: MembershipOrder) {
  const older = await worlds.newWorld();
  const newer = await worlds.newWorld();
  const member = older.a;
  await runAsSystem("test", () =>
    withTransaction(pool, (client) => activateMembership(client, newer.space, member.userId, "editor")),
  );
  const joined: BoundWorld = { ...newer, a: member };
  return order === "other space first" ? { other: older, shared: joined } : { other: joined, shared: older };
}

/** M shares the event of `work` with `shared`, whose `b` follows it; then C shares a copy of the same UID with `other`. */
async function sharedInBoth(order: MembershipOrder) {
  const { other, shared } = await twoSpaces(order);
  const eventId = await worlds.attachRemote(shared, shared.a, lunch("lunch"));
  await runQueuedPairingJobs(admin, pool, shared.space);
  shared.b.fake.putEvent("work", lunch("lunch-b"));
  await worlds.pass(shared.b);
  const otherEventId = await worlds.attachRemote(other, other.b, lunch("lunch-c"));
  await runQueuedPairingJobs(admin, pool, other.space);
  return { other, shared, eventId, otherEventId };
}

const brief = async (world: BoundWorld, eventId: string) =>
  (await worlds.bindings(world, eventId)).map(({ who, calendar, role, state }) => `${who} ${calendar} ${role} ${state}`);

const isCancelled = async (eventId: string) => (await worlds.stored(eventId)).properties.cancelled === true;

/** Everything that could still heal: every event listed again by everyone, with the jobs this queues. */
async function settle(spaces: readonly BoundWorld[], people: readonly Person[]): Promise<void> {
  for (let round = 0; round < 2; round += 1) {
    for (const person of people) {
      await worlds.forgetCursors(person);
      await runAccountSyncPass(pool, person.tenantId, person.accountId, person.fake);
      await runQueuedMergeProposalJobs(admin, pool, person.tenantId);
    }
    for (const { space } of spaces) await runQueuedPairingJobs(admin, pool, space);
  }
}

beforeAll(async () => {
  admin = getTestPool();
  mocks.admin = admin;
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});

beforeEach(() => {
  mocks.prefersOwnBinding = false;
});

afterAll(async () => {
  await pool.end();
});

const WAYS = [
  { way: "in one pass", listedEarlier: false },
  { way: "with the new copy listed in an earlier pass", listedEarlier: true },
];

async function move(member: Person, listedEarlier: boolean): Promise<void> {
  member.fake.putEvent("other", lunch("moved"));
  if (listedEarlier) await worlds.pass(member);
  member.fake.deleteEvent("work", "lunch");
  await worlds.pass(member);
}

const CANCELLED = ["a work sourceOfTruth ended", "b work observer ended"];
const MOVED = ["a work sourceOfTruth ended", "b work observer active", "a other sourceOfTruth active"];

describe("the source member moves the event while another space of theirs has an Event with its UID", () => {
  it.each(WAYS)("DEFECT: cancels it for the space when the other membership is older, $way", async ({ listedEarlier }) => {
    const { other, shared, eventId, otherEventId } = await sharedInBoth("other space first");
    expect(await brief(shared, eventId)).toEqual(["a work sourceOfTruth active", "b work observer active"]);
    expect(await brief(other, otherEventId)).toEqual(["b work sourceOfTruth active"]);

    await move(shared.a, listedEarlier);

    expect(await isCancelled(eventId)).toBe(true);
    expect(await brief(shared, eventId)).toEqual(CANCELLED);
    expect(await brief(other, otherEventId)).toEqual(["b work sourceOfTruth active", "a other observer active"]);

    // Nothing heals, and M has no personal Event left to share again.
    await settle([shared, other], [shared.a, shared.b, other.b]);
    expect(await isCancelled(eventId)).toBe(true);
    expect((await brief(shared, eventId)).filter((binding) => binding.endsWith(" active"))).toEqual([]);
    expect(await worlds.personalEventCount(shared.a, "Lunch")).toBe(0);
    expect(shared.a.fake.events("other").map(({ remoteId }) => remoteId)).toEqual(["moved"]);
  });

  it.each([{ open: true }, { open: false }])(
    "DEFECT: M's later change goes to the other space while its source's switch is on: $open",
    async ({ open }) => {
      const { other, shared, eventId, otherEventId } = await sharedInBoth("other space first");
      await worlds.writeThrough(other, other.b, open);
      await move(shared.a, false);
      shared.a.fake.putEvent("other", lunch("moved", { place: "Roof" }, "moved-2"));
      await worlds.pass(shared.a);
      expect((await worlds.stored(eventId)).properties.place ?? null).toBeNull();
      expect((await worlds.stored(otherEventId)).properties.place ?? null).toBe(open ? "Roof" : null);
    },
  );

  it.each(WAYS)("control: moves the binding when the shared space's membership is older, $way", async ({ listedEarlier }) => {
    const { other, shared, eventId, otherEventId } = await sharedInBoth("shared space first");
    await move(shared.a, listedEarlier);
    expect(await isCancelled(eventId)).toBe(false);
    expect(await brief(shared, eventId)).toEqual(MOVED);
    expect(await brief(other, otherEventId)).toEqual(["b work sourceOfTruth active"]);
  });

  it("control: moves the binding when the other space has no Event with the UID", async () => {
    const { shared } = await twoSpaces("other space first");
    const eventId = await worlds.attachRemote(shared, shared.a, lunch("lunch"));
    shared.b.fake.putEvent("work", lunch("lunch-b"));
    await worlds.pass(shared.b);
    await move(shared.a, false);
    expect(await isCancelled(eventId)).toBe(false);
    expect(await brief(shared, eventId)).toEqual(MOVED);
  });

  it("control: a deletion with no new copy cancels it, whoever follows it", async () => {
    const { shared, eventId } = await sharedInBoth("other space first");
    shared.a.fake.deleteEvent("work", "lunch");
    await worlds.pass(shared.a);
    expect(await isCancelled(eventId)).toBe(true);
    expect(await brief(shared, eventId)).toEqual(CANCELLED);
  });

  it("control: an event made anew in the same calendar takes the binding over", async () => {
    const { shared, eventId } = await sharedInBoth("other space first");
    shared.a.fake.deleteEvent("work", "lunch");
    shared.a.fake.putEvent("work", lunch("anew"));
    await worlds.pass(shared.a);
    expect(await isCancelled(eventId)).toBe(false);
    expect(await brief(shared, eventId)).toEqual(["a work sourceOfTruth active", "b work observer active"]);
  });

  it.each(WAYS)("SKETCHED FIX: the member's own source wins over the older membership, $way", async ({ listedEarlier }) => {
    const { other, shared, eventId, otherEventId } = await sharedInBoth("other space first");
    mocks.prefersOwnBinding = true;
    await move(shared.a, listedEarlier);
    expect(await isCancelled(eventId)).toBe(false);
    expect(await brief(shared, eventId)).toEqual(MOVED);
    expect(await brief(other, otherEventId)).toEqual(["b work sourceOfTruth active"]);
  });
});
```

## A-1

```ts
import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { CalendarSyncReauthorizationRequiredError } from "../calendar/sync/adapter.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// Proof of candidate A-1: what a waiting trash of a day does to the exception a pass brings for that day, once the
// source moved between the member's own calendars. The tests assert the behavior as it is.

pinServerDay("2026-12-01");

const UID = { icalUid: "weekly@provider.example" };
const [DAY, NEXT_DAY] = ["2026-12-09", "2026-12-10"] as const;
const FRIENDS_TIME = { date: NEXT_DAY, timeFrom: "16:00", timeTo: "17:00", place: "Roof" };

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});

afterAll(async () => {
  await pool.end();
});

interface Stage {
  world: BoundWorld;
  seriesId: string;
  calendar: "work" | "other";
  remoteId: string;
}

/** `a`'s weekly series in the space, `b` may write through it; `moved`: `a` moved it to another calendar long ago. */
async function stageSeries(moved: boolean): Promise<Stage> {
  const world = await worlds.newWorld();
  const { a } = world;
  const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, UID));
  await worlds.writeThrough(world, a, true);
  if (!moved) return { world, seriesId, calendar: "work", remoteId: "weekly" };
  a.fake.putEvent("other", weekly("moved", {}, UID));
  a.fake.deleteEvent("work", "weekly");
  await worlds.pass(a);
  // The move is long over: later passes, a full listing included, find nothing to do.
  await worlds.pass(a);
  await worlds.forgetCursors(a);
  await worlds.pass(a);
  const active = (await worlds.bindings(world, seriesId)).filter(({ state }) => state === "active");
  expect(active).toMatchObject([{ who: "a", calendar: "other", role: "sourceOfTruth" }]);
  return { world, seriesId, calendar: "other", remoteId: "moved" };
}

/**
 * The provider moves the day's meeting to the next day. `sharesVersion`: the days are part of the series' resource, as
 * on CalDAV, so the series gets another ETag and no other change.
 */
function changeAtProvider({ world: { a }, calendar, remoteId }: Stage, sharesVersion: boolean): void {
  if (sharesVersion) {
    a.fake.putEvent(calendar, { ...a.fake.event(calendar, remoteId), etag: `"${randomUUID()}"` });
  }
  a.fake.putEvent(calendar, exceptionOf(remoteId, DAY, FRIENDS_TIME, UID));
}

const meetingAtProvider = ({ world: { a }, calendar, remoteId }: Stage) =>
  a.fake.events(calendar).find((event) => event.remoteId === `${remoteId}-${DAY}`)?.fields ?? null;

const shown = async ({ world }: Stage): Promise<string[]> =>
  (await worlds.timeline(world, world.owner, "2026-12-08", "2026-12-15")).map(
    (entry) => `${entry.date} ${entry.timeFrom ?? "-"}`,
  );

const pushStatus = async ({ world }: Stage, itemId: string) =>
  (await worlds.pushes(world)).find(({ event_item_id: id }) => id === itemId)?.status;

async function notices(world: BoundWorld): Promise<number> {
  const { rows } = await admin.query(
    "SELECT count(*)::int AS n FROM notifications WHERE kind = 'calendar_change_overwritten' AND tenant_id = ANY($1)",
    [[world.space, world.a.tenantId, world.b.tenantId, world.owner.tenantId]],
  );
  return z.object({ n: z.number() }).parse(rows[0]).n;
}

async function hasRecord({ world: { a }, remoteId }: Stage): Promise<boolean> {
  const { rows } = await admin.query(
    "SELECT base_snapshot ? 'pairedCopy' AS held FROM bound_event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [a.tenantId, remoteId],
  );
  return z.object({ held: z.boolean() }).parse(rows[0]).held;
}

/** The two ways the push of the trash waits until the pass brings the exception. */
const WAITS = [
  { wait: "the day shares the series' version (CalDAV)", sharesVersion: true, code: "seriesChanged" },
  { wait: "the sign-in expired (any provider)", sharesVersion: false, code: "reauthorizationRequired" },
];

async function trashAndMeet(stage: Stage, by: "a" | "b", { sharesVersion, code }: (typeof WAITS)[number]) {
  const { world, seriesId } = stage;
  const writer = world[by];
  const { item } = await worlds.openOccurrence(world, writer, seriesId, DAY);
  changeAtProvider(stage, sharesVersion);
  await worlds.trash(world, writer, item.id);
  if (!sharesVersion) world.a.fake.failNextWrite = new CalendarSyncReauthorizationRequiredError();
  expect(await worlds.push(world, world.a, item.id)).toEqual({ kind: "waiting", code });
  await worlds.pass(world.a);
  return { itemId: item.id, result: await worlds.push(world, world.a, item.id) };
}

describe.each(WAITS)("a trashed day whose push waits because $wait", (wait) => {
  it.each(["a", "b"] as const)(
    "DEFECT: after a move, the trash by %s deletes the meeting the provider moved, and tells nobody",
    async (by) => {
      const stage = await stageSeries(true);
      expect(await hasRecord(stage)).toBe(true);
      const { itemId, result } = await trashAndMeet(stage, by, wait);

      expect(result).toEqual({ kind: "sent", operation: "delete" });
      expect(meetingAtProvider(stage)).toBeNull();
      await worlds.pass(stage.world.a);
      expect(await shown(stage)).toEqual([]);
      expect(await worlds.occurrencesOf(stage.seriesId)).toEqual([]);
      expect(await pushStatus(stage, itemId)).toBe("sent");
      expect(await notices(stage.world)).toBe(0);
      // Nothing the space keeps knows the new time.
      expect((await worlds.stored(itemId)).properties).toMatchObject({ date: DAY, timeFrom: "09:00", place: "Room A" });
    },
  );

  it.each([
    { title: "without a move", moved: false },
    { title: "after a move and a later version of the series", moved: true },
  ])("CONTROL: $title the meeting stays, as an Event of its own", async ({ moved }) => {
    const stage = await stageSeries(moved);
    if (moved) {
      await worlds.edit(stage.world, stage.world.b, stage.seriesId, { name: "Renamed" });
      expect(await worlds.push(stage.world, stage.world.a, stage.seriesId)).toMatchObject({ kind: "sent" });
    }
    expect(await hasRecord(stage)).toBe(false);
    const { itemId, result } = await trashAndMeet(stage, "b", wait);

    expect(result).toEqual({ kind: "conflict" });
    expect(meetingAtProvider(stage)).toMatchObject(FRIENDS_TIME);
    expect(await shown(stage)).toEqual([`${NEXT_DAY} 16:00`]);
    expect(await pushStatus(stage, itemId)).toBe("conflict");
  });
});

it.each([{ moved: false }, { moved: true }])(
  "CONTROL: a push that does not wait leaves the moved meeting where a day has a version of its own, moved: $moved",
  async ({ moved }) => {
    const stage = await stageSeries(moved);
    const { world, seriesId } = stage;
    const { item } = await worlds.openOccurrence(world, world.b, seriesId, DAY);
    changeAtProvider(stage, false);
    await worlds.trash(world, world.b, item.id);
    expect(await worlds.push(world, world.a, item.id)).toEqual({ kind: "sent", operation: "delete" });
    await worlds.pass(world.a);

    expect(meetingAtProvider(stage)).toMatchObject(FRIENDS_TIME);
    expect(await shown(stage)).toEqual([`${NEXT_DAY} 16:00`]);
  },
);

it("DESIGN: the trash of a day that was the provider's exception already deletes a newer version of it", async () => {
  const stage = await stageSeries(false);
  const { world, seriesId } = stage;
  world.a.fake.putEvent("work", exceptionOf("weekly", DAY, {}, UID));
  await worlds.pass(world.a);
  const [item] = await worlds.occurrencesOf(seriesId);
  if (item === undefined) throw new Error("The series has no occurrence item");
  changeAtProvider(stage, false);
  await worlds.trash(world, world.b, item.id);
  expect(await worlds.push(world, world.a, item.id)).toEqual({ kind: "sent", operation: "delete" });
  expect(meetingAtProvider(stage)).toBeNull();
  expect(await notices(world)).toBe(0);
});
```

## DAY-1

```ts
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import { syncAccountCalendars } from "@alldots/data/testSupport/accountCalendarFixture";
import {
  createSpace,
  createUser,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  provisionTenant,
  type PasswordResetMailer,
  type SpaceInvitationMailer,
} from "@alldots/data";
import type { CalendarSyncAdapterRegistry } from "../../../../packages/data/src/calendar/sync/adapter.js";
import { createCalDavAdapter } from "../../../../packages/data/src/calendar/sync/adapters/caldav/caldavAdapter.js";
import {
  parseCalendarResource,
  setAttendeeParticipation,
  updateResource,
} from "../../../../packages/data/src/calendar/sync/adapters/caldav/caldavIcal.js";
import { handleCalendarBoundEventPushTask } from "../../../../packages/data/src/calendar/sync/boundEventPushJob.js";
import { handleCalendarAccountSyncTask } from "../../../../packages/data/src/calendar/sync/calendarAccountSyncJob.js";
import { handleCalendarEventPushTask } from "../../../../packages/data/src/calendar/sync/eventPushJob.js";
import { allowLoopbackOutboundForTests } from "../../../../packages/data/src/net/outboundAddressPolicy.js";
import { FakeCalDavServer } from "../../../../packages/data/src/testSupport/fakeCalDavServer.js";
import { createDispatcher } from "../app.js";

// DAY-1: the first change of one day of a CalDAV series is written as a bare VEVENT, without the series' guests. The
// people act over HTTP on the runtime role pool; the jobs run against the in-process CalDAV server.

const PASSWORD = "s3cret-password";
const LOGIN = { username: "me@example.test", password: "s3cret" };
const DAY = "2026-12-09";
const START = `${DAY}T09:00`;
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const spaceMailer: SpaceInvitationMailer = { async sendSpaceInvitationEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();

/** The account organizes the series; `GUEST` is invited. */
const GUEST = "ATTENDEE;CN=Guest;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED:mailto:guest@example.test";
const PEOPLE = [
  "ORGANIZER;CN=Me:mailto:me@example.test",
  "ATTENDEE;CN=Me;PARTSTAT=ACCEPTED:mailto:me@example.test",
  GUEST,
];
const KEPT = ["SEQUENCE:3", "CLASS:PRIVATE", "X-CUSTOM-FLAG:kept"];
const ALARMS = [
  "BEGIN:VALARM",
  "ACTION:DISPLAY",
  "DESCRIPTION:Weekly",
  "TRIGGER:-PT15M",
  "END:VALARM",
  "BEGIN:VALARM",
  "ACTION:DISPLAY",
  "DESCRIPTION:Weekly",
  "TRIGGER:-PT1H",
  "END:VALARM",
];
const MASTER = [
  "BEGIN:VEVENT",
  "UID:weekly-uid",
  "DTSTAMP:20261101T080000Z",
  "SUMMARY:Weekly",
  "DTSTART;TZID=Europe/Prague:20261202T090000",
  "DTEND;TZID=Europe/Prague:20261202T093000",
  "RRULE:FREQ=WEEKLY;BYDAY=WE",
  "EXDATE;TZID=Europe/Prague:20261223T090000",
  "LOCATION:Room A",
  ...PEOPLE,
  ...KEPT,
  ...ALARMS,
  "END:VEVENT",
];
/** The provider's own exception of `DAY`, with the guests, as a calendar client writes it. */
const OVERRIDE = [
  "BEGIN:VEVENT",
  "UID:weekly-uid",
  "DTSTAMP:20261101T080000Z",
  "RECURRENCE-ID;TZID=Europe/Prague:20261209T090000",
  "SUMMARY:Weekly",
  "DTSTART;TZID=Europe/Prague:20261209T100000",
  "DTEND;TZID=Europe/Prague:20261209T103000",
  "LOCATION:Room A",
  ...PEOPLE,
  ...KEPT,
  "END:VEVENT",
];
const resource = (...vevents: string[][]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//Calendar//EN", ...vevents.flat(), "END:VCALENDAR", ""].join(
    "\r\n",
  );

const idRow = z.object({ id: z.string() });
const itemBody = z.object({ id: z.string(), version: z.string() });
const attachedBody = z.object({ eventId: z.string() });
const attendanceBody = z.object({
  organizer: z.object({ email: z.string().nullable() }).nullable(),
  attendees: z.array(z.object({ email: z.string().nullable() })),
});
const snapshotRow = z.object({
  snapshot: z.object({ organizer: z.unknown(), attendees: z.array(z.object({ email: z.string() })) }),
});

interface Caller {
  userId: string;
  tenantId: string;
  headers: Record<string, string>;
}

let adminPool: Pool;
let pool: Pool;
let api: Server;
let baseUrl: string;
let caldav: FakeCalDavServer;
let restorePolicy: () => void;

const call = (caller: Caller, method: string, path: string, body?: unknown): Promise<Response> =>
  fetch(`${baseUrl}${path}`, {
    method,
    headers: caller.headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function answered(response: Response, status: number): Promise<unknown> {
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}

async function newCaller(): Promise<Caller> {
  const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
  const email = `${randomUUID()}@example.test`;
  const user = await createUser(adminPool, {
    tenantId,
    email,
    passwordHash: await hashPassword(PASSWORD),
    locale: "en",
  });
  await provisionTenant(pool, tenantId);
  const { token } = await runInTenant(tenantId, () =>
    login(adminPool, { email, password: PASSWORD, platform: "ios", ip: "127.0.0.1" }),
  );
  return {
    userId: user.id,
    tenantId,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  };
}

const adapters: CalendarSyncAdapterRegistry = {
  imap: (account) =>
    createCalDavAdapter({
      ...account,
      serverSettings: { username: LOGIN.username, caldavUrl: `${caldav.origin}/.well-known/caldav` },
    }),
};

/** The VEVENTs the server holds, unfolded, as lines: the series first, then the overrides. */
function vevents(): string[][] {
  const text = caldav.resource("work", "weekly.ics")?.text.replace(/\r\n[ \t]/g, "") ?? "";
  return [...text.matchAll(/BEGIN:VEVENT\r\n(.*?)END:VEVENT/gs)].map(([, body = ""]) => body.trimEnd().split("\r\n"));
}

const linesOf = (vevent: string[] | undefined, ...names: string[]): string[] =>
  (vevent ?? []).filter((line) => names.some((name) => line.startsWith(`${name}:`) || line.startsWith(`${name};`)));
const guestsOf = (vevent: string[] | undefined) => linesOf(vevent, "ORGANIZER", "ATTENDEE").sort();
const triggersOf = (vevent: string[] | undefined) => linesOf(vevent, "TRIGGER");

/** A member whose CalDAV calendar has the series, their account and the personal series. */
async function newOwner(...events: string[][]) {
  caldav.putResource("work", "weekly.ics", resource(...events));
  const owner = await newCaller();
  const accountId = await syncAccountCalendars(pool, owner.tenantId, owner.userId, { registry: () => adapters });
  const pass = () =>
    runInTenant(owner.tenantId, () => handleCalendarAccountSyncTask(pool, { accountItemId: accountId }, { adapters }));
  const { rows } = await adminPool.query(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = 'weekly-uid'",
    [owner.tenantId],
  );
  return { owner, pass, personalSeriesId: idRow.parse(rows[0]).id };
}

/** The series attached to a space by its owner, whose switch is on, and an editor who joined over HTTP. */
async function newSpaceWorld(...events: string[][]) {
  const { owner, pass, personalSeriesId } = await newOwner(...events);
  const editor = await newCaller();
  const space = await createSpace(pool, { ownerUserId: owner.userId, name: "Family" });
  const { rows } = await adminPool.query("SELECT email FROM users WHERE id = $1", [editor.userId]);
  const { email } = z.object({ email: z.string() }).parse(rows[0]);
  expect((await call(owner, "POST", `/api/spaces/${space}/invitations`, { email, role: "editor" })).status).toBe(202);
  const { invitations } = z
    .object({ invitations: z.array(idRow) })
    .parse(await (await call(editor, "GET", "/api/space-invitations")).json());
  expect((await call(editor, "POST", `/api/space-invitations/${invitations[0]?.id}/accept`)).status).toBe(200);
  const { eventId: seriesId } = attachedBody.parse(
    await answered(
      await call(owner, "POST", `/api/events/${personalSeriesId}/attach-to-space`, {
        spaceId: space,
        projectId: null,
        privateDetails: false,
      }),
      200,
    ),
  );
  await answered(
    await call(owner, "PUT", `/api/spaces/${space}/api/calendar/write-through`, { writeThrough: true }),
    200,
  );
  const push = (eventItemId: string) =>
    runInTenant(space, () => handleCalendarBoundEventPushTask(pool, { eventItemId }, { adapters }));
  const openDay = async () =>
    itemBody.parse(
      await (
        await call(editor, "POST", `/api/spaces/${space}/api/events/series/${seriesId}/occurrences/${DAY}`)
      ).json(),
    ).id;
  const patchAsEditor = async (itemId: string, properties: Record<string, unknown>) => {
    const path = `/api/spaces/${space}/api/items/${itemId}`;
    const { version: ifVersion } = itemBody.parse(await answered(await call(editor, "GET", path), 200));
    await answered(await call(editor, "PATCH", path, { properties, ifVersion }), 200);
  };
  /** Whom the member's tenant knows as the guests of a space Event. */
  const snapshotGuests = async (eventId: string) => {
    const { rows: states } = await adminPool.query(
      "SELECT base_snapshot AS snapshot FROM bound_event_remote_state WHERE tenant_id = $1 AND space_event_id = $2",
      [owner.tenantId, eventId],
    );
    return snapshotRow.parse(states[0]).snapshot.attendees.map((attendee) => attendee.email);
  };
  return { owner, editor, space, seriesId, pass, push, openDay, patchAsEditor, snapshotGuests };
}

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  api = createServer(
    await createDispatcher(pool, {
      passwordResetMailer: noopMailer,
      spaceInvitationMailer: spaceMailer,
      appBaseUrl: "https://alldots.example.test",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-test-blobs-${randomUUID()}`)),
      maxFileSizeBytes: 10 * 1024 * 1024,
    }),
  );
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  const address = api.address();
  if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
  baseUrl = `http://127.0.0.1:${address.port}`;
}, 180_000);

afterAll(async () => {
  await new Promise<void>((resolve) => api.close(() => resolve()));
  await pool.end();
});

beforeEach(async () => {
  restorePolicy = allowLoopbackOutboundForTests();
  caldav = new FakeCalDavServer(LOGIN);
  await caldav.start();
  caldav.addCalendar("work", { displayName: "Work", color: null, privileges: ["all"], components: ["VEVENT"] });
});

afterEach(async () => {
  await caldav.close();
  restorePolicy();
});

describe("in a space, an editor", () => {
  it.each([
    { what: "renames", properties: { name: "Retro" }, line: "SUMMARY:Retro" },
    {
      what: "moves",
      properties: { timeFrom: "14:00", timeTo: "14:30" },
      line: "DTSTART;TZID=Europe/Prague:20261209T140000",
    },
  ])("$what one day: the day loses its guests in the member's calendar", async ({ properties, line }) => {
    const world = await newSpaceWorld(MASTER);
    const dayId = await world.openDay();
    await world.patchAsEditor(dayId, properties);

    expect(await world.push(dayId)).toEqual({ kind: "sent", operation: "update" });

    const [series, day, ...others] = vevents();
    expect(others).toEqual([]);
    expect(linesOf(day, "RECURRENCE-ID")).toEqual(["RECURRENCE-ID;TZID=Europe/Prague:20261209T090000"]);
    expect(day).toContain(line);
    expect(guestsOf(series)).toEqual([...PEOPLE].sort());
    // The defect: an override replaces the series on its day, so nobody is invited to it any more.
    expect(guestsOf(day)).toEqual([]);
    expect(linesOf(day, "SEQUENCE", "CLASS", "X-CUSTOM-FLAG")).toEqual([]);
    expect(triggersOf(series)).toHaveLength(2);
    expect(triggersOf(day)).toHaveLength(1);

    expect(await world.pass()).toMatchObject({ kind: "applied" });
    expect(await world.snapshotGuests(world.seriesId)).toEqual(["me@example.test", "guest@example.test"]);
    expect(await world.snapshotGuests(dayId)).toEqual([]);
  });

  it("control: renames the whole series, whose guests stay", async () => {
    const world = await newSpaceWorld(MASTER);
    await world.patchAsEditor(world.seriesId, { name: "Retro" });
    expect(await world.push(world.seriesId)).toEqual({ kind: "sent", operation: "update" });
    const [series, ...others] = vevents();
    expect(others).toEqual([]);
    expect(series).toContain("SUMMARY:Retro");
    expect(guestsOf(series)).toEqual([...PEOPLE].sort());
    expect(linesOf(series, "SEQUENCE", "CLASS", "X-CUSTOM-FLAG")).toEqual(KEPT);
    expect(triggersOf(series)).toHaveLength(2);
  });

  it("control: renames a day the calendar has an exception of, whose guests stay", async () => {
    const world = await newSpaceWorld(MASTER, OVERRIDE);
    const dayId = await world.openDay();
    await world.patchAsEditor(dayId, { name: "Retro" });
    expect(await world.push(dayId)).toEqual({ kind: "sent", operation: "update" });
    const [, day, ...others] = vevents();
    expect(others).toEqual([]);
    expect(day).toContain("SUMMARY:Retro");
    expect(guestsOf(day)).toEqual([...PEOPLE].sort());
  });
});

describe("in a personal calendar, without a space", () => {
  it("the member renames one day: the day loses its guests too, and its attendance is empty", async () => {
    const { owner, pass, personalSeriesId } = await newOwner(MASTER);
    const attendance = async (id: string) =>
      attendanceBody.parse(await answered(await call(owner, "GET", `/api/calendar/events/${id}/attendance`), 200));
    const opened = itemBody.parse(
      await (await call(owner, "POST", `/api/events/series/${personalSeriesId}/occurrences/${DAY}`)).json(),
    );
    const invited = { organizer: { email: "me@example.test" }, attendees: [{ email: "guest@example.test" }] };
    expect(await attendance(opened.id)).toEqual(invited);
    await answered(
      await call(owner, "PATCH", `/api/items/${opened.id}`, {
        properties: { name: "Retro" },
        ifVersion: opened.version,
      }),
      200,
    );

    expect(
      await runInTenant(owner.tenantId, () =>
        handleCalendarEventPushTask(pool, { eventItemId: opened.id }, { adapters }),
      ),
    ).toEqual({ kind: "sent", operation: "create" });

    const [series, day] = vevents();
    expect(guestsOf(series)).toEqual([...PEOPLE].sort());
    expect(day).toContain("SUMMARY:Retro");
    expect(guestsOf(day)).toEqual([]);
    expect(await pass()).toMatchObject({ kind: "applied" });
    expect(await attendance(opened.id)).toEqual({ organizer: null, attendees: [] });
    expect(await attendance(personalSeriesId)).toEqual(invited);
  });
});

it("the copy that an answer to one day makes, written with the same fields, keeps the guests (the fix)", () => {
  const text = resource(MASTER);
  const [master] = parseCalendarResource(text, { href: "http://127.0.0.1/w.ics", etag: null })?.events ?? [];
  if (master === undefined) throw new Error("unreadable");
  const fields = {
    ...master.fields,
    name: "Retro",
    place: null,
    date: DAY,
    timeFrom: "14:00",
    timeTo: "14:30",
    recurrenceRule: null,
    exceptionDates: null,
    recurrenceId: START,
  };
  const copied = setAttendeeParticipation(text, new Set(["me@example.test"]), "ACCEPTED", START);
  if (copied === null) throw new Error("no attendee");
  const written = updateResource(copied, fields).text;
  const dayOf = (content: string) => {
    const [, vevent = ""] = [...content.replace(/\r\n[ \t]/g, "").matchAll(/BEGIN:VEVENT\r\n(.*?)END:VEVENT/gs)].map(
      ([, body = ""]) => body,
    );
    return vevent.trimEnd().split("\r\n");
  };
  const day = dayOf(written);
  expect(guestsOf(dayOf(updateResource(text, fields).text))).toEqual([]);
  expect(guestsOf(day)).toEqual([...PEOPLE].sort());
  expect(linesOf(day, "SEQUENCE", "CLASS", "X-CUSTOM-FLAG")).toEqual(KEPT);
  expect(linesOf(day, "RRULE", "RDATE", "EXDATE", "LOCATION")).toEqual([]);
  const read = parseCalendarResource(written, { href: "http://127.0.0.1/w.ics", etag: null });
  expect(read?.events[1]?.fields).toEqual(fields);
  expect(read?.events[0]?.fields).toEqual(master.fields);
  // Why `occurrenceComponent` cannot be called as it is: a restore writes a day that the series excludes, which it refuses.
  const excluded = "2026-12-23T09:00";
  expect(() => setAttendeeParticipation(text, new Set(["me@example.test"]), "ACCEPTED", excluded)).toThrow(
    "The CalDAV series excludes the occurrence",
  );
  expect(updateResource(text, { ...fields, date: "2026-12-23", recurrenceId: excluded }).text).toContain(
    "RECURRENCE-ID;TZID=Europe/Prague:20261223T090000",
  );
});
```

## DAY-2

```ts
import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createMaterializeEventOccurrenceRouteHandler } from "../calendar/eventOccurrenceRouteHandlers.js";
import type { CalendarSyncAdapterRegistry } from "../calendar/sync/adapter.js";
import { createCalDavAdapter } from "../calendar/sync/adapters/caldav/caldavAdapter.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { allowLoopbackOutboundForTests } from "../net/outboundAddressPolicy.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { syncAccountCalendars } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds } from "../testSupport/boundEventWorld.js";
import { FakeCalDavServer } from "../testSupport/fakeCalDavServer.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// DAY-2: a push of the series that merges stores the resource's ETag though only the master was read.

const LOGIN = { username: "me@example.test", password: "s3cret" };
const DAY = "2027-01-06";
const USER = { writerKind: "user" } as const;

const ics = (vevents: string[][]) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Example//Calendar//EN",
    ...vevents.flatMap((lines) => ["BEGIN:VEVENT", "UID:weekly-uid", "DTSTAMP:20261101T080000Z", ...lines, "END:VEVENT"]),
    "END:VCALENDAR",
    "",
  ].join("\r\n");
const MASTER = [
  "SUMMARY:Weekly",
  "DTSTART;TZID=Europe/Prague:20261202T090000",
  "DTEND;TZID=Europe/Prague:20261202T093000",
  "RRULE:FREQ=WEEKLY;BYDAY=WE",
  "LOCATION:Room A",
];
/** The member's own move of the day from 9:00 to 15:00, with a note, in their calendar app. */
const MOVED = [
  "SUMMARY:Weekly",
  "RECURRENCE-ID;TZID=Europe/Prague:20270106T090000",
  "DTSTART;TZID=Europe/Prague:20270106T150000",
  "DTEND;TZID=Europe/Prague:20270106T153000",
  "LOCATION:Room A",
  "DESCRIPTION:Moved for the dentist",
];

let admin: Pool;
let pool: Pool;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
}, 180_000);
afterAll(async () => {
  await pool.end();
});

const idRow = z.object({ id: z.uuid() });

async function stage(kind: "personal" | "space", token: boolean) {
  const worlds = boundEventWorlds(admin, pool);
  const bound = await worlds.newWorld();
  const { a, b } = bound;
  const server = new FakeCalDavServer(LOGIN);
  if (!token) server.behaveLikePurelymail();
  const restorePolicy = allowLoopbackOutboundForTests();
  await server.start();
  server.addCalendar("work", { displayName: "Work", color: null, privileges: ["all"], components: ["VEVENT"] });
  server.putResource("work", "weekly.ics", ics([MASTER]));
  const adapters: CalendarSyncAdapterRegistry = {
    imap: (account) =>
      createCalDavAdapter({
        ...account,
        serverSettings: { username: LOGIN.username, caldavUrl: `${server.origin}/.well-known/caldav` },
      }),
  };
  const accountId = await syncAccountCalendars(pool, a.tenantId, a.userId, { registry: () => adapters });
  const { rows } = await admin.query(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = 'weekly-uid'",
    [a.tenantId],
  );
  const personalId = idRow.parse(rows[0]).id;
  const isSpace = kind === "space";
  if (isSpace) await worlds.writeThrough(bound, a, true);
  const seriesId = isSpace ? await worlds.attach(bound, a, personalId) : personalId;
  const tenantId = isSpace ? bound.space : a.tenantId;
  const chokePoint = createChokePoint(pool);
  const jobs = async (prefix: string, ofTenant: string) =>
    (
      await admin.query("SELECT key FROM graphile_worker._private_jobs WHERE key LIKE $1 || '%' AND payload->>'tenantId' = $2", [
        prefix,
        ofTenant,
      ])
    ).rowCount;
  // Only what the steps below queue is counted.
  await admin.query("DELETE FROM graphile_worker._private_jobs WHERE key LIKE 'calendar-account-sync:%'");
  const personalDatabase = await worlds.inTenant(a.tenantId, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
  if (personalDatabase === null) throw new Error("no Events database");
  return {
    server,
    seriesId,
    itemOf: (id: string) => worlds.stored(id),
    days: () => worlds.occurrencesOf(seriesId),
    /** In a space the other editor `b` changes the Event; in a personal calendar its owner does. */
    edit: (id: string, patch: Record<string, unknown>) =>
      isSpace
        ? worlds.edit(bound, b, id, patch)
        : runInTenant(a.tenantId, () =>
            chokePoint.updateItem(
              { databaseId: personalDatabase.id, itemId: id, propertiesPatch: patch },
              a.userId,
              a.userId,
              USER,
            ),
          ),
    trash: (id: string) =>
      isSpace
        ? worlds.trash(bound, b, id)
        : runInTenant(a.tenantId, () => chokePoint.softDeleteItem(personalDatabase.id, id, a.userId, USER)),
    open: async () =>
      isSpace
        ? (await worlds.openOccurrence(bound, b, seriesId, DAY)).item.id
        : (
            await runInTenant(a.tenantId, () =>
              createMaterializeEventOccurrenceRouteHandler(pool)({
                params: { seriesId, date: DAY },
                identity: { user: { id: a.userId } },
              }),
            )
          ).item.id,
    push: (eventItemId: string) =>
      runInTenant(tenantId, () =>
        isSpace
          ? handleCalendarBoundEventPushTask(pool, { eventItemId }, { adapters })
          : handleCalendarEventPushTask(pool, { eventItemId }, { adapters }),
      ),
    pass: () => runInTenant(a.tenantId, () => handleCalendarAccountSyncTask(pool, { accountItemId: accountId }, { adapters })),
    syncsQueued: () => jobs("calendar-account-sync:", a.tenantId),
    told: async () =>
      (
        await admin.query(
          "SELECT 1 FROM notifications WHERE tenant_id = ANY($1) AND kind = 'calendar_change_overwritten'",
          [[a.tenantId, b.tenantId]],
        )
      ).rowCount,
    /** The member moves the day in their own calendar app, on what the server holds by now. */
    memberMovesDay: () => server.putResource("work", "weekly.ics", ics([MASTER, MOVED])),
    /** The VEVENT the server holds for the day. */
    dayThere: () => {
      const text = (server.resource("work", "weekly.ics")?.text ?? "").replace(/\r\n[ \t]/g, "");
      const vevent = text.split("BEGIN:VEVENT").find((part) => part.includes("RECURRENCE-ID"));
      const valueOf = (name: string) => new RegExp(`^${name}[^:]*:(.*)$`, "m").exec(vevent ?? "")?.[1]?.trim() ?? null;
      return vevent === undefined
        ? null
        : { start: valueOf("DTSTART"), place: valueOf("LOCATION"), description: valueOf("DESCRIPTION") };
    },
    seriesThere: () => server.resource("work", "weekly.ics")?.text ?? "",
    close: async () => {
      restorePolicy();
      await server.close();
    },
  };
}

const MOVED_THERE = { start: "20270106T150000", place: "Room A", description: "Moved for the dentist" };

describe.each(["space", "personal"] as const)("DAY-2 in a %s calendar", (kind) => {
  it("DEFECT: a push of the series in between lets the push of the day replace the member's unread move", async () => {
    const s = await stage(kind, true);
    try {
      const dayId = await s.open();
      s.memberMovesDay();
      await s.edit(s.seriesId, { name: "Weekly review" });
      expect(await s.push(s.seriesId)).toEqual({ kind: "merged", overwritten: [] });
      expect(s.dayThere()).toEqual(MOVED_THERE);
      expect(await s.syncsQueued()).toBe(0);

      await s.edit(dayId, { place: "Room B" });
      expect(await s.push(dayId)).toMatchObject({ kind: "sent" });

      // The move and the note are gone at the provider.
      expect(s.dayThere()).toEqual({ start: "20270106T090000", place: "Room B", description: null });
      expect(await s.pass()).toMatchObject({ kind: "applied" });
      expect((await s.itemOf(dayId)).properties).toMatchObject({ timeFrom: "09:00", place: "Room B" });
      expect(await s.told()).toBe(0);
    } finally {
      await s.close();
    }
  });

  it("CONTROL: without the push of the series the day waits for the pass and both changes are kept", async () => {
    const s = await stage(kind, true);
    try {
      const dayId = await s.open();
      s.memberMovesDay();
      await s.edit(dayId, { place: "Room B" });
      expect(await s.push(dayId)).toEqual({ kind: "waiting", code: "seriesChanged" });
      expect(await s.syncsQueued()).toBe(1);
      expect(s.dayThere()).toEqual(MOVED_THERE);
      expect(await s.pass()).toMatchObject({ kind: "applied" });
      expect(await s.push(dayId)).toEqual({ kind: "merged", overwritten: [] });
      expect(s.dayThere()).toEqual({ ...MOVED_THERE, place: "Room B" });
      expect((await s.itemOf(dayId)).properties).toMatchObject({ timeFrom: "15:00", place: "Room B" });
    } finally {
      await s.close();
    }
  });

  it("CONTROL: a pass between the two pushes reads the move, and nothing is lost", async () => {
    const s = await stage(kind, true);
    try {
      const dayId = await s.open();
      s.memberMovesDay();
      await s.edit(s.seriesId, { name: "Weekly review" });
      expect(await s.push(s.seriesId)).toEqual({ kind: "merged", overwritten: [] });
      expect(await s.pass()).toMatchObject({ kind: "applied" });
      expect((await s.itemOf(dayId)).properties).toMatchObject({ timeFrom: "15:00" });
      await s.edit(dayId, { place: "Room B" });
      expect(await s.push(dayId)).toMatchObject({ kind: "sent" });
      expect(s.dayThere()).toEqual({ ...MOVED_THERE, place: "Room B" });
    } finally {
      await s.close();
    }
  });

  it("DEFECT without a sync token: after the push of the series no pass ever reads the member's move", async () => {
    const s = await stage(kind, false);
    try {
      const dayId = await s.open();
      s.memberMovesDay();
      await s.edit(s.seriesId, { name: "Weekly review" });
      expect(await s.push(s.seriesId)).toEqual({ kind: "merged", overwritten: [] });
      for (let i = 0; i < 2; i += 1) expect(await s.pass()).toMatchObject({ kind: "applied" });
      expect((await s.itemOf(dayId)).properties).toMatchObject({ timeFrom: "09:00" });
      expect(s.dayThere()).toEqual(MOVED_THERE);
      await s.edit(dayId, { place: "Room B" });
      expect(await s.push(dayId)).toMatchObject({ kind: "sent" });
      expect(s.dayThere()).toEqual({ start: "20270106T090000", place: "Room B", description: null });
      expect(await s.told()).toBe(0);
    } finally {
      await s.close();
    }
  });

  it("CONTROL without a sync token: without the push of the series a pass reads the move", async () => {
    const s = await stage(kind, false);
    try {
      const dayId = await s.open();
      s.memberMovesDay();
      expect(await s.pass()).toMatchObject({ kind: "applied" });
      expect((await s.itemOf(dayId)).properties).toMatchObject({ timeFrom: "15:00" });
    } finally {
      await s.close();
    }
  });
});
```

The repair that was tried, relative to `backend/packages/data/src/calendar/sync/`:

```diff
--- a/adapter.ts
+++ b/adapter.ts
@@ -97,6 +97,11 @@
    * details yet.
    */
   detailsHidden?: true;
+  /**
+   * In an answer of `getEvent` for a series: its ETag stands for overrides too that the answer does not name (CalDAV
+   * keeps them in one resource), so storing it would say that they were read.
+   */
+  hasUnreadOverrides?: true;
 }

 /** An answer to an invitation, as the account's attendee gives it at the provider. */
--- a/remoteEventPatch.ts
+++ b/remoteEventPatch.ts
@@ -337,3 +337,12 @@
   if (!parsed.success) throw new Error("The Event's stored base snapshot has invalid fields");
   return parsed.data;
 }
+
+/** The ETag to store with the content of `remote` a push read or merged: only a pass reads a series' overrides. */
+export function pushedEtagOf(
+  stored: { etag: string | null },
+  remote: Pick<RemoteEvent, "hasUnreadOverrides">,
+  etag: string | null,
+): string | null {
+  return remote.hasUnreadOverrides === true ? stored.etag : etag;
+}
--- a/boundEventPushJob.ts
+++ b/boundEventPushJob.ts
@@ -110,6 +110,7 @@
   comparedFields,
   hasUnseenDetails,
   participantsOf,
+  pushedEtagOf,
   snapshotFields,
   snapshotOf,
 } from "./remoteEventPatch.js";
@@ -709,7 +710,7 @@
         calendarItemId: state.calendarItemId,
         remoteId: remote.remoteId,
         href: remote.href,
-        etag: remote.etag,
+        etag: pushedEtagOf(state, remote, remote.etag),
         baseSnapshot: snapshotOf(remote),
       });
       if (merge.overwritten.length > 0) {
@@ -741,7 +742,7 @@
         calendarItemId: state.calendarItemId,
         remoteId: ref.remoteId,
         href: ref.href ?? remote.href,
-        etag: ref.etag,
+        etag: pushedEtagOf(state, remote, ref.etag),
         baseSnapshot: snapshotOf({ ...remote, fields: merge.fields }),
       }),
     );
--- a/eventPushJob.ts
+++ b/eventPushJob.ts
@@ -60,6 +60,7 @@
   hasUnseenDetails,
   localEventFields,
   participantsOf,
+  pushedEtagOf,
   snapshotFields,
   snapshotOf,
   textOf,
@@ -876,7 +877,7 @@
       calendarItemId: endpoint.calendarItemId,
       remoteId: remote.remoteId,
       href: remote.href,
-      etag: remote.etag,
+      etag: pushedEtagOf(stored, remote, remote.etag),
       baseSnapshot: snapshotOf(remote),
     });
     if (seriesRemoteIdOf(stored) === null && changesDays(remote.fields, base)) {
@@ -916,7 +917,7 @@
         calendarItemId: endpoint.calendarItemId,
         remoteId: ref.remoteId,
         href: ref.href ?? remote.href,
-        etag: ref.etag,
+        etag: pushedEtagOf(stored, remote, ref.etag),
         baseSnapshot: snapshotOf({ ...remote, fields: merge.fields }),
       });
       return "sent";
--- a/adapters/caldav/caldavAdapter.ts
+++ b/adapters/caldav/caldavAdapter.ts
@@ -354,7 +354,10 @@
         if (current === null) return null;
         const parsed = parseCalendarResource(current.text, { href: current.href.href, etag: current.etag });
         if (parsed === null) throw invalidResponse("The CalDAV resource is unreadable");
-        return parsed.events.find((event) => event.remoteId === ref.remoteId) ?? null;
+        const event = parsed.events.find(({ remoteId }) => remoteId === ref.remoteId) ?? null;
+        // The ETag is the whole resource's, and the caller learns nothing of the overrides in it.
+        const holdsMore = event !== null && event.seriesRemoteId === null && parsed.events.length > 1;
+        return holdsMore ? { ...event, hasUnreadOverrides: true } : event;
       }),

     // The attendee's PARTSTAT written to the resource: a server with scheduling (RFC 6638) sends the organizer the
```
