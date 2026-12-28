import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { lockCalendarAccountSync } from "../calendar/sync/calendarAccountSyncGuard.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { MERGE_PROPOSAL_SOURCE_TABLE } from "../calendar/eventMergeProposals.js";
import { writeNotification } from "../notifications/notify.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { createRelationWithClient, deleteRelationWithClient } from "../chokePoint/relationOps.js";
import { withTransaction } from "../db/pool.js";
import { splitEventSeries } from "../calendar/eventSeriesFuture.js";
import { readCalendarTimeline } from "../calendar/timelineRead.js";
import { acceptMergeProposal } from "../calendar/eventMergeProposalAccept.js";
import { activateMembership, setCalendarWriteThrough } from "../tenancy/membershipsStore.js";
import { startProjectShareEnd } from "../projectTransfer/startProjectShareEnd.js";
import type { ProjectTransfer } from "../projectTransfer/transferStore.js";
import {
  FakeCalendarProvider,
  remoteEvent,
  runAccountSyncPass,
  runQueuedPairingJobs,
  runQueuedMergeProposalJobs,
  runQueuedBoundEventPushes,
  syncAccountCalendars,
  syncedEventId,
} from "../testSupport/accountCalendarFixture.js";
import { inviteGuestByEmail } from "../testSupport/eventGuestFixture.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import { purgeTrashedItem } from "../testSupport/projectReturnFixtures.js";
import { changeSeriesDay, openSeriesDay } from "../testSupport/seriesDayFixture.js";
import {
  clearQueue,
  letLeaseRunOut,
  newShareOwner,
  prepareShare,
  queuedJobs,
  runTransferStrictly,
  runTransfer,
  startShare,
  transfersOf,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { snapshotTenant } from "../testSupport/tenantSnapshot.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

type Row = Record<string, unknown>;

/** A promise somebody else settles. */
function signal(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => {};
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

const USER = { writerKind: "user" } as const;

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

/** Moves the Event between two of the owner's calendars, as the owner does. */
async function changeCalendar(owner: ShareOwner, eventId: string, from: string, to: string): Promise<void> {
  await owner.world.run(() =>
    withTransaction(pool, async (client) => {
      const property = await getPropertyByKey(client, owner.world.databaseId("events"), "calendar");
      const edge = { relationPropertyId: property!.id, callerItemId: eventId };
      await deleteRelationWithClient(client, { ...edge, targetItemId: from }, undefined, USER);
      await createRelationWithClient(client, { ...edge, targetItemId: to }, undefined, USER);
    }),
  );
}

/** How many Event entries the owner's timeline has on `date`. */
async function entriesOn(date: string): Promise<number> {
  const timeline = await withTransaction(pool, (client) =>
    readCalendarTimeline(client, { from: date, to: date, shape: "compact" }),
  );
  return timeline.items.filter((entry) => entry.kind === "event").length;
}

/** A day starts with the project of its series, and an Event has one project at a time. */
async function moveDayToProject(owner: ShareOwner, day: string, from: string, to: string): Promise<void> {
  await adminPool.query(
    "DELETE FROM item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)",
    [owner.tenantId, day, from],
  );
  await owner.world.link("events", "project", day, to);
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
      travelMinutes: 20,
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
      expect(after.get(event.local)).toMatchObject({
        alertMinutes: before.get(event.local)?.alertMinutes,
        travelMinutes: 20,
      });
      expect(after.get(event.changedDay)?.name).toBe("Standup with tea");
    });

    it("follows the remote event as a personal one again and imports nothing twice", async () => {
      expect(await rows("SELECT event_item_id FROM event_remote_state WHERE tenant_id = $1", [owner.tenantId])).toEqual(
        [{ event_item_id: event.bound }],
      );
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
  const localEvent = async (owner: ShareOwner) =>
    (
      await owner.world.run(() =>
        owner.world.cp.createItem({
          databaseId: owner.world.databaseId("events"),
          properties: { name: "Meeting", date: "2027-01-07" },
        }),
      )
    ).id;

  /** Only the mail pipeline writes the edge of an invitation to its Event. */
  const receivedBy = async (owner: ShareOwner, eventId: string, properties: Record<string, unknown>) => {
    const { id } = await owner.world.run(() =>
      owner.world.cp.createItem({ databaseId: owner.world.databaseId("invitations"), properties: {} }),
    );
    await adminPool.query("UPDATE items SET properties = properties || $2::jsonb WHERE id = $1", [
      id,
      JSON.stringify(properties),
    ]);
    await adminPool.query(
      `INSERT INTO item_relations (tenant_id, relation_definition_id, item_a, item_b)
       SELECT p.tenant_id, (p.config->>'relationDefinitionId')::uuid, $1, $2 FROM properties p
         JOIN databases d ON d.tenant_id = p.tenant_id AND d.id = p.database_id
        WHERE d.owner_module_id = 'invitations' AND p.key = 'event' AND p.tenant_id = $3`,
      [id, eventId, owner.tenantId],
    );
  };

  /** Each makes the Event of the project. */
  const CASES: [string, (owner: ShareOwner) => Promise<string>][] = [
    [
      "a guest invited by mail to one day of a series",
      async (owner) => {
        const eventId = (
          await owner.world.run(() =>
            owner.world.cp.createItem({
              databaseId: owner.world.databaseId("events"),
              properties: {
                name: "Meeting",
                date: "2027-01-07",
                timeFrom: "08:00",
                recurrence: { kind: "weekdays", days: ["thu"] },
              },
            }),
          )
        ).id;
        await runInTenant(owner.tenantId, async () => {
          const day = await openSeriesDay(pool, eventId, "2027-01-14", owner.userId);
          await withTransaction(pool, (client) => inviteGuestByEmail(client, day));
        });
        await clearQueue(adminPool);
        return eventId;
      },
    ],
    [
      "an event of a mail invitation",
      async (owner) => {
        const eventId = await localEvent(owner);
        await receivedBy(owner, eventId, {});
        return eventId;
      },
    ],
    [
      "a received meeting with a guest invited by mail",
      async (owner) => {
        const eventId = await localEvent(owner);
        await receivedBy(owner, eventId, { uid: "received-and-invited@example.test" });
        await runInTenant(owner.tenantId, () => withTransaction(pool, (client) => inviteGuestByEmail(client, eventId)));
        await clearQueue(adminPool);
        return eventId;
      },
    ],
    [
      "an event of two mail invitations",
      async (owner) => {
        const eventId = await localEvent(owner);
        await receivedBy(owner, eventId, { uid: "first@example.test" });
        await receivedBy(owner, eventId, { uid: "second@example.test" });
        return eventId;
      },
    ],
  ];

  it.each(CASES)("refuses the project with %s and changes nothing", async (_label, newEvent) => {
    const owner = await newShareOwner(adminPool, pool);
    const eventId = await newEvent(owner);
    const projectId = (await owner.world.newChain(1))[0]!;
    await owner.world.link("events", "project", eventId, projectId);
    const before = await snapshotTenant(adminPool, owner.tenantId);

    await expect(startShare(pool, owner, projectId)).rejects.toMatchObject({
      code: "project_not_shareable",
      details: { reason: "eventsNotSaved" },
    });
    const after = await snapshotTenant(adminPool, owner.tenantId);
    for (const table of ["items", "item_relations", "event_remote_state"]) {
      expect(after.get(table)).toEqual(before.get(table));
    }
    expect(await transfersOf(adminPool, projectId)).toEqual([]);
  });
});

describe("an event on its way out of an account calendar", () => {
  it("makes the move wait until it is sent, and refuses the project when the push is given up", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const fake = provider();
    fake.putEvent("work", remoteEvent("lunch", { name: "Lunch", date: "2027-01-07" }));
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const projectId = (await owner.world.newChain(1))[0]!;
    const eventId = await syncedEventId(adminPool, owner.tenantId, "lunch");
    await owner.world.link("events", "project", eventId, projectId);
    const [own] = await rows(
      `SELECT c.id FROM items c JOIN databases d ON d.tenant_id = c.tenant_id AND d.id = c.database_id
        WHERE c.tenant_id = $1 AND d.owner_module_id = 'calendars' AND c.properties->'isDefault' = 'true'::jsonb`,
      [owner.tenantId],
    );
    const work = (await calendarsOf(owner.tenantId, [eventId])).get(eventId)!;
    await changeCalendar(owner, eventId, work, own!.id as string);
    const share = await prepareShare(adminPool, pool, owner, projectId);

    await runTransfer(pool, share.id);
    expect([...(await itemsOf(owner.tenantId, [eventId])).keys()]).toEqual([eventId]);
    expect(await transfersOf(adminPool, projectId)).toMatchObject([{ state: "preparing" }]);

    await adminPool.query("UPDATE calendar_event_push_state SET status = 'failed' WHERE tenant_id = $1", [
      owner.tenantId,
    ]);
    await letLeaseRunOut(adminPool, share.id);
    await runTransfer(pool, share.id);
    expect(await transfersOf(adminPool, projectId)).toMatchObject([
      { state: "failed", error_code: "project_not_shareable" },
    ]);
  });
});

