import "../domainWriteHooks.js";
import { AsyncResource } from "node:async_hooks";
import type { Pool } from "pg";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createEventInCalendar } from "../calendar/defaultCalendarCreateHook.js";
import type { CalendarSyncAdapter } from "../calendar/sync/adapter.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createRelationWithClient, deleteRelationWithClient } from "../chokePoint/relationOps.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import {
  remoteEvent,
  runQueuedMergeProposalJobs,
  runQueuedPairingJobs,
} from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { inviteGuestByEmail } from "../testSupport/eventGuestFixture.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

const UID = "lunch@provider.example";
const USER = { writerKind: "user" } as const;
const OURS = { timeFrom: "14:00", timeTo: "15:00" };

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

const idRow = z.object({ id: z.uuid() });
const countRow = z.object({ n: z.number() });
const detached = <T>(fn: () => Promise<T>): Promise<T> => runAsSystem("test", fn);

let etags = 0;
const lunch = (remoteId: string) => {
  etags += 1;
  return remoteEvent(
    remoteId,
    {
      name: "Lunch",
      place: "Room A",
      date: "2026-12-10",
      timeFrom: "12:00",
      timeTo: "13:00",
      timeZone: "Europe/Prague",
    },
    { icalUid: UID, etag: `"${remoteId}-${etags}"` },
  );
};

const lunchesAt = (person: Person) => person.fake.events("work").filter(({ fields }) => fields.name === "Lunch");

const active = async (world: BoundWorld, eventId: string): Promise<string[]> =>
  (await worlds.bindings(world, eventId))
    .filter(({ state }) => state === "active")
    .map(({ who, calendar, role }) => `${who} ${calendar ?? "-"} ${role}`);

