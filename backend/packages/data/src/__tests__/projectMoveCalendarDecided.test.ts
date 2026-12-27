// A project with every kind of event a calendar decides about moves into its space and back: nothing reaches the
// provider or mail, a day that is in another project stays out of every calendar, and each event is the owner's again.
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import { createRespondToEventAttendanceRouteHandler } from "../calendar/eventAttendanceRouteHandlers.js";
import { CALENDAR_MODULE_ID } from "../calendar/calendarModuleId.js";
import { createEventInCalendar } from "../calendar/defaultCalendarCreateHook.js";
import { ensureEventPage } from "../calendar/eventPages.js";
import { importSubscribedEvents } from "../calendar/subscribedEventsImport.js";
import { splitEventSeries } from "../calendar/eventSeriesFuture.js";
import { readCalendarTimeline } from "../calendar/timelineRead.js";
import { withTransaction } from "../db/pool.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { leaveSpace, transferSpaceOwnership } from "../tenancy/spaceMembers.js";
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
  runTransfer,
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

/** A weekly series the calendar already has. */
async function seriesOfTheProvider(owner: ShareOwner, fake: FakeCalendarProvider) {
  const weekly = { name: "Weekly", date: "2027-01-06", timeFrom: "08:00", recurrenceRule: "FREQ=WEEKLY;BYDAY=WE" };
  fake.putEvent("work", remoteEvent("weekly", weekly));
  const accountId = await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
  return { accountId, series: await syncedEventId(admin, owner.tenantId, "weekly") };
}

/** A weekly series made here in the account calendar, which alone can be split once nothing is bound to it. */
async function seriesMadeHere(owner: ShareOwner, fake: FakeCalendarProvider) {
  const accountId = await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
  const calendarId = (
    await rows("SELECT calendar_item_id FROM calendar_remote_state WHERE tenant_id = $1 AND remote_id = 'work'", [
      owner.tenantId,
    ])
  )[0]!.calendar_item_id as string;
  const { id } = await runInTenant(owner.tenantId, async () => {
    const created = await withTransaction(pool, (client) =>
      createEventInCalendar(
        client,
        {
          properties: {
            name: "Weekly",
            date: "2027-01-06",
            timeFrom: "08:00",
            recurrence: { kind: "weekdays", days: ["wed"] },
          },
        },
        calendarId,
        { writer: USER, actingUserId: owner.userId },
      ),
    );
    await handleCalendarEventPushTask(pool, { eventItemId: created.id }, { adapters: fake.registry() });
    return created;
  });
  await runAccountSyncPass(pool, owner.tenantId, accountId, fake);
  return { accountId, series: id };
}

/** A moved weekly series of the owner's calendar whose day on `date` is in another project. */
async function moveSeriesWithDayElsewhere(fake: FakeCalendarProvider, date: string, make = seriesOfTheProvider) {
  const owner = await newShareOwner(admin, pool);
  const { accountId, series } = await make(owner, fake);
  const [projectId, other] = [(await owner.world.newChain(1))[0]!, (await owner.world.newChain(1))[0]!];
  await owner.world.link("events", "project", series, projectId);
  const day = await runInTenant(owner.tenantId, () => openSeriesDay(pool, series, date, owner.userId));
  await admin.query(
    "DELETE FROM item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)",
    [owner.tenantId, day, projectId],
  );
  await owner.world.link("events", "project", day, other);

  const spaceId = (await moveAfterTwoFailures(owner, projectId)).spaceTenantId;
  await runQueuedPairingJobs(admin, pool, spaceId);
  await runQueuedBoundEventPushes(admin, pool, spaceId, fake.registry());
  await runAccountSyncPass(pool, owner.tenantId, accountId, fake);
  return { owner, accountId, spaceId, projectId, series, day };
}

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
    ({ owner, accountId, spaceId, projectId, series, day } = await moveSeriesWithDayElsewhere(fake, "2027-01-13"));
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

