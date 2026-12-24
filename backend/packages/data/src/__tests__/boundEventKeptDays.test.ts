import "../domainWriteHooks.js";
import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CalendarSyncWriteUnsupportedError,
  type CalendarSyncAdapter,
  type CalendarSyncAdapterRegistry,
  type RemoteEvent,
} from "../calendar/sync/adapter.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import {
  getBoundEventRemoteStateOfSpaceEvent,
  insertBoundEventRemoteState,
  keepBoundSeriesDay,
} from "../calendar/sync/calendarSyncStore.js";
import { hiddenEvent, remoteEvent } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld } from "../testSupport/boundEventWorld.js";
import { linesOf, movedDay, syncedCalDavSeries, WEEKLY } from "../testSupport/calDavSeries.js";
import { actWhileParked } from "../testSupport/lockWaitFixtures.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// What the source's member has for themselves on one day of a bound series (its description, link and alert) through the
// trash of the day in the space and its restore: the trash keeps it with the state of the series in the member's tenant,
// and the exception that the restore makes gets it back.

pinServerDay("2026-12-01");

const DAY = "2026-12-09";
const START = `${DAY}T09:00`;
const SERIES = { description: "Agenda", url: "https://series.example/", alertMinutes: 10 };
const OWN = { description: "Dentist first", url: "https://day.example/", alertMinutes: 45 };
const NEWER = { description: "Dentist second", url: "https://day.example/second", alertMinutes: 50 };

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
  /** The item of `DAY`. */
  itemId: string;
}

/** `a`'s series in the space with an exception on `DAY`, unless `day` is `null`; `b` makes the changes there. */
async function stage({
  privateDetails = true,
  series = weekly("weekly", SERIES),
  day = exceptionOf("weekly", DAY, OWN),
}: { privateDetails?: boolean; series?: RemoteEvent; day?: RemoteEvent | null } = {}): Promise<Stage> {
  const world = await worlds.newWorld();
  await worlds.writeThrough(world, world.a, true);
  const seriesId = await worlds.attachRemote(world, world.a, series, {
    others: day === null ? [] : [day],
    privateDetails,
  });
  const { item } = await worlds.openOccurrence(world, world.b, seriesId, DAY);
  return { world, seriesId, itemId: item.id };
}

const trash = ({ world, itemId }: Stage) => worlds.trash(world, world.b, itemId);
const restore = ({ world, itemId }: Stage) => worlds.restore(world, world.b, itemId);
const pass = ({ world }: Stage) => worlds.pass(world.a);
const push = ({ world, itemId }: Stage) => worlds.push(world, world.a, itemId);

/** The push of the day against `a`'s provider with some of its answers replaced. */
function pushWith({ world, itemId }: Stage, change: (adapter: CalendarSyncAdapter) => Partial<CalendarSyncAdapter>) {
  const adapter = world.a.fake.adapter();
  const adapters: CalendarSyncAdapterRegistry = { imap: () => ({ ...adapter, ...change(adapter) }) };
  return runInTenant(world.space, () => handleCalendarBoundEventPushTask(pool, { eventItemId: itemId }, { adapters }));
}

const changeDay = ({ world }: Stage, fields: Parameters<typeof exceptionOf>[2]) =>
  world.a.fake.putEvent("work", exceptionOf("weekly", DAY, fields));

/** The provider's series excludes the day, as a provider's does once the day's exception is deleted. */
const excludeDay = ({ world }: Stage) =>
  world.a.fake.putEvent("work", weekly("weekly", { ...SERIES, exceptionDates: [START] }));

/** The exception of `DAY` at the provider. */
const dayOf = ({ world }: Stage) =>
  world.a.fake.events("work").find(({ fields }) => fields.recurrenceId !== null)?.fields;

/** Trashes the day and carries the trash to the provider, whose series excludes the day from then on. */
async function trashAndSend(at: Stage): Promise<void> {
  await trash(at);
  expect(await push(at)).toEqual({ kind: "sent", operation: "delete" });
  excludeDay(at);
  await pass(at);
}

