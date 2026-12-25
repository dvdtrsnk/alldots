import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createUser } from "../auth/usersStore.js";
import { createEventInCalendar } from "../calendar/defaultCalendarCreateHook.js";
import { ensureEventPage } from "../calendar/eventPages.js";
import {
  CalendarSyncEventConflictError,
  CalendarSyncReauthorizationRequiredError,
  CalendarSyncProviderError,
  type CalendarSyncAdapter,
  type PutRemoteEventInput,
  type RemoteEvent,
  type RemoteEventFields,
} from "../calendar/sync/adapter.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { resolveCalendarSyncIds, type CalendarSyncIds } from "../calendar/sync/calendarSyncStore.js";
import { mergeBoundEventFields, mergeEventFields, type EventMerge } from "../calendar/sync/eventMerge.js";
import { handleCalendarEventPushTask, MAX_EVENT_PUSH_ATTEMPTS } from "../calendar/sync/eventPushJob.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { itemDeleteWithClient, restoreItemWithClient } from "../chokePoint/itemTrash.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { deleteRelationWithClient, createRelationWithClient } from "../chokePoint/relationOps.js";
import { CALENDAR_SYNC_WRITER, type WriterIdentity } from "../chokePoint/writerKind.js";
import { storeCredential } from "../credentials/externalCredentialsStore.js";
import { withTransaction } from "../db/pool.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { ensureMailAccountSyncState } from "../mail/mailAccountSyncStateStore.js";
import { writeMailboxAddresses } from "../mail/mailboxAddresses.js";
import { seedSystem } from "../seed/seedSystem.js";
import {
  CalendarHttpProviders,
  GOOGLE_REMINDERS,
  GRAPH_HTML_BODY,
  syncHttpCalendarAccount,
  useCalendarHttpProviders,
} from "../testSupport/calendarHttpProviders.js";
import { hiddenEvent } from "../testSupport/accountCalendarFixture.js";
import { describeDaysOfCalDavSeries } from "../testSupport/calDavSeriesDaySuite.js";
import { FakeCalendarProvider, remoteFields } from "../testSupport/fakeCalendarSyncAdapter.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";

const USER: WriterIdentity = { writerKind: "user" };
const AGENT: WriterIdentity = { writerKind: "agent", onBehalfOfUserId: randomUUID() };
/** An agent's trash as the approved replay executes it. */
const APPROVED_AGENT: WriterIdentity = {
  writerKind: "agent",
  agentRunId: randomUUID(),
  agentProjectItemId: randomUUID(),
  approvedRequestId: randomUUID(),
};

let admin: Pool;
let runtime: Pool;
let tenant: string;
let foreign: string;

function inTenant<T>(fn: (client: PoolClient) => Promise<T>, tenantId = tenant): Promise<T> {
  return runInTenant(tenantId, () => withTransaction(runtime, fn));
}

async function ids(tenantId = tenant): Promise<CalendarSyncIds> {
  const resolved = await inTenant((client) => resolveCalendarSyncIds(client), tenantId);
  if (resolved === null) throw new Error("the tenant has no calendar databases");
  return resolved;
}

/** A Friday Event inside every sync window of this suite. */
function remoteEvent(remoteId: string, overrides: Partial<RemoteEvent> = {}): RemoteEvent {
  return {
    remoteId,
    href: null,
    etag: `"${remoteId}-1"`,
    seriesRemoteId: null,
    fields: remoteFields({
      name: "Dinner",
      date: "2026-11-27",
      timeFrom: "19:00",
      timeTo: "21:00",
      timeZone: "Europe/Prague",
    }),
    organizer: null,
    attendees: [],
    ...overrides,
  };
}

/** `family` and `work` are writable, `shared` is read-only; `family` holds the Dinner. */
function provider(): FakeCalendarProvider {
  const fake = new FakeCalendarProvider();
  for (const [remoteId, readOnly] of [
    ["family", false],
    ["work", false],
    ["shared", true],
  ] as const) {
    fake.addCalendar({ remoteId, url: null, name: remoteId, color: null, readOnly, ctag: null });
  }
  fake.putEvent("family", remoteEvent("dinner"));
  return fake;
}

function runPass(accountId: string, fake: FakeCalendarProvider, tenantId = tenant) {
  return runInTenant(tenantId, () =>
    handleCalendarAccountSyncTask(runtime, { accountItemId: accountId }, { adapters: fake.registry() }),
  );
}

async function trash(eventItemId: string): Promise<void> {
  const { eventsDatabaseId } = await ids();
  await inTenant((client) =>
    itemDeleteWithClient(client, eventsDatabaseId, eventItemId, {
      writer: USER,
      queueAffinity: createActionQueueAffinity(),
    }),
  );
}

async function restore(eventItemId: string): Promise<void> {
  const { eventsDatabaseId } = await ids();
  await inTenant((client) =>
    restoreItemWithClient(client, eventsDatabaseId, eventItemId, createActionQueueAffinity(), undefined, USER),
  );
}

function runPush(eventItemId: string, fake: FakeCalendarProvider, tenantId = tenant) {
  return runInTenant(tenantId, () =>
    handleCalendarEventPushTask(runtime, { eventItemId }, { adapters: fake.registry() }),
  );
}

async function syncedAccount(fake: FakeCalendarProvider, tenantId = tenant): Promise<string> {
  const { mailboxesDatabaseId } = await ids(tenantId);
  const accountId = await inTenant(async (client) => {
    const account = await createChokePoint(runtime).createItem({
      databaseId: mailboxesDatabaseId,
      properties: { name: "Family account", provider: "generic", mailEnabled: true, calendarsEnabled: true },
    });
    await writeMailboxAddresses(client, { mailboxesDatabaseId, mailboxItemId: account.id, address: "me@example.test" });
    await storeCredential(client, { itemId: account.id, credentialType: "plain_password", plaintext: "s3cret" });
    await ensureMailAccountSyncState(client, { itemId: account.id, syncMode: "imap" });
    return account.id;
  }, tenantId);
  expect((await runPass(accountId, fake, tenantId))?.kind).toBe("applied");
  return accountId;
}

async function calendarOf(remoteId: string): Promise<string> {
  const { rows } = await admin.query<{ calendar_item_id: string }>(
    "SELECT calendar_item_id FROM calendar_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [tenant, remoteId],
  );
  const id = rows[0]?.calendar_item_id;
  if (id === undefined) throw new Error(`no calendar ${remoteId}`);
  return id;
}

/** Moves the Event from the account's calendar `family` to `work`, as a member does; returns the latter's item. */
async function moveToWork(eventItemId: string): Promise<string> {
  const work = await calendarOf("work");
  await moveFromFamily(eventItemId, work);
  return work;
}

async function moveFromFamily(eventItemId: string, targetItemId: string): Promise<void> {
  const family = await calendarOf("family");
  await inTenant(async (client) => {
    const { eventsDatabaseId } = (await resolveCalendarSyncIds(client))!;
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM properties WHERE database_id = $1 AND key = 'calendar'",
      [eventsDatabaseId],
    );
    const edge = { relationPropertyId: rows[0]!.id, callerItemId: eventItemId };
    await deleteRelationWithClient(client, { ...edge, targetItemId: family }, undefined, USER);
    await createRelationWithClient(client, { ...edge, targetItemId }, undefined, USER);
  });
}

async function eventOf(remoteId: string): Promise<string> {
  const { rows } = await admin.query<{ event_item_id: string }>(
    "SELECT event_item_id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [tenant, remoteId],
  );
  const id = rows[0]?.event_item_id;
  if (id === undefined) throw new Error(`no Event ${remoteId}`);
  return id;
}

const pushRow = z.object({
  operation: z.string(),
  status: z.string(),
  attempts: z.number(),
  last_error_code: z.string().nullable(),
});

async function pushState(eventItemId: string) {
  const { rows } = await admin.query<Record<string, unknown>>(
    "SELECT operation, status, attempts, last_error_code FROM calendar_event_push_state WHERE event_item_id = $1",
    [eventItemId],
  );
  return rows[0] === undefined ? null : pushRow.parse(rows[0]);
}

async function baseSnapshot(eventItemId: string): Promise<Record<string, unknown>> {
  const { rows } = await admin.query<{ base_snapshot: Record<string, unknown> }>(
    "SELECT base_snapshot FROM event_remote_state WHERE event_item_id = $1",
    [eventItemId],
  );
  const snapshot = rows[0]?.base_snapshot;
  if (snapshot === undefined) throw new Error(`no remote state of ${eventItemId}`);
  return snapshot;
}

async function pushJobs(eventItemId: string): Promise<number> {
  const { rows } = await admin.query<{ count: string }>("SELECT count(*) FROM graphile_worker.jobs WHERE key = $1", [
    `calendar-event-push:${eventItemId}`,
  ]);
  return Number(rows[0]?.count ?? 0);
}

async function properties(eventItemId: string): Promise<Record<string, unknown>> {
  const { rows } = await admin.query<{ properties: Record<string, unknown> }>(
    "SELECT properties FROM items WHERE id = $1",
    [eventItemId],
  );
  return rows[0]?.properties ?? {};
}

async function overwrittenNotifications() {
  const { rows } = await admin.query<{ title: string; body: string | null; source_id: string }>(
    "SELECT title, body, source_id FROM notifications WHERE tenant_id = $1 AND kind = 'calendar_change_overwritten'",
    [tenant],
  );
  return rows;
}

