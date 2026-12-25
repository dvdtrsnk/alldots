// A project with every kind of event a calendar decides about moves into its space and back: nothing reaches the
// provider or mail, a day that is in another project stays out of every calendar, and each event is the owner's again.
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { startProjectShareEnd } from "../projectTransfer/startProjectShareEnd.js";
import {
  FakeCalendarProvider,
  remoteEvent,
  runAccountSyncPass,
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

const rows = async (sql: string, params: unknown[]) =>
  (await admin.query<Record<string, unknown>>(sql, params)).rows;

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
        { databaseId: eventsDatabase, itemId: series, propertiesPatch: { name: "Weekly renamed" } },
        owner.userId,
        owner.userId,
        USER,
      ),
    );
    await runQueuedBoundEventPushes(admin, pool, spaceId, fake.registry());

    expect(master().fields.name).toBe("Weekly renamed");
    expect(master().fields.exceptionDates ?? []).toEqual([]);
    expect(writesOf(fake).map(({ kind }) => kind)).toEqual(["put"]);
  });

  it("brings the provider's change of the day to the owner's item and no row of the space", async () => {
    fake.putEvent(
      "work",
      remoteEvent(
        "weekly-13",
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
