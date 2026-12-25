// A project with every kind of event a calendar decides about moves into its space and back: nothing reaches the
// provider or mail, a day that is in another project stays out of every calendar, and each event is the owner's again.
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import { createRespondToEventAttendanceRouteHandler } from "../calendar/eventAttendanceRouteHandlers.js";
import { CALENDAR_MODULE_ID } from "../calendar/calendarModuleId.js";
import { ensureEventPage } from "../calendar/eventPages.js";
import { importSubscribedEvents } from "../calendar/subscribedEventsImport.js";
import { readCalendarTimeline } from "../calendar/timelineRead.js";
import { withTransaction } from "../db/pool.js";
import { CALENDARS_MODULE_ID, SUBSCRIBED_EVENTS_MODULE_ID } from "../seed/calendarsKeys.js";
import { startProjectShareEnd } from "../projectTransfer/startProjectShareEnd.js";
import {
  FakeCalendarProvider,
  remoteEvent,
  runAccountSyncPass,
  runBoundEventReply,
  runQueuedBoundEventPushes,
  runQueuedPairingJobs,
  syncAccountCalendars,
  syncedEventId,
} from "../testSupport/accountCalendarFixture.js";
import { beforeStatementsAfter } from "../testSupport/lostConnection.js";
import {
  clearQueue,
  letLeaseRunOut,
  MOVE_MARK,
  newShareOwner,
  prepareShare,
  queuedJobs,
  runTransferStrictly,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { openSeriesDay } from "../testSupport/seriesDayFixture.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

const ME = { email: "me@example.test", name: null, role: null, status: "accepted" };
const BOSS = { email: "boss@example.test", name: "Boss", role: null, status: "accepted" };
const GUEST = { email: "guest@example.test", name: "Guest", role: null, status: "needsAction" };
const USER = { writerKind: "user" } as const;

let admin: Pool;
let pool: Pool;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
});

afterAll(async () => {
  await pool?.end();
  await admin?.end();
});

const rows = async (sql: string, params: unknown[]) => (await admin.query<Record<string, unknown>>(sql, params)).rows;

const writesOf = (fake: FakeCalendarProvider) => fake.writes.filter(({ kind }) => kind !== "get");

const outboundTasks = async () =>
  (await queuedJobs(admin))
    .map((job) => job.task)
    .filter((task) => /InvitationRespond|BoundEventReply|Attendees|mailSend/i.test(task));

const propertiesOf = async (tenantId: string, id: string) =>
  (await rows("SELECT properties FROM items WHERE tenant_id = $1 AND id = $2", [tenantId, id]))[0]?.properties as
    Record<string, unknown> | undefined;

function provider(): FakeCalendarProvider {
  const fake = new FakeCalendarProvider();
  for (const remoteId of ["work", "ro"]) {
    fake.addCalendar({
      remoteId,
      url: `/cal/${remoteId}/`,
      name: remoteId,
      color: null,
      readOnly: remoteId === "ro",
      ctag: null,
    });
  }
  return fake;
}

/** Moves the project, after the move was stopped twice at its first statement. */
async function moveAfterTwoFailures(owner: ShareOwner, projectId: string) {
  const share = await prepareShare(admin, pool, owner, projectId);
  await clearQueue(admin);
  for (let failure = 0; failure < 2; failure += 1) {
    const broken = beforeStatementsAfter(pool, MOVE_MARK, async (statement) => {
      if (statement !== "ROLLBACK") throw new Error("The connection was lost");
    });
    await expect(runTransferStrictly(broken, share.id)).rejects.toThrow("The connection was lost");
    await letLeaseRunOut(admin, share.id);
  }
  await runTransferStrictly(pool, share.id);
  return share;
}

async function bringBack(owner: ShareOwner, projectId: string) {
  const back = await runAsSystem("test", () =>
    startProjectShareEnd(pool, { userId: owner.userId, projectId, trash: false }),
  );
  await runTransferStrictly(pool, back.id);
}

