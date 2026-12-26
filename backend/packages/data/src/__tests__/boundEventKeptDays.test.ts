import "../domainWriteHooks.js";
import { AsyncResource } from "node:async_hooks";
import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  CalendarSyncWriteUnsupportedError,
  type CalendarSyncAdapter,
  type CalendarSyncAdapterRegistry,
  type RemoteEvent,
} from "../calendar/sync/adapter.js";
import { getKeptDay } from "../calendar/sync/boundEventKeptDayStore.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import {
  getBoundEventRemoteStateOfSpaceEvent,
  insertBoundEventRemoteState,
} from "../calendar/sync/calendarSyncStore.js";
import { hiddenEvent, remoteEvent } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, keptDays, weekly, type BoundWorld } from "../testSupport/boundEventWorld.js";
import { linesOf, movedDay, syncedCalDavSeries, WEEKLY } from "../testSupport/calDavSeries.js";
import { actWhileParked } from "../testSupport/lockWaitFixtures.js";
import { recordingStorage } from "../testSupport/mailAttachmentFixtures.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { purgeExpiredTrash } from "../trash/purgeExpiredTrash.js";

// What the source's member has for themselves on one day of a bound series (its description, link and alert) through the
// trash of the day in the space and its restore: the trash keeps it with the state of the series in the member's tenant,
// and the exception that the restore makes gets it back.

/** Ends the restore in the member's transaction after the space has the merged values, which rolls that back. */
const STOP = vi.hoisted(() => ({ isBeforeRowStored: false }));
/** Runs once after a push has read what a trash kept. */
const KEPT = vi.hoisted(() => ({ afterRead: null as (() => Promise<unknown>) | null }));
vi.mock("../calendar/sync/boundEventKeptDayStore.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventKeptDayStore.js")>();
  return {
    ...original,
    getKeptDay: async (...args: Parameters<typeof original.getKeptDay>) => {
      const row = await original.getKeptDay(...args);
      const act = KEPT.afterRead;
      KEPT.afterRead = null;
      await act?.();
      return row;
    },
    storeRestoredDay: async (...args: Parameters<typeof original.storeRestoredDay>) => {
      const stored = await original.storeRestoredDay(...args);
      if (!STOP.isBeforeRowStored) return stored;
      STOP.isBeforeRowStored = false;
      throw new Error("stopped");
    },
  };
});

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