/** Restores the day and pushes it until the push is neither queued again nor waits. */
async function restoreAndSend(at: Stage): Promise<void> {
  await restore(at);
  for (let run = 0; run < 3; run += 1) {
    const { kind } = await push(at);
    if (kind !== "superseded" && kind !== "waiting") break;
  }
}

/** Trashes the day while every version the push reads is changed at the provider before it is deleted. */
async function trashInConflict(at: Stage): Promise<void> {
  await trash(at);
  let version = 0;
  const outcome = await pushWith(at, (adapter) => ({
    getEvent: async (...args) => {
      const event = await adapter.getEvent(...args);
      version += 1;
      changeDay(at, { ...OWN, place: `Room ${version}` });
      return event;
    },
  }));
  expect(outcome).toEqual({ kind: "conflict" });
}

/** The push of the trash stops once the provider has deleted the exception, before the state is deleted. */
async function trashAndStop(at: Stage): Promise<void> {
  await trash(at);
  const stopped = pushWith(at, (adapter) => ({
    deleteEvent: async (...args) => {
      await adapter.deleteEvent(...args);
      throw new Error("stopped");
    },
  }));
  await expect(stopped).rejects.toThrow("stopped");
  excludeDay(at);
}

const keptRow = z.object({ kept_days: z.record(z.string(), z.unknown()), etag: z.string().nullable() });

/** The state of `a`'s series. */
async function seriesState({ world, seriesId }: Stage) {
  const { rows } = await admin.query(
    "SELECT kept_days, etag FROM bound_event_remote_state WHERE tenant_id = $1 AND space_event_id = $2",
    [world.a.tenantId, seriesId],
  );
  return keptRow.parse(rows[0]);
}

const kept = async (at: Stage) => (await seriesState(at)).kept_days;

const tableRow = z.object({ name: z.string() });

/** The tables with a row of the tenant that holds one of the texts. */
async function tablesWith(tenantId: string, texts: readonly string[]): Promise<string[]> {
  const { rows } = await admin.query(
    `WITH tenant_tables AS MATERIALIZED (
       SELECT c.table_name AS name FROM information_schema.columns c
         JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE')
     SELECT name FROM tenant_tables
      WHERE query_to_xml(format('SELECT * FROM public.%I WHERE tenant_id = %L', name, $1::text),
                         true, false, '')::text LIKE ANY ($2::text[])
      ORDER BY 1`,
    [tenantId, texts.map((text) => `%${text}%`)],
  );
  return rows.map((row) => tableRow.parse(row).name);
}