describe("a day cancelled in a series whose push is held", () => {
  it("still has its cancellation sent", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const fake = provider();
    fake.putEvent(
      "work",
      remoteEvent("sync", {
        name: "Sync",
        date: "2027-01-06",
        timeFrom: "08:00",
        recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
      }),
    );
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const projectId = (await owner.world.newChain(1))[0]!;
    const series = await syncedEventId(adminPool, owner.tenantId, "sync");
    await owner.world.link("events", "project", series, projectId);
    await runInTenant(owner.tenantId, async () => {
      const day = await openSeriesDay(pool, series, "2027-01-13", owner.userId);
      await createChokePoint(pool).updateItem(
        { databaseId: owner.world.databaseId("events"), itemId: series, propertiesPatch: { name: "Sync held" } },
        owner.userId,
        owner.userId,
        { writerKind: "user" },
      );
      await createChokePoint(pool).softDeleteItem(owner.world.databaseId("events"), day, undefined, {
        writerKind: "user",
      });
    });
    await adminPool.query(
      "UPDATE calendar_event_push_state SET status = 'conflict' WHERE tenant_id = $1 AND event_item_id = $2",
      [owner.tenantId, series],
    );

    const share = await prepareShare(adminPool, pool, owner, projectId);
    await runTransferStrictly(pool, share.id);

    expect(
      await rows("SELECT event_item_id, status FROM bound_event_push_state WHERE tenant_id = $1", [
        share.spaceTenantId,
      ]),
    ).toEqual([{ event_item_id: series, status: "pending" }]);
  });
});