describe("the owner's trash of a day of a bound series that is in another project", () => {
  it("adds that one exception date at the provider and keeps the series otherwise", async () => {
    const fake = provider();
    const { owner, spaceId, series, day } = await moveSeriesWithDayElsewhere(fake, "2027-01-13");
    const before = structuredClone(fake.event("work", "weekly").fields);
    const eventsDatabase = (
      await rows("SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = 'events'", [owner.tenantId])
    )[0]!.id as string;

    await runInTenant(owner.tenantId, async () => {
      await createChokePoint(pool).softDeleteItem(eventsDatabase, day, owner.userId, USER);
      await handleCalendarEventPushTask(pool, { eventItemId: day }, { adapters: fake.registry() });
    });

    expect(fake.event("work", "weekly").fields).toEqual({ ...before, exceptionDates: ["2027-01-13T08:00"] });
    expect(
      await rows(
        `SELECT base_snapshot->'fields'->'exceptionDates' AS dates FROM bound_event_remote_state
          WHERE tenant_id = $1 AND space_tenant_id = $2 AND space_event_id = $3`,
        [owner.tenantId, spaceId, series],
      ),
    ).toEqual([{ dates: ["2027-01-13T08:00"] }]);
  });
});

describe("a meeting with guests whose last push was given up", () => {
  it("moves and still shows the failure on its source in the space", async () => {
    const fake = provider();
    const owner = await newShareOwner(admin, pool);
    fake.putEvent(
      "work",
      remoteEvent(
        "stuck",
        { name: "Stuck", date: "2027-01-07", timeFrom: "10:00" },
        { organizer: ME, attendees: [GUEST] },
      ),
    );
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const projectId = (await owner.world.newChain(1))[0]!;
    const meeting = await syncedEventId(admin, owner.tenantId, "stuck");
    await owner.world.link("events", "project", meeting, projectId);
    await admin.query(
      "INSERT INTO calendar_event_push_state (tenant_id, event_item_id, operation, status) VALUES ($1, $2, 'update', 'failed')",
      [owner.tenantId, meeting],
    );

    const spaceId = (await moveAfterTwoFailures(owner, projectId)).spaceTenantId;

    expect(await rows("SELECT status FROM bound_event_push_state WHERE tenant_id = $1", [spaceId])).toEqual([
      { status: "failed" },
    ]);
    expect(writesOf(fake)).toEqual([]);
  });
});

describe("a meeting somebody else organizes whose last push was given up", () => {
  it("is not moved, for its mirror in the space could not show the failure", async () => {
    const fake = provider();
    const owner = await newShareOwner(admin, pool);
    fake.putEvent(
      "work",
      remoteEvent(
        "stuck",
        { name: "Stuck", date: "2027-01-07", timeFrom: "10:00" },
        { organizer: GUEST, attendees: [ME] },
      ),
    );
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const projectId = (await owner.world.newChain(1))[0]!;
    const meeting = await syncedEventId(admin, owner.tenantId, "stuck");
    await owner.world.link("events", "project", meeting, projectId);
    const share = await prepareShare(admin, pool, owner, projectId);
    // Given up after the share was asked for, which is refused at once otherwise.
    await admin.query(
      "INSERT INTO calendar_event_push_state (tenant_id, event_item_id, operation, status) VALUES ($1, $2, 'update', 'failed')",
      [owner.tenantId, meeting],
    );
    await clearQueue(admin);

    await expect(runTransferStrictly(pool, share.id)).rejects.toThrow("project_not_shareable");
  });
});