describe("a day trashed in the space and restored", () => {
  it.each([
    { what: "with private details, has the member's own values", isKnown: true },
    { what: "with private details, has those the member changed since the last pass", isKnown: false },
  ])("$what, which the space never gets", async ({ isKnown }) => {
    // The attach makes a private text the member's own note in the space, so the day gets its text after it.
    const at = await stage({ day: exceptionOf("weekly", DAY) });
    changeDay(at, OWN);
    if (isKnown) await pass(at);

    await trashAndSend(at);
    expect(dayOf(at)).toBeUndefined();
    expect(await kept(at)).toEqual({ [DAY]: OWN });
    expect(await tablesWith(at.world.a.tenantId, ["Dentist", "day.example"])).toEqual(["bound_event_remote_state"]);
    await restoreAndSend(at);
    await pass(at);

    expect(dayOf(at)).toMatchObject({
      ...OWN,
      name: "Weekly",
      place: "Room A",
      timeFrom: "10:00",
      recurrenceId: START,
    });
    expect(await kept(at)).toEqual({});
    expect(await tablesWith(at.world.space, ["Dentist", "day.example"])).toEqual([]);
    const { properties } = await worlds.stored(at.itemId);
    expect(properties.alertMinutes ?? null).toBeNull();
    expect(await push(at)).toEqual({ kind: "nothing" });
  });

  it("with shared details, has the member's own alert and the description and link of the item", async () => {
    const at = await stage({ privateDetails: false });
    await trashAndSend(at);
    await restore(at);
    await worlds.edit(at.world, at.world.b, at.itemId, { description: "Changed in the space" });
    await push(at);

    expect(dayOf(at)).toMatchObject({ description: "Changed in the space", url: OWN.url, alertMinutes: 45 });
    expect(await kept(at)).toEqual({});
  });

  it.each([
    { what: "", newer: false, repeats: false },
    { what: " with a newer text", newer: true, repeats: false },
    { what: " with a newer text, after a pass and the repeated push", newer: true, repeats: true },
  ])(
    "after a trash that stopped once the provider had deleted it$what, has its own values",
    async ({ newer, repeats }) => {
      const at = await stage();
      if (newer) changeDay(at, NEWER);
      await trashAndStop(at);
      if (repeats) {
        await pass(at);
        expect(await push(at)).toEqual({ kind: "sent", operation: "delete" });
      }

      await restoreAndSend(at);

      expect(dayOf(at)).toMatchObject(newer ? NEWER : OWN);
      expect(await kept(at)).toEqual({});
    },
  );

  it("is sent as deleted by the repeat of a stopped trash, which keeps what the first run read", async () => {
    const at = await stage();
    changeDay(at, NEWER);
    await trashAndStop(at);

    expect(await push(at)).toEqual({ kind: "sent", operation: "delete" });

    expect(await kept(at)).toEqual({ [DAY]: NEWER });
  });

  it("whose exception the provider had lost before the push read it, has the values stored of it", async () => {
    const at = await stage();
    at.world.a.fake.deleteEvent("work", `weekly-${DAY}`);
    excludeDay(at);
    await trash(at);
    expect(await push(at)).toEqual({ kind: "sent", operation: "delete" });
    expect(at.world.a.fake.writes.filter(({ kind }) => kind === "delete")).toEqual([]);
    await pass(at);

    await restoreAndSend(at);

    expect(dayOf(at)).toMatchObject(OWN);
  });

  it("has the last version when it changed between the reading and the delete", async () => {
    const at = await stage();
    await trash(at);
    let reads = 0;
    const outcome = await pushWith(at, (adapter) => ({
      getEvent: async (...args) => {
        const event = await adapter.getEvent(...args);
        reads += 1;
        if (reads === 1) changeDay(at, NEWER);
        return event;
      },
    }));

    expect(outcome).toEqual({ kind: "sent", operation: "delete" });
    expect(await kept(at)).toEqual({ [DAY]: NEWER });
  });

  it("has the last version each time it is changed, trashed and restored", async () => {
    const at = await stage();
    await trashAndSend(at);
    await restoreAndSend(at);
    await pass(at);
    const [restored] = at.world.a.fake.events("work").filter(({ fields }) => fields.recurrenceId !== null);
    if (restored === undefined) throw new Error("The day was not restored");
    at.world.a.fake.putEvent("work", { ...restored, etag: '"changed"', fields: { ...restored.fields, ...NEWER } });
    await pass(at);

    await trashAndSend(at);
    await restoreAndSend(at);

    expect(dayOf(at)).toMatchObject(NEWER);
    expect(await kept(at)).toEqual({});
  });

  it("without an exception of its own has the values of the series, and nothing is kept", async () => {
    const at = await stage({ day: null });
    await trashAndSend(at);
    expect(await kept(at)).toEqual({});

    await restoreAndSend(at);

    expect(dayOf(at)).toMatchObject(SERIES);
  });

  it.each([
    { what: "nobody has seen", isStored: true },
    { what: "the provider hides by now", isStored: false },
  ])("keeps nothing of details that $what", async ({ isStored }) => {
    const hidden = { ...hiddenEvent(exceptionOf("weekly", DAY, OWN)), detailsHidden: true as const };
    const at = await stage(isStored ? { day: hidden } : {});
    at.world.a.fake.putEvent("work", isStored ? exceptionOf("weekly", DAY, OWN) : hidden);
    await trash(at);

    expect(await push(at)).toEqual({ kind: "sent", operation: "delete" });

    expect(dayOf(at)).toBeUndefined();
    expect(await kept(at)).toEqual({});
  });
});