describe("events a calendar decides about", () => {
  let owner: ShareOwner;
  const fake = provider();
  let accountId: string;
  let spaceId: string;
  let projectId: string;
  const event = { foreign: "", readOnly: "", guests: "" };
  let inSpace: { bindings: Record<string, unknown>[]; facts: Record<string, unknown>[] };

  beforeAll(async () => {
    owner = await newShareOwner(admin, pool);
    const at = { date: "2027-01-07", timeFrom: "10:00" };
    fake.putEvent("work", remoteEvent("foreign", { name: "Foreign", ...at }, { organizer: BOSS, attendees: [ME] }));
    fake.putEvent("ro", remoteEvent("readonly", { name: "Holiday", ...at }));
    fake.putEvent("work", remoteEvent("guests", { name: "Mine", ...at }, { organizer: ME, attendees: [GUEST] }));
    accountId = await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    projectId = (await owner.world.newChain(1))[0]!;
    event.foreign = await syncedEventId(admin, owner.tenantId, "foreign");
    event.readOnly = await syncedEventId(admin, owner.tenantId, "readonly");
    event.guests = await syncedEventId(admin, owner.tenantId, "guests");
    for (const id of Object.values(event)) await owner.world.link("events", "project", id, projectId);

    spaceId = (await moveAfterTwoFailures(owner, projectId)).spaceTenantId;
    await runQueuedPairingJobs(admin, pool, spaceId);
    await runQueuedBoundEventPushes(admin, pool, spaceId, fake.registry());
    await runAccountSyncPass(pool, owner.tenantId, accountId, fake);
    inSpace = {
      bindings: await rows("SELECT event_id, role FROM space_event_bindings WHERE tenant_id = $1", [spaceId]),
      facts: await rows("SELECT event_id, lock FROM event_calendar_facts WHERE tenant_id = $1", [spaceId]),
    };
  });

  it("binds what the account only attends or cannot write as a mirror, and the own meeting as the source", () => {
    expect(Object.fromEntries(inSpace.bindings.map((row) => [row.event_id, row.role]))).toEqual({
      [event.foreign]: "mirror",
      [event.readOnly]: "mirror",
      [event.guests]: "sourceOfTruth",
    });
    expect(Object.fromEntries(inSpace.facts.map((row) => [row.event_id, row.lock]))).toEqual({
      [event.foreign]: "organizedByOthers",
      [event.readOnly]: "readOnlyCalendar",
      [event.guests]: "guestsInvited",
    });
  });

  it("tells the provider and mail nothing through a failed move, the move and the return", async () => {
    await bringBack(owner, projectId);
    await runAccountSyncPass(pool, owner.tenantId, accountId, fake);

    expect(writesOf(fake)).toEqual([]);
    expect(await outboundTasks()).toEqual([]);
  });

  it("has every event again as the owner's, once, with no facts left", async () => {
    expect(
      (await rows("SELECT event_item_id FROM event_remote_state WHERE tenant_id = $1", [owner.tenantId]))
        .map((row) => row.event_item_id)
        .sort(),
    ).toEqual(Object.values(event).sort());
    expect(await rows("SELECT 1 FROM event_calendar_facts WHERE tenant_id = $1", [spaceId])).toEqual([]);
  });
});

