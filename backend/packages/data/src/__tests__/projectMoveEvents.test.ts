import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { startProjectShareEnd } from "../projectTransfer/startProjectShareEnd.js";
import type { ProjectTransfer } from "../projectTransfer/transferStore.js";
import {
  FakeCalendarProvider,
  remoteEvent,
  runAccountSyncPass,
  runQueuedBoundEventPushes,
  syncAccountCalendars,
  syncedEventId,
} from "../testSupport/accountCalendarFixture.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import { changeSeriesDay, openSeriesDay } from "../testSupport/seriesDayFixture.js";
import {
  clearQueue,
  newShareOwner,
  prepareShare,
  queuedJobs,
  runTransferStrictly,
  observingErrors,
  runTransfer,
  startShare,
  transfersOf,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

type Row = Record<string, unknown>;

let adminPool: Pool;
let pool: Pool;

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

const rows = async (sql: string, params: unknown[]): Promise<Row[]> => (await adminPool.query<Row>(sql, params)).rows;

/** The stored values of the items, by id. */
async function itemsOf(tenantId: string, ids: readonly string[]): Promise<Map<string, Record<string, unknown>>> {
  const found = await rows("SELECT id, properties FROM items WHERE tenant_id = $1 AND id = ANY($2::uuid[])", [
    tenantId,
    ids,
  ]);
  return new Map(found.map((row) => [row.id as string, row.properties as Record<string, unknown>]));
}

/** The calendar each of the items is in, by item id. */
async function calendarsOf(tenantId: string, ids: readonly string[]): Promise<Map<string, string>> {
  const found = await rows(
    `SELECT e.id AS event, c.id AS calendar FROM items e
       JOIN item_relations r ON r.tenant_id = e.tenant_id AND e.id IN (r.item_a, r.item_b)
       JOIN items c ON c.tenant_id = r.tenant_id AND c.id IN (r.item_a, r.item_b) AND c.id <> e.id
       JOIN databases d ON d.tenant_id = c.tenant_id AND d.id = c.database_id AND d.owner_module_id = 'calendars'
      WHERE e.tenant_id = $1 AND e.id = ANY($2::uuid[])`,
    [tenantId, ids],
  );
  return new Map(found.map((row) => [row.event as string, row.calendar as string]));
}

function provider(): FakeCalendarProvider {
  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
  return fake;
}

/** What the first step that fails throws when the project is shared; `undefined` when none does. */
async function shareRefusal(owner: ShareOwner, projectId: string): Promise<unknown> {
  const share = await startShare(pool, owner, projectId);
  const errors: unknown[] = [];
  await runTransfer(
    pool,
    share.id,
    observingErrors((_step, error) => errors.push(error)),
  );
  return errors[0];
}

async function bringBack(owner: ShareOwner, projectId: string): Promise<ProjectTransfer> {
  const back = await runAsSystem("test", () =>
    startProjectShareEnd(pool, { userId: owner.userId, projectId, trash: false }),
  );
  await runTransferStrictly(pool, back.id);
  return back;
}

describe("the events of a shared project", () => {
  let owner: ShareOwner;
  let fake: FakeCalendarProvider;
  let accountId: string;
  let projectId: string;
  let spaceId: string;
  const event = { local: "", series: "", changedDay: "", cancelledDay: "", bound: "" };
  let inSpace: Map<string, Record<string, unknown>>;
  let inSpaceCalendars: Map<string, string>;
  let ownerAfterMove: Row[];
  let boundState: Row[];
  let bindings: Row[];
  let providerBefore: string;
  let before: Map<string, Record<string, unknown>>;
  let beforeCalendars: Map<string, string>;

  const ids = () => Object.values(event).filter((id) => id !== event.cancelledDay);

  beforeAll(async () => {
    owner = await newShareOwner(adminPool, pool);
    const { world } = owner;
    fake = provider();
    fake.putEvent("work", remoteEvent("review", { name: "Review", date: "2027-01-07", timeFrom: "10:00" }));
    accountId = await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    projectId = (await world.newChain(1))[0]!;
    event.bound = await syncedEventId(adminPool, owner.tenantId, "review");
    await world.link("events", "project", event.bound, projectId);
    event.local = await world.newLinkedItem("events", "project", projectId, {
      name: "Kickoff",
      date: "2027-01-05",
      timeFrom: "09:00",
      alertMinutes: 10,
    });
    event.series = await world.newLinkedItem("events", "project", projectId, {
      name: "Standup",
      date: "2027-01-06",
      timeFrom: "08:00",
      recurrence: { kind: "weekdays", days: ["wed"] },
    });
    await runInTenant(owner.tenantId, async () => {
      event.changedDay = await openSeriesDay(pool, event.series, "2027-01-13", owner.userId);
      event.cancelledDay = await openSeriesDay(pool, event.series, "2027-01-20", owner.userId);
      await changeSeriesDay(pool, event.changedDay, { name: "Standup with tea" });
      await createChokePoint(pool).softDeleteItem(world.databaseId("events"), event.cancelledDay);
      await writePageTextBlocks(pool, event.local, ["Agenda"]);
    });
    before = await itemsOf(owner.tenantId, ids());
    beforeCalendars = await calendarsOf(owner.tenantId, ids());
    providerBefore = JSON.stringify(fake.events("work"));

    const share = await prepareShare(adminPool, pool, owner, projectId);
    await clearQueue(adminPool);
    await runTransferStrictly(pool, share.id);
    spaceId = share.spaceTenantId;
    inSpace = await itemsOf(spaceId, ids());
    inSpaceCalendars = await calendarsOf(spaceId, ids());
    ownerAfterMove = await rows("SELECT id FROM items WHERE tenant_id = $1 AND id = ANY($2::uuid[])", [
      owner.tenantId,
      [...ids(), event.cancelledDay],
    ]);
    boundState = await rows("SELECT space_event_id FROM bound_event_remote_state WHERE tenant_id = $1", [
      owner.tenantId,
    ]);
    bindings = await rows(
      "SELECT event_id, user_id, role, private_details, state FROM space_event_bindings WHERE tenant_id = $1",
      [spaceId],
    );
  });

  it("moves every event of the project with its id and keeps the cancelled day with its owner", () => {
    expect([...inSpace.keys()].sort()).toEqual(ids().sort());
    expect(ownerAfterMove).toEqual([{ id: event.cancelledDay }]);
  });

  it("leaves a cancelled day out of the series", () => {
    expect(inSpace.get(event.series)?.exceptionDates).toEqual(["2027-01-20T08:00"]);
  });

  it("puts every event into the one calendar of the space", () => {
    expect(new Set(inSpaceCalendars.values()).size).toBe(1);
    expect(inSpaceCalendars.size).toBe(ids().length);
  });

  it("keeps the event of the owner's calendar bound to it", () => {
    expect(bindings).toEqual([
      { event_id: event.bound, user_id: owner.userId, role: "sourceOfTruth", private_details: false, state: "active" },
    ]);
    expect(boundState).toEqual([{ space_event_id: event.bound }]);
  });

  it("tells the provider and mail nothing", async () => {
    expect(JSON.stringify(fake.events("work"))).toBe(providerBefore);
    const tasks = (await queuedJobs(adminPool)).map((job) => job.task);
    expect(tasks.filter((task) => /EventPush|InvitationRespond|Attendees|mailSend/i.test(task))).toEqual([]);
  });

  it("applies what the provider changes and imports nothing twice", async () => {
    fake.putEvent(
      "work",
      remoteEvent("review", { name: "Review moved", date: "2027-01-08", timeFrom: "10:00" }, { etag: '"review-2"' }),
    );
    await runAccountSyncPass(pool, owner.tenantId, accountId, fake);
    expect((await itemsOf(spaceId, [event.bound])).get(event.bound)?.name).toBe("Review moved");
    expect(await rows("SELECT 1 FROM event_remote_state WHERE tenant_id = $1", [owner.tenantId])).toEqual([]);
    expect(
      await rows(
        `SELECT 1 FROM items i JOIN databases d ON d.id = i.database_id
          WHERE i.tenant_id = $1 AND d.owner_module_id = 'events' AND i.properties->>'name' LIKE 'Review%'`,
        [owner.tenantId],
      ),
    ).toEqual([]);
  });

  describe("when the project comes back", () => {
    let after: Map<string, Record<string, unknown>>;
    let afterCalendars: Map<string, string>;

    beforeAll(async () => {
      await clearQueue(adminPool);
      await bringBack(owner, projectId);
      after = await itemsOf(owner.tenantId, ids());
      afterCalendars = await calendarsOf(owner.tenantId, ids());
    });

    it("has every event again, in the calendar it was in", () => {
      expect([...after.keys()].sort()).toEqual(ids().sort());
      expect(afterCalendars).toEqual(beforeCalendars);
      expect(after.get(event.local)?.alertMinutes).toBe(before.get(event.local)?.alertMinutes);
      expect(after.get(event.changedDay)?.name).toBe("Standup with tea");
    });

    it("follows the remote event as a personal one again and imports nothing twice", async () => {
      expect(await rows("SELECT event_item_id FROM event_remote_state WHERE tenant_id = $1", [owner.tenantId])).toEqual([
        { event_item_id: event.bound },
      ]);
      fake.putEvent(
        "work",
        remoteEvent("review", { name: "Review again", date: "2027-01-09", timeFrom: "10:00" }, { etag: '"review-3"' }),
      );
      await runAccountSyncPass(pool, owner.tenantId, accountId, fake);
      expect((await itemsOf(owner.tenantId, [event.bound])).get(event.bound)?.name).toBe("Review again");
      expect(fake.events("work").map((remote) => remote.remoteId)).toEqual(["review"]);
    });
  });
});

describe("an event a move cannot take", () => {
  const guest = { email: "guest@example.test", name: null, role: null, status: null };

  it.each([
    ["a meeting of another organizer", { organizer: { ...guest, email: "boss@example.test" } }],
    ["a meeting with a guest", { attendees: [guest] }],
  ])("refuses the project with %s and changes nothing", async (_label, extra) => {
    const owner = await newShareOwner(adminPool, pool);
    const fake = provider();
    fake.putEvent("work", remoteEvent("meeting", { name: "Meeting", date: "2027-01-07" }, extra));
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const projectId = (await owner.world.newChain(1))[0]!;
    const eventId = await syncedEventId(adminPool, owner.tenantId, "meeting");
    await owner.world.link("events", "project", eventId, projectId);
    const before = await itemsOf(owner.tenantId, [eventId, projectId]);

    expect(await shareRefusal(owner, projectId)).toMatchObject({
      cause: { code: "project_not_shareable", details: { part: "calendarEvents" } },
    });
    expect(await itemsOf(owner.tenantId, [eventId, projectId])).toEqual(before);
    expect(await transfersOf(adminPool, projectId)).toMatchObject([
      { error_code: "project_not_shareable", finished: true },
    ]);
  });
});

describe("a change of an event that waits for its provider", () => {
  it("reaches the provider once, from the space and again from the owner", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const fake = provider();
    fake.putEvent("work", remoteEvent("retro", { name: "Retro", date: "2027-01-07" }));
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const projectId = (await owner.world.newChain(1))[0]!;
    const eventId = await syncedEventId(adminPool, owner.tenantId, "retro");
    await owner.world.link("events", "project", eventId, projectId);
    const rename = (name: string) =>
      runInTenant(owner.tenantId, () =>
        createChokePoint(pool).updateItem(
          { databaseId: owner.world.databaseId("events"), itemId: eventId, propertiesPatch: { name } },
          owner.userId,
          owner.userId,
          { writerKind: "user" },
        ),
      );
    await rename("Retro in the space");
    await clearQueue(adminPool);
    const share = await prepareShare(adminPool, pool, owner, projectId);
    await runTransferStrictly(pool, share.id);
    expect(await runQueuedBoundEventPushes(adminPool, pool, share.spaceTenantId, fake.registry())).toBe(1);
    expect(fake.event("work", "retro").fields.name).toBe("Retro in the space");

    const push = await rows("SELECT status FROM bound_event_push_state WHERE tenant_id = $1", [share.spaceTenantId]);
    expect(push).toEqual([{ status: "sent" }]);
    await clearQueue(adminPool);
    await bringBack(owner, projectId);
    expect(await rows("SELECT 1 FROM calendar_event_push_state WHERE tenant_id = $1", [owner.tenantId])).toEqual([]);
  });
});