describe("what a trash kept of a day", () => {
  it("stays when the provider refuses the restore, and the next restore has it", async () => {
    const at = await stage();
    await trashAndSend(at);
    await restore(at);
    at.world.a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("no such day");
    expect(await push(at)).toEqual({ kind: "failed", code: "unsupported" });
    expect(await kept(at)).toEqual({ [DAY]: OWN });

    await trash(at);
    expect(await push(at)).toEqual({ kind: "sent", operation: "delete" });
    expect(await kept(at)).toEqual({ [DAY]: OWN });
    await restoreAndSend(at);

    expect(dayOf(at)).toMatchObject(OWN);
    expect(await kept(at)).toEqual({});
  });

  it("is not for another change of the day than its restore", async () => {
    const at = await stage();
    await trash(at);
    await push(at);
    await restore(at);
    at.world.a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("no such day");
    expect(await push(at)).toEqual({ kind: "failed", code: "unsupported" });
    await worlds.edit(at.world, at.world.b, at.itemId, { place: "Room B" });
    // An item that a provider's exception made waits for one pass before its day is written as a new one.
    await push(at);
    await pass(at);

    expect(await push(at)).toEqual({ kind: "sent", operation: "update" });

    expect(dayOf(at)).toMatchObject({ ...SERIES, place: "Room B" });
    expect(await kept(at)).toEqual({});
  });

  it("is forgotten when the member set the day back to its series and it is trashed again", async () => {
    const at = await stage();
    await trashInConflict(at);
    expect(await kept(at)).toEqual({ [DAY]: OWN });
    at.world.a.fake.deleteEvent("work", `weekly-${DAY}`);
    await pass(at);
    expect(await kept(at)).toEqual({ [DAY]: OWN });
    await restore(at);
    await trash(at);

    expect(await push(at)).toEqual({ kind: "sent", operation: "delete" });

    expect(at.world.a.fake.event("work", "weekly").fields.exceptionDates).toEqual([START]);
    expect(await kept(at)).toEqual({});
    await restoreAndSend(at);
    expect(dayOf(at)).toMatchObject(SERIES);
  });

  it("is forgotten when the restore finds the exception as the trash left it", async () => {
    const at = await stage();
    await trash(at);
    await expect(
      pushWith(at, () => ({ deleteEvent: () => Promise.reject(new Error("the provider is down")) })),
    ).rejects.toThrow("the provider is down");
    expect(await kept(at)).toEqual({ [DAY]: OWN });
    await restore(at);

    expect(await push(at)).toEqual({ kind: "sent", operation: "update" });

    expect(await kept(at)).toEqual({});
    expect(dayOf(at)).toMatchObject(OWN);
  });

  it("is forgotten when the restore merges with a newer version of the exception", async () => {
    const at = await stage();
    await trashInConflict(at);
    await restore(at);

    expect(await push(at)).toEqual({ kind: "merged", overwritten: [] });

    expect(await kept(at)).toEqual({});
    expect(dayOf(at)).toMatchObject({ ...OWN, place: "Room 2" });
  });

  it("is forgotten when the restore finds that the member set the day back to its series", async () => {
    const at = await stage();
    await trashInConflict(at);
    expect(Object.keys(await kept(at))).toEqual([DAY]);
    at.world.a.fake.deleteEvent("work", `weekly-${DAY}`);
    await restore(at);

    expect(await push(at)).toMatchObject({ kind: "merged" });

    expect(dayOf(at)).toBeUndefined();
    expect(await kept(at)).toEqual({});
  });

  it("is forgotten when a pass stored the exception of a restore that stopped", async () => {
    const at = await stage();
    await trashAndSend(at);
    await restore(at);
    at.world.a.fake.beforeNextPutAnswer = () => Promise.reject(new Error("stopped"));
    await expect(push(at)).rejects.toThrow("stopped");
    await pass(at);
    expect(await kept(at)).toEqual({ [DAY]: OWN });

    await push(at);

    expect(await kept(at)).toEqual({});
    expect(dayOf(at)).toMatchObject(OWN);
  });

  it("stays through a pass that stores a newer version of the series", async () => {
    const at = await stage();
    await trashAndSend(at);
    at.world.a.fake.putEvent("work", weekly("weekly", { ...SERIES, place: "Room C", exceptionDates: [START] }));
    await pass(at);
    expect((await worlds.stored(at.seriesId)).properties.place).toBe("Room C");
    expect(await kept(at)).toEqual({ [DAY]: OWN });

    await restoreAndSend(at);

    expect(dayOf(at)).toMatchObject(OWN);
  });

  it("stays through a push of the series that read its state before", async () => {
    const at = await stage();
    const { world, seriesId } = at;
    await worlds.edit(world, world.b, seriesId, { place: "Room C" });
    await trash(at);
    world.a.fake.beforeNextPutAnswer = async () => {
      const trashed = await runDetachedAsSystem("test", () => push(at));
      expect(trashed).toEqual({ kind: "sent", operation: "delete" });
    };

    expect(await worlds.push(world, world.a, seriesId)).toEqual({ kind: "sent", operation: "update" });

    expect(await kept(at)).toEqual({ [DAY]: OWN });
    const { etag } = await seriesState(at);
    expect(etag).toBe(world.a.fake.event("work", "weekly").etag);
  });

  it("leaves the series to the next pass when the pass read its state before", async () => {
    const at = await stage();
    const { world, seriesId } = at;
    await trash(at);
    const before = await seriesState(at);
    world.a.fake.putEvent("work", weekly("weekly", { ...SERIES, place: "Room C" }));
    const { parkedSeen, parked, outcome } = await actWhileParked(
      admin,
      <T>(fn: (client: PoolClient) => Promise<T>) => worlds.inTenant(world.space, fn),
      (client) => client.query("SELECT 1 FROM items WHERE id = $1 FOR UPDATE", [seriesId]),
      () => pass(at),
      () => push(at),
    );
    expect({ parkedSeen, parked: parked.status }).toEqual({ parkedSeen: true, parked: "fulfilled" });
    expect(outcome).toEqual({ status: "fulfilled", value: { kind: "sent", operation: "delete" } });
    expect(await seriesState(at)).toEqual({ etag: before.etag, kept_days: { [DAY]: OWN } });

    await pass(at);

    expect((await worlds.stored(seriesId)).properties.place).toBe("Room C");
    expect(await kept(at)).toEqual({ [DAY]: OWN });
  });

  it("goes along when another event takes the place of the deleted series in the calendar", async () => {
    const icalUid = "weekly@provider.example";
    const at = await stage();
    await trashAndSend(at);
    at.world.a.fake.deleteEvent("work", "weekly");
    at.world.a.fake.putEvent("work", weekly("second", { ...SERIES, exceptionDates: [START] }, { icalUid }));
    await pass(at);
    expect(await worlds.boundStates(at.world.a)).toMatchObject([{ remoteId: "second" }]);
    expect(await kept(at)).toEqual({ [DAY]: OWN });

    await restoreAndSend(at);

    expect(dayOf(at)).toMatchObject(OWN);
  });

  it("stays when the state of the same Event is stored again, and goes with that of another Event", async () => {
    const at = await stage();
    const { a, space } = at.world;
    const { rows } = await admin.query(
      "SELECT calendar_item_id AS id FROM bound_event_remote_state WHERE tenant_id = $1 AND space_event_id = $2",
      [a.tenantId, at.seriesId],
    );
    const calendarItemId = z.object({ id: z.uuid() }).parse(rows[0]).id;
    await worlds.inTenant(a.tenantId, async (client) => {
      const stateOf = (eventId: string) => getBoundEventRemoteStateOfSpaceEvent(client, space, eventId, calendarItemId);
      const read = await stateOf(at.seriesId);
      if (read === null) throw new Error("The series has no state");
      await keepBoundSeriesDay(client, read, DAY, OWN, { onlyIfMissing: false });

      await insertBoundEventRemoteState(client, read);
      expect((await stateOf(at.seriesId))?.keptDays).toEqual({ [DAY]: OWN });

      await insertBoundEventRemoteState(client, { ...read, spaceEventId: at.itemId });
      expect((await stateOf(at.itemId))?.keptDays).toBeUndefined();
    });
  });
});