describe("an event on its way into an account calendar", () => {
  it("makes the move wait until it is sent, and then moves bound to it", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const fake = provider();
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const projectId = (await owner.world.newChain(1))[0]!;
    const eventId = await owner.world.newLinkedItem("events", "project", projectId, {
      name: "Demo",
      date: "2027-01-07",
    });
    const own = (await calendarsOf(owner.tenantId, [eventId])).get(eventId)!;
    const [tracked] = await rows("SELECT calendar_item_id AS id FROM calendar_remote_state WHERE tenant_id = $1", [
      owner.tenantId,
    ]);
    const work = tracked!.id as string;
    await changeCalendar(owner, eventId, own, work);
    const share = await prepareShare(adminPool, pool, owner, projectId);

    await runTransfer(pool, share.id);
    expect(await transfersOf(adminPool, projectId)).toMatchObject([{ state: "preparing" }]);

    await runInTenant(owner.tenantId, () =>
      handleCalendarEventPushTask(pool, { eventItemId: eventId }, { adapters: fake.registry() }),
    );
    await letLeaseRunOut(adminPool, share.id);
    await runTransferStrictly(pool, share.id);
    expect(
      await rows("SELECT space_event_id FROM bound_event_remote_state WHERE tenant_id = $1", [owner.tenantId]),
    ).toEqual([{ space_event_id: eventId }]);
    expect(fake.events("work")).toHaveLength(1);
  });
});

describe("a change that still waits or is held when the project comes back", () => {
  it.each(["pending", "conflict", "failed"] as const)("goes on as the owner's own %s push", async (status) => {
    const owner = await newShareOwner(adminPool, pool);
    const fake = provider();
    fake.putEvent("work", remoteEvent("retro", { name: "Retro", date: "2027-01-07" }));
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const projectId = (await owner.world.newChain(1))[0]!;
    const eventId = await syncedEventId(adminPool, owner.tenantId, "retro");
    await owner.world.link("events", "project", eventId, projectId);
    await runInTenant(owner.tenantId, () =>
      createChokePoint(pool).updateItem(
        { databaseId: owner.world.databaseId("events"), itemId: eventId, propertiesPatch: { name: "Retro changed" } },
        owner.userId,
        owner.userId,
        { writerKind: "user" },
      ),
    );
    await adminPool.query("UPDATE calendar_event_push_state SET status = $2 WHERE tenant_id = $1", [
      owner.tenantId,
      status,
    ]);
    const share = await prepareShare(adminPool, pool, owner, projectId);
    await runTransferStrictly(pool, share.id);
    await clearQueue(adminPool);

    await bringBack(owner, projectId);

    expect(
      await rows("SELECT event_item_id, operation, status FROM calendar_event_push_state WHERE tenant_id = $1", [
        owner.tenantId,
      ]),
    ).toEqual([{ event_item_id: eventId, operation: "update", status }]);
    const sends = (await queuedJobs(adminPool)).filter((job) => job.task === CORE_TASK_NAMES.CALENDAR_EVENT_PUSH);
    expect(sends.map((job) => job.tenantId)).toEqual(status === "pending" ? [owner.tenantId] : []);
    if (status !== "pending") return;
    await runInTenant(owner.tenantId, () =>
      handleCalendarEventPushTask(pool, { eventItemId: eventId }, { adapters: fake.registry() }),
    );
    expect(fake.event("work", "retro").fields.name).toBe("Retro changed");
  });
});

describe("a change that waits for the calendar of another member when the project comes back", () => {
  it("ends with the binding and is not sent", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const fake = provider();
    fake.putEvent("work", remoteEvent("retro", { name: "Retro", date: "2027-01-07" }));
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const projectId = (await owner.world.newChain(1))[0]!;
    await owner.world.link("events", "project", await syncedEventId(adminPool, owner.tenantId, "retro"), projectId);
    await runInTenant(owner.tenantId, async () =>
      createChokePoint(pool).updateItem(
        {
          databaseId: owner.world.databaseId("events"),
          itemId: await syncedEventId(adminPool, owner.tenantId, "retro"),
          propertiesPatch: { name: "Retro changed" },
        },
        owner.userId,
        owner.userId,
        { writerKind: "user" },
      ),
    );
    const share = await prepareShare(adminPool, pool, owner, projectId);
    await runTransferStrictly(pool, share.id);
    // The source of the Event is no longer a calendar of the owner.
    await adminPool.query("UPDATE space_event_bindings SET user_id = NULL WHERE tenant_id = $1", [share.spaceTenantId]);
    await clearQueue(adminPool);

    await bringBack(owner, projectId);

    expect(
      await rows("SELECT event_item_id FROM calendar_event_push_state WHERE tenant_id = $1", [owner.tenantId]),
    ).toEqual([]);
    const sends = (await queuedJobs(adminPool)).filter((job) => job.task === CORE_TASK_NAMES.CALENDAR_EVENT_PUSH);
    expect(sends).toEqual([]);
  });
});

