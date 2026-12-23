import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { RemoteEvent } from "../calendar/sync/adapter.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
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
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A provider's exception of a series that is deleted while the series still has the day: its item is the series' plain
// occurrence again. A deletion with an exception date cancels the day. For a personal series and for a space series
// whose source of truth is the member's calendar, met by a sync pass and by the push of a change.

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
async function stageOf(kind: Kind, day = DAY, series: RemoteEvent = weekly("weekly")): Promise<Stage> {
  const world = await worlds.newWorld();
  const { a } = world;
  if (kind === "space") {
    const seriesId = await worlds.attachRemote(world, a, series, { others: [moved(day)] });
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
          + (SELECT count(*)::int FROM bound_event_push_state WHERE event_item_id = $2) AS pushes`,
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

  it("is cancelled when the series names its original start as an exception date", async () => {
    const stage = await stageOf(kind);
    dropException(stage, DAY, true);
    await worlds.pass(stage.world.a);

    const item = await worlds.stored(stage.exceptionId);
    expect({ trashed: item.deleted, cancelled: item.properties.cancelled ?? null }).toEqual(
      kind === "space" ? { trashed: false, cancelled: true } : { trashed: true, cancelled: null },
    );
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

    const item = await worlds.stored(stage.exceptionId);
    expect(item.deleted || item.properties.cancelled === true).toBe(true);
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

    const item = await worlds.stored(exceptionId);
    if (cancelled) {
      expect(item.deleted || item.properties.cancelled === true).toBe(true);
      return;
    }
    expect((await onlyOccurrence(seriesId)).id).toBe(exceptionId);
    expect(item.properties).toMatchObject(plainOn(LATE_DAY));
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

      const item = await worlds.stored(stage.exceptionId);
      expect({ trashed: item.deleted, cancelled: item.properties.cancelled ?? null }).toEqual(
        kind === "space" ? { trashed: false, cancelled: true } : { trashed: true, cancelled: null },
      );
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

it("a space occurrence that was set back keeps what is the member's own", async () => {
  const stage = await stageOf("space");
  const { world, exceptionId } = stage;
  await worlds.setOwn(world, world.a, exceptionId, { alertMinutes: 45 });
  dropException(stage);
  await worlds.pass(world.a);
  expect(await worlds.readAs(world, world.a, exceptionId)).toMatchObject({ ...plainOn(DAY), alertMinutes: 45 });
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