/** What a member does with the Events of their own tenant. */
async function personal(person: Person) {
  const database = await worlds.inTenant(person.tenantId, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
  if (database === null) throw new Error("no Events database");
  const chokePoint = createChokePoint(pool);
  const inOwn = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(person.tenantId, fn);
  const calendarId = async (remoteId: string): Promise<string> => {
    const { rows } = await admin.query(
      "SELECT calendar_item_id AS id FROM calendar_remote_state WHERE tenant_id = $1 AND remote_id = $2",
      [person.tenantId, remoteId],
    );
    return idRow.parse(rows[0]).id;
  };
  return {
    idOf: async (remoteId: string): Promise<string> => {
      const { rows } = await admin.query(
        "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
        [person.tenantId, remoteId],
      );
      return idRow.parse(rows[0]).id;
    },
    create: async (properties: Record<string, unknown>): Promise<string> => {
      const calendar = await calendarId("work");
      const created = await worlds.inTenant(person.tenantId, (client) =>
        createEventInCalendar(client, { properties }, calendar, { writer: USER }),
      );
      return created.id;
    },
    edit: (itemId: string, propertiesPatch: Record<string, unknown>) =>
      inOwn(() =>
        chokePoint.updateItem({ databaseId: database.id, itemId, propertiesPatch }, person.userId, person.userId, USER),
      ),
    trash: (itemId: string) => inOwn(() => chokePoint.softDeleteItem(database.id, itemId, person.userId, USER)),
    moveTo: async (itemId: string, from: string, to: string): Promise<void> => {
      const [source, target] = [await calendarId(from), await calendarId(to)];
      await worlds.inTenant(person.tenantId, async (client) => {
        const { rows } = await client.query("SELECT id FROM properties WHERE database_id = $1 AND key = 'calendar'", [
          database.id,
        ]);
        const edge = { relationPropertyId: idRow.parse(rows[0]).id, callerItemId: itemId };
        await deleteRelationWithClient(client, { ...edge, targetItemId: source }, undefined, USER);
        await createRelationWithClient(client, { ...edge, targetItemId: target }, undefined, USER);
      });
    },
    push: (itemId: string, adapter: CalendarSyncAdapter = person.fake.adapter()) =>
      inOwn(() => handleCalendarEventPushTask(pool, { eventItemId: itemId }, { adapters: { imap: () => adapter } })),
    states: async (itemId: string): Promise<number> => {
      const { rows } = await admin.query("SELECT count(*)::int AS n FROM event_remote_state WHERE event_item_id = $1", [
        itemId,
      ]);
      return countRow.parse(rows[0]).n;
    },
  };
}

describe("an own event moved while a pass reads it before the push stored it", () => {
  /** `b` keeps an own event with the UID of the space's, for its page has a text, and moves it to `other`. */
  async function movedCopy({
    byProviderMove,
    passBetween,
    isInSpace = true,
  }: {
    byProviderMove: boolean;
    passBetween: boolean;
    /** Whether the space has the event too, and the copy stays the member's own for its page text. */
    isInSpace?: boolean;
  }) {
    const world = await worlds.newWorld();
    const { a, b } = world;
    await worlds.writeThrough(world, a, true);
    await worlds.writeThrough(world, b, true);
    b.fake.putEvent("work", lunch(UID));
    await worlds.pass(b);
    const own = await personal(b);
    const copyId = await own.idOf(UID);
    let eventId = "";
    if (isInSpace) {
      await runInTenant(b.tenantId, () => writePageTextBlocks(pool, copyId, ["Ask about the budget"]));
      eventId = await worlds.attachRemote(world, a, lunch("lunch"));
      await runQueuedPairingJobs(admin, pool, world.space);
    }
    await own.moveTo(copyId, "work", "other");
    const pass = AsyncResource.bind(() => detached(() => worlds.pass(b)));
    const adapter = b.fake.adapter();
    let moving: CalendarSyncAdapter = adapter;
    if (byProviderMove) {
      moving = {
        ...adapter,
        moveEvent: async (from, to, event) => {
          const stored = b.fake.event(from.remoteId, event.remoteId);
          b.fake.deleteEvent(from.remoteId, event.remoteId);
          b.fake.putEvent(to.remoteId, stored);
          if (passBetween) await pass();
          return { remoteId: stored.remoteId, href: stored.href, etag: stored.etag };
        },
      };
    } else if (passBetween) b.fake.beforeNextPutAnswer = async () => void (await pass());
    await own.push(copyId, moving);
    await worlds.pass(b);
    return { world, own, copyId, eventId };
  }

  const WAYS = [
    { byProviderMove: false, passBetween: false },
    { byProviderMove: false, passBetween: true },
    { byProviderMove: true, passBetween: false },
    { byProviderMove: true, passBetween: true },
  ];

  it.each(WAYS)(
    "has one owner, the member (provider's move: $byProviderMove, a pass between: $passBetween)",
    async (way) => {
      const { world, own, copyId, eventId } = await movedCopy(way);

      expect(await own.states(copyId)).toBe(1);
      expect((await active(world, eventId)).filter((binding) => binding.startsWith("b"))).toEqual([]);
      expect(await worlds.personalEventCount(world.b, "Lunch")).toBe(1);
    },
  );

  it.each(WAYS.filter(({ passBetween }) => passBetween))(
    "stays one Event when the pass made a personal one of it (provider's move: $byProviderMove)",
    async (way) => {
      const { world, own, copyId } = await movedCopy({ ...way, isInSpace: false });

      expect(await own.states(copyId)).toBe(1);
      expect(await worlds.personalEventCount(world.b, "Lunch")).toBe(1);
    },
  );

  it.each(WAYS)(
    "leaves the space's Event live when the member trashes theirs, also once their copy was the source (provider's move: $byProviderMove, a pass between: $passBetween)",
    async (way) => {
      const { world, own, copyId, eventId } = await movedCopy(way);
      const { a, b, space, owner } = world;
      await detached(() => leaveSpace(pool, space, a.userId));
      await worlds.pass(b);
      await worlds.edit(world, owner, eventId, OURS);
      await own.trash(copyId);
      await own.push(copyId);
      await worlds.pass(b);

      expect((await worlds.stored(eventId)).properties.cancelled ?? false).toBe(false);
    },
  );
});

describe("an own event created while a pass reads it before the push stored it", () => {
  /** The space's Event, which `b` has no copy of, and `b`'s new event the provider gives the same UID. */
  async function created({ during }: { during?: (world: BoundWorld, remoteId: string) => Promise<void> } = {}) {
    const world = await worlds.newWorld();
    const { a, b } = world;
    await worlds.writeThrough(world, a, true);
    await worlds.writeThrough(world, b, true);
    await worlds.pass(b);
    const eventId = await worlds.attachRemote(world, a, lunch("lunch"));
    await runQueuedPairingJobs(admin, pool, world.space);
    const own = await personal(b);
    const itemId = await own.create({
      name: "Lunch",
      date: "2026-12-10",
      timeFrom: "12:00",
      timeTo: "13:00",
      alertMinutes: 15,
    });
    b.fake.assignIcalUid = () => UID;
    const pass = AsyncResource.bind(() => detached(() => worlds.pass(b)));
    b.fake.beforeNextPutAnswer = async (ref) => {
      await pass();
      await during?.(world, ref.remoteId);
    };
    return { world, own, itemId, eventId };
  }

  /** The lookup the push queued, and the pairing it leads to. */
  async function looked({ b, space }: BoundWorld): Promise<void> {
    await runQueuedMergeProposalJobs(admin, pool, b.tenantId);
    await runQueuedPairingJobs(admin, pool, space);
  }

  it("is paired again by the queued lookup when it is plain, its alert taken along", async () => {
    const { world, own, itemId, eventId } = await created();

    expect(await own.push(itemId)).toEqual({ kind: "sent", operation: "create" });
    expect((await active(world, eventId)).filter((binding) => binding.startsWith("b"))).toEqual([]);
    await looked(world);

    expect((await active(world, eventId)).filter((binding) => binding.startsWith("b"))).toHaveLength(1);
    expect((await worlds.readAs(world, world.b, eventId)).alertMinutes).toBe(15);
    expect(await worlds.personalEventCount(world.b, "Lunch")).toBe(0);
  });

  it.each([
    {
      what: "a page text",
      give: ({ b }: BoundWorld, itemId: string) =>
        runInTenant(b.tenantId, () => writePageTextBlocks(pool, itemId, ["Ask about the budget"])),
    },
    {
      what: "a guest",
      give: ({ b }: BoundWorld, itemId: string) =>
        worlds.inTenant(b.tenantId, (client) => inviteGuestByEmail(client, itemId)),
    },
  ])("stays the member's own when it has $what", async ({ give }) => {
    const { world, own, itemId, eventId } = await created();
    await give(world, itemId);

    await own.push(itemId);
    await looked(world);

    expect((await active(world, eventId)).filter((binding) => binding.startsWith("b"))).toEqual([]);
    expect(await own.states(itemId)).toBe(1);
    expect(await worlds.personalEventCount(world.b, "Lunch")).toBe(1);
  });

  it("has one owner when the answer of the first run was lost and the push is repeated", async () => {
    const { world, own, itemId, eventId } = await created({
      during: () => Promise.reject(new Error("the answer was lost")),
    });
    await expect(own.push(itemId)).rejects.toThrow("the answer was lost");

    expect(await own.push(itemId)).toEqual({ kind: "sent", operation: "create" });

    expect((await active(world, eventId)).filter((binding) => binding.startsWith("b"))).toEqual([]);
    expect(await own.states(itemId)).toBe(1);
  });

  it("sends a change that waits to the member's own event, and no pairing comes while it waits", async () => {
    let change: (() => Promise<unknown>) | null = null;
    const { world, own, itemId, eventId } = await created({ during: async () => void (await change?.()) });
    change = AsyncResource.bind(() => detached(() => own.edit(itemId, { place: "Room B" })));

    await own.push(itemId);
    await looked(world);
    expect((await active(world, eventId)).filter((binding) => binding.startsWith("b"))).toEqual([]);
    expect(await own.push(itemId)).toEqual({ kind: "sent", operation: "update" });

    expect(lunchesAt(world.b).map(({ fields }) => fields.place)).toEqual(["Room B"]);
    expect((await worlds.stored(eventId)).properties.place).toBe("Room A");
  });

  it("is not deleted at the provider when the space's Event is trashed between the binding and the store", async () => {
    let trash: (() => Promise<unknown>) | null = null;
    const { world, own, itemId, eventId } = await created({ during: async () => void (await trash?.()) });
    trash = AsyncResource.bind(() => detached(() => worlds.trash(world, world.owner, eventId)));

    await own.push(itemId);
    await worlds.pass(world.b);

    expect(lunchesAt(world.b)).toHaveLength(1);
    expect(await own.states(itemId)).toBe(1);
    expect(await worlds.personalEventCount(world.b, "Lunch")).toBe(1);
  });

  it.each([{ isPassRunning: false }, { isPassRunning: true }])(
    "has one owner as a series, and its exception is read again (the pass still runs at the store: $isPassRunning)",
    async ({ isPassRunning }) => {
      const world = await worlds.newWorld();
      const { a, b } = world;
      await worlds.writeThrough(world, a, true);
      await worlds.writeThrough(world, b, true);
      await worlds.pass(b);
      const series = lunch("lunch");
      const eventId = await worlds.attachRemote(world, a, {
        ...series,
        fields: { ...series.fields, recurrenceRule: "FREQ=WEEKLY;BYDAY=TH" },
      });
      await runQueuedPairingJobs(admin, pool, world.space);
      const own = await personal(b);
      const itemId = await own.create({
        name: "Lunch",
        date: "2026-12-10",
        timeFrom: "12:00",
        timeTo: "13:00",
        recurrence: { kind: "weekdays", days: ["thu"] },
      });
      b.fake.assignIcalUid = () => UID;
      let applied = () => {};
      const hasApplied = new Promise<void>((resolve) => (applied = resolve));
      let finish = () => {};
      const mayFinish = new Promise<void>((resolve) => (finish = resolve));
      let running: Promise<unknown> = Promise.resolve();
      const pass = AsyncResource.bind(() =>
        runInTenant(b.tenantId, () =>
          handleCalendarAccountSyncTask(
            pool,
            { accountItemId: b.accountId },
            {
              adapters: b.fake.registry(),
              afterBatch: async () => {
                applied();
                if (isPassRunning) await mayFinish;
              },
            },
          ),
        ),
      );
      b.fake.beforeNextPutAnswer = async (ref) => {
        const day = { name: "Lunch", date: "2026-12-17", timeFrom: "15:00", timeTo: "16:00" };
        b.fake.putEvent(
          "work",
          exceptionOf(ref.remoteId, "2026-12-17", { ...day, recurrenceId: "2026-12-17T12:00" }, { icalUid: UID }),
        );
        // A new Event of the member's own, so the pass has a batch after it took the series and the exception.
        b.fake.putEvent("work", remoteEvent("dentist", { name: "Dentist", date: "2026-12-11" }));
        running = pass();
        await (isPassRunning ? hasApplied : running);
      };

      expect(await own.push(itemId)).toEqual({ kind: "sent", operation: "create" });
      finish();
      expect(await running).toMatchObject({ kind: isPassRunning ? "superseded" : "applied" });
      await worlds.pass(b);

      expect((await active(world, eventId)).filter((binding) => binding.startsWith("b"))).toEqual([]);
      expect(await worlds.boundStates(b)).toEqual([]);
      expect(await own.states(itemId)).toBe(1);
      const { rows } = await admin.query<{ time: string }>(
        `SELECT properties->>'timeFrom' AS time FROM items
          WHERE tenant_id = $1 AND deleted_at IS NULL AND properties->>'seriesId' = $2`,
        [b.tenantId, itemId],
      );
      expect(rows).toEqual([{ time: "15:00" }]);
    },
  );
});