describe("an open merge proposal of a moved event", () => {
  it("is closed with its notification", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const projectId = (await owner.world.newChain(1))[0]!;
    const eventId = await owner.world.newLinkedItem("events", "project", projectId, {
      name: "Offsite",
      date: "2027-01-07",
    });
    await runInTenant(owner.tenantId, () =>
      withTransaction(pool, async (client) => {
        const { rows: proposal } = await client.query<{ id: string }>(
          "INSERT INTO event_merge_proposals (event_item_id, space_tenant_id, space_event_id) VALUES ($1, $2, $3) RETURNING id",
          [eventId, randomUUID(), randomUUID()],
        );
        await writeNotification(client, {
          userId: owner.userId,
          kind: "calendar_merge_proposed",
          bodyKey: "notification.calendar_merge_proposed.body",
          bodyParams: { event: "Offsite", space: "Team" },
          linkHref: `?page=event&id=${eventId}`,
          sourceTable: MERGE_PROPOSAL_SOURCE_TABLE,
          sourceId: proposal[0]!.id,
          transitionInstance: "proposed",
          payload: { eventId },
        });
      }),
    );

    const share = await prepareShare(adminPool, pool, owner, projectId);
    await runTransferStrictly(pool, share.id);

    expect(await rows("SELECT 1 FROM event_merge_proposals WHERE tenant_id = $1", [owner.tenantId])).toEqual([]);
    expect(
      await rows(
        "SELECT resolved_at IS NOT NULL AS resolved FROM notifications WHERE source_table = $1 AND tenant_id = $2",
        [MERGE_PROPOSAL_SOURCE_TABLE, owner.tenantId],
      ),
    ).toEqual([{ resolved: true }]);
  });
});

describe("a day of a series that has another project", () => {
  it("stays with the owner, and the series in the space leaves its date out", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const { world } = owner;
    const [shared, other] = [(await world.newChain(1))[0]!, (await world.newChain(1))[0]!];
    const series = await world.newLinkedItem("events", "project", shared, {
      name: "Standup",
      date: "2027-01-06",
      timeFrom: "08:00",
      recurrence: { kind: "weekdays", days: ["wed"] },
    });
    const day = await runInTenant(owner.tenantId, () => openSeriesDay(pool, series, "2027-01-13", owner.userId));
    await moveDayToProject(owner, day, shared, other);

    const share = await prepareShare(adminPool, pool, owner, shared);
    await runTransferStrictly(pool, share.id);

    expect([...(await itemsOf(owner.tenantId, [series, day])).keys()]).toEqual([day]);
    expect((await itemsOf(share.spaceTenantId, [series])).get(series)?.exceptionDates).toEqual(["2027-01-13T08:00"]);

    await bringBack(owner, shared);

    expect((await itemsOf(owner.tenantId, [series])).get(series)?.exceptionDates ?? []).toEqual([]);
    expect((await itemsOf(owner.tenantId, [day])).get(day)?.seriesId).toBe(series);
  });
});