describe("a day of another project that the provider's series lost", () => {
  it("names as overwritten only what the waiting change held beside the series' content", async () => {
    const fake = provider();
    const { owner, accountId, day } = await moveSeriesWithDayElsewhere(fake, "2027-01-13");
    const eventsDatabase = (
      await rows("SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = 'events'", [owner.tenantId])
    )[0]!.id as string;
    await runInTenant(owner.tenantId, () =>
      createChokePoint(pool).updateItem(
        { databaseId: eventsDatabase, itemId: day, propertiesPatch: { description: "Mine" } },
        owner.userId,
        owner.userId,
        USER,
      ),
    );
    // The provider refused the write once, because its series had changed.
    await admin.query(
      `UPDATE calendar_event_push_state SET last_error_code = 'seriesChanged'
        WHERE tenant_id = $1 AND event_item_id = $2`,
      [owner.tenantId, day],
    );
    const master = fake.event("work", "weekly");
    fake.putEvent("work", {
      ...master,
      etag: '"weekly-lost"',
      fields: { ...master.fields, recurrenceRule: "FREQ=WEEKLY;BYDAY=TH" },
    });
    await runAccountSyncPass(pool, owner.tenantId, accountId, fake);

    const result = await runInTenant(owner.tenantId, () =>
      handleCalendarEventPushTask(pool, { eventItemId: day }, { adapters: fake.registry() }),
    );

    // The day has an end that the series lacks, so both are what the change held; the name is the series' own.
    expect(result).toEqual({ kind: "merged", overwritten: ["timeTo", "description"] });
  });
});