/** A Saturday Event made in the app in `calendarItemId`. */
async function createEvent(calendarItemId: string, name: string): Promise<string> {
  const created = await inTenant((client) =>
    createEventInCalendar(
      client,
      { properties: { name, date: "2026-11-28", timeFrom: "08:00", timeTo: "09:00" } },
      calendarItemId,
      { writer: USER },
    ),
  );
  return created.id;
}

async function liveEventsNamed(name: string): Promise<string[]> {
  const { eventsDatabaseId } = await ids();
  const { rows } = await admin.query<{ id: string }>(
    "SELECT id FROM items WHERE database_id = $1 AND deleted_at IS NULL AND properties->>'name' = $2 ORDER BY id",
    [eventsDatabaseId, name],
  );
  return rows.map((row) => row.id);
}

/** Whether the Event's queued push job is due now. */
async function pushJobDue(eventItemId: string): Promise<boolean> {
  const { rows } = await admin.query<{ due: boolean }>(
    "SELECT run_at <= now() AS due FROM graphile_worker.jobs WHERE key = $1",
    [`calendar-event-push:${eventItemId}`],
  );
  if (rows.length !== 1) throw new Error(`expected one push job, found ${rows.length}`);
  return rows[0]!.due;
}

function patchEvent(eventItemId: string, patch: Record<string, unknown>, writer = USER) {
  return inTenant(async (client) => {
    const { eventsDatabaseId } = (await resolveCalendarSyncIds(client))!;
    return updateItemWithClient(
      client,
      { databaseId: eventsDatabaseId, itemId: eventItemId, propertiesPatch: patch },
      {
        writer,
      },
    );
  });
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  runtime = await createRuntimeRolePool(admin, "alldots_data");
});

afterAll(async () => {
  await runtime.end();
});

beforeEach(async () => {
  for (const id of [(tenant = await createTestTenant(admin)), (foreign = await createTestTenant(admin))]) {
    await createUser(admin, {
      tenantId: id,
      email: `${randomUUID()}@example.test`,
      passwordHash: "unused",
      locale: "en",
    });
    await runInTenant(id, () => seedSystem(runtime));
  }
});