describe("a day of another project while its series is shared", () => {
  /** What the owner does with the day; `trashed` is deleted while shared and still in the trash at the return. */
  type Fate = "lives" | "purged while shared" | "trashed, restored" | "trashed, purged";

  const cases = [
    { calendar: "no calendar", split: false },
    { calendar: "no calendar", split: true },
    { calendar: "the owner's account calendar", split: false },
  ].flatMap((series) =>
    (["lives", "purged while shared", "trashed, restored", "trashed, purged"] as const).map((fate) => ({
      ...series,
      fate,
    })),
  );

  it.each(cases)("$fate: in $calendar, split in the space $split", async ({ calendar, split, fate }) => {
    const owner = await newShareOwner(adminPool, pool);
    const { world } = owner;
    const fake = provider();
    const [shared, other] = [(await world.newChain(1))[0]!, (await world.newChain(1))[0]!];
    const weekly = { name: "Standup", date: "2027-01-06", timeFrom: "08:00" };
    let series: string;
    if (calendar === "no calendar") {
      const recurrence = { kind: "weekdays", days: ["wed"] };
      series = await world.newLinkedItem("events", "project", shared, { ...weekly, recurrence });
    } else {
      fake.putEvent("work", remoteEvent("standup", { ...weekly, recurrenceRule: "FREQ=WEEKLY;BYDAY=WE" }));
      await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
      series = await syncedEventId(adminPool, owner.tenantId, "standup");
      await world.link("events", "project", series, shared);
    }
    const day = await runInTenant(owner.tenantId, () => openSeriesDay(pool, series, "2027-01-20", owner.userId));
    await moveDayToProject(owner, day, shared, other);
    const share = await prepareShare(adminPool, pool, owner, shared);
    await runTransferStrictly(pool, share.id);

    let held = { seriesId: series, date: "2027-01-20" };
    if (split) {
      const { item } = await runInSpace(share.spaceTenantId, { userId: owner.userId, role: "owner" }, () =>
        withTransaction(pool, (client) =>
          splitEventSeries(client, { seriesId: series, from: "2027-01-13", to: "2027-01-14", userId: owner.userId }),
        ),
      );
      held = { seriesId: item.id, date: "2027-01-21" };
    }
    const events = world.databaseId("events");
    const purge = () => world.run(() => purgeTrashedItem(pool, day));
    if (fate !== "lives") await world.run(() => world.cp.softDeleteItem(events, day));
    if (fate === "purged while shared") await purge();
    await runQueuedBoundEventPushes(adminPool, pool, owner.tenantId, fake.registry());
    await clearQueue(adminPool);

    await bringBack(owner, shared);

    const sends = (await queuedJobs(adminPool)).filter((job) => job.task === CORE_TASK_NAMES.CALENDAR_EVENT_PUSH);
    expect(sends).toEqual([]);
    const shown = () => world.run(() => entriesOn(held.date));
    expect(await shown()).toBe(fate === "lives" ? 1 : 0);
    if (fate === "trashed, restored") {
      await world.run(() => world.cp.restoreItem(events, day));
      expect(await shown()).toBe(1);
    }
    if (fate === "trashed, purged") {
      await purge();
      expect(await shown()).toBe(0);
    }
    const stays = fate === "purged while shared" || fate === "trashed, purged";
    const exceptionDates = (await itemsOf(owner.tenantId, [held.seriesId])).get(held.seriesId)?.exceptionDates;
    expect(exceptionDates ?? []).toEqual(stays ? [`${held.date}T08:00`] : []);
    if (!stays) {
      expect((await itemsOf(owner.tenantId, [day])).get(day)?.seriesId).toBe(held.seriesId);
    }
  });
});

describe("a day of a series that was trashed and restored", () => {
  it.each(["no calendar", "the owner's account calendar"] as const)(
    "is live once in the space, in %s",
    async (where) => {
      const owner = await newShareOwner(adminPool, pool);
      const { world } = owner;
      const fake = provider();
      const projectId = (await world.newChain(1))[0]!;
      let series: string;
      if (where === "no calendar") {
        series = await world.newLinkedItem("events", "project", projectId, {
          name: "Standup",
          date: "2027-01-06",
          timeFrom: "08:00",
          recurrence: { kind: "weekdays", days: ["wed"] },
        });
      } else {
        const weekly = { name: "Sync", date: "2027-01-06", recurrenceRule: "FREQ=WEEKLY;BYDAY=WE" };
        fake.putEvent("work", remoteEvent("sync", weekly));
        await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
        series = await syncedEventId(adminPool, owner.tenantId, "sync");
        await world.link("events", "project", series, projectId);
      }
      const day = await runInTenant(owner.tenantId, async () => {
        const opened = await openSeriesDay(pool, series, "2027-01-13", owner.userId);
        const events = world.databaseId("events");
        await createChokePoint(pool).softDeleteItem(events, opened);
        await createChokePoint(pool).restoreItem(events, opened);
        return opened;
      });
      await clearQueue(adminPool);

      const share = await prepareShare(adminPool, pool, owner, projectId);
      await runTransferStrictly(pool, share.id);

      const moved = await itemsOf(share.spaceTenantId, [series, day]);
      expect([...moved.keys()].sort()).toEqual([series, day].sort());
      expect(moved.get(series)?.exceptionDates ?? []).toEqual([]);
      await runQueuedBoundEventPushes(adminPool, pool, share.spaceTenantId, fake.registry());
      if (where !== "no calendar") expect(fake.event("work", "sync").fields.exceptionDates ?? []).toEqual([]);
    },
  );
});

