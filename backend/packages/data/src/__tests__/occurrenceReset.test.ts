import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CalendarSyncProviderError,
  CalendarSyncWriteUnsupportedError,
  type CalendarSyncProviderErrorCode,
  type RemoteEvent,
} from "../calendar/sync/adapter.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { materializeEventOccurrence } from "../calendar/materializeEventOccurrence.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import {
  boundEventWorlds,
  exceptionOf,
  weekly,
  type BoundWorld,
  type StoredItem,
} from "../testSupport/boundEventWorld.js";
import { syncHttpCalendarAccount, useCalendarHttpProviders } from "../testSupport/calendarHttpProviders.js";
import { GoogleSeriesProvider } from "../testSupport/googleSeriesProvider.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A provider's exception of a series that is deleted while the series still has the day: its item is the series' plain
// occurrence again. A deletion with an exception date cancels the day. A provider's change of the series' days cancels the
// opened days no provider holds that the series lost. For a personal series and for a space series whose source of truth
// is the member's calendar, met by a sync pass and by the push of a change, and with Google's
// own changes of a day that no pass has read when the day is changed here.

pinServerDay("2026-12-01");

const DAY = "2026-12-09";
/** A Wednesday after the sync window, for whose day a fetch tells nothing. */
const LATE_DAY = "2029-12-05";
const TWO = { timeFrom: "14:00", timeTo: "15:00" };

let admin: Pool;
let pool: Pool;
let chokePoint: ChokePoint;
let worlds: ReturnType<typeof boundEventWorlds>;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  chokePoint = createChokePoint(pool);
  worlds = boundEventWorlds(admin, pool);
});

afterAll(async () => {
  await pool.end();
});

type Kind = "personal" | "space";

const moved = (day: string): RemoteEvent => exceptionOf("weekly", day, { name: "Moved", place: "Room B" });

interface Stage {
  world: BoundWorld;
  seriesId: string;
  exceptionId: string;
  edit: (itemId: string, patch: Record<string, unknown>) => Promise<unknown>;
  push: (itemId: string) => Promise<unknown>;
  /** What the calendar shows on the day, as `<start>`, with the status of a cancelled entry. */
  shownOn: (day: string) => Promise<string[]>;
}

const idRow = z.object({ id: z.uuid() });

async function onlyOccurrence(seriesId: string): Promise<StoredItem> {
  const items = await worlds.occurrencesOf(seriesId);
  expect(items).toHaveLength(1);
  const [item] = items;
  if (item === undefined) throw new Error("The series has no occurrence item");
  return item;
}