describe("pushing local changes of synced Events", () => {
  it("creates an Event made in the app at the provider, and the next pass changes nothing", async () => {
    const fake = provider();
    const accountId = await syncedAccount(fake);
    const family = await calendarOf("family");
    const created = await inTenant((client) =>
      createEventInCalendar(
        client,
        { properties: { name: "Swim", date: "2026-11-28", timeFrom: "08:00", timeTo: "09:00", place: "Pool" } },
        family,
        { writer: USER },
      ),
    );
    expect(await pushState(created.id)).toEqual({
      operation: "create",
      status: "pending",
      attempts: 0,
      last_error_code: null,
    });
    expect(await pushJobs(created.id)).toBe(1);

    expect(await runPush(created.id, fake)).toEqual({ kind: "sent", operation: "create" });

    const [swim] = fake.events("family").filter((event) => event.fields.name === "Swim");
    expect(swim?.fields).toEqual(
      remoteFields({
        name: "Swim",
        date: "2026-11-28",
        timeFrom: "08:00",
        timeTo: "09:00",
        timeZone: "Europe/Prague",
        place: "Pool",
      }),
    );
    expect(swim?.remoteId).toBe(created.properties.icalUid);
    expect(await eventOf(swim!.remoteId)).toBe(created.id);
    expect(await baseSnapshot(created.id)).toMatchObject({ icalUid: created.properties.icalUid });
    expect((await pushState(created.id))?.status).toBe("sent");

    const pass = await runPass(accountId, fake);
    expect(pass).toMatchObject({ kind: "applied", added: [], changed: [], cancelled: [] });
    expect(await pushState(created.id)).toMatchObject({ status: "sent" });
  });

  it("stores the UID the provider gave a created Event itself, and the next pass keeps it", async () => {
    const fake = provider();
    const accountId = await syncedAccount(fake);
    const swim = await createEvent(await calendarOf("family"), "Swim");
    fake.assignIcalUid = () => "assigned@provider.test";

    expect(await runPush(swim, fake)).toEqual({ kind: "sent", operation: "create" });

    expect((await properties(swim)).icalUid).not.toBe("assigned@provider.test");
    expect(await baseSnapshot(swim)).toMatchObject({ icalUid: "assigned@provider.test" });
    expect(await runPass(accountId, fake)).toMatchObject({ kind: "applied", added: [], changed: [], cancelled: [] });
    expect(await baseSnapshot(swim)).toMatchObject({ icalUid: "assigned@provider.test" });
  });

  it("records nothing for the calendar sync's own writes, nor for an Event outside account calendars", async () => {
    const fake = provider();
    const accountId = await syncedAccount(fake);
    const dinner = await eventOf("dinner");
    expect(await pushState(dinner)).toBeNull();
    await patchEvent(dinner, { place: "Garden" }, CALENDAR_SYNC_WRITER);
    expect(await pushState(dinner)).toBeNull();

    fake.putEvent("family", remoteEvent("lunch", { fields: remoteFields({ name: "Lunch", date: "2026-11-28" }) }));
    await runPass(accountId, fake);
    const lunch = await eventOf("lunch");
    expect(await pushState(lunch)).toBeNull();
    expect(await pushJobs(lunch)).toBe(0);

    const { eventsDatabaseId } = await ids();
    const own = await runInTenant(tenant, () =>
      createChokePoint(runtime).createItem({
        databaseId: eventsDatabaseId,
        properties: { name: "Own", date: "2026-11-28" },
      }),
    );
    await patchEvent(own.id, { name: "Own, renamed" });
    expect(await pushState(own.id)).toBeNull();
  });

  it("keeps both changes when the title changed here and the place at the provider", async () => {
    const fake = provider();
    await syncedAccount(fake);
    const dinner = await eventOf("dinner");
    await patchEvent(dinner, { name: "Family dinner" });
    fake.putEvent(
      "family",
      remoteEvent("dinner", { etag: '"dinner-2"', fields: { ...remoteEvent("dinner").fields, place: "Garden" } }),
    );

    expect(await runPush(dinner, fake)).toEqual({ kind: "merged", overwritten: [] });

    expect(fake.event("family", "dinner").fields).toMatchObject({ name: "Family dinner", place: "Garden" });
    expect(await properties(dinner)).toMatchObject({ name: "Family dinner", place: "Garden" });
    expect(await pushState(dinner)).toMatchObject({ status: "sent" });
    expect(await overwrittenNotifications()).toEqual([]);
  });

  it.each([false, true, null])(
    "keeps the provider's guestsCanInviteOthers (%s) in the stored snapshot after a push",
    async (guestsCanInviteOthers) => {
      const fake = provider();
      fake.putEvent(
        "family",
        remoteEvent("dinner", {
          organizer: { email: "host@example.test", name: "Host", role: null, status: null },
          attendees: [{ email: "me@example.test", name: null, role: null, status: "accepted" }],
          icalUid: "dinner@example.test",
          guestsCanInviteOthers,
        }),
      );
      await syncedAccount(fake);
      const dinner = await eventOf("dinner");
      const before = await baseSnapshot(dinner);
      await patchEvent(dinner, { name: "Family dinner" });

      expect(await runPush(dinner, fake)).toEqual({ kind: "sent", operation: "update" });

      const after = await baseSnapshot(dinner);
      expect(after).toMatchObject({ guestsCanInviteOthers, icalUid: "dinner@example.test" });
      expect({ ...after, fields: undefined }).toEqual({ ...before, fields: undefined });
    },
  );

  it("lets the provider's title win a title changed on both sides, and says so once", async () => {
    const fake = provider();
    await syncedAccount(fake);
    const dinner = await eventOf("dinner");
    await patchEvent(dinner, { name: "Family dinner", description: "Bring wine" });
    fake.putEvent(
      "family",
      remoteEvent("dinner", {
        etag: '"dinner-2"',
        fields: { ...remoteEvent("dinner").fields, name: "Dinner at Peter's" },
      }),
    );

    expect(await runPush(dinner, fake)).toEqual({ kind: "merged", overwritten: ["name"] });
    // A second run of the same job finds nothing pending.
    expect(await runPush(dinner, fake)).toEqual({ kind: "nothing" });

    expect(fake.event("family", "dinner").fields).toMatchObject({
      name: "Dinner at Peter's",
      description: "Bring wine",
    });
    expect(await properties(dinner)).toMatchObject({ name: "Dinner at Peter's", description: "Bring wine" });
    expect(await overwrittenNotifications()).toEqual([
      {
        title: "family",
        body: "Your change to Dinner at Peter's was overwritten by a change made elsewhere",
        source_id: dinner,
      },
    ]);
  });

  it("does not undo a pending local change in an incoming pass, and re-queues its push", async () => {
    const fake = provider();
    const accountId = await syncedAccount(fake);
    const dinner = await eventOf("dinner");
    await patchEvent(dinner, { name: "Family dinner" });
    fake.putEvent(
      "family",
      remoteEvent("dinner", { etag: '"dinner-2"', fields: { ...remoteEvent("dinner").fields, name: "Supper" } }),
    );
    await admin.query("DELETE FROM graphile_worker._private_jobs WHERE key = $1", [`calendar-event-push:${dinner}`]);

    const pass = await runPass(accountId, fake);

    expect(pass).toMatchObject({ kind: "applied", changed: [] });
    expect(await properties(dinner)).toMatchObject({ name: "Family dinner" });
    expect(await pushState(dinner)).toMatchObject({ status: "pending" });
    expect(await pushJobs(dinner)).toBe(1);
  });

  it("pushes a trash and a restore, and an agent's write goes the same way", async () => {
    const fake = provider();
    await syncedAccount(fake);
    const dinner = await eventOf("dinner");

    await patchEvent(dinner, { place: "Terrace" }, AGENT);
    expect(await pushState(dinner)).toMatchObject({ operation: "update", status: "pending" });
    expect(await runPush(dinner, fake)).toEqual({ kind: "sent", operation: "update" });
    expect(fake.event("family", "dinner").fields.place).toBe("Terrace");

    await inTenant(async (client) => {
      const { eventsDatabaseId } = (await resolveCalendarSyncIds(client))!;
      await itemDeleteWithClient(client, eventsDatabaseId, dinner, {
        writer: APPROVED_AGENT,
        queueAffinity: createActionQueueAffinity(),
      });
    });
    expect(await pushState(dinner)).toMatchObject({ operation: "delete", status: "pending" });
    expect(await runPush(dinner, fake)).toEqual({ kind: "sent", operation: "delete" });
    expect(fake.events("family").map((event) => event.remoteId)).not.toContain("dinner");

    await inTenant(async (client) => {
      const { eventsDatabaseId } = (await resolveCalendarSyncIds(client))!;
      await restoreItemWithClient(client, eventsDatabaseId, dinner, createActionQueueAffinity(), undefined, USER);
    });
    expect(await pushState(dinner)).toMatchObject({ operation: "create", status: "pending" });
    expect(await runPush(dinner, fake)).toEqual({ kind: "sent", operation: "create" });
    expect(fake.events("family").map((event) => event.fields.place)).toContain("Terrace");
  });

  it("moves an Event to another calendar of the account by deleting it and creating it there with its UID", async () => {
    const fake = provider();
    await syncedAccount(fake);
    const dinner = await eventOf("dinner");
    const work = await moveToWork(dinner);
    expect(await pushState(dinner)).toMatchObject({ operation: "move", status: "pending" });
    fake.assignIcalUid = () => "assigned@provider.test";

    expect(await runPush(dinner, fake)).toEqual({ kind: "sent", operation: "move" });

    expect(await baseSnapshot(dinner)).toMatchObject({ icalUid: "assigned@provider.test" });
    expect(fake.events("family").map((event) => event.remoteId)).not.toContain("dinner");
    expect(fake.events("work").map((event) => event.remoteId)).toEqual(["dinner"]);
    const { rows } = await admin.query<{ calendar_item_id: string }>(
      "SELECT calendar_item_id FROM event_remote_state WHERE event_item_id = $1",
      [dinner],
    );
    expect(rows).toEqual([{ calendar_item_id: work }]);
  });

  it.each([
    [
      "a refused credential",
      new CalendarSyncReauthorizationRequiredError(),
      { kind: "waiting", code: "reauthorizationRequired" },
      "needsReauthorization",
    ],
    ["an unavailable provider", new CalendarSyncProviderError("providerUnavailable"), null, "never"],
  ])(
    "records %s as the push's status, and the account's only for the credential",
    async (_case, failure, result, accountStatus) => {
      const fake = provider();
      const accountId = await syncedAccount(fake);
      const dinner = await eventOf("dinner");
      await patchEvent(dinner, { name: "Family dinner" });
      fake.failNextWrite = failure;

      const run = runPush(dinner, fake);
      if (result === null) await expect(run).rejects.toBe(failure);
      else expect(await run).toEqual(result);

      expect(await pushState(dinner)).toMatchObject({
        status: "pending",
        attempts: 1,
        last_error_code:
          failure instanceof CalendarSyncProviderError ? "providerUnavailable" : "reauthorizationRequired",
      });
      const { rows } = await admin.query<{ status: string }>(
        "SELECT status FROM calendar_account_sync_state WHERE account_item_id = $1",
        [accountId],
      );
      expect(rows[0]?.status ?? "never").toBe(accountStatus === "never" ? "ok" : accountStatus);
      const problems = await admin.query(
        "SELECT 1 FROM semp_problems WHERE tenant_id = $1 AND kind = 'calendarSyncError' AND resolved_at IS NULL",
        [tenant],
      );
      expect(problems.rowCount).toBe(accountStatus === "never" ? 0 : 1);
    },
  );

  it("gives a push up as failed after its last attempt", async () => {
    const fake = provider();
    await syncedAccount(fake);
    const dinner = await eventOf("dinner");
    await patchEvent(dinner, { name: "Family dinner" });
    for (let attempt = 1; attempt < MAX_EVENT_PUSH_ATTEMPTS; attempt += 1) {
      fake.failNextWrite = new CalendarSyncProviderError("providerUnavailable");
      await expect(runPush(dinner, fake)).rejects.toBeInstanceOf(CalendarSyncProviderError);
    }
    fake.failNextWrite = new CalendarSyncProviderError("providerUnavailable");
    expect(await runPush(dinner, fake)).toEqual({ kind: "failed", code: "providerUnavailable" });
    expect(await pushState(dinner)).toMatchObject({ status: "failed", attempts: MAX_EVENT_PUSH_ATTEMPTS });
    expect(fake.event("family", "dinner").fields.name).toBe("Dinner");
  });

  it("converts a time edit of a zoned Event from the tenant's zone, and stores the sync's as sent", async () => {
    const fake = provider();
    fake.putEvent(
      "family",
      remoteEvent("call", {
        fields: remoteFields({
          name: "Call",
          date: "2026-11-27",
          timeFrom: "09:00",
          timeTo: "10:00",
          timeZone: "America/New_York",
        }),
      }),
    );
    await syncedAccount(fake);
    const call = await eventOf("call");

    // 09:00 in New York is 15:00 in Prague; the user moves it to 16:00–17:00 Prague time.
    await patchEvent(call, { timeFrom: "16:00", timeTo: "17:00" });
    expect(await properties(call)).toMatchObject({
      date: "2026-11-27",
      timeFrom: "10:00",
      timeTo: "11:00",
      timeZone: "America/New_York",
    });

    await patchEvent(call, { timeFrom: "12:00", timeTo: "13:00" }, CALENDAR_SYNC_WRITER);
    expect(await properties(call)).toMatchObject({ timeFrom: "12:00", timeTo: "13:00", timeZone: "America/New_York" });
  });

  it("repeats a create whose answer was lost onto the provider's Event the first attempt made", async () => {
    const fake = provider();
    await syncedAccount(fake);
    const swim = await createEvent(await calendarOf("family"), "Swim");
    const uids = ["first@provider.test", "second@provider.test"];
    fake.assignIcalUid = () => uids.shift() ?? "later@provider.test";
    fake.beforeNextPutAnswer = async () => {
      throw new CalendarSyncProviderError("providerUnavailable");
    };
    await expect(runPush(swim, fake)).rejects.toBeInstanceOf(CalendarSyncProviderError);
    await patchEvent(swim, { place: "Lake" });

    expect(await runPush(swim, fake)).toEqual({ kind: "sent", operation: "create" });

    const swims = fake.events("family").filter((event) => event.fields.name === "Swim");
    expect(swims.map((event) => event.fields.place)).toEqual(["Lake"]);
    expect(await eventOf(swims[0]!.remoteId)).toBe(swim);
    expect(await baseSnapshot(swim)).toMatchObject({ icalUid: "first@provider.test" });
    expect(await pushState(swim)).toMatchObject({ status: "sent" });
  });

  it("trashes the Event a pass made for a create meanwhile, but never one changed here", async () => {
    const fake = provider();
    const accountId = await syncedAccount(fake);
    const family = await calendarOf("family");
    const swim = await createEvent(family, "Swim");
    // A pass reads the provider between the write and its store, and makes an Event of its own for it.
    fake.beforeNextPutAnswer = async () => {
      expect((await runPass(accountId, fake))?.kind).toBe("applied");
    };
    expect(await runPush(swim, fake)).toEqual({ kind: "sent", operation: "create" });
    expect(await liveEventsNamed("Swim")).toEqual([swim]);

    // A provider answering a create with the Event another Event here holds takes nothing from that one.
    const run = await createEvent(family, "Run");
    expect(await runPush(run, fake)).toEqual({ kind: "sent", operation: "create" });
    const runRemoteId = fake.events("family").find((event) => event.fields.name === "Run")!.remoteId;
    const walk = await createEvent(family, "Walk");
    const base = fake.adapter();
    const answering: CalendarSyncAdapter = {
      ...base,
      putEvent: async (calendar, input, signal) => ({
        ...(await base.putEvent(calendar, input, signal)),
        remoteId: runRemoteId,
      }),
    };
    const adapters = { imap: () => answering, gmail_api: () => answering, graph_api: () => answering };
    expect(
      await runInTenant(tenant, () => handleCalendarEventPushTask(runtime, { eventItemId: walk }, { adapters })),
    ).toEqual({ kind: "conflict" });
    expect(await liveEventsNamed("Run")).toEqual([run]);
    expect(await eventOf(runRemoteId)).toBe(run);
    expect(await pushState(walk)).toMatchObject({ status: "conflict" });
  });

  describe("with the stored Events inside the sync window", () => {
    pinServerDay("2026-12-01");

    it("keeps an Event a push stored after a full fetch was listed, and still trashes one the fetch lost", async () => {
      const fake = provider();
      const accountId = await syncedAccount(fake);
      const dinner = await eventOf("dinner");
      const swim = await createEvent(await calendarOf("family"), "Swim");
      // Forgetting the cursor makes the next fetch a full one, listed before the push below creates the Event.
      await admin.query("UPDATE calendar_remote_state SET sync_token = NULL WHERE remote_id = 'family'");
      fake.deleteEvent("family", "dinner");
      const base = fake.adapter();
      const pushingAfterListing: CalendarSyncAdapter = {
        ...base,
        fetchChanges: async (calendar, cursor, options) => {
          const changes = await base.fetchChanges(calendar, cursor, options);
          if (calendar.remoteId === "family")
            expect(await runPush(swim, fake)).toEqual({ kind: "sent", operation: "create" });
          return changes;
        },
      };
      const adapters = {
        imap: () => pushingAfterListing,
        gmail_api: () => pushingAfterListing,
        graph_api: () => pushingAfterListing,
      };

      const pass = await runInTenant(tenant, () =>
        handleCalendarAccountSyncTask(runtime, { accountItemId: accountId }, { adapters }),
      );

      expect(pass).toMatchObject({ kind: "applied", cancelled: [{ eventItemId: dinner }] });
      expect(await liveEventsNamed("Swim")).toEqual([swim]);
      expect(await liveEventsNamed("Dinner")).toEqual([]);
      expect(await pushState(swim)).toMatchObject({ status: "sent" });
    });
  });

  it("keeps the Event a pass made for a create when a change of it is in flight while the push stores", async () => {
    const fake = provider();
    const accountId = await syncedAccount(fake);
    const swim = await createEvent(await calendarOf("family"), "Swim");
    let commitEdit = () => {};
    const mayCommit = new Promise<void>((resolve) => (commitEdit = resolve));
    let edited = () => {};
    const hasEdited = new Promise<void>((resolve) => (edited = resolve));
    let edit: Promise<unknown> = Promise.resolve();
    let twin = "";
    fake.beforeNextPutAnswer = async () => {
      expect((await runPass(accountId, fake))?.kind).toBe("applied");
      twin = (await liveEventsNamed("Swim")).find((id) => id !== swim) ?? "";
      // A user edit of the pass's Event, written but not yet committed.
      edit = inTenant(async (client) => {
        await updateItemWithClient(
          client,
          {
            databaseId: (await resolveCalendarSyncIds(client))!.eventsDatabaseId,
            itemId: twin,
            propertiesPatch: { place: "Lake" },
          },
          { writer: USER },
        );
        edited();
        await mayCommit;
      });
      await Promise.race([hasEdited, edit]);
    };

    const push = runPush(swim, fake);
    for (let attempt = 0; attempt < 200; attempt++) {
      const { rows } = await admin.query<{ waiting: number }>(
        "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
      if ((rows[0]?.waiting ?? 0) > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    commitEdit();
    await edit;

    expect(await push).toEqual({ kind: "conflict" });
    expect((await liveEventsNamed("Swim")).sort()).toEqual([swim, twin].sort());
    expect(await pushState(twin)).toMatchObject({ status: "pending" });
    expect(await pushState(swim)).toMatchObject({ status: "conflict" });
  });

  it("runs one push of an Event at a time, and a change made meanwhile is pushed after it", async () => {
    const fake = provider();
    await syncedAccount(fake);
    const swim = await createEvent(await calendarOf("family"), "Swim");
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    let written = () => {};
    const writing = new Promise<void>((resolve) => (written = resolve));
    fake.beforeNextPutAnswer = async () => {
      written();
      await released;
    };
    const first = runPush(swim, fake);
    await writing;
    await patchEvent(swim, { place: "Lake" });

    expect(await runPush(swim, fake)).toEqual({ kind: "deferred" });
    expect(await pushJobDue(swim)).toBe(false);
    release();
    expect(await first).toEqual({ kind: "sent", operation: "create" });
    expect(await pushJobDue(swim)).toBe(true);

    expect(await runPush(swim, fake)).toEqual({ kind: "sent", operation: "update" });
    const swims = fake.events("family").filter((event) => event.fields.name === "Swim");
    expect(swims.map((event) => event.fields.place)).toEqual(["Lake"]);
    expect(fake.writes.filter((write) => write.kind === "put")).toHaveLength(2);
  });

  it("refuses to push from a stored base whose fields break their contract", async () => {
    const fake = provider();
    await syncedAccount(fake);
    const dinner = await eventOf("dinner");
    await admin.query(
      "UPDATE event_remote_state SET base_snapshot = jsonb_set(base_snapshot, '{fields,date}', '5') WHERE event_item_id = $1",
      [dinner],
    );
    await patchEvent(dinner, { place: "Garden" });

    await expect(runPush(dinner, fake)).rejects.toThrow("stored base snapshot");
    expect(fake.writes.filter((write) => write.kind === "put")).toEqual([]);
    expect(await pushState(dinner)).toMatchObject({ status: "pending", attempts: 1, last_error_code: "unexpected" });
  });

  it("pushes nothing for another tenant's Event", async () => {
    const fake = provider();
    await syncedAccount(fake);
    const dinner = await eventOf("dinner");
    await patchEvent(dinner, { name: "Family dinner" });

    expect(await runPush(dinner, fake, foreign)).toEqual({ kind: "nothing" });
    expect(fake.writes.filter((write) => write.kind === "put")).toEqual([]);
    expect(await pushState(dinner)).toMatchObject({ status: "pending" });
  });
});

describe.each([
  {
    provider: "graph" as const,
    remoteId: "graph-review",
    renamed: { subject: "Renamed" },
    moved: { location: { displayName: "Room 9", address: { city: "Brno" } } },
    hidden: {
      sensitivity: "private",
      end: { dateTime: "2026-11-24T13:45:00.0000000", timeZone: "UTC" },
    },
    timeTo: "14:45",
    kept: { body: { contentType: "html", content: GRAPH_HTML_BODY }, reminderMinutesBeforeStart: 15 },
  },
  {
    provider: "google" as const,
    remoteId: "google-dentist",
    renamed: { summary: "Renamed" },
    moved: { location: "Room 9" },
    hidden: {
      visibility: "private",
      end: { dateTime: "2026-11-25T10:45:00+01:00", timeZone: "Europe/Prague" },
    },
    timeTo: "10:45",
    kept: { description: "<b>Bring</b> the card", reminders: GOOGLE_REMINDERS },
  },
])("a push of a rename to a $provider account", (given) => {
  const { provider: name, remoteId, renamed, moved, kept } = given;
  let providers: CalendarHttpProviders;

  beforeEach(async () => {
    providers = new CalendarHttpProviders();
    useCalendarHttpProviders(runtime, providers);
    await syncHttpCalendarAccount(runtime, tenant, name);
  });

  afterEach(() => useCalendarHttpProviders(runtime, null));

  const push = (eventItemId: string) =>
    runInTenant(tenant, () => handleCalendarEventPushTask(runtime, { eventItemId }));
  const stored = () => (name === "graph" ? providers.graphEvent : providers.googleEvent);

  it("sends the name alone", async () => {
    const eventItemId = await eventOf(remoteId);
    await patchEvent(eventItemId, { name: "Renamed" });

    expect(await push(eventItemId)).toEqual({ kind: "sent", operation: "update" });

    expect(providers.patches).toEqual([{ provider: name, status: 200, body: renamed }]);
    expect(stored()).toMatchObject({ ...renamed, ...kept });
  });

  it("sends the name alone again after a conflict", async () => {
    const eventItemId = await eventOf(remoteId);
    providers.changeAtProvider(name, moved);
    await patchEvent(eventItemId, { name: "Renamed" });

    expect(await push(eventItemId)).toEqual({ kind: "merged", overwritten: [] });

    expect(providers.patches).toEqual([
      { provider: name, status: 412, body: renamed },
      { provider: name, status: 200, body: renamed },
    ]);
    expect(stored()).toMatchObject({ ...renamed, ...moved, ...kept });
    expect(await properties(eventItemId)).toMatchObject({ name: "Renamed", place: "Room 9" });
  });

  it("keeps the title and every detail when it meets a version whose details are hidden, and is given up", async () => {
    const eventItemId = await eventOf(remoteId);
    const { place, description, url } = await properties(eventItemId);
    providers.googleRole = "writerWithoutPrivateAccess";
    providers.canViewPrivateItems = false;
    providers.changeAtProvider(name, given.hidden);
    await patchEvent(eventItemId, { name: "Renamed" });

    for (let attempt = 1; attempt < MAX_EVENT_PUSH_ATTEMPTS; attempt += 1) {
      await expect(push(eventItemId)).rejects.toThrow("403");
    }
    expect(await push(eventItemId)).toMatchObject({ kind: "failed" });

    expect(await pushState(eventItemId)).toMatchObject({ status: "failed" });
    expect(place).toBeTypeOf("string");
    expect(await properties(eventItemId)).toMatchObject({ name: "Renamed", place, description, timeTo: given.timeTo });
    expect((await properties(eventItemId)).url).toBe(url);
    expect(providers.patches.map(({ status, body }) => [status, body])).toEqual([
      [412, renamed],
      ...Array.from({ length: MAX_EVENT_PUSH_ATTEMPTS }, () => [403, renamed]),
    ]);
    expect(await overwrittenNotifications()).toEqual([]);
  });
});

describe("the push of a series whose details were hidden when it was first seen", () => {
  const RULE = "FREQ=WEEKLY;BYDAY=FR";
  const seen = (fields: Partial<RemoteEventFields> = {}): RemoteEvent =>
    remoteEvent("weekly", {
      fields: remoteFields({
        name: "Weekly",
        date: "2026-11-27",
        timeFrom: "08:00",
        timeTo: "08:30",
        timeZone: "Europe/Prague",
        recurrenceRule: RULE,
        ...fields,
      }),
    });

  /** `named`: what the provider names of the rule while it hides the rest. */
  async function hiddenSeries(named: Partial<RemoteEventFields> = {}) {
    const fake = provider();
    const hidden = hiddenEvent(seen());
    // With the ETag it has once the details are seen.
    fake.putEvent("family", { ...hidden, etag: seen().etag, fields: { ...hidden.fields, ...named } });
    const accountId = await syncedAccount(fake);
    return { fake, accountId, seriesId: await eventOf("weekly") };
  }

  /** The Event of the series' day 2026-12-04. */
  async function openedDay(seriesId: string): Promise<string> {
    const { eventId } = await inTenant((client) =>
      ensureEventPage(client, `${seriesId}@2026-12-04`, { writer: USER, actingUserId: randomUUID() }),
    );
    return eventId;
  }

  async function trashedDay(seriesId: string): Promise<string> {
    const pageId = await openedDay(seriesId);
    await trash(pageId);
    return pageId;
  }

  const WAITS = { kind: "waiting", code: "seriesChanged" };
  const RULE_HIDDEN = { kind: "waiting", code: "seriesHidden" };
  const putsOf = (fake: FakeCalendarProvider) => fake.writes.filter(({ kind }) => kind === "put");

  it("sends a new time with the rule and the excluded days it reads first, also with the stored ETag", async () => {
    const { fake, seriesId } = await hiddenSeries();
    await patchEvent(seriesId, { timeFrom: "10:00", timeTo: "10:30" });
    fake.putEvent("family", seen({ exceptionDates: ["2026-12-04T08:00"] }));

    expect(await runPush(seriesId, fake)).toEqual({ kind: "merged", overwritten: [] });

    const merged = { name: "Weekly", timeFrom: "10:00", recurrenceRule: RULE, exceptionDates: ["2026-12-04T10:00"] };
    expect(fake.event("family", "weekly").fields).toMatchObject(merged);
    expect(await properties(seriesId)).toMatchObject(merged);
    expect(await baseSnapshot(seriesId)).not.toHaveProperty("detailsHidden");
  });

  it.each([{ restored: false }, { restored: true }])(
    "excludes a trashed day once the push of the series has read the rule; restored between: $restored",
    async ({ restored }) => {
      const { fake, accountId, seriesId } = await hiddenSeries();
      await patchEvent(seriesId, { name: "Weekly", recurrence: { kind: "weekdays", days: ["fri"] } });
      const pageId = await trashedDay(seriesId);
      if (restored) {
        await restore(pageId);
        await trash(pageId);
      }
      const takeSyncJob = async () =>
        (
          await admin.query("DELETE FROM graphile_worker._private_jobs WHERE key = $1", [
            `calendar-account-sync:${accountId}`,
          ])
        ).rowCount;
      await takeSyncJob();
      for (let wait = 0; wait <= MAX_EVENT_PUSH_ATTEMPTS; wait += 1) {
        expect(await runPush(pageId, fake)).toEqual(RULE_HIDDEN);
        // Only the first wait queues a pass, also while the change of the series waits.
        expect(await takeSyncJob()).toBe(wait === 0 ? 1 : 0);
        await runPass(accountId, fake);
      }
      fake.putEvent("family", seen({ exceptionDates: ["2026-12-11T08:00"] }));
      expect(await runPush(pageId, fake)).toEqual(RULE_HIDDEN);
      expect(putsOf(fake)).toEqual([]);

      expect(await runPush(seriesId, fake)).toMatchObject({ kind: "merged" });
      expect(await runPush(pageId, fake)).toEqual({ kind: "sent", operation: "delete" });
      expect(fake.event("family", "weekly").fields).toMatchObject({
        recurrenceRule: RULE,
        exceptionDates: ["2026-12-04T08:00", "2026-12-11T08:00"],
      });
    },
  );

  it.each([{ what: "trashed" }, { what: "renamed" }] as const)(
    "waits with a $what day once the provider shows a day it excluded, also with the stored ETag",
    async ({ what }) => {
      const { fake, seriesId } = await hiddenSeries({ recurrenceRule: RULE });
      await patchEvent(seriesId, { name: "Weekly" });
      const pageId = what === "trashed" ? await trashedDay(seriesId) : await openedDay(seriesId);
      if (what === "renamed") await patchEvent(pageId, { name: "Our day" });
      fake.putEvent("family", seen({ exceptionDates: ["2026-12-11T08:00"] }));

      expect(await runPush(pageId, fake)).toEqual(WAITS);
      expect(putsOf(fake)).toEqual([]);
    },
  );

  /** The push is refused at every attempt, and given up after the last; nothing is written. */
  async function expectRefused(eventItemId: string, fake: FakeCalendarProvider): Promise<void> {
    for (let attempt = 1; attempt < MAX_EVENT_PUSH_ATTEMPTS; attempt += 1) {
      await expect(runPush(eventItemId, fake)).rejects.toThrow("replace details that the provider hides");
    }
    expect(await runPush(eventItemId, fake)).toMatchObject({ kind: "failed" });
    expect(await pushState(eventItemId)).toMatchObject({ status: "failed" });
    expect(putsOf(fake)).toEqual([]);
  }

  it("refuses a title while they stay hidden and takes the new time, and the title first seen then wins over it", async () => {
    const { fake, seriesId } = await hiddenSeries({ recurrenceRule: RULE });
    await patchEvent(seriesId, { name: "Ours" });
    const moved = hiddenEvent(seen({ timeTo: "09:00" }));
    fake.putEvent("family", { ...moved, etag: '"moved"', fields: { ...moved.fields, recurrenceRule: RULE } });

    await expectRefused(seriesId, fake);
    expect(await properties(seriesId)).toMatchObject({ name: "Ours", timeTo: "09:00", recurrenceRule: RULE });
    expect(await baseSnapshot(seriesId)).toHaveProperty("detailsHidden", true);

    fake.putEvent("family", { ...seen({ timeTo: "09:00", place: "Pool" }), etag: '"seen"' });
    await patchEvent(seriesId, { description: "Towels" });
    expect(await runPush(seriesId, fake)).toEqual({ kind: "merged", overwritten: ["name"] });
    const merged = { name: "Weekly", place: "Pool", description: "Towels" };
    expect(await properties(seriesId)).toMatchObject(merged);
    expect(fake.event("family", "weekly").fields).toMatchObject(merged);
    expect(await baseSnapshot(seriesId)).not.toHaveProperty("detailsHidden");
  });

  it("refuses a renamed day the provider has no exception of, while they stay hidden", async () => {
    const { fake, seriesId } = await hiddenSeries({ recurrenceRule: RULE });
    await patchEvent(seriesId, { name: "Weekly" });
    const pageId = await openedDay(seriesId);
    await patchEvent(pageId, { name: "Our day" });
    await expectRefused(pageId, fake);
    expect(await properties(pageId)).toMatchObject({ name: "Our day" });
  });

  it("excludes a trashed day once the rule is known, without a waiting title of the series", async () => {
    const { fake, seriesId } = await hiddenSeries({ recurrenceRule: RULE });
    const before = fake.event("family", "weekly").fields;
    await patchEvent(seriesId, { name: "Ours" });
    const pageId = await trashedDay(seriesId);
    expect(await runPush(pageId, fake)).toEqual({ kind: "sent", operation: "delete" });
    expect(fake.event("family", "weekly").fields).toEqual({ ...before, exceptionDates: ["2026-12-04T08:00"] });
    expect(await properties(seriesId)).toMatchObject({ name: "Ours" });
  });

  it("deletes the trashed series at the provider", async () => {
    const { fake, seriesId } = await hiddenSeries();
    await patchEvent(seriesId, { name: "Weekly" });
    await trash(seriesId);
    expect(await runPush(seriesId, fake)).toEqual({ kind: "sent", operation: "delete" });
    expect(fake.events("family").map(({ remoteId }) => remoteId)).not.toContain("weekly");
  });

  it("sends the move of the series where the provider has one of its own", async () => {
    const { fake, seriesId } = await hiddenSeries();
    const adapter: CalendarSyncAdapter = {
      ...fake.adapter(),
      moveEvent: async (from, to, event) => {
        const stored = fake.event(from.remoteId, event.remoteId);
        fake.deleteEvent(from.remoteId, event.remoteId);
        fake.putEvent(to.remoteId, stored);
        return { remoteId: stored.remoteId, href: stored.href, etag: stored.etag };
      },
    };
    const adapters = { imap: () => adapter, gmail_api: () => adapter, graph_api: () => adapter };
    await moveToWork(seriesId);

    expect(
      await runInTenant(tenant, () => handleCalendarEventPushTask(runtime, { eventItemId: seriesId }, { adapters })),
    ).toEqual({ kind: "sent", operation: "move" });

    expect(fake.events("family").map(({ remoteId }) => remoteId)).not.toContain("weekly");
    expect(fake.events("work").map(({ remoteId }) => remoteId)).toEqual(["weekly"]);
    expect(putsOf(fake)).toEqual([]);
    expect(await baseSnapshot(seriesId)).toHaveProperty("detailsHidden", true);
  });

  it.each([{ target: "another calendar of the account" }, { target: "a calendar of no account" }] as const)(
    "deletes nothing when a member moves the series to $target",
    async ({ target }) => {
      const { fake, seriesId } = await hiddenSeries();
      if (target === "a calendar of no account") {
        const { calendarsDatabaseId } = await ids();
        const local = await inTenant(() =>
          createChokePoint(runtime).createItem({
            databaseId: calendarsDatabaseId,
            properties: { name: "Mine" },
          }),
        );
        await moveFromFamily(seriesId, local.id);
      } else await moveToWork(seriesId);

      expect(await runPush(seriesId, fake)).toEqual({ kind: "failed", code: "unsupported" });

      expect(fake.events("family").map(({ remoteId }) => remoteId)).toContain("weekly");
      expect(fake.events("work")).toEqual([]);
    },
  );
});

describe("a provider rule replacing the `recurrence` of an Event made in the app", () => {
  const PROVIDER_RULE = "FREQ=WEEKLY;INTERVAL=2;BYDAY=SA";

  /** A pushed Saturday series with a `recurrence` rule and an end, and the account that synced it. */
  async function pushedSeries(fake: FakeCalendarProvider): Promise<{ accountId: string; series: string }> {
    const accountId = await syncedAccount(fake);
    const family = await calendarOf("family");
    const created = await inTenant((client) =>
      createEventInCalendar(
        client,
        {
          properties: {
            name: "Swim",
            date: "2026-11-28",
            timeFrom: "08:00",
            timeTo: "09:00",
            recurrence: { kind: "weekdays", days: ["sat"] },
            recurrenceEnd: "2027-03-27",
          },
        },
        family,
        { writer: USER },
      ),
    );
    expect(await runPush(created.id, fake)).toEqual({ kind: "sent", operation: "create" });
    const remote = fake.events("family").find((event) => event.fields.name === "Swim")!;
    expect(remote.fields.recurrenceRule).toBe("FREQ=WEEKLY;BYDAY=SA");
    return { accountId, series: created.id };
  }

  function changeRuleAtProvider(
    fake: FakeCalendarProvider,
    remote: RemoteEvent,
    fields: Partial<RemoteEvent["fields"]>,
  ) {
    fake.putEvent("family", {
      ...remote,
      etag: `${remote.etag}-changed`,
      fields: { ...remote.fields, recurrenceRule: PROVIDER_RULE, ...fields },
    });
  }

  it("merges into a push the provider's rule, which clears the local rule and its end", async () => {
    const fake = provider();
    const { series } = await pushedSeries(fake);
    const remote = fake.events("family").find((event) => event.fields.name === "Swim")!;
    await patchEvent(series, { name: "Swim club" });
    changeRuleAtProvider(fake, remote, {});

    expect(await runPush(series, fake)).toEqual({ kind: "merged", overwritten: [] });

    const stored = await properties(series);
    expect(stored).toMatchObject({ name: "Swim club", recurrenceRule: PROVIDER_RULE });
    expect(stored.recurrence ?? null).toBeNull();
    expect(stored.recurrenceEnd ?? null).toBeNull();
    expect(fake.event("family", remote.remoteId).fields).toMatchObject({
      name: "Swim club",
      recurrenceRule: PROVIDER_RULE,
    });
    expect(await pushState(series)).toMatchObject({ status: "sent" });
  });

  it("applies in a pass the provider's rule with the rest of its change, instead of skipping the Event", async () => {
    const fake = provider();
    const { accountId, series } = await pushedSeries(fake);
    const remote = fake.events("family").find((event) => event.fields.name === "Swim")!;
    changeRuleAtProvider(fake, remote, { name: "Swim club" });

    const pass = await runPass(accountId, fake);

    expect(pass).toMatchObject({ kind: "applied", skippedEvents: 0 });
    const stored = await properties(series);
    expect(stored).toMatchObject({ name: "Swim club", recurrenceRule: PROVIDER_RULE });
    expect(stored.recurrence ?? null).toBeNull();
    expect(stored.recurrenceEnd ?? null).toBeNull();
    expect(await runPass(accountId, fake)).toMatchObject({ kind: "applied", changed: [], skippedEvents: 0 });
  });
});

describe("the per-field merge", () => {
  const base = remoteFields({ name: "Dinner", date: "2026-11-27", place: "Home" });
  it.each([
    ["unchanged on both sides", {}, {}, {}, []],
    ["changed here only", { name: "Supper" }, {}, { name: "Supper" }, []],
    ["changed at the provider only", {}, { name: "Supper" }, { name: "Supper" }, []],
    ["changed alike on both sides", { name: "Supper" }, { name: "Supper" }, { name: "Supper" }, []],
    ["changed differently on both sides", { name: "Supper" }, { name: "Feast" }, { name: "Feast" }, ["name"]],
    ["different fields on each side", { name: "Supper" }, { place: "Garden" }, { name: "Supper", place: "Garden" }, []],
  ])("%s", (_case, local, remote, merged, overwritten) => {
    const result = mergeEventFields({ ...base }, { ...base, ...local }, { ...base, ...remote });
    expect(result).toEqual({ fields: { ...base, ...merged }, overwritten });
  });
});

describe("the merge of an Event the provider moved", () => {
  const base = remoteFields({
    name: "Dinner",
    date: "2026-11-27",
    timeFrom: "12:00",
    timeTo: "13:00",
    timeZone: "Europe/Prague",
  });
  const evening = { timeFrom: "18:00", timeTo: "19:00" };

  /** What the merge gives the Event and calls overwritten, on top of the fields no side changed. */
  type Expected = { fields: Partial<RemoteEventFields>; overwritten: EventMerge["overwritten"] };

  it.each<{
    what: string;
    base?: Partial<RemoteEventFields>;
    local: Partial<RemoteEventFields>;
    remote: Partial<RemoteEventFields>;
    personal: Expected;
    bound: Expected;
  }>([
    {
      what: "only its end, while both times changed here",
      local: evening,
      remote: { timeTo: "14:00" },
      personal: { fields: { timeFrom: "18:00", timeTo: "14:00" }, overwritten: ["timeTo"] },
      bound: { fields: { timeTo: "14:00" }, overwritten: ["timeFrom", "timeTo"] },
    },
    {
      what: "only to another zone",
      local: evening,
      remote: { timeZone: "America/New_York" },
      personal: { fields: { ...evening, timeZone: "America/New_York" }, overwritten: [] },
      bound: { fields: { timeZone: "America/New_York" }, overwritten: ["timeFrom", "timeTo"] },
    },
    {
      what: "not, but only dropped its zone",
      local: evening,
      remote: { timeZone: null },
      personal: { fields: { ...evening, timeZone: null }, overwritten: [] },
      bound: { fields: { ...evening, timeZone: null }, overwritten: [] },
    },
    {
      what: "not, but changed its place",
      local: evening,
      remote: { place: "Garden" },
      personal: { fields: { ...evening, place: "Garden" }, overwritten: [] },
      bound: { fields: { ...evening, place: "Garden" }, overwritten: [] },
    },
    {
      what: "to the times it has here",
      local: evening,
      remote: evening,
      personal: { fields: evening, overwritten: [] },
      bound: { fields: evening, overwritten: [] },
    },
    {
      what: "to the start it has here with an end that is only derived here",
      base: { timeTo: null },
      local: evening,
      remote: { timeFrom: "18:00", timeTo: null },
      personal: { fields: evening, overwritten: [] },
      bound: { fields: { timeFrom: "18:00", timeTo: null }, overwritten: [] },
    },
    {
      what: "and changed its name, which changed here too",
      local: { name: "Supper" },
      remote: { name: "Feast", date: "2026-11-28" },
      personal: { fields: { name: "Feast", date: "2026-11-28" }, overwritten: ["name"] },
      bound: { fields: { name: "Feast", date: "2026-11-28" }, overwritten: ["name"] },
    },
  ])("$what", ({ base: changedBase, local, remote, personal, bound }) => {
    const from = { ...base, ...changedBase };
    const sides = [{ ...from }, { ...from, ...local }, { ...from, ...remote }] as const;

    expect(mergeEventFields(...sides)).toEqual({ ...personal, fields: { ...from, ...personal.fields } });
    expect(mergeBoundEventFields(...sides)).toEqual({ ...bound, fields: { ...from, ...bound.fields } });
  });
});

describe("the page of an occurrence of a synced series", () => {
  /** A Friday series from 27 November 2026, 8:00-8:30 in Prague. */
  const WEEKLY: RemoteEvent = remoteEvent("weekly", {
    fields: remoteFields({
      name: "Weekly",
      date: "2026-11-27",
      timeFrom: "08:00",
      timeTo: "08:30",
      timeZone: "Europe/Prague",
      recurrenceRule: "FREQ=WEEKLY;BYDAY=FR",
    }),
  });

  async function seriesAndPage(fake: FakeCalendarProvider): Promise<{ accountId: string; pageId: string }> {
    fake.putEvent("family", WEEKLY);
    const accountId = await syncedAccount(fake);
    const series = await eventOf("weekly");
    const userId = randomUUID();
    const { eventId } = await inTenant((client) =>
      ensureEventPage(client, `${series}@2026-12-04`, { writer: USER, actingUserId: userId }),
    );
    return { accountId, pageId: eventId };
  }

  /** Runs the push and answers what it wrote, as the adapter got it. */
  async function writtenBy(eventItemId: string, fake: FakeCalendarProvider): Promise<PutRemoteEventInput[]> {
    const written: PutRemoteEventInput[] = [];
    const adapter = fake.adapter();
    const recording: CalendarSyncAdapter = {
      ...adapter,
      putEvent: (calendar, input, signal) => {
        written.push(input);
        return adapter.putEvent(calendar, input, signal);
      },
    };
    await runInTenant(tenant, () =>
      handleCalendarEventPushTask(runtime, { eventItemId }, { adapters: { imap: () => recording } }),
    );
    return written;
  }

  it("is sent nowhere while it equals its series", async () => {
    const fake = provider();
    const { pageId } = await seriesAndPage(fake);

    expect(await properties(pageId)).toMatchObject({
      name: "Weekly",
      date: "2026-12-04",
      recurrenceId: "2026-12-04T08:00",
    });
    expect(await pushState(pageId)).toBeNull();
    expect(await pushJobs(pageId)).toBe(0);
  });

  it("is sent as an override of its series' content once its time changes", async () => {
    const fake = provider();
    const { pageId } = await seriesAndPage(fake);

    await patchEvent(pageId, { timeFrom: "09:00", timeTo: "09:30" });

    expect(await pushState(pageId)).toMatchObject({ operation: "create", status: "pending" });
    expect(await pushJobs(pageId)).toBe(1);
    expect(await writtenBy(pageId, fake)).toEqual([
      expect.objectContaining({
        ref: null,
        seriesRef: expect.objectContaining({ remoteId: "weekly" }),
        base: WEEKLY.fields,
        fields: expect.objectContaining({ timeFrom: "09:00", timeTo: "09:30", recurrenceId: "2026-12-04T08:00" }),
      }),
    ]);
  });

  it("cancelled before it was sent is sent as an exception date of its series", async () => {
    const fake = provider();
    const { pageId } = await seriesAndPage(fake);
    const { eventsDatabaseId } = await ids();

    await inTenant((client) =>
      itemDeleteWithClient(client, eventsDatabaseId, pageId, {
        writer: USER,
        queueAffinity: createActionQueueAffinity(),
      }),
    );
    expect(await writtenBy(pageId, fake)).toEqual([
      {
        ref: { remoteId: "weekly", href: null, etag: WEEKLY.etag },
        base: WEEKLY.fields,
        fields: { ...WEEKLY.fields, exceptionDates: ["2026-12-04T08:00"] },
      },
    ]);

    expect(fake.event("family", "weekly").fields.exceptionDates).toContain("2026-12-04T08:00");
  });

  it("cancelled in a series that never reached a provider records no push", async () => {
    const { eventsDatabaseId } = await ids();
    const series = await runInTenant(tenant, () =>
      createChokePoint(runtime).createItem({
        databaseId: eventsDatabaseId,
        properties: {
          name: "Local weekly",
          date: "2026-11-27",
          timeFrom: "08:00",
          timeTo: "08:30",
          recurrence: { kind: "weekdays", days: ["fri"] },
        },
      }),
    );
    const { eventId } = await inTenant((client) =>
      ensureEventPage(client, `${series.id}@2026-12-04`, { writer: USER, actingUserId: randomUUID() }),
    );

    await inTenant((client) =>
      itemDeleteWithClient(client, eventsDatabaseId, eventId, {
        writer: USER,
        queueAffinity: createActionQueueAffinity(),
      }),
    );

    expect(await pushState(eventId)).toBeNull();
    expect(await pushJobs(eventId)).toBe(0);
  });

  it("becomes the provider's override of that day, instead of a second Event of it", async () => {
    const fake = provider();
    const { accountId, pageId } = await seriesAndPage(fake);
    fake.putEvent(
      "family",
      remoteEvent("weekly-2026-12-04", {
        seriesRemoteId: "weekly",
        fields: remoteFields({
          name: "Weekly (moved)",
          date: "2026-12-04",
          timeFrom: "10:00",
          timeTo: "10:30",
          timeZone: "Europe/Prague",
          recurrenceId: "2026-12-04T08:00",
        }),
      }),
    );

    expect((await runPass(accountId, fake))?.kind).toBe("applied");

    expect(await eventOf("weekly-2026-12-04")).toBe(pageId);
    expect(await properties(pageId)).toMatchObject({ name: "Weekly (moved)", timeFrom: "10:00", date: "2026-12-04" });
    expect(await liveEventsNamed("Weekly (moved)")).toEqual([pageId]);
  });

  describe("whose write the provider refuses because the series changed there", () => {
    const WAITS = { kind: "waiting", code: "seriesChanged" };

    const move = (eventItemId: string) => patchEvent(eventItemId, { timeFrom: "09:00", timeTo: "09:30" });

    const ACTS = [
      { what: "a change of the day", act: move },
      { what: "a cancellation of the day", act: trash },
    ];

    function refusedPush(eventItemId: string, fake: FakeCalendarProvider) {
      fake.failNextWrite = new CalendarSyncEventConflictError();
      return runPush(eventItemId, fake);
    }

    /** A newer version of the series at the provider. */
    function changeSeries(fake: FakeCalendarProvider, fields: Partial<RemoteEventFields>, version = 2): void {
      fake.putEvent("family", { ...WEEKLY, etag: `"weekly-${version}"`, fields: { ...WEEKLY.fields, ...fields } });
    }

    /** The account has a sync in the queue. */
    async function syncQueued(accountId: string): Promise<boolean> {
      const { rowCount } = await admin.query("SELECT 1 FROM graphile_worker.jobs WHERE key = $1", [
        `calendar-account-sync:${accountId}`,
      ]);
      return rowCount === 1;
    }

    /** Takes the queued push of the Event from the queue, as a worker does. */
    async function takePush(eventItemId: string): Promise<void> {
      const { rowCount } = await admin.query("DELETE FROM graphile_worker._private_jobs WHERE key = $1", [
        `calendar-event-push:${eventItemId}`,
      ]);
      expect(rowCount).toBe(1);
    }

    const writeCount = (fake: FakeCalendarProvider) => fake.writes.filter(({ kind }) => kind !== "get").length;

    it.each(ACTS)("waits with $what for a pass and is built from the series as it is then", async ({ act }) => {
      const fake = provider();
      const { accountId, pageId } = await seriesAndPage(fake);
      const series = await eventOf("weekly");
      await act(pageId);
      await takePush(pageId);
      changeSeries(fake, { place: "Room 9" });

      expect(await refusedPush(pageId, fake)).toEqual(WAITS);

      expect(await pushState(pageId)).toMatchObject({
        status: "pending",
        attempts: 1,
        last_error_code: "seriesChanged",
      });
      expect(await syncQueued(accountId)).toBe(true);
      expect(await pushJobs(pageId)).toBe(0);
      expect((await properties(series)).place ?? null).toBeNull();

      expect((await runPass(accountId, fake))?.kind).toBe("applied");
      expect((await properties(series)).place).toBe("Room 9");
      expect(await pushJobs(pageId)).toBe(1);
      const [written] = await writtenBy(pageId, fake);
      expect(written).toMatchObject({ base: { place: "Room 9" } });
      expect((written?.seriesRef ?? written?.ref)?.etag).toBe('"weekly-2"');
      expect(await pushState(pageId)).toMatchObject({ status: "sent" });
      expect(await overwrittenNotifications()).toEqual([]);
    });

    it.each(ACTS)(
      "gives $what up after the limit, which a newer version of the series starts again",
      async ({ act }) => {
        const fake = provider();
        const { accountId, pageId } = await seriesAndPage(fake);
        await act(pageId);
        const refuse = async (times: number) => {
          for (let attempt = 1; attempt <= times; attempt += 1) {
            expect(await refusedPush(pageId, fake)).toEqual(WAITS);
            await runPass(accountId, fake);
          }
        };
        await refuse(MAX_EVENT_PUSH_ATTEMPTS - 1);
        changeSeries(fake, { place: "Room 9" });
        await runPass(accountId, fake);
        expect(await pushState(pageId)).toMatchObject({ status: "pending", attempts: 0 });
        await refuse(MAX_EVENT_PUSH_ATTEMPTS - 1);

        expect(await refusedPush(pageId, fake)).toEqual({ kind: "conflict" });

        expect(await pushState(pageId)).toMatchObject({ status: "conflict", last_error_code: "remoteConflict" });
        expect(writeCount(fake)).toBe(0);
      },
    );

    describe.each([
      {
        fate: "lost the day",
        lose: (fake: FakeCalendarProvider) => changeSeries(fake, { exceptionDates: ["2026-12-04T08:00"] }),
        // The pass that took the day off told the change and forgot its push.
        settledChange: null,
      },
      {
        fate: "is gone",
        lose: (fake: FakeCalendarProvider) => fake.deleteEvent("family", "weekly"),
        settledChange: expect.objectContaining({ status: "sent" }),
      },
    ])("and the series $fate by the next pass", ({ lose, settledChange }) => {
      it("has nothing left to send of a cancellation", async () => {
        const fake = provider();
        const { accountId, pageId } = await seriesAndPage(fake);
        await trash(pageId);
        expect(await refusedPush(pageId, fake)).toEqual(WAITS);
        lose(fake);
        await runPass(accountId, fake);

        await runPush(pageId, fake);

        expect(await pushState(pageId)).toMatchObject({ status: "sent" });
        expect(writeCount(fake)).toBe(0);
        expect(await overwrittenNotifications()).toEqual([]);
      });

      it("tells that a change is lost, and settles it", async () => {
        const fake = provider();
        const { accountId, pageId } = await seriesAndPage(fake);
        await move(pageId);
        expect(await refusedPush(pageId, fake)).toEqual(WAITS);
        lose(fake);
        await runPass(accountId, fake);

        await runPush(pageId, fake);

        expect(await pushState(pageId)).toEqual(settledChange);
        expect(writeCount(fake)).toBe(0);
        expect(await overwrittenNotifications()).toMatchObject([{ source_id: pageId }]);
      });
    });

    it.each([
      {
        by: "a cancellation this calendar sent",
        exclude: async (fake: FakeCalendarProvider, _accountId: string, pageId: string) => {
          await trash(pageId);
          expect(await runPush(pageId, fake)).toEqual({ kind: "sent", operation: "delete" });
        },
      },
      {
        by: "the provider while the cancellation waited",
        exclude: async (fake: FakeCalendarProvider, _accountId: string, pageId: string) => {
          await trash(pageId);
          changeSeries(fake, { exceptionDates: ["2026-12-04T08:00"] });
        },
      },
      {
        by: "the provider, which deleted its exception of the day",
        exclude: async (fake: FakeCalendarProvider, accountId: string, pageId: string) => {
          await move(pageId);
          expect(await runPush(pageId, fake)).toEqual({ kind: "sent", operation: "create" });
          await runPass(accountId, fake);
          fake.deleteEvent("family", "weekly@2026-12-04T08:00");
          changeSeries(fake, { exceptionDates: ["2026-12-04T08:00"] });
        },
      },
      {
        by: "the provider, whose rule ends before the day",
        exclude: async (fake: FakeCalendarProvider, _accountId: string, pageId: string) => {
          await trash(pageId);
          changeSeries(fake, { recurrenceRule: "FREQ=WEEKLY;BYDAY=FR;UNTIL=20261127T070000Z" });
        },
      },
    ])("sends the restore of a day taken out by $by, although the series lacks it", async ({ exclude }) => {
      const fake = provider();
      const { accountId, pageId } = await seriesAndPage(fake);
      await exclude(fake, accountId, pageId);
      await runPass(accountId, fake);
      await restore(pageId);
      expect(await refusedPush(pageId, fake)).toEqual(WAITS);
      await runPass(accountId, fake);

      expect(await runPush(pageId, fake)).toEqual({ kind: "sent", operation: "create" });

      expect(fake.event("family", "weekly@2026-12-04T08:00").fields).toMatchObject({ date: "2026-12-04" });
      expect(await overwrittenNotifications()).toEqual([]);
      expect(await liveEventsNamed("Weekly")).toContain(pageId);
    });

    it.each([
      { what: "with a change of its own", change: move },
      { what: "that differs from its series in nothing", change: async () => undefined },
    ])("tells once that a refused restore $what is lost with its series, and settles it", async ({ change }) => {
      const fake = provider();
      const { accountId, pageId } = await seriesAndPage(fake);
      await trash(pageId);
      await runPush(pageId, fake);
      await runPass(accountId, fake);
      await restore(pageId);
      await change(pageId);
      expect(await refusedPush(pageId, fake)).toEqual(WAITS);
      fake.deleteEvent("family", "weekly");
      await runPass(accountId, fake);

      await runPush(pageId, fake);

      expect(await pushState(pageId)).toMatchObject({ status: "sent" });
      expect(await overwrittenNotifications()).toMatchObject([{ source_id: pageId }]);
    });

    it.each([
      { state: "before its first push", refuse: async () => undefined },
      {
        state: "after a refusal",
        refuse: async (pageId: string, fake: FakeCalendarProvider) => {
          expect(await refusedPush(pageId, fake)).toEqual(WAITS);
        },
      },
    ])("sends nothing for a restore cancelled again $state, as the series still lacks the day", async ({ refuse }) => {
      const fake = provider();
      const { accountId, pageId } = await seriesAndPage(fake);
      await trash(pageId);
      await runPush(pageId, fake);
      await runPass(accountId, fake);
      const sent = writeCount(fake);
      await restore(pageId);
      await refuse(pageId, fake);
      await trash(pageId);

      expect(await runPush(pageId, fake)).toEqual({ kind: "nothing" });

      expect(writeCount(fake)).toBe(sent);
      expect(await pushState(pageId)).toMatchObject({ status: "sent" });
      expect(fake.event("family", "weekly").fields.exceptionDates).toEqual(["2026-12-04T08:00"]);
      expect(await overwrittenNotifications()).toEqual([]);
    });

    it("does not count the provider's failures before the first refusal", async () => {
      const fake = provider();
      const { pageId } = await seriesAndPage(fake);
      await move(pageId);
      for (let attempt = 1; attempt < MAX_EVENT_PUSH_ATTEMPTS; attempt += 1) {
        fake.failNextWrite = new CalendarSyncProviderError("providerUnavailable");
        await expect(runPush(pageId, fake)).rejects.toMatchObject({ code: "providerUnavailable" });
      }

      expect(await refusedPush(pageId, fake)).toEqual(WAITS);

      expect(await pushState(pageId)).toMatchObject({ status: "pending", attempts: 1 });
    });

    /** The provider's own exception of the page's day, in a newer version of the series; the Event a pass makes of it. */
    async function exceptionAsAnotherEvent(accountId: string, fake: FakeCalendarProvider): Promise<string> {
      fake.putEvent(
        "family",
        remoteEvent("weekly@2026-12-04T08:00", {
          seriesRemoteId: "weekly",
          fields: {
            ...WEEKLY.fields,
            name: "Weekly (theirs)",
            date: "2026-12-04",
            recurrenceRule: null,
            recurrenceId: "2026-12-04T08:00",
          },
        }),
      );
      changeSeries(fake, {});
      await runPass(accountId, fake);
      return eventOf("weekly@2026-12-04T08:00");
    }

    it("does not send the restore of a day that would replace another Event's exception", async () => {
      const fake = provider();
      const { accountId, pageId } = await seriesAndPage(fake);
      await trash(pageId);
      await runPush(pageId, fake);
      const other = await exceptionAsAnotherEvent(accountId, fake);
      const exception = structuredClone(fake.event("family", "weekly@2026-12-04T08:00"));
      const sent = writeCount(fake);
      await restore(pageId);

      expect(await runPush(pageId, fake)).toEqual({ kind: "conflict" });

      expect(await pushState(pageId)).toMatchObject({ status: "conflict", last_error_code: "remoteConflict" });
      expect(writeCount(fake)).toBe(sent);
      expect(fake.event("family", "weekly@2026-12-04T08:00")).toEqual(exception);
      expect(other).not.toBe(pageId);
      expect(await eventOf("weekly@2026-12-04T08:00")).toBe(other);
      expect(await liveEventsNamed("Weekly (theirs)")).toEqual([other]);
    });

    it.each([
      { sent: "for the first time", before: async () => undefined },
      {
        sent: "after a refusal",
        before: async (pageId: string, fake: FakeCalendarProvider) => {
          expect(await refusedPush(pageId, fake)).toEqual(WAITS);
        },
      },
    ])("does not send, $sent, a cancellation that would delete another Event's exception", async ({ before }) => {
      const fake = provider();
      const { accountId, pageId } = await seriesAndPage(fake);
      await trash(pageId);
      await before(pageId, fake);
      const other = await exceptionAsAnotherEvent(accountId, fake);
      const exception = structuredClone(fake.event("family", "weekly@2026-12-04T08:00"));

      expect(await runPush(pageId, fake)).toEqual({ kind: "conflict" });

      expect(await pushState(pageId)).toMatchObject({ status: "conflict", last_error_code: "remoteConflict" });
      expect(writeCount(fake)).toBe(0);
      expect(fake.event("family", "weekly@2026-12-04T08:00")).toEqual(exception);
      expect(other).not.toBe(pageId);
      expect(await eventOf("weekly@2026-12-04T08:00")).toBe(other);
    });

    it("is a conflict at once when the exception belongs to another Event here, which stays", async () => {
      const fake = provider();
      const { accountId, pageId } = await seriesAndPage(fake);
      fake.putEvent("family", remoteEvent("weekly@2026-12-04T08:00"));
      await runPass(accountId, fake);
      const other = await eventOf("weekly@2026-12-04T08:00");
      await patchEvent(other, { name: "Another dinner" });
      await move(pageId);

      expect(await runPush(pageId, fake)).toEqual({ kind: "conflict" });

      expect(await pushState(pageId)).toMatchObject({ status: "conflict", last_error_code: "remoteConflict" });
      expect(await eventOf("weekly@2026-12-04T08:00")).toBe(other);
      expect(await liveEventsNamed("Another dinner")).toEqual([other]);
    });
  });
});

describeDaysOfCalDavSeries("personal", () => ({ admin, pool: runtime }));