describe("a restored day once a member's copy has become the source", () => {
  it("is not deleted at that member's provider by a change of the series", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const { world } = owner;
    const weekly = { name: "Sync", date: "2027-01-06", recurrenceRule: "FREQ=WEEKLY;BYDAY=WE" };
    const fake = provider();
    fake.putEvent("work", remoteEvent("sync", weekly));
    const accountId = await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const projectId = (await world.newChain(1))[0]!;
    const series = await syncedEventId(adminPool, owner.tenantId, "sync");
    await world.link("events", "project", series, projectId);
    await runInTenant(owner.tenantId, async () => {
      const opened = await openSeriesDay(pool, series, "2027-01-13", owner.userId);
      await createChokePoint(pool).softDeleteItem(world.databaseId("events"), opened);
      await createChokePoint(pool).restoreItem(world.databaseId("events"), opened);
    });
    await clearQueue(adminPool);
    const share = await prepareShare(adminPool, pool, owner, projectId);
    await runTransferStrictly(pool, share.id);
    const space = share.spaceTenantId;

    const member = await newShareOwner(adminPool, pool);
    const theirs = provider();
    theirs.putEvent("work", remoteEvent("sync", weekly));
    await runInTenant(space, () =>
      withTransaction(pool, (client) => activateMembership(client, space, member.userId, "editor")),
    );
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => setCalendarWriteThrough(client, space, member.userId, true)),
    );
    await syncAccountCalendars(pool, member.tenantId, member.userId, theirs);
    await runQueuedPairingJobs(adminPool, pool, space);
    // The member takes the space's series for the one in their calendar.
    await runQueuedMergeProposalJobs(adminPool, pool, member.tenantId);
    const proposals = await rows("SELECT id FROM event_merge_proposals WHERE tenant_id = $1", [member.tenantId]);
    await acceptMergeProposal(pool, member.userId, proposals[0]!.id as string);
    // The owner's calendar loses the series, so the member's copy takes over.
    fake.removeCalendar("work");
    await runAccountSyncPass(pool, owner.tenantId, accountId, fake);
    await runQueuedPairingJobs(adminPool, pool, space);
    expect(
      await rows("SELECT user_id FROM space_event_bindings WHERE tenant_id = $1 AND state = 'active'", [space]),
    ).toEqual([{ user_id: member.userId }]);

    const events = (await rows("SELECT database_id FROM items WHERE tenant_id = $1 AND id = $2", [space, series]))[0]!
      .database_id as string;
    await runInSpace(space, { userId: member.userId, role: "editor" }, () =>
      createChokePoint(pool).updateItem(
        { databaseId: events, itemId: series, propertiesPatch: { name: "Sync moved" } },
        member.userId,
        member.userId,
        USER,
      ),
    );
    await runQueuedBoundEventPushes(adminPool, pool, space, theirs.registry());

    expect(theirs.event("work", "sync").fields).toMatchObject({ name: "Sync moved" });
    expect(theirs.event("work", "sync").fields.exceptionDates ?? []).toEqual([]);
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

describe("a timed event that is wall clock in its owner's zone", () => {
  it("keeps that zone in a space of another one", async () => {
    const owner = await newShareOwner(adminPool, pool, { timezone: "America/New_York" });
    const projectId = (await owner.world.newChain(1))[0]!;
    const event = (properties: Row) =>
      owner.world.newLinkedItem("events", "project", projectId, { date: "2027-01-07", ...properties });
    const floating = await event({ name: "Floating", timeFrom: "09:00" });
    const allDay = await event({ name: "All day" });
    const zoned = await event({ name: "Zoned", timeFrom: "09:00" });
    // Only the system writes the zone of an Event.
    await adminPool.query(`UPDATE items SET properties = properties || '{"timeZone":"Asia/Tokyo"}' WHERE id = $1`, [
      zoned,
    ]);
    const share = await prepareShare(adminPool, pool, owner, projectId);
    await adminPool.query(
      `UPDATE items i SET properties = i.properties || '{"timezone":"Europe/Prague"}'::jsonb
         FROM databases d
        WHERE d.tenant_id = i.tenant_id AND d.id = i.database_id AND d.owner_module_id = 'systemSettings'
          AND i.tenant_id = $1`,
      [share.spaceTenantId],
    );
    await runTransferStrictly(pool, share.id);

    const moved = await itemsOf(share.spaceTenantId, [floating, allDay, zoned]);
    expect(moved.get(floating)?.timeZone).toBe("America/New_York");
    expect(moved.get(allDay)?.timeZone).toBeUndefined();
    expect(moved.get(zoned)?.timeZone).toBe("Asia/Tokyo");
  });
});

describe("an event of an account calendar that something is still working on", () => {
  /** A synced Event in a project of its owner. */
  async function syncedInProject() {
    const owner = await newShareOwner(adminPool, pool);
    const fake = provider();
    fake.putEvent("work", remoteEvent("retro", { name: "Retro", date: "2027-01-07" }));
    const accountId = await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const projectId = (await owner.world.newChain(1))[0]!;
    const eventId = await syncedEventId(adminPool, owner.tenantId, "retro");
    await owner.world.link("events", "project", eventId, projectId);
    return { owner, accountId, projectId, eventId };
  }

  it("waits for a change of its guests", async () => {
    const { owner, projectId, eventId } = await syncedInProject();
    const queue = `calendar-attendees:${eventId}`;
    await adminPool.query("SELECT graphile_worker.add_job('test', '{}'::json, queue_name => $1)", [queue]);
    const share = await prepareShare(adminPool, pool, owner, projectId);

    await runTransfer(pool, share.id);

    expect(await transfersOf(adminPool, projectId)).toMatchObject([{ state: "preparing" }]);
    await clearQueue(adminPool);
    await letLeaseRunOut(adminPool, share.id);
    await runTransferStrictly(pool, share.id);
    expect(await transfersOf(adminPool, projectId)).toMatchObject([{ state: "done" }]);
  });

  it("waits for a sync pass of the account", async () => {
    const { owner, accountId, projectId } = await syncedInProject();
    const share = await prepareShare(adminPool, pool, owner, projectId);

    // The transfer runs in a system scope, so the guard is held beside it, not around it.
    const [held, done] = [signal(), signal()];
    const pass = runInTenant(owner.tenantId, () =>
      withTransaction(pool, async (client) => {
        await lockCalendarAccountSync(client, accountId);
        held.resolve();
        await done.promise;
      }),
    );
    try {
      await Promise.race([held.promise, pass]);
      await runTransfer(pool, share.id);
    } finally {
      done.resolve();
      await pass;
    }

    expect(await transfersOf(adminPool, projectId)).toMatchObject([{ state: "preparing" }]);
    await letLeaseRunOut(adminPool, share.id);
    await runTransferStrictly(pool, share.id);
    expect(await transfersOf(adminPool, projectId)).toMatchObject([{ state: "done" }]);
  });

  it("becomes the owner's own copy when another member's calendar had become its source", async () => {
    const { owner, projectId, eventId } = await syncedInProject();
    const calendar = (await calendarsOf(owner.tenantId, [eventId])).get(eventId);
    const share = await prepareShare(adminPool, pool, owner, projectId);
    await runTransferStrictly(pool, share.id);
    await adminPool.query("UPDATE space_event_bindings SET role = 'observer' WHERE tenant_id = $1", [
      share.spaceTenantId,
    ]);

    await bringBack(owner, projectId);

    expect(await rows("SELECT event_item_id FROM event_remote_state WHERE tenant_id = $1", [owner.tenantId])).toEqual([
      { event_item_id: eventId },
    ]);
    expect((await calendarsOf(owner.tenantId, [eventId])).get(eventId)).toBe(calendar);
  });
});

describe("a return that something is still working on", () => {
  /** A synced Event with an unsent change, moved into the space of its project. */
  async function shared() {
    const owner = await newShareOwner(adminPool, pool);
    const fake = provider();
    fake.putEvent("work", remoteEvent("retro", { name: "Retro", date: "2027-01-07" }));
    const accountId = await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const projectId = (await owner.world.newChain(1))[0]!;
    const eventId = await syncedEventId(adminPool, owner.tenantId, "retro");
    await owner.world.link("events", "project", eventId, projectId);
    await runInTenant(owner.tenantId, () =>
      createChokePoint(pool).updateItem(
        { databaseId: owner.world.databaseId("events"), itemId: eventId, propertiesPatch: { name: "Retro changed" } },
        owner.userId,
        owner.userId,
        { writerKind: "user" },
      ),
    );
    const share = await prepareShare(adminPool, pool, owner, projectId);
    await runTransferStrictly(pool, share.id);
    return { owner, fake, eventId, accountId, projectId, spaceId: share.spaceTenantId };
  }

  type Shared = Awaited<ReturnType<typeof shared>>;

  it("keeps a version of the provider that waits for its merge, and reads the calendar in full", async () => {
    const { owner, fake, eventId, accountId, projectId } = await shared();
    const { rows: states } = await adminPool.query<{ fields: Row }>(
      "SELECT base_snapshot->'fields' AS fields FROM bound_event_remote_state WHERE tenant_id = $1",
      [owner.tenantId],
    );
    const fields = states[0]!.fields;
    const provided = { fields: { ...fields, place: "Hall" }, etag: '"retro-2"' };
    await adminPool.query(
      `UPDATE bound_event_remote_state
          SET etag = NULL, base_snapshot = base_snapshot || jsonb_build_object('awaitsMerge', true, 'provided', $2::jsonb)
        WHERE tenant_id = $1`,
      [owner.tenantId, JSON.stringify(provided)],
    );
    await clearQueue(adminPool);

    await bringBack(owner, projectId);

    expect(
      await rows(
        "SELECT base_snapshot->'awaitsMerge' AS waits, base_snapshot->'provided' AS provided FROM event_remote_state WHERE tenant_id = $1",
        [owner.tenantId],
      ),
    ).toEqual([{ waits: true, provided }]);
    expect(
      await rows("SELECT sync_token, ctag FROM calendar_remote_state WHERE tenant_id = $1", [owner.tenantId]),
    ).toEqual([{ sync_token: null, ctag: null }]);

    // The provider holds that version; the waiting change is merged with it, and the next pass changes nothing.
    const held = fake.event("work", "retro");
    fake.putEvent("work", { ...held, etag: '"retro-2"', fields: { ...held.fields, place: "Hall" } });
    await runInTenant(owner.tenantId, () =>
      handleCalendarEventPushTask(pool, { eventItemId: eventId }, { adapters: fake.registry() }),
    );
    await runAccountSyncPass(pool, owner.tenantId, accountId, fake);
    expect(fake.event("work", "retro").fields).toMatchObject({ name: "Retro changed", place: "Hall" });
    const merged = async () => (await itemsOf(owner.tenantId, [eventId])).get(eventId);
    expect(await merged()).toMatchObject({ name: "Retro changed", place: "Hall" });
    await runAccountSyncPass(pool, owner.tenantId, accountId, fake);
    expect(await merged()).toMatchObject({ name: "Retro changed", place: "Hall" });
    expect(
      await rows("SELECT base_snapshot->'awaitsMerge' AS waits FROM event_remote_state WHERE tenant_id = $1", [
        owner.tenantId,
      ]),
    ).toEqual([{ waits: null }]);
  });

  it.each(["with a failed push", "with no push waiting"] as const)(
    "has the next pass bring the version of the provider that was left to its merge, %s",
    async (what) => {
      const { owner, fake, eventId, accountId, projectId, spaceId } = await shared();
      const held = fake.event("work", "retro");
      const provided = { fields: { ...held.fields, place: "Hall" }, etag: '"retro-2"' };
      fake.putEvent("work", { ...held, etag: provided.etag, fields: provided.fields });
      await adminPool.query(
        `UPDATE bound_event_remote_state
            SET etag = NULL, base_snapshot = base_snapshot || jsonb_build_object('awaitsMerge', true, 'provided', $2::jsonb)
          WHERE tenant_id = $1`,
        [owner.tenantId, JSON.stringify(provided)],
      );
      const { rowCount } = await adminPool.query(
        what === "with a failed push"
          ? "UPDATE bound_event_push_state SET status = 'failed' WHERE tenant_id = $1"
          : "DELETE FROM bound_event_push_state WHERE tenant_id = $1",
        [spaceId],
      );
      expect(rowCount).toBe(1);
      await clearQueue(adminPool);
      await bringBack(owner, projectId);

      await runAccountSyncPass(pool, owner.tenantId, accountId, fake);
      const item = async () => (await itemsOf(owner.tenantId, [eventId])).get(eventId);
      expect(await item()).toMatchObject({ place: "Hall" });

      await runInTenant(owner.tenantId, () =>
        createChokePoint(pool).updateItem(
          { databaseId: owner.world.databaseId("events"), itemId: eventId, propertiesPatch: { name: "Retro later" } },
          owner.userId,
          owner.userId,
          { writerKind: "user" },
        ),
      );
      await runInTenant(owner.tenantId, () =>
        handleCalendarEventPushTask(pool, { eventItemId: eventId }, { adapters: fake.registry() }),
      );
      await runAccountSyncPass(pool, owner.tenantId, accountId, fake);
      expect(fake.event("work", "retro").fields).toMatchObject({ name: "Retro later", place: "Hall" });
      expect(await item()).toMatchObject({ name: "Retro later", place: "Hall" });
    },
  );

  /** Each holds the return and gives what lets it go on. */
  const HOLDS: [string, (world: Shared) => Promise<() => Promise<unknown>>][] = [
    [
      "a leased bound push",
      async ({ spaceId }) => {
        await adminPool.query(
          `UPDATE bound_event_push_state SET lease_id = gen_random_uuid(), lease_until = now() + interval '1 hour'
            WHERE tenant_id = $1`,
          [spaceId],
        );
        return () =>
          adminPool.query(
            "UPDATE bound_event_push_state SET lease_id = NULL, lease_until = NULL WHERE tenant_id = $1",
            [spaceId],
          );
      },
    ],
    [
      "a sync pass of the account",
      async ({ owner, accountId }) => {
        const [held, done] = [signal(), signal()];
        const pass = runInTenant(owner.tenantId, () =>
          withTransaction(pool, async (client) => {
            await lockCalendarAccountSync(client, accountId);
            held.resolve();
            await done.promise;
          }),
        );
        await Promise.race([held.promise, pass]);
        return () => {
          done.resolve();
          return pass;
        };
      },
    ],
    [
      "a deletion at the provider that is being decided",
      async ({ owner }) => {
        await adminPool.query(
          `UPDATE bound_event_remote_state SET base_snapshot = base_snapshot || '{"goneSince":"2026-12-25T00:00:00Z"}'
            WHERE tenant_id = $1`,
          [owner.tenantId],
        );
        return () =>
          adminPool.query(
            "UPDATE bound_event_remote_state SET base_snapshot = base_snapshot - 'goneSince' WHERE tenant_id = $1",
            [owner.tenantId],
          );
      },
    ],
  ];

  it.each(HOLDS)("waits for %s", async (_label, hold) => {
    const world = await shared();
    const release = await hold(world);
    const back = await runAsSystem("test", () =>
      startProjectShareEnd(pool, { userId: world.owner.userId, projectId: world.projectId, trash: false }),
    );
    try {
      await runTransfer(pool, back.id);
      expect(await transfersOf(adminPool, world.projectId)).toMatchObject([{ state: "done" }, { state: "preparing" }]);
      expect(
        await rows("SELECT 1 FROM space_event_bindings WHERE tenant_id = $1 AND state = 'active'", [world.spaceId]),
      ).toHaveLength(1);
    } finally {
      await release();
    }
    await letLeaseRunOut(adminPool, back.id);
    await runTransferStrictly(pool, back.id);
    expect(await transfersOf(adminPool, world.projectId)).toMatchObject([{ state: "done" }, { state: "done" }]);
  });
});