afterEach(() => {
  STOP.isBeforeRowStored = false;
  KEPT.afterRead = null;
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

const stateRow = z.object({ etag: z.string().nullable() });

/** The ETag of the state of `a`'s series. */
async function seriesEtag({ world, seriesId }: Stage) {
  const { rows } = await admin.query(
    "SELECT etag FROM bound_event_remote_state WHERE tenant_id = $1 AND space_event_id = $2",
    [world.a.tenantId, seriesId],
  );
  return stateRow.parse(rows[0]).etag;
}

const kept = (at: Stage) => keptDays(admin, at.world.a.tenantId);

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
    expect(await tablesWith(at.world.a.tenantId, ["Dentist", "day.example"])).toEqual(["bound_event_kept_days"]);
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

  it.each([
    { how: "the series moved to another calendar of the account", to: "calendar", component: "what it had" },
    { how: "the calendar of the series is gone at the provider", to: "gone", component: "what it had" },
    { how: "the series moved to a calendar of another account", to: "account", component: null },
  ] as const)("has the member's own values again after $how", async ({ to, component }) => {
    const uid = { icalUid: "weekly@provider.example" };
    const at = await stage({
      series: weekly("weekly", SERIES, uid),
      day: exceptionOf("weekly", DAY, OWN, uid),
    });
    const { a, space } = at.world;
    await trash(at);
    const trashed = await pushWith(at, (adapter) => ({
      getEvent: async (...args) => {
        const event = await adapter.getEvent(...args);
        return event === null ? null : { ...event, component: "what it had" };
      },
    }));
    expect(trashed).toEqual({ kind: "sent", operation: "delete" });
    excludeDay(at);
    const holder = to === "account" ? await worlds.secondAccount(a, "second") : a;
    const calendar = to === "account" ? "second" : "other";
    holder.fake.putEvent(calendar, weekly("copy", { ...SERIES, exceptionDates: [START] }, uid));
    await worlds.pass(holder);
    if (to === "gone") a.fake.removeCalendar("work");
    else a.fake.deleteEvent("work", "weekly");
    await worlds.pass(a);
    await restore(at);
    const written: (string | null | undefined)[] = [];
    const adapter = holder.fake.adapter();
    const adapters: CalendarSyncAdapterRegistry = {
      imap: () => ({
        ...adapter,
        putEvent: async (remote, input, signal) => {
          written.push(input.component);
          return adapter.putEvent(remote, input, signal);
        },
      }),
    };
    for (let run = 0; run < 4; run += 1) {
      const { kind } = await runInTenant(space, () =>
        handleCalendarBoundEventPushTask(pool, { eventItemId: at.itemId }, { adapters }),
      );
      if (kind !== "superseded" && kind !== "waiting") break;
      await worlds.pass(holder);
    }

    const day = holder.fake.events(calendar).find(({ fields }) => fields.recurrenceId !== null)?.fields;
    expect(day).toMatchObject({ ...OWN, timeFrom: "10:00", recurrenceId: START });
    expect(written).toEqual([component]);
    expect(await keptDays(admin, holder.tenantId)).toEqual({});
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

const toldRow = z.object({ n: z.number() });

/** How often `a` was told that a value was lost. */
async function toldA({ world }: Stage): Promise<number> {
  const { rows } = await admin.query(
    "SELECT count(*)::int AS n FROM notifications WHERE tenant_id = $1 AND kind = 'calendar_change_overwritten'",
    [world.a.tenantId],
  );
  return toldRow.parse(rows[0]).n;
}

const itemOf = async ({ itemId }: Stage) => (await worlds.stored(itemId)).properties;

/** A push that stops at the write of the provider, before or after the provider has it. */
function stoppedAtProvider(at: Stage, { isWritten }: { isWritten: boolean }) {
  return pushWith(at, (adapter) => ({
    putEvent: async (...args) => {
      if (isWritten) await adapter.putEvent(...args);
      throw new Error("stopped");
    },
  }));
}

/** The member gives the day another time after the last pass, and before the trash of the day is sent. */
async function changedUnread(fields: Parameters<typeof exceptionOf>[2]): Promise<Stage> {
  const at = await stage({ privateDetails: false });
  changeDay(at, { ...OWN, ...fields });
  return at;
}

describe("a restore that merges the version a trash kept", () => {
  it.each([{ sent: false }, { sent: true }])(
    "has the newer version of the exception, the trash sent before it: $sent",
    async ({ sent }) => {
      const at = await changedUnread({ timeFrom: "16:00", timeTo: "16:30" });
      await trash(at);
      if (sent) expect(await push(at)).toEqual({ kind: "sent", operation: "delete" });

      await restoreAndSend(at);
      await pass(at);

      expect(dayOf(at)).toMatchObject({ ...OWN, timeFrom: "16:00" });
      expect(await itemOf(at)).toMatchObject({ timeFrom: "16:00" });
      expect(await toldA(at)).toBe(0);
    },
  );

  /** The space gives the day a place, then the member another one, and only the trash is sent. */
  async function bothMoved(): Promise<Stage> {
    const at = await changedUnread({});
    await pass(at);
    await worlds.edit(at.world, at.world.b, at.itemId, { place: "Room B" });
    changeDay(at, { ...OWN, place: "Clinic" });
    await trashAndSend(at);
    await restore(at);
    return at;
  }

  it.each([
    { what: "in one run", stop: null, setBack: false, place: "Clinic" },
    { what: "stopped after the item was written", stop: "item", setBack: false, place: "Clinic" },
    { what: "stopped before the provider was written", stop: "row", setBack: false, place: "Clinic" },
    { what: "stopped after the provider was written", stop: "provider", setBack: false, place: "Clinic" },
    { what: "stopped, and the space sets its place back", stop: "row", setBack: true, place: "Room B" },
    { what: "stopped after the item was written, its place set back", stop: "item", setBack: true, place: "Room B" },
  ])("tells once that the member's value won, $what", async ({ stop, setBack, place }) => {
    const at = await bothMoved();
    if (stop === "item") {
      STOP.isBeforeRowStored = true;
      await expect(push(at)).rejects.toThrow("stopped");
    }
    if (stop === "row" || stop === "provider") {
      await expect(stoppedAtProvider(at, { isWritten: stop === "provider" })).rejects.toThrow("stopped");
    }
    if (setBack) await worlds.edit(at.world, at.world.b, at.itemId, { place: "Room B" });

    for (let run = 0; run < 4; run += 1) {
      const { kind } = await push(at);
      if (kind !== "superseded" && kind !== "waiting") break;
      await pass(at);
    }
    await pass(at);

    expect(dayOf(at)).toMatchObject({ ...OWN, place });
    expect(await itemOf(at)).toMatchObject({ place });
    expect(await toldA(at)).toBe(1);
    expect(await kept(at)).toEqual({});
  });

  it("leaves what the space chose after the restore, and tells that the member's value was not taken", async () => {
    const at = await changedUnread({ name: "Dentist" });
    await trashAndSend(at);
    await restore(at);
    await worlds.edit(at.world, at.world.b, at.itemId, { name: "Retro" });

    expect(await push(at)).toEqual({ kind: "sent", operation: "update" });

    expect(dayOf(at)).toMatchObject({ ...OWN, name: "Retro" });
    expect(await itemOf(at)).toMatchObject({ name: "Retro" });
    expect(await toldA(at)).toBe(1);
  });

  it("does not take the member's value over what the space chose when the day is trashed and restored again", async () => {
    const at = await changedUnread({ place: "Clinic" });
    await trashAndSend(at);
    await restore(at);
    await worlds.edit(at.world, at.world.b, at.itemId, { place: "Roof" });
    await expect(stoppedAtProvider(at, { isWritten: false })).rejects.toThrow("stopped");
    await trash(at);
    await push(at);

    await restoreAndSend(at);

    expect(dayOf(at)).toMatchObject({ ...OWN, place: "Roof" });
    expect(await itemOf(at)).toMatchObject({ place: "Roof" });
    expect(await toldA(at)).toBe(1);
  });

  it("writes nothing over a day that is trashed again while the restore runs, which the next restore has", async () => {
    const at = await changedUnread({ name: "Dentist" });
    await trashAndSend(at);
    await restore(at);
    // Outside the tenant of the push that reads the kept version.
    KEPT.afterRead = AsyncResource.bind(() => trash(at));

    expect(await push(at)).toEqual({ kind: "superseded" });

    expect(dayOf(at)).toBeUndefined();
    expect(await push(at)).toEqual({ kind: "sent", operation: "delete" });
    await restoreAndSend(at);
    expect(dayOf(at)).toMatchObject({ ...OWN, name: "Dentist" });
    expect(await itemOf(at)).toMatchObject({ name: "Dentist" });
  });

  it("ends failed when a rule of the space refuses the kept version, which stays kept", async () => {
    const at = await changedUnread({ timeFrom: "17:00", timeTo: "16:00" });
    await trashAndSend(at);
    await restore(at);

    expect(await push(at)).toEqual({ kind: "failed", code: "invalidEvent" });

    expect(dayOf(at)).toBeUndefined();
    expect(Object.keys(await kept(at))).toEqual([DAY]);
    expect(await itemOf(at)).toMatchObject({ timeFrom: "10:00" });
  });

  it("goes with the purge of the trash once it is old, in the tenant of its member alone", async () => {
    const at = await stage();
    const other = await stage();
    await trashAndSend(at);
    await trashAndSend(other);
    const { a } = at.world;
    const storage = recordingStorage();
    const keptAged = (days: number) =>
      admin.query("UPDATE bound_event_kept_days SET kept_at = $1", [new Date(Date.now() - days * 86_400_000)]);
    const purge = () => runInTenant(a.tenantId, () => purgeExpiredTrash(pool, storage));

    await keptAged(29);
    await purge();
    expect(await kept(at)).toEqual({ [DAY]: OWN });

    await keptAged(31);
    await purge();

    expect(await kept(at)).toEqual({});
    expect(await kept(other)).toEqual({ [DAY]: OWN });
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

  it("is for the restore still when the day is changed after that one ended", async () => {
    const at = await stage();
    await trash(at);
    await push(at);
    await restore(at);
    at.world.a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("no such day");
    expect(await push(at)).toEqual({ kind: "failed", code: "unsupported" });
    await worlds.edit(at.world, at.world.b, at.itemId, { place: "Room B" });

    expect(await push(at)).toEqual({ kind: "sent", operation: "update" });

    expect(dayOf(at)).toMatchObject({ ...OWN, place: "Room B" });
    expect(await kept(at)).toEqual({});
  });

  it("is told once when the restore ended and the series is then deleted at the provider", async () => {
    const at = await stage();
    await trashAndSend(at);
    await restore(at);
    at.world.a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("no such day");
    expect(await push(at)).toEqual({ kind: "failed", code: "unsupported" });

    at.world.a.fake.deleteEvent("work", "weekly");
    // The first pass holds the deletion, the second one applies it.
    await pass(at);
    await pass(at);
    await push(at);
    await pass(at);
    await push(at);

    expect(await toldA(at)).toBe(1);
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
    const etag = await seriesEtag(at);
    expect(etag).toBe(world.a.fake.event("work", "weekly").etag);
  });

  it("stays when a pass that read the series before the trash of the day stores what it read", async () => {
    const at = await stage();
    const { world, seriesId } = at;
    await trash(at);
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

  it("stays when the state of its series is stored again, and is of no other Event", async () => {
    const at = await stage();
    await trashInConflict(at);
    const { a, space } = at.world;
    const { rows } = await admin.query(
      "SELECT calendar_item_id AS id FROM bound_event_remote_state WHERE tenant_id = $1 AND space_event_id = $2",
      [a.tenantId, at.seriesId],
    );
    const calendarItemId = z.object({ id: z.uuid() }).parse(rows[0]).id;
    await worlds.inTenant(a.tenantId, async (client) => {
      const read = await getBoundEventRemoteStateOfSpaceEvent(client, space, at.seriesId, calendarItemId);
      if (read === null) throw new Error("The series has no state");

      await insertBoundEventRemoteState(client, { ...read, spaceEventId: at.itemId });

      const keptOf = (spaceEventId: string) => getKeptDay(client, { spaceTenantId: space, spaceEventId, day: DAY });
      expect(await keptOf(at.seriesId)).not.toBeNull();
      expect(await keptOf(at.itemId)).toBeNull();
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

  async function bound() {
    const s = await syncedCalDavSeries(admin, pool, "space", {
      vevents: [[...WEEKLY, "DESCRIPTION:Agenda"], movedDay(DAY, ...OWN_LINES)],
    });
    // The fixture attaches with shared details; the choice is the binding's, and only an attach makes it.
    await admin.query("UPDATE space_event_bindings SET private_details = true WHERE tenant_id = $1", [s.bound.space]);
    return s;
  }
  type Series = Awaited<ReturnType<typeof bound>>;

  const keptOf = (s: Series) => keptDays(admin, s.bound.a.tenantId);

  /** Raw SQL: the state of a server that sends no ETag; the test server always does. */
  const dropEtag = (s: Series, id: string) =>
    admin.query("UPDATE bound_event_remote_state SET etag = NULL WHERE tenant_id = $1 AND space_event_id = $2", [
      s.bound.a.tenantId,
      id,
    ]);

  async function restoreDay(s: Series, id: string): Promise<void> {
    await s.restore(id);
    for (let run = 0; run < 4; run += 1) {
      const { kind } = await s.push(id);
      if (kind === "sent" || kind === "merged") return;
      await s.pass();
    }
    throw new Error("The restore was not sent");
  }

  it("the restored day keeps the guests, HTML and attachment it had, also after the next change in the space", async () => {
    const own = [
      "X-ALT-DESC;FMTTYPE=text/html:<b>Bring the plan</b>",
      "ATTACH:https://files.example/plan.pdf",
      "ORGANIZER:mailto:me@example.test",
      "ATTENDEE;CN=Guest;PARTSTAT=ACCEPTED:mailto:guest@example.test",
    ];
    const s = await syncedCalDavSeries(admin, pool, "space", { vevents: [WEEKLY, movedDay(DAY, ...own)] });
    try {
      await admin.query("UPDATE space_event_bindings SET private_details = true WHERE tenant_id = $1", [s.bound.space]);
      const id = await s.open(DAY);
      const had = () => linesOf(s.day(DAY), "X-ALT-DESC", "ATTACH", "ORGANIZER", "ATTENDEE");
      await s.trash(id);
      expect(await s.push(id)).toEqual({ kind: "sent", operation: "delete" });
      await s.pass();

      await restoreDay(s, id);

      expect(had()).toEqual(own);
      await s.edit(id, { place: "Roof" });
      await s.push(id);
      expect(linesOf(s.day(DAY), "LOCATION")).toEqual(["LOCATION:Roof"]);
      expect(had()).toEqual(own);
      expect(await tablesWith(s.bound.space, ["Bring the plan", "plan.pdf", "guest@example.test"])).toEqual([]);
    } finally {
      await s.close();
    }
  });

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
      expect(s.day(DAY)).toBeUndefined();

      expect(await s.push(id)).toEqual({ kind: "sent", operation: "delete" });

      await s.pass();
      await restoreDay(s, id);
      expect(linesOf(s.day(DAY), "DESCRIPTION")).toEqual(["DESCRIPTION:Dentist first"]);
    } finally {
      await s.close();
    }
  });
});