it("a trashed single Event is deleted at the provider's current version", async () => {
  const world = await worlds.newWorld();
  await worlds.writeThrough(world, world.a, true);
  const lunch = remoteEvent("lunch", { name: "Lunch", date: DAY, ...OWN });
  const eventId = await worlds.attachRemote(world, world.a, lunch, { privateDetails: true });
  world.a.fake.putEvent("work", { ...lunch, etag: '"newer"' });
  await worlds.trash(world, world.b, eventId);

  expect(await worlds.push(world, world.a, eventId)).toEqual({ kind: "sent", operation: "delete" });

  expect(world.a.fake.events("work").map(({ remoteId }) => remoteId)).toEqual(["unrelated"]);
  expect(await worlds.boundStates(world.a)).toEqual([]);
});

describe("on a CalDAV server", () => {
  const OWN_LINES = ["DESCRIPTION:Dentist first", "URL:https://day.example/"];

  async function bound(vevents = [[...WEEKLY, "DESCRIPTION:Agenda"], movedDay(DAY, ...OWN_LINES)]) {
    const s = await syncedCalDavSeries(admin, pool, "space", { vevents });
    // The fixture attaches with shared details; the choice is the binding's, and only an attach makes it.
    await admin.query("UPDATE space_event_bindings SET private_details = true WHERE tenant_id = $1", [s.bound.space]);
    return s;
  }
  type Series = Awaited<ReturnType<typeof bound>>;

  const keptOf = async (s: Series) => {
    const { rows } = await admin.query(
      "SELECT kept_days, etag FROM bound_event_remote_state WHERE tenant_id = $1 AND space_event_id = $2",
      [s.bound.a.tenantId, s.seriesId],
    );
    return keptRow.parse(rows[0]).kept_days;
  };

  /** Raw SQL: the state of a server that sends no ETag; the test server always does. */
  const dropEtag = (s: Series, id: string) =>
    admin.query("UPDATE bound_event_remote_state SET etag = NULL WHERE tenant_id = $1 AND space_event_id = $2", [
      s.bound.a.tenantId,
      id,
    ]);

  async function restoreDay(s: Series, id: string): Promise<void> {
    await s.restore(id);
    await sendRestore(s, id);
  }

  async function sendRestore(s: Series, id: string): Promise<void> {
    for (let run = 0; run < 4; run += 1) {
      const { kind } = await s.push(id);
      if (kind === "sent" || kind === "merged") return;
      await s.pass();
    }
    throw new Error("The restore was not sent");
  }

  /** The push of the trash stops once the server has deleted the override, before the state is deleted. */
  async function trashAndStopOf(s: Series, id: string): Promise<void> {
    await s.trash(id);
    const { imap } = s.adapters;
    if (imap === undefined) throw new Error("The server has no CalDAV adapter");
    const adapters: CalendarSyncAdapterRegistry = {
      imap: (account) => {
        const adapter = imap(account);
        return {
          ...adapter,
          deleteEvent: async (...args) => {
            await adapter.deleteEvent(...args);
            throw new Error("stopped");
          },
        };
      },
    };
    await expect(
      runInTenant(s.bound.space, () => handleCalendarBoundEventPushTask(pool, { eventItemId: id }, { adapters })),
    ).rejects.toThrow("stopped");
  }

  it.each([{ hasEtag: true }, { hasEtag: false }])(
    "the restored day has the newer text of the trash, with an ETag in its state $hasEtag",
    async ({ hasEtag }) => {
      const s = await bound();
      try {
        const id = await s.open(DAY);
        s.put(
          [...WEEKLY, "DESCRIPTION:Agenda"],
          movedDay(DAY, "DESCRIPTION:Dentist second", "URL:https://day.example/second"),
        );
        if (!hasEtag) await dropEtag(s, id);
        await s.trash(id);
        expect(await s.push(id)).toEqual({ kind: "sent", operation: "delete" });
        expect(s.day(DAY)).toBeUndefined();
        await s.pass();

        await restoreDay(s, id);

        const restored = s.day(DAY);
        expect(linesOf(restored, "DESCRIPTION")).toEqual(["DESCRIPTION:Dentist second"]);
        expect(linesOf(restored, "URL").join()).toContain("https://day.example/second");
        expect(linesOf(restored, "DTSTART")).toEqual(["DTSTART;TZID=Europe/Prague:20261209T150000"]);
        expect(await keptOf(s)).toEqual({});
        expect(await tablesWith(s.bound.space, ["Dentist second", "day.example/second"])).toEqual([]);
      } finally {
        await s.close();
      }
    },
  );

  it("a trashed day that the member set back to its series is taken off it when its state has no ETag", async () => {
    const s = await bound();
    try {
      const id = await s.open(DAY);
      s.put([...WEEKLY, "DESCRIPTION:Agenda"]);
      await dropEtag(s, id);
      await s.trash(id);

      expect(await s.push(id)).toEqual({ kind: "sent", operation: "delete" });

      expect(s.vevents().flatMap((vevent) => linesOf(vevent, "EXDATE"))).toEqual([
        "EXDATE;TZID=Europe/Prague:20261209T090000",
      ]);
    } finally {
      await s.close();
    }
  });

  it("the push that repeats a stopped trash is sent, and no conflict", async () => {
    const s = await bound();
    try {
      const id = await s.open(DAY);
      await trashAndStopOf(s, id);
      expect(s.day(DAY)).toBeUndefined();

      expect(await s.push(id)).toEqual({ kind: "sent", operation: "delete" });

      await s.pass();
      await restoreDay(s, id);
      expect(linesOf(s.day(DAY), "DESCRIPTION")).toEqual(["DESCRIPTION:Dentist first"]);
    } finally {
      await s.close();
    }
  });

  // An extra date's exclusion names its own start, so the series still has its regular occurrence of that day.
  it.each([
    { what: "", passes: false },
    { what: " and a pass", passes: true },
  ])("an extra date restored after a stopped trash$what keeps what it was", async ({ passes }) => {
    const s = await bound([
      [...WEEKLY, "RDATE;TZID=Europe/Prague:20261209T150000"],
      [
        "SUMMARY:Extra lesson",
        "RECURRENCE-ID;TZID=Europe/Prague:20261209T150000",
        "DTSTART;TZID=Europe/Prague:20261209T150000",
        "DTEND;TZID=Europe/Prague:20261209T160000",
        "LOCATION:Room X",
      ],
    ]);
    try {
      const id = await s.open(DAY);
      await trashAndStopOf(s, id);
      await s.restore(id);
      if (passes) await s.pass();

      await sendRestore(s, id);
      await s.pass();

      // As every restored day it is an override of the regular occurrence; the extra date stays excluded.
      expect(linesOf(s.day(DAY), "SUMMARY", "LOCATION", "RECURRENCE-ID")).toEqual([
        "SUMMARY:Extra lesson",
        "LOCATION:Room X",
        "RECURRENCE-ID;TZID=Europe/Prague:20261209T090000",
      ]);
      expect(await s.properties(id)).toMatchObject({ name: "Extra lesson", place: "Room X", timeFrom: "15:00" });
    } finally {
      await s.close();
    }
  });
});