describe("a day of a bound series that is in another project", () => {
  let owner: ShareOwner;
  const fake = provider();
  let accountId: string;
  let spaceId: string;
  let projectId: string;
  let series: string;
  let day: string;

  const marks = () => rows("SELECT day FROM event_days_elsewhere WHERE tenant_id = $1", [spaceId]);
  const master = () => fake.event("work", "weekly");

  beforeAll(async () => {
    owner = await newShareOwner(admin, pool);
    const weekly = { name: "Weekly", date: "2027-01-06", timeFrom: "08:00", recurrenceRule: "FREQ=WEEKLY;BYDAY=WE" };
    fake.putEvent("work", remoteEvent("weekly", weekly));
    accountId = await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const [shared, other] = [(await owner.world.newChain(1))[0]!, (await owner.world.newChain(1))[0]!];
    projectId = shared;
    series = await syncedEventId(admin, owner.tenantId, "weekly");
    await owner.world.link("events", "project", series, shared);
    day = await runInTenant(owner.tenantId, () => openSeriesDay(pool, series, "2027-01-13", owner.userId));
    await admin.query(
      "DELETE FROM item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)",
      [owner.tenantId, day, shared],
    );
    await owner.world.link("events", "project", day, other);

    spaceId = (await moveAfterTwoFailures(owner, shared)).spaceTenantId;
    await runQueuedPairingJobs(admin, pool, spaceId);
    await runQueuedBoundEventPushes(admin, pool, spaceId, fake.registry());
    await runAccountSyncPass(pool, owner.tenantId, accountId, fake);
  });

  it("is left out of the series in the space and deleted nowhere", async () => {
    expect((await propertiesOf(spaceId, series))?.exceptionDates).toEqual(["2027-01-13T08:00"]);
    expect(await marks()).toEqual([{ day: "2027-01-13" }]);
    expect(writesOf(fake)).toEqual([]);
  });

  it("stays out of what a change of the series sends", async () => {
    const eventsDatabase = (
      await rows("SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = 'events'", [spaceId])
    )[0]!.id as string;
    await runInSpace(spaceId, { userId: owner.userId, role: "owner" }, () =>
      createChokePoint(pool).updateItem(
        { databaseId: eventsDatabase, itemId: series, propertiesPatch: { name: "Weekly renamed", timeFrom: "07:00" } },
        owner.userId,
        owner.userId,
        USER,
      ),
    );
    await runQueuedBoundEventPushes(admin, pool, spaceId, fake.registry());

    expect(master().fields).toMatchObject({ name: "Weekly renamed", timeFrom: "07:00" });
    expect(master().fields.exceptionDates ?? []).toEqual([]);
    expect(writesOf(fake).map(({ kind }) => kind)).toEqual(["put"]);
  });

  it("sends the owner's change of the day as a write of that one day", async () => {
    const before = fake.writes.length;
    const eventsDatabase = (
      await rows("SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = 'events'", [owner.tenantId])
    )[0]!.id as string;
    await runInTenant(owner.tenantId, async () => {
      await createChokePoint(pool).updateItem(
        { databaseId: eventsDatabase, itemId: day, propertiesPatch: { name: "Mine only" } },
        owner.userId,
        owner.userId,
        USER,
      );
      await handleCalendarEventPushTask(pool, { eventItemId: day }, { adapters: fake.registry() });
    });

    const writes = fake.writes.slice(before).filter(({ kind }) => kind !== "get");
    expect(writes.map(({ kind }) => kind)).toEqual(["put"]);
    expect(master().fields.name).toBe("Weekly renamed");
    expect(master().fields.exceptionDates ?? []).toEqual([]);
  });

  it("brings the provider's change of the day to the owner's item and no row of the space", async () => {
    fake.putEvent(
      "work",
      remoteEvent(
        "weekly@2027-01-13T08:00",
        { name: "Moved day", date: "2027-01-13", timeFrom: "09:00", recurrenceId: "2027-01-13T08:00" },
        { seriesRemoteId: "weekly", icalUid: "weekly@provider.example" },
      ),
    );
    await runAccountSyncPass(pool, owner.tenantId, accountId, fake);

    expect((await propertiesOf(owner.tenantId, day))?.name).toBe("Moved day");
    expect(
      await rows("SELECT 1 FROM items WHERE tenant_id = $1 AND properties->>'seriesId' = $2", [spaceId, series]),
    ).toEqual([]);
  });

  it("is one day of its series again after the return", async () => {
    await bringBack(owner, projectId);

    expect((await propertiesOf(owner.tenantId, series))?.exceptionDates ?? []).toEqual([]);
    expect((await propertiesOf(owner.tenantId, day))?.seriesId).toBe(series);
  });
});

describe("a day of a series somebody else organizes that is in another project", () => {
  it("is deleted nowhere and written nowhere, through the move, a sync and the return", async () => {
    const fake = provider();
    const owner = await newShareOwner(admin, pool);
    const weekly = {
      name: "Boss weekly",
      date: "2027-01-06",
      timeFrom: "08:00",
      recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
    };
    fake.putEvent("work", remoteEvent("bossly", weekly, { organizer: BOSS, attendees: [ME] }));
    const accountId = await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const [shared, other] = [(await owner.world.newChain(1))[0]!, (await owner.world.newChain(1))[0]!];
    const series = await syncedEventId(admin, owner.tenantId, "bossly");
    await owner.world.link("events", "project", series, shared);
    const day = await runInTenant(owner.tenantId, () => openSeriesDay(pool, series, "2027-01-13", owner.userId));
    await admin.query(
      "DELETE FROM item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)",
      [owner.tenantId, day, shared],
    );
    await owner.world.link("events", "project", day, other);

    const spaceId = (await moveAfterTwoFailures(owner, shared)).spaceTenantId;
    await runQueuedPairingJobs(admin, pool, spaceId);
    await runQueuedBoundEventPushes(admin, pool, spaceId, fake.registry());
    await runAccountSyncPass(pool, owner.tenantId, accountId, fake);
    await bringBack(owner, shared);
    await runAccountSyncPass(pool, owner.tenantId, accountId, fake);

    expect(writesOf(fake)).toEqual([]);
    expect((await propertiesOf(owner.tenantId, day))?.seriesId).toBe(series);
  });
});