/** `a`'s weekly series with an exception on `day`, personal or attached to the space. */
async function stageOf(
  kind: Kind,
  day = DAY,
  series: RemoteEvent = weekly("weekly"),
  options: { privateDetails?: boolean } = {},
): Promise<Stage> {
  const world = await worlds.newWorld();
  const { a } = world;
  if (kind === "space") {
    const seriesId = await worlds.attachRemote(world, a, series, { ...options, others: [moved(day)] });
    return {
      world,
      seriesId,
      exceptionId: (await onlyOccurrence(seriesId)).id,
      edit: (itemId, patch) => worlds.edit(world, a, itemId, patch),
      push: (itemId) => worlds.push(world, a, itemId),
      shownOn: async (shownDay) =>
        (await worlds.timeline(world, world.owner, shownDay, shownDay)).map(
          (entry) => `${entry.timeFrom ?? "-"}${entry.status === "cancelled" ? " cancelled" : ""}`,
        ),
    };
  }
  a.fake.putEvent("work", series);
  a.fake.putEvent("work", moved(day));
  await worlds.pass(a);
  const { rows } = await admin.query(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = 'weekly'",
    [a.tenantId],
  );
  const seriesId = idRow.parse(rows[0]).id;
  const events = await worlds.inTenant(a.tenantId, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
  if (events === null) throw new Error("The tenant has no Events database");
  return {
    world,
    seriesId,
    exceptionId: (await onlyOccurrence(seriesId)).id,
    edit: (itemId, propertiesPatch) =>
      runInTenant(a.tenantId, () =>
        chokePoint.updateItem({ databaseId: events.id, itemId, propertiesPatch }, a.userId, a.userId, {
          writerKind: "user",
        }),
      ),
    push: (eventItemId) =>
      runInTenant(a.tenantId, () =>
        handleCalendarEventPushTask(pool, { eventItemId }, { adapters: a.fake.registry() }),
      ),
    shownOn: async (shownDay) =>
      (await worlds.personalDays(a, shownDay, shownDay)).map((entry) => entry.slice(shownDay.length + 1)),
  };
}

/** The remote ids of the exceptions `a`'s tenant holds a state of, and how many pushes the Events of the item have. */
async function rememberedOf({ world: { a } }: Stage, itemId: string) {
  const { rows } = await admin.query(
    `SELECT (SELECT count(*)::int FROM event_remote_state
              WHERE tenant_id = $1 AND base_snapshot->>'seriesRemoteId' IS NOT NULL)
          + (SELECT count(*)::int FROM bound_event_remote_state
              WHERE tenant_id = $1 AND base_snapshot->>'seriesRemoteId' IS NOT NULL) AS states,
            (SELECT count(*)::int FROM calendar_event_push_state WHERE event_item_id = $2)
          + (SELECT count(*)::int FROM bound_event_push_state WHERE event_item_id = $2 AND status <> 'none') AS pushes`,
    [a.tenantId, itemId],
  );
  return z.object({ states: z.number(), pushes: z.number() }).parse(rows[0]);
}

const pageRow = z.object({ id: z.uuid(), item_id: z.uuid() });

async function pagesOf(itemId: string) {
  const { rows } = await admin.query("SELECT id, item_id FROM docs WHERE item_id = $1 ORDER BY id", [itemId]);
  return z.array(pageRow).parse(rows);
}

/** The provider deletes the exception of `day`; `cancelled`: the series names its start as an exception date as well. */
function dropException(
  { world: { a } }: Stage,
  day = DAY,
  cancelled = false,
  series: Partial<RemoteEvent["fields"]> = {},
) {
  a.fake.deleteEvent("work", `weekly-${day}`);
  if (cancelled) a.fake.putEvent("work", weekly("weekly", { exceptionDates: [`${day}T09:00`], ...series }));
}

/** The provider's cancellation trashes a personal occurrence and marks one of a space. */
async function expectCancelled(kind: Kind, itemId: string): Promise<void> {
  const item = await worlds.stored(itemId);
  expect({ trashed: item.deleted, cancelled: item.properties.cancelled ?? null }).toEqual(
    kind === "space" ? { trashed: false, cancelled: true } : { trashed: true, cancelled: null },
  );
}

const plainOn = (day: string) => ({
  name: "Weekly",
  place: "Room A",
  date: day,
  timeFrom: "09:00",
  timeTo: "09:30",
  timeZone: "Europe/Prague",
  occurrenceDate: day,
});

describe.each<Kind>(["personal", "space"])("an exception of a %s series the provider set back", (kind) => {
  it.each(["an incremental", "a full"])("is the series' plain occurrence after %s fetch", async (fetch) => {
    const stage = await stageOf(kind);
    const { world, seriesId, exceptionId } = stage;
    await runInTenant(kind === "space" ? world.space : world.a.tenantId, () =>
      writePageTextBlocks(pool, exceptionId, ["Agenda"]),
    );
    const pages = await pagesOf(exceptionId);
    expect(pages).toHaveLength(1);
    expect(await stage.shownOn(DAY)).toEqual(["10:00"]);

    dropException(stage);
    if (fetch === "a full") await worlds.forgetCursors(world.a);
    await worlds.pass(world.a);

    const item = await onlyOccurrence(seriesId);
    expect(item.id).toBe(exceptionId);
    expect(item.properties).toMatchObject(plainOn(DAY));
    expect(item.properties.recurrenceId ?? null).toBeNull();
    expect(item.properties.cancelled ?? null).toBeNull();
    expect(await pagesOf(exceptionId)).toEqual(pages);
    expect(await stage.shownOn(DAY)).toEqual(["09:00"]);
    expect(await rememberedOf(stage, exceptionId)).toEqual({ states: 0, pushes: 0 });

    await worlds.pass(world.a);
    expect(await onlyOccurrence(seriesId)).toEqual(item);
  });

  it("follows the series, and is the item of the day's next exception", async () => {
    const stage = await stageOf(kind);
    const { world, seriesId, exceptionId } = stage;
    dropException(stage);
    // The series changes in the same pass.
    world.a.fake.putEvent("work", weekly("weekly", { place: "Room C" }));
    await worlds.pass(world.a);
    expect((await onlyOccurrence(seriesId)).properties).toMatchObject({ ...plainOn(DAY), place: "Room C" });

    world.a.fake.putEvent("work", weekly("weekly", { name: "Retro" }));
    await worlds.pass(world.a);
    expect((await onlyOccurrence(seriesId)).properties).toMatchObject({ ...plainOn(DAY), name: "Retro" });

    world.a.fake.putEvent("work", moved(DAY));
    await worlds.pass(world.a);
    const again = await onlyOccurrence(seriesId);
    expect(again).toMatchObject({ id: exceptionId, properties: { name: "Moved", timeFrom: "10:00" } });
    expect(await stage.shownOn(DAY)).toEqual(["10:00"]);
  });

  it("is set back to a day its series gets in the same pass", async () => {
    const ended = weekly("weekly", { recurrenceRule: "FREQ=WEEKLY;BYDAY=WE;UNTIL=20261203T000000Z" });
    const stage = await stageOf(kind, DAY, ended);
    dropException(stage);
    stage.world.a.fake.putEvent("work", weekly("weekly"));
    await worlds.pass(stage.world.a);

    const item = await onlyOccurrence(stage.seriesId);
    expect(item).toMatchObject({ id: stage.exceptionId, properties: plainOn(DAY) });
    expect(await stage.shownOn(DAY)).toEqual(["09:00"]);
  });

  it("is cancelled when the series names its original start as an exception date", async () => {
    const stage = await stageOf(kind);
    dropException(stage, DAY, true);
    await worlds.pass(stage.world.a);

    await expectCancelled(kind, stage.exceptionId);
    expect(await stage.shownOn(DAY)).toEqual(kind === "space" ? ["10:00 cancelled"] : []);
  });

  it.each([
    ["has no such day any more", "FREQ=WEEKLY;BYDAY=WE;UNTIL=20261203T000000Z"],
    ["has a rule that cannot be read", "FREQ=HOURLY;BYSETPOS=2"],
  ])("is cancelled when the series %s", async (_what, recurrenceRule) => {
    const stage = await stageOf(kind);
    stage.world.a.fake.deleteEvent("work", `weekly-${DAY}`);
    stage.world.a.fake.putEvent("work", weekly("weekly", { recurrenceRule }));
    await worlds.pass(stage.world.a);

    await expectCancelled(kind, stage.exceptionId);
  });

  it.each([
    { what: "set back", cancelled: false },
    { what: "cancelled", cancelled: true },
  ])("is $what on a day outside the sync window as the provider's series tells", async ({ cancelled }) => {
    const stage = await stageOf(kind, LATE_DAY);
    const { world, seriesId, exceptionId } = stage;
    const listed = world.a.fake.event("work", "weekly");
    dropException(stage, LATE_DAY, cancelled);
    // The fetch tells only of the window's days, a read of the series also of others.
    const base = world.a.fake.adapter();
    const adapter = {
      ...base,
      fetchChanges: async (...args: Parameters<typeof base.fetchChanges>) => {
        const changes = await base.fetchChanges(...args);
        return {
          ...changes,
          upserts: changes.upserts.map((event) =>
            event.remoteId === "weekly" ? { ...event, fields: listed.fields } : event,
          ),
        };
      },
    };
    world.a.fake.registry = () => ({ imap: () => adapter });
    await worlds.pass(world.a);

    if (cancelled) {
      await expectCancelled(kind, exceptionId);
      return;
    }
    const item = await onlyOccurrence(seriesId);
    expect(item.id).toBe(exceptionId);
    expect(item.properties).toMatchObject(plainOn(LATE_DAY));
  });

  describe("whose series the fetch does not bring and the provider does not answer", () => {
    /** The next pass cannot read the series: the provider refuses the read with `code`. */
    function refuseReads({ world: { a } }: Stage, code: CalendarSyncProviderErrorCode): void {
      const registry = a.fake.registry.bind(a.fake);
      a.fake.registry = () => {
        a.fake.registry = registry;
        const getEvent = () => Promise.reject(new CalendarSyncProviderError(code));
        return { imap: () => ({ ...a.fake.adapter(), getEvent }) };
      };
    }

    it("waits for the next pass when the provider is unavailable", async () => {
      const stage = await stageOf(kind);
      const { world, seriesId, exceptionId } = stage;
      const before = await onlyOccurrence(seriesId);
      dropException(stage);
      refuseReads(stage, "providerUnavailable");
      await expect(worlds.pass(world.a)).rejects.toMatchObject({ code: "providerUnavailable" });
      expect(await onlyOccurrence(seriesId)).toEqual(before);

      await worlds.pass(world.a);
      expect(await onlyOccurrence(seriesId)).toMatchObject({ id: exceptionId, properties: plainOn(DAY) });
    });

    it("is cancelled when the series cannot be read", async () => {
      const stage = await stageOf(kind);
      dropException(stage);
      refuseReads(stage, "invalidResponse");
      await worlds.pass(stage.world.a);
      await expectCancelled(kind, stage.exceptionId);
    });
  });

  describe("met by the push of a member's change", () => {
    it("takes the series' content, and the change is reported lost", async () => {
      const stage = await stageOf(kind);
      const { world, seriesId, exceptionId } = stage;
      await stage.edit(exceptionId, TWO);
      dropException(stage);

      expect(await stage.push(exceptionId)).toEqual({ kind: "merged", overwritten: ["timeFrom", "timeTo"] });

      const item = await onlyOccurrence(seriesId);
      expect(item.id).toBe(exceptionId);
      expect(item.properties).toMatchObject(plainOn(DAY));
      expect(item.properties.recurrenceId ?? null).toBeNull();
      expect(await rememberedOf(stage, exceptionId)).toEqual({ states: 0, pushes: 0 });
      await worlds.pass(world.a);
      expect(await onlyOccurrence(seriesId)).toEqual(item);
    });

    it("is cancelled when the series names its original start as an exception date", async () => {
      const stage = await stageOf(kind);
      await stage.edit(stage.exceptionId, TWO);
      dropException(stage, DAY, true);

      expect(await stage.push(stage.exceptionId)).toMatchObject({ kind: "merged" });

      await expectCancelled(kind, stage.exceptionId);
    });

    it("is cancelled when the series cannot be read", async () => {
      const stage = await stageOf(kind);
      await stage.edit(stage.exceptionId, TWO);
      dropException(stage);
      const { fake } = stage.world.a;
      const adapter = fake.adapter();
      fake.registry = () => ({
        imap: () => ({
          ...adapter,
          getEvent: (calendar, ref, options) =>
            ref.remoteId === "weekly"
              ? Promise.reject(new CalendarSyncProviderError("invalidResponse"))
              : adapter.getEvent(calendar, ref, options),
        }),
      });

      expect(await stage.push(stage.exceptionId)).toMatchObject({ kind: "merged" });

      await expectCancelled(kind, stage.exceptionId);
    });

    it("waits in a pass for that push, which sets it back", async () => {
      const stage = await stageOf(kind);
      const { world, seriesId, exceptionId } = stage;
      await stage.edit(exceptionId, TWO);
      dropException(stage);
      await worlds.pass(world.a);
      expect((await onlyOccurrence(seriesId)).properties).toMatchObject(TWO);

      expect(await stage.push(exceptionId)).toMatchObject({ kind: "merged" });
      expect((await onlyOccurrence(seriesId)).properties).toMatchObject(plainOn(DAY));
    });
  });
});

it("a change of a personal occurrence that was set back is sent as a new exception of its day", async () => {
  const stage = await stageOf("personal");
  const { world, exceptionId } = stage;
  dropException(stage);
  await worlds.pass(world.a);

  await stage.edit(exceptionId, TWO);
  expect(await stage.push(exceptionId)).toEqual({ kind: "sent", operation: "create" });

  expect(world.a.fake.event("work", `weekly@${DAY}T09:00`).fields).toMatchObject({
    ...TWO,
    name: "Weekly",
    recurrenceId: `${DAY}T09:00`,
  });
  // The next change goes to that exception, by the start it was sent with.
  await stage.edit(exceptionId, { place: "Room D" });
  expect(await stage.push(exceptionId)).toEqual({ kind: "sent", operation: "update" });
  expect(world.a.fake.event("work", `weekly@${DAY}T09:00`).fields).toMatchObject({
    place: "Room D",
    recurrenceId: `${DAY}T09:00`,
  });
});

it("a personal occurrence that was set back and changed again keeps its day in a space, where it is set back too", async () => {
  const { world, seriesId, exceptionId, edit, push } = await stageOf("personal");
  const { a, owner } = world;
  a.fake.deleteEvent("work", `weekly-${DAY}`);
  await worlds.pass(a);
  await edit(exceptionId, TWO);
  expect(await push(exceptionId)).toEqual({ kind: "sent", operation: "create" });

  const spaceSeriesId = await worlds.attach(world, a, seriesId);
  const attached = await onlyOccurrence(spaceSeriesId);
  expect(attached.properties).toMatchObject({ ...TWO, recurrenceId: `${DAY}T09:00` });
  const shown = async () => (await worlds.timeline(world, owner, DAY, DAY)).map((entry) => entry.timeFrom);
  expect(await shown()).toEqual(["14:00"]);

  a.fake.deleteEvent("work", `weekly@${DAY}T09:00`);
  await worlds.pass(a);

  const reset = await onlyOccurrence(spaceSeriesId);
  expect(reset.id).toBe(attached.id);
  expect(reset.properties).toMatchObject(plainOn(DAY));
  expect(await shown()).toEqual(["09:00"]);
});

it("a space occurrence that was set back keeps the member's own values and its private details", async () => {
  const details = { description: "Agenda of the series", url: "https://series.example/" };
  const stage = await stageOf("space", DAY, weekly("weekly", details), { privateDetails: true });
  const { world, exceptionId } = stage;
  const inSpace = { description: "Written in the space", url: "https://space.example/" };
  await worlds.edit(world, world.a, exceptionId, inSpace);
  const own = { alertMinutes: 45, travelMinutes: 15 };
  await worlds.setOwn(world, world.a, exceptionId, own);
  await worlds.push(world, world.a, exceptionId);
  dropException(stage);
  await worlds.pass(world.a);
  expect(await worlds.readAs(world, world.a, exceptionId)).toMatchObject({
    ...plainOn(DAY),
    ...inSpace,
    ...own,
  });
});

it("an observer's calendar that sets its exception back changes nothing in the space", async () => {
  const stage = await stageOf("space");
  const { world, seriesId } = stage;
  const uid = { icalUid: "weekly@provider.example" };
  world.b.fake.putEvent("work", weekly("copy", {}, uid));
  world.b.fake.putEvent("work", exceptionOf("copy", DAY, { name: "Moved", place: "Room B" }, uid));
  await worlds.pass(world.b);
  const before = await onlyOccurrence(seriesId);

  world.b.fake.deleteEvent("work", `copy-${DAY}`);
  await worlds.pass(world.b);

  expect(await onlyOccurrence(seriesId)).toEqual(before);
  expect((await worlds.boundStates(world.b)).map((state) => state.remoteId)).toEqual(["copy"]);
});

const PAST_DAY = "2026-11-25";
const NEXT_DAY = "2026-12-16";
const FIRST_DAY = "2026-11-18";

/** A series that has run since `FIRST_DAY`, before the server's day. */
const running = (fields: Partial<RemoteEvent["fields"]> = {}) => weekly("weekly", { date: FIRST_DAY, ...fields });

interface FollowStage {
  world: BoundWorld;
  seriesId: string;
  open: (day: string) => Promise<string>;
  edit: (itemId: string, patch: Record<string, unknown>) => Promise<unknown>;
  trash: (itemId: string) => Promise<unknown>;
  restore: (itemId: string) => Promise<unknown>;
  push: (itemId: string) => Promise<unknown>;
}

/** `a`'s running series, personal or attached to the space, with what a user does to its days. */
async function followStageOf(kind: Kind, series: RemoteEvent = running()): Promise<FollowStage> {
  const world = await worlds.newWorld();
  const { a } = world;
  if (kind === "space") return stageOfSeries(kind, world, await worlds.attachRemote(world, a, series));
  a.fake.putEvent("work", series);
  await worlds.pass(a);
  return stageOfSeries(kind, world, await personalEventOf(world, "weekly"));
}

/** `a`'s personal Event of the remote event. */
async function personalEventOf({ a }: BoundWorld, remoteId: string): Promise<string> {
  const { rows } = await admin.query(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [a.tenantId, remoteId],
  );
  return idRow.parse(rows[0]).id;
}

async function stageOfSeries(kind: Kind, world: BoundWorld, seriesId: string): Promise<FollowStage> {
  const { a } = world;
  if (kind === "space") {
    return {
      world,
      seriesId,
      open: async (day) => (await worlds.openOccurrence(world, a, seriesId, day)).item.id,
      edit: (itemId, patch) => worlds.edit(world, a, itemId, patch),
      trash: (itemId) => worlds.trash(world, a, itemId),
      restore: (itemId) => worlds.restore(world, a, itemId),
      push: (itemId) => worlds.push(world, a, itemId),
    };
  }
  const events = await worlds.inTenant(a.tenantId, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
  if (events === null) throw new Error("The tenant has no Events database");
  const user = { writerKind: "user" } as const;
  const asOwner = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(a.tenantId, fn);
  return {
    world,
    seriesId,
    open: async (day) => {
      const { item } = await worlds.inTenant(a.tenantId, (client) =>
        materializeEventOccurrence(client, {
          seriesId,
          occurrenceDate: day,
          options: { writer: user, actingUserId: a.userId },
        }),
      );
      return item.id;
    },
    edit: (itemId, propertiesPatch) =>
      asOwner(() =>
        chokePoint.updateItem({ databaseId: events.id, itemId, propertiesPatch }, a.userId, a.userId, user),
      ),
    trash: (itemId) => asOwner(() => chokePoint.softDeleteItem(events.id, itemId, a.userId, user)),
    restore: (itemId) => asOwner(() => chokePoint.restoreItem(events.id, itemId, a.userId, user)),
    push: (eventItemId) =>
      asOwner(() => handleCalendarEventPushTask(pool, { eventItemId }, { adapters: a.fake.registry() })),
  };
}

/** The Events `a` was told a lost change of. */
async function toldOf({ world: { a } }: FollowStage): Promise<string[]> {
  const { rows } = await admin.query(
    "SELECT source_id AS id FROM notifications WHERE tenant_id = $1 AND kind = 'calendar_change_overwritten'",
    [a.tenantId],
  );
  return z
    .array(idRow)
    .parse(rows)
    .map((row) => row.id);
}

const writesOf = ({ world: { a } }: FollowStage) => a.fake.writes.filter(({ kind }) => kind !== "get");

/** The provider's changes of the days, each of which takes `PAST_DAY`, `DAY` and `NEXT_DAY` off the series. */
const DAYS_LOST = [
  { what: "excludes them", fields: { exceptionDates: [`${DAY}T09:00`, `${NEXT_DAY}T09:00`, `${PAST_DAY}T09:00`] } },
  { what: "ends before them", fields: { recurrenceRule: "FREQ=WEEKLY;BYDAY=WE;UNTIL=20261119T000000Z" } },
  { what: "moves to another weekday", fields: { date: "2026-11-19", recurrenceRule: "FREQ=WEEKLY;BYDAY=TH" } },
  {
    what: "has a raw rule for other days",
    fields: { recurrenceRule: "FREQ=MONTHLY;BYDAY=3WE;UNTIL=20261201T000000Z" },
  },
  { what: "is a single Event", fields: { recurrenceRule: null } },
];

/** Which of `DAY` and `NEXT_DAY` the calendar shows as taking place: to `a` for a personal series, to `b` for a space's. */
async function shownDaysOf(kind: Kind, { world }: FollowStage): Promise<string[]> {
  const { a, b } = world;
  const days =
    kind === "space"
      ? (await worlds.timeline(world, b, DAY, NEXT_DAY))
          .filter((entry) => entry.status !== "cancelled")
          .map((entry) => entry.date)
      : (await worlds.personalDays(a, DAY, NEXT_DAY)).map((entry) => entry.slice(0, DAY.length));
  return days.filter((day) => [DAY, NEXT_DAY].includes(day));
}

describe.each<Kind>(["personal", "space"])("the days of a %s series nobody opened", (kind) => {
  it.each(DAYS_LOST)("are gone once it $what, with no item stored for them", async ({ fields }) => {
    const stage = await followStageOf(kind);
    expect(await shownDaysOf(kind, stage)).toEqual([DAY, NEXT_DAY]);

    stage.world.a.fake.putEvent("work", running(fields));
    await worlds.pass(stage.world.a);

    expect(await shownDaysOf(kind, stage)).toEqual([]);
    expect(await worlds.occurrencesOf(stage.seriesId)).toEqual([]);
    expect(await toldOf(stage)).toEqual([]);
  });
});

describe.each<Kind>(["personal", "space"])("the opened days of a %s series", (kind) => {
  it.each(DAYS_LOST)("follow it out once it $what, but for a past one", async ({ fields }) => {
    const stage = await followStageOf(kind);
    const { a } = stage.world;
    const [past, day, next] = [await stage.open(PAST_DAY), await stage.open(DAY), await stage.open(NEXT_DAY)];
    await runInTenant(kind === "space" ? stage.world.space : a.tenantId, () =>
      writePageTextBlocks(pool, past, ["What was said"]),
    );
    const [pastItem, pastPages] = [await worlds.stored(past), await pagesOf(past)];
    expect(pastPages).toHaveLength(1);

    a.fake.putEvent("work", running(fields));
    await worlds.pass(a);

    await expectCancelled(kind, day);
    await expectCancelled(kind, next);
    // Its content may follow a single Event's; that it stays, with its page, is the point.
    expect(await worlds.stored(past)).toMatchObject({ id: pastItem.id, deleted: false });
    expect((await worlds.stored(past)).properties.cancelled ?? null).toBeNull();
    expect(await pagesOf(past)).toEqual(pastPages);
    expect(await shownDaysOf(kind, stage)).toEqual([]);
    expect(await toldOf(stage)).toEqual([]);
    const settled = [await worlds.stored(past), await worlds.stored(day), await worlds.stored(next)];
    await worlds.forgetCursors(a);
    await worlds.pass(a);
    expect([await worlds.stored(past), await worlds.stored(day), await worlds.stored(next)]).toEqual(settled);
  });

  it.each([
    { what: "the series keeps their days", fields: { exceptionDates: ["2026-12-30T09:00"] } },
    { what: "its rule cannot be read", fields: { recurrenceRule: "FREQ=HOURLY;BYSETPOS=2" } },
  ])("stay when $what", async ({ fields }) => {
    const stage = await followStageOf(kind);
    const { a } = stage.world;
    const day = await stage.open(DAY);

    a.fake.putEvent("work", running(fields));
    await worlds.pass(a);

    expect(await worlds.stored(day)).toMatchObject({ deleted: false, properties: { occurrenceDate: DAY } });
    expect((await worlds.stored(day)).properties.cancelled ?? null).toBeNull();
  });

  it("goes although its own day is past when it lasts until later", async () => {
    const lasting = (fields: Partial<RemoteEvent["fields"]> = {}) =>
      running({ date: "2026-11-16", endDate: "2026-11-18", recurrenceRule: "FREQ=WEEKLY;BYDAY=MO", ...fields });
    const stage = await followStageOf(kind, lasting());
    const day = await stage.open("2026-11-30");

    stage.world.a.fake.putEvent("work", lasting({ exceptionDates: ["2026-11-30T09:00"] }));
    await worlds.pass(stage.world.a);

    await expectCancelled(kind, day);
  });

  it("stays when it is past and its change waited, which is told as lost with nothing sent", async () => {
    const stage = await followStageOf(kind);
    const { a } = stage.world;
    const past = await stage.open(PAST_DAY);
    await stage.edit(past, { place: "Room B" });

    a.fake.putEvent("work", running({ exceptionDates: [`${PAST_DAY}T09:00`] }));
    await worlds.pass(a);
    await stage.push(past);

    expect(await worlds.stored(past)).toMatchObject({ deleted: false, properties: { place: "Room B" } });
    expect((await worlds.stored(past)).properties.cancelled ?? null).toBeNull();
    expect(await toldOf(stage)).toEqual([past]);
    expect(writesOf(stage)).toEqual([]);
  });

  it("is told as lost when its change waited for the push, with nothing sent", async () => {
    const stage = await followStageOf(kind);
    const { a } = stage.world;
    const [changed, unchanged] = [await stage.open(DAY), await stage.open(NEXT_DAY)];
    await stage.edit(changed, { place: "Room B" });

    a.fake.putEvent("work", running({ exceptionDates: [`${DAY}T09:00`, `${NEXT_DAY}T09:00`] }));
    await worlds.pass(a);
    await stage.push(changed);
    await worlds.pass(a);
    await stage.push(changed);

    await expectCancelled(kind, changed);
    await expectCancelled(kind, unchanged);
    expect((await worlds.stored(changed)).properties.place).toBe("Room B");
    expect(await toldOf(stage)).toEqual([changed]);
    expect(writesOf(stage)).toEqual([]);
  });

  it("is told as lost when the push of the series merges the change", async () => {
    const stage = await followStageOf(kind);
    const { a } = stage.world;
    const [changed, unchanged] = [await stage.open(DAY), await stage.open(NEXT_DAY)];
    await stage.edit(changed, { place: "Room B" });
    await stage.edit(stage.seriesId, { name: "Retro" });
    a.fake.putEvent("work", running({ exceptionDates: [`${DAY}T09:00`, `${NEXT_DAY}T09:00`] }));

    expect(await stage.push(stage.seriesId)).toEqual({ kind: "merged", overwritten: [] });
    await stage.push(changed);

    await expectCancelled(kind, changed);
    await expectCancelled(kind, unchanged);
    expect(await toldOf(stage)).toEqual([changed]);
    expect(a.fake.events("work").filter((event) => event.seriesRemoteId === "weekly")).toEqual([]);
  });

  it("is not taken away while its restore waits, although the series lacks its day", async () => {
    const stage = await followStageOf(kind);
    const { a } = stage.world;
    const day = await stage.open(DAY);
    await stage.trash(day);
    await stage.push(day);
    await worlds.pass(a);
    await stage.restore(day);
    // The provider changes other days of the series, which still excludes this one.
    a.fake.putEvent("work", running({ exceptionDates: [`${DAY}T09:00`, `${NEXT_DAY}T09:00`] }));
    await worlds.pass(a);

    expect(await stage.push(day)).toMatchObject({ kind: "sent" });

    expect(await worlds.stored(day)).toMatchObject({ deleted: false, properties: { recurrenceId: `${DAY}T09:00` } });
    expect((await worlds.stored(day)).properties.cancelled ?? null).toBeNull();
    expect(a.fake.event("work", `weekly@${DAY}T09:00`).fields.date).toBe(DAY);
    expect(await toldOf(stage)).toEqual([]);
  });

  it("keeps a change the provider still refuses after a pass brought no news of the day, as failed", async () => {
    const stage = await followStageOf(kind);
    const { a } = stage.world;
    const day = await stage.open(DAY);
    await stage.edit(day, { place: "Room B" });
    a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("no such occurrence");
    expect(await stage.push(day)).toEqual({ kind: "waiting", code: "seriesChanged" });
    await worlds.pass(a);
    a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("no such occurrence");

    expect(await stage.push(day)).toEqual({ kind: "failed", code: "unsupported" });

    expect(await worlds.stored(day)).toMatchObject({ deleted: false, properties: { place: "Room B" } });
    expect(await toldOf(stage)).toEqual([]);
  });

  it("becomes the provider's exception of its day that comes with the change of the rule", async () => {
    const stage = await followStageOf(kind);
    const { a } = stage.world;
    const day = await stage.open(DAY);

    a.fake.putEvent("work", running({ recurrenceRule: "FREQ=WEEKLY;BYDAY=WE;UNTIL=20261203T000000Z" }));
    a.fake.putEvent("work", exceptionOf("weekly", DAY));
    await worlds.pass(a);

    expect(await onlyOccurrence(stage.seriesId)).toMatchObject({
      id: day,
      properties: { timeFrom: "10:00", recurrenceId: `${DAY}T09:00` },
    });
    expect((await worlds.stored(day)).properties.cancelled ?? null).toBeNull();
  });
});

describe.each<Kind>(["personal", "space"])("a changed day of a %s series at Google", (kind) => {
  const START = `${DAY}T09:00`;
  /** A day of the rule after the last instance the stand-in gives. */
  const DAY_WITHOUT_INSTANCE = "2027-02-03";
  const WAITS = { kind: "waiting", code: "seriesChanged" };

  /** `a`'s series at Google with one day opened here. */
  async function googleStageOf(openedDay: string = DAY) {
    const world = await worlds.newWorld();
    const { a } = world;
    const google = new GoogleSeriesProvider();
    useCalendarHttpProviders(pool, google);
    const accountItemId = await syncHttpCalendarAccount(pool, a.tenantId, "google");
    const personalId = await personalEventOf(world, google.seriesId);
    const seriesId = kind === "space" ? await worlds.attach(world, a, personalId) : personalId;
    const stage = await stageOfSeries(kind, world, seriesId);
    const day = await stage.open(openedDay);
    return {
      ...stage,
      google,
      day,
      pass: () => runInTenant(a.tenantId, () => handleCalendarAccountSyncTask(pool, { accountItemId })),
      push: (eventItemId: string = day) =>
        kind === "space"
          ? runInTenant(world.space, () => handleCalendarBoundEventPushTask(pool, { eventItemId }))
          : runInTenant(a.tenantId, () => handleCalendarEventPushTask(pool, { eventItemId })),
    };
  }

  afterEach(() => useCalendarHttpProviders(pool, null));

  it("gets both changes when the member renamed the day there, whose name is told as overwritten", async () => {
    const stage = await googleStageOf();
    const { google, day, pass, push } = stage;
    await stage.edit(day, { name: "Retro", place: "Room B" });
    google.changeDay(START, { summary: "By phone", description: "Dial in" });

    expect(await push()).toEqual(WAITS);

    expect(google.changedDay(START)).toMatchObject({ summary: "By phone", location: "Room A" });
    expect(await pass()).toMatchObject({ kind: "applied" });
    expect(await push()).toEqual({ kind: "merged", overwritten: ["name"] });
    const merged = { summary: "By phone", description: "Dial in", location: "Room B" };
    expect(google.changedDay(START)).toMatchObject(merged);
    await pass();
    expect(google.changedDay(START)).toMatchObject(merged);
    expect(await onlyOccurrence(stage.seriesId)).toMatchObject({
      id: day,
      properties: { name: "By phone", description: "Dial in", place: "Room B" },
    });
    expect(await toldOf(stage)).toEqual([day]);
  });

  it("gets both changes when the member moved it to another day there", async () => {
    const stage = await googleStageOf();
    const { google, day, pass, push } = stage;
    await stage.edit(day, { name: "Retro" });
    google.changeDay(START, {
      start: { dateTime: "2026-12-10T11:00:00+01:00", timeZone: "Europe/Prague" },
      end: { dateTime: "2026-12-10T11:30:00+01:00", timeZone: "Europe/Prague" },
    });

    expect(await push()).toEqual(WAITS);

    expect(google.changedDay(START)).toMatchObject({ summary: "Weekly" });
    expect(await pass()).toMatchObject({ kind: "applied" });
    expect(await push()).toEqual({ kind: "merged", overwritten: [] });
    await pass();
    expect(google.held()).toEqual({ exceptions: [`${START} -> 2026-12-10T11:00`], excluded: [] });
    expect(google.changedDay(START)).toMatchObject({ summary: "Retro" });
    expect(await onlyOccurrence(stage.seriesId)).toMatchObject({
      id: day,
      properties: { name: "Retro", date: "2026-12-10", timeFrom: "11:00", timeTo: "11:30" },
    });
    expect(await toldOf(stage)).toEqual([]);
  });

  it.each([{ first: "after the member excluded it" }, { first: "before, in a listing a running pass still applies" }])(
    "goes with its change told once when the member excluded the day there: a pass reads the calendar $first",
    async ({ first }) => {
      const stage = await googleStageOf();
      const { google, day, pass, push } = stage;
      await stage.edit(day, { name: "Retro", place: "Room B" });
      if (first.startsWith("before")) {
        const listing = google.pauseListing();
        const running = pass();
        await listing.reached;
        google.changeDay(START, null);
        expect(await push()).toEqual(WAITS);
        listing.resume();
        expect(await running).toMatchObject({ kind: "applied" });
      } else {
        google.changeDay(START, null);
      }

      expect(await push()).toEqual(WAITS);

      for (let round = 1; round <= 2; round += 1) {
        expect(await pass()).toMatchObject({ kind: "applied" });
        await push();
        await expectCancelled(kind, day);
        expect(await toldOf(stage)).toEqual([day]);
      }
      expect(google.held()).toEqual({ exceptions: [], excluded: [START] });
    },
  );

  it("waits on while a pass leaves the series to a change of its own, whose push takes the excluded day off", async () => {
    const stage = await googleStageOf();
    const { google, day, seriesId, pass, push } = stage;
    await stage.edit(day, { name: "Retro" });
    google.changeDay(START, null);
    expect(await push()).toEqual(WAITS);
    await stage.edit(seriesId, { place: "Room C" });

    expect(await pass()).toMatchObject({ kind: "applied" });

    expect(await push()).toEqual(WAITS);
    expect(await push(seriesId)).toEqual({ kind: "merged", overwritten: [] });
    await push();
    await expectCancelled(kind, day);
    expect(await toldOf(stage)).toEqual([day]);
    expect(google.held()).toEqual({ exceptions: [], excluded: [START] });
  });

  it("fails after a pass that began once it waited, though it was changed and refused again meanwhile", async () => {
    const stage = await googleStageOf(DAY_WITHOUT_INSTANCE);
    const { google, day, pass, push } = stage;
    await stage.edit(day, { name: "Retro" });
    expect(await push()).toEqual(WAITS);
    const listing = google.pauseListing();
    const running = pass();
    await listing.reached;
    await stage.edit(day, { place: "Room B" });
    expect(await push()).toEqual(WAITS);
    listing.resume();
    expect(await running).toMatchObject({ kind: "applied" });

    expect(await push()).toEqual({ kind: "failed", code: "unsupported" });
  });

  it("arrives when it is only sent again, for the answer to the first write was lost", async () => {
    const stage = await googleStageOf();
    const { google, day, pass, push } = stage;
    await stage.edit(day, { name: "Retro" });
    google.changeDay(START, { summary: "Retro" });

    expect(await push()).toEqual(WAITS);
    expect(await pass()).toMatchObject({ kind: "applied" });
    await push();

    expect(google.held()).toEqual({ exceptions: [`${START} -> ${START}`], excluded: [] });
    expect(await onlyOccurrence(stage.seriesId)).toMatchObject({ id: day, properties: { name: "Retro" } });
    expect(await toldOf(stage)).toEqual([]);
  });

  it("arrives without a pass when it is changed here twice and moved", async () => {
    const stage = await googleStageOf();
    const { google, day, push } = stage;
    for (const patch of [
      { name: "Retro" },
      { place: "Room B" },
      { date: "2026-12-10", timeFrom: "14:00", timeTo: "14:30" },
    ]) {
      await stage.edit(day, patch);
      expect(await push()).toMatchObject({ kind: "sent" });
    }

    expect(google.held()).toEqual({ exceptions: [`${START} -> 2026-12-10T14:00`], excluded: [] });
    expect(google.changedDay(START)).toMatchObject({ summary: "Retro", location: "Room B" });
  });
});

describe("an opened day of a space series", () => {
  it.each([
    { what: "with no change of it", waits: false, isEditedAgain: false },
    { what: "with a waiting change, which the push of the source tells", waits: true, isEditedAgain: false },
    { what: "with a waiting change, told once when the day is changed again", waits: true, isEditedAgain: true },
  ])("is cancelled by an observer that may write the series, $what", async ({ waits, isEditedAgain }) => {
    const stage = await followStageOf("space");
    const { a, b } = stage.world;
    await worlds.writeThrough(stage.world, a, true);
    const uid = { icalUid: "weekly@provider.example" };
    b.fake.putEvent("work", { ...running(), remoteId: "copy", ...uid });
    await worlds.pass(b);
    expect((await worlds.bindings(stage.world, stage.seriesId))[1]).toMatchObject({
      role: "observer",
      state: "active",
    });
    const day = await stage.open(DAY);
    if (waits) await stage.edit(day, { place: "Room B" });

    b.fake.putEvent("work", { ...running({ exceptionDates: [`${DAY}T09:00`] }), remoteId: "copy", ...uid });
    await worlds.pass(b);

    expect((await worlds.stored(day)).properties.cancelled).toBe(true);
    expect((await worlds.stored(stage.seriesId)).properties.exceptionDates).toEqual([`${DAY}T09:00`]);
    if (!waits) return;
    if (isEditedAgain) await stage.edit(day, { place: "Room C" });
    expect(await stage.push(day)).toEqual({ kind: "merged", overwritten: ["place"] });
    const place = isEditedAgain ? "Room C" : "Room B";
    expect((await worlds.stored(day)).properties).toMatchObject({ cancelled: true, place });
    expect(await toldOf(stage)).toEqual([day]);
    expect(a.fake.events("work").filter((event) => event.seriesRemoteId === "weekly")).toEqual([]);
  });

  it("that comes back to the series stays cancelled", async () => {
    const stage = await followStageOf("space");
    const { a } = stage.world;
    const day = await stage.open(DAY);
    a.fake.putEvent("work", running({ exceptionDates: [`${DAY}T09:00`] }));
    await worlds.pass(a);
    a.fake.putEvent("work", running());
    await worlds.pass(a);

    expect((await worlds.stored(day)).properties.cancelled).toBe(true);
  });
});

describe.each<Kind>(["personal", "space"])("the opened day of a %s series with a recurrence", (kind) => {
  it.each([
    { what: "excludes it", fields: { exceptionDates: [`${DAY}T09:00`] } },
    { what: "ends before it", fields: { recurrenceRule: "FREQ=WEEKLY;BYDAY=WE;UNTIL=20261203T000000Z" } },
    { what: "is a single Event", fields: { recurrenceRule: null } },
  ])("follows it out once it $what", async ({ fields }) => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId, remoteId } =
      kind === "space" ? await worlds.attachOwnRecurrence(world, a) : await worlds.ownSyncedRecurrence(a);
    const day =
      kind === "space"
        ? (await worlds.openOccurrence(world, a, seriesId, DAY)).item.id
        : (
            await worlds.inTenant(a.tenantId, (client) =>
              materializeEventOccurrence(client, {
                seriesId,
                occurrenceDate: DAY,
                options: { writer: { writerKind: "user" }, actingUserId: a.userId },
              }),
            )
          ).item.id;
    expect((await worlds.stored(seriesId)).properties).toMatchObject({ recurrence: { kind: "weekdays" } });

    const series = a.fake.event("work", remoteId);
    a.fake.putEvent("work", { ...series, etag: '"changed"', fields: { ...series.fields, ...fields } });
    await worlds.pass(a);

    await expectCancelled(kind, day);
  });
});