describe("a split of a series before a day that is in another project", () => {
  it("gives the mark to the new series on the shifted day, which no calendar is told", async () => {
    const fake = provider();
    const moved = await moveSeriesWithDayElsewhere(fake, "2027-01-20", seriesMadeHere);
    const { owner, accountId, spaceId, series } = moved;
    // A series is split only while no calendar is bound to it: the owner's calendar is gone.
    fake.removeCalendar("work");
    await runAccountSyncPass(pool, owner.tenantId, accountId, fake);
    const writtenBefore = fake.writes.length;

    const { item } = await runInSpace(spaceId, { userId: owner.userId, role: "owner" }, () =>
      withTransaction(pool, (client) =>
        splitEventSeries(client, { seriesId: series, from: "2027-01-13", to: "2027-01-14", userId: owner.userId }),
      ),
    );
    await runQueuedBoundEventPushes(admin, pool, spaceId, fake.registry());

    expect(await rows("SELECT series_id, day FROM event_days_elsewhere WHERE tenant_id = $1", [spaceId])).toEqual([
      { series_id: item.id, day: "2027-01-21" },
    ]);
    expect((await propertiesOf(spaceId, item.id))?.exceptionDates).toEqual(["2027-01-21T08:00"]);
    expect(fake.writes.slice(writtenBefore).filter(({ kind }) => kind !== "get")).toEqual([]);

    await bringBack(owner, moved.projectId);

    // Once: the item stands for the new series' day, and no entry is left that would hide it.
    expect(await propertiesOf(owner.tenantId, moved.day)).toMatchObject({ seriesId: item.id, date: "2027-01-21" });
    expect((await propertiesOf(owner.tenantId, item.id))?.exceptionDates ?? []).toEqual([]);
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

describe("a meeting the owner answered before the move", () => {
  it("waits for the answer to be sent and takes it along as the owner's response", async () => {
    const fake = provider();
    const owner = await newShareOwner(admin, pool);
    const invited = { ...ME, status: "needsAction" };
    fake.putEvent(
      "work",
      remoteEvent(
        "said",
        { name: "Said", date: "2027-01-07", timeFrom: "10:00" },
        { organizer: BOSS, attendees: [invited] },
      ),
    );
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const projectId = (await owner.world.newChain(1))[0]!;
    const meeting = await syncedEventId(admin, owner.tenantId, "said");
    await owner.world.link("events", "project", meeting, projectId);
    await clearQueue(admin);
    await runInTenant(owner.tenantId, () =>
      createRespondToEventAttendanceRouteHandler(pool)({
        params: { id: meeting },
        body: { response: "accepted" },
        identity: { user: { id: owner.userId } },
      }),
    );
    const share = await prepareShare(admin, pool, owner, projectId);

    await runTransfer(pool, share.id);
    expect(await rows("SELECT tenant_id FROM items WHERE id = $1", [meeting])).toEqual([{ tenant_id: owner.tenantId }]);
    await clearQueue(admin);
    await letLeaseRunOut(admin, share.id);
    await runTransferStrictly(pool, share.id);

    expect(
      await rows("SELECT value FROM member_property_values WHERE tenant_id = $1 AND item_id = $2", [
        share.spaceTenantId,
        meeting,
      ]),
    ).toEqual([{ value: "accepted" }]);
    expect(await outboundTasks()).toEqual([]);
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
  let projectId: string;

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

  /** A new owner's feed, with the companion of its meeting moved into the space of a project. */
  async function moveCompanion(): Promise<void> {
    owner = await newShareOwner(admin, pool);
    const calendars = await databaseOf(owner.tenantId, CALENDARS_MODULE_ID);
    projectId = (await owner.world.newChain(1))[0]!;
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
  }

  beforeAll(moveCompanion);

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

  it("gives the owner their feed entry back while the Event is trashed in the space", async () => {
    const events = await databaseOf(spaceId, "events");
    const inSpace = (work: () => Promise<unknown>) =>
      runInSpace(spaceId, { userId: owner.userId, role: "owner" }, work);

    await inSpace(() => createChokePoint(pool).softDeleteItem(events, companion, owner.userId, USER));
    await runQueuedPairingJobs(admin, pool, spaceId);
    expect(await namesIn("owner")).toEqual(["Townhall moved"]);

    await inSpace(() => createChokePoint(pool).restoreItem(events, companion, owner.userId, USER));
    await runQueuedPairingJobs(admin, pool, spaceId);
    expect(await namesIn("owner")).toEqual([]);
  });

  it("is the companion of its feed entry again after the return", async () => {
    await bringBack(owner, projectId);

    expect((await propertiesOf(owner.tenantId, companion))?.subscribedEventKey).toEqual(expect.any(String));
    expect(await rows("SELECT 1 FROM shared_companion_events WHERE tenant_id = $1", [owner.tenantId])).toEqual([]);
    expect(await namesIn("owner")).toEqual(["Townhall moved"]);
  });

  describe("once its owner owns the space no more", () => {
    let next: ShareOwner;

    const handOver = () =>
      runAsSystem("test", () =>
        transferSpaceOwnership(pool, { spaceId, actorUserId: owner.userId, newOwnerUserId: next.userId }),
      );
    const kept = () => rows("SELECT 1 FROM shared_companion_events WHERE tenant_id = $1", [owner.tenantId]);

    beforeEach(async () => {
      await moveCompanion();
      next = await newShareOwner(admin, pool);
      await runInTenant(spaceId, () =>
        withTransaction(pool, (client) => activateMembership(client, spaceId, next.userId, "editor")),
      );
      await clearQueue(admin);
    });

    it.each([
      ["handed the space over", handOver],
      [
        "left it after the handover",
        async () => {
          await handOver();
          await clearQueue(admin);
          await runAsSystem("test", () => leaveSpace(pool, spaceId, owner.userId));
        },
      ],
    ])("gives them their feed entry back when they %s", async (_how, end) => {
      expect(await namesIn("owner")).toEqual([]);

      await end();
      await runQueuedPairingJobs(admin, pool, owner.tenantId);

      expect(await namesIn("owner")).toEqual(["Townhall"]);
      expect(await kept()).toEqual([]);
    });

    it("leaves the new owner an Event of their own after the return", async () => {
      await handOver();
      await runQueuedPairingJobs(admin, pool, owner.tenantId);

      await bringBack(next, projectId);

      expect((await propertiesOf(next.tenantId, companion))?.name).toBe("Townhall");
      expect((await propertiesOf(next.tenantId, companion))?.subscribedEventKey ?? null).toBeNull();
      expect(await namesIn("owner")).toEqual(["Townhall"]);
    });
  });
});