describe("a moved meeting somebody else organizes", () => {
  it("takes the owner's answer, and only the answer reaches their provider", async () => {
    const fake = provider();
    const owner = await newShareOwner(admin, pool);
    const invited = { ...ME, status: "needsAction" };
    fake.putEvent(
      "work",
      remoteEvent(
        "asked",
        { name: "Asked", date: "2027-01-07", timeFrom: "10:00" },
        { organizer: BOSS, attendees: [invited] },
      ),
    );
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const projectId = (await owner.world.newChain(1))[0]!;
    const meeting = await syncedEventId(admin, owner.tenantId, "asked");
    await owner.world.link("events", "project", meeting, projectId);
    const spaceId = (await moveAfterTwoFailures(owner, projectId)).spaceTenantId;
    await runQueuedPairingJobs(admin, pool, spaceId);

    const answer = await runInSpace(spaceId, { userId: owner.userId, role: "owner" }, () =>
      createRespondToEventAttendanceRouteHandler(pool)({
        params: { id: meeting },
        body: { response: "declined" },
        identity: { user: { id: owner.userId } },
      }),
    );
    expect(answer.status).toBe(202);
    const replies = (await queuedJobs(admin)).filter((job) => job.task === CORE_TASK_NAMES.CALENDAR_BOUND_EVENT_REPLY);
    for (const reply of replies) await runBoundEventReply(pool, reply.tenantId!, reply.payload, fake);

    expect(writesOf(fake).map(({ kind }) => kind)).toEqual(["respond"]);
  });
});

describe("the companion of a subscribed event", () => {
  const townhall = (name: string) =>
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Test//EN",
      "BEGIN:VEVENT",
      "UID:townhall@example.test",
      `SUMMARY:${name}`,
      "DTSTART:20270107T090000",
      "DTEND:20270107T100000",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n");

  let owner: ShareOwner;
  let spaceId: string;
  let calendarId: string;
  let companion: string;

  const databaseOf = async (tenantId: string, moduleId: string) =>
    (await rows("SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = $2", [tenantId, moduleId]))[0]!
      .id as string;

  const importFeed = (name: string) =>
    runInTenant(owner.tenantId, () =>
      withTransaction(pool, (client) =>
        importSubscribedEvents(client, { calendarItemId: calendarId, body: townhall(name) }),
      ),
    );

  /** The names of the timeline's entries of the meeting's day. */
  const namesIn = async (scope: "owner" | "space") => {
    const read = () =>
      withTransaction(pool, (client) =>
        readCalendarTimeline(client, { from: "2027-01-07", to: "2027-01-07", shape: "full" }),
      );
    const timeline =
      scope === "owner"
        ? await runInTenant(owner.tenantId, read)
        : await runInSpace(spaceId, { userId: owner.userId, role: "editor" }, read);
    return timeline.items.flatMap((item) => ("title" in item && item.title.startsWith("Townhall") ? [item.title] : []));
  };

  beforeAll(async () => {
    owner = await newShareOwner(admin, pool);
    const calendars = await databaseOf(owner.tenantId, CALENDARS_MODULE_ID);
    const projectId = (await owner.world.newChain(1))[0]!;
    calendarId = (
      await runInTenant(owner.tenantId, () =>
        withTransaction(pool, (client) =>
          createItemWithClient(
            client,
            { databaseId: calendars, properties: { name: "Feed", color: "#8E8E93", kind: "subscription" } },
            { allowedSystemKeys: ["kind"], systemOwnerProcess: CALENDAR_MODULE_ID },
          ),
        ),
      )
    ).id;
    await importFeed("Townhall");
    const feedRow = (
      await rows("SELECT id FROM items WHERE tenant_id = $1 AND database_id = $2", [
        owner.tenantId,
        await databaseOf(owner.tenantId, SUBSCRIBED_EVENTS_MODULE_ID),
      ])
    )[0]!.id as string;
    companion = (
      await runInTenant(owner.tenantId, () =>
        withTransaction(pool, (client) =>
          ensureEventPage(client, feedRow, {
            writer: USER,
            actingUserId: owner.userId,
            humanWriterUserId: owner.userId,
          }),
        ),
      )
    ).eventId;
    await owner.world.link("events", "project", companion, projectId);
    spaceId = (await moveAfterTwoFailures(owner, projectId)).spaceTenantId;
  });

  // The owner's timeline is their own tenant's entries together with the space's.
  it("is once in its owner's timeline and once in the others'", async () => {
    expect(await namesIn("owner")).toEqual([]);
    expect(await namesIn("space")).toEqual(["Townhall"]);
  });

  it("follows a change of the feed", async () => {
    await importFeed("Townhall moved");
    await runQueuedPairingJobs(admin, pool, owner.tenantId);

    expect(await namesIn("owner")).toEqual([]);
    expect(await namesIn("space")).toEqual(["Townhall moved"]);
  });
});
