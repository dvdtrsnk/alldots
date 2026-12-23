import "../../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { runInTenant } from "@alldots/shared";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createUser } from "../../auth/usersStore.js";
import { createChokePoint } from "../../chokePoint/chokePoint.js";
import { createItemWithClient, updateItemWithClient } from "../../chokePoint/itemWrites.js";
import * as itemsStore from "../../chokePoint/itemsStore.js";
import { createRelationWithClient } from "../../chokePoint/relationOps.js";
import { CALENDAR_SYNC_WRITER, type WriterIdentity } from "../../chokePoint/writerKind.js";
import { withTransaction } from "../../db/pool.js";
import { ChokePointError, ValidationError } from "../../errors.js";
import { CALENDARS_MODULE_ID } from "../../seed/calendarsKeys.js";
import { MAILBOXES_MODULE_ID } from "../../seed/emailModuleKeys.js";
import { seedSystem } from "../../seed/seedSystem.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { CALENDAR_MODULE_ID } from "../calendarModuleId.js";
import { createEventInCalendar } from "../defaultCalendarCreateHook.js";
import { createMaterializeEventOccurrenceRouteHandler } from "../eventOccurrenceRouteHandlers.js";
import { endEventSeries } from "../eventSeriesFuture.js";
import { createEndEventSeriesRouteHandler, createSplitEventSeriesRouteHandler } from "../eventSeriesRouteHandlers.js";
import { computeNextOccurrenceDate } from "../nextOccurrenceDate.js";
import { readCalendarTimeline } from "../timelineRead.js";
import type { CalendarTimelineEntry } from "../timelineSources.js";
import { hideSleepInCalendar } from "./hideSleepInCalendar.js";

let admin: Pool;
let runtime: Pool;
let tenant: string;
let foreign: string;
let userId: string;

const USER: WriterIdentity = { writerKind: "user" };
const PRAGUE = "Europe/Prague";

const MON_WED_FRI = { kind: "weekdays", days: ["mon", "wed", "fri"] };

/** A Standup on Monday, Wednesday and Friday from Monday 12 October 2026, 9:00-9:30. */
const STANDUP = {
  name: "Standup",
  type: "standup",
  date: "2026-10-12",
  timeFrom: "09:00",
  timeTo: "09:30",
  place: "Room 1",
  description: "Daily sync",
  recurrence: MON_WED_FRI,
};

async function seededTenant(): Promise<{ tenantId: string; userId: string }> {
  const tenantId = await createTestTenant(admin);
  const user = await createUser(admin, {
    tenantId,
    email: `${randomUUID()}@example.com`,
    passwordHash: "unused",
    locale: "en",
  });
  await runInTenant(tenantId, () => seedSystem(runtime));
  await hideSleepInCalendar(runtime, tenantId);
  return { tenantId, userId: user.id };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

async function waitForLockWaiter(): Promise<void> {
  for (let attempt = 0; attempt < 250; attempt += 1) {
    const { rows } = await admin.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if ((rows[0]?.waiting ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("No request waited for a lock");
}

/** Run inside the tenant scope. */
async function setup() {
  const cp = createChokePoint(runtime);
  const databases = await cp.listDatabases();
  const db = (moduleId: string) => {
    const row = databases.find((database) => database.ownerModuleId === moduleId);
    if (!row) throw new Error(`Missing ${moduleId}`);
    return row.id;
  };
  const events = db(EVENTS_MODULE_ID);
  const calendarItems = (await cp.listItems(db(CALENDARS_MODULE_ID), { limit: 50 })).items;
  const calendar = (name: string) => {
    const row = calendarItems.find((candidate) => candidate.properties.name === name);
    if (!row) throw new Error(`Missing calendar ${name}`);
    return row.id;
  };
  const eventIn = (calendarId: string, properties: Record<string, unknown>, writer: WriterIdentity = USER) =>
    withTransaction(runtime, (client) =>
      createEventInCalendar(
        client,
        { properties },
        calendarId,
        writer === CALENDAR_SYNC_WRITER
          ? { writer, allowedSystemKeys: ["recurrenceRule", "timeZone", "exceptionDates"] }
          : { writer },
      ),
    ).then((item) => item.id);
  /** A writable account calendar, created the way the calendar sync creates one. */
  const accountCalendar = () =>
    withTransaction(runtime, async (client) => {
      const accountProperty = (await cp.listProperties(db(CALENDARS_MODULE_ID))).find(
        (property) => property.key === "account",
      );
      if (!accountProperty) throw new Error("Missing Calendars.account");
      const mailbox = await createItemWithClient(client, {
        databaseId: db(MAILBOXES_MODULE_ID),
        properties: { name: "Work account", provider: "generic" },
      });
      const created = await createItemWithClient(
        client,
        {
          databaseId: db(CALENDARS_MODULE_ID),
          properties: {
            kind: "account",
            name: null,
            color: null,
            notify: true,
            hidden: false,
            isDefault: false,
            remoteName: "Work",
            remoteColor: "#34C759",
            readOnly: false,
          },
        },
        {
          writer: CALENDAR_SYNC_WRITER,
          allowedSystemKeys: ["kind", "remoteName", "remoteColor", "readOnly"],
          systemOwnerProcess: CALENDAR_MODULE_ID,
        },
      );
      await createRelationWithClient(
        client,
        { relationPropertyId: accountProperty.id, callerItemId: created.id, targetItemId: mailbox.id },
        { ownerProcess: CALENDAR_MODULE_ID },
        CALENDAR_SYNC_WRITER,
      );
      return created.id;
    });
  const create = async (moduleId: string, properties: Record<string, unknown>) =>
    (await cp.createItem({ databaseId: db(moduleId), properties }, userId, userId, USER)).id;
  const link = async (itemId: string, key: string, targetId: string) => {
    const property = (await cp.listProperties(events)).find((candidate) => candidate.key === key);
    if (!property) throw new Error(`Missing events.${key}`);
    return cp.createRelation({ relationPropertyId: property.id, callerItemId: itemId, targetItemId: targetId }, USER);
  };
  const edgesOf = async (itemId: string) =>
    ((await cp.listItemRelations(itemId)) ?? []).map((entry) => `${entry.propertyKey}:${entry.targetItemId}`).sort();
  const patch = (itemId: string, propertiesPatch: Record<string, unknown>) =>
    cp.updateItem({ databaseId: events, itemId, propertiesPatch }, userId, userId, USER);
  /** Trashed included. */
  const stored = async (itemId: string) => {
    const item = await withTransaction(runtime, (client) => itemsStore.getItemById(client, events, itemId));
    if (!item) throw new Error(`Missing item ${itemId}`);
    return item;
  };
  const liveIds = async () => (await cp.listItems(events, { limit: 200 })).items.map((item) => item.id).sort();
  const materialize = (seriesId: string, date: string) =>
    createMaterializeEventOccurrenceRouteHandler(runtime)({
      params: { seriesId, date },
      identity: { user: { id: userId } },
    });
  const end = (seriesId: string, body: unknown) =>
    createEndEventSeriesRouteHandler(runtime)({ params: { seriesId }, body, identity: { user: { id: userId } } });
  const split = (seriesId: string, body: unknown, key?: string) =>
    createSplitEventSeriesRouteHandler(runtime)({
      params: { seriesId },
      body,
      identity: { user: { id: userId } },
      ...(key === undefined ? {} : { req: { headers: { "idempotency-key": key } } }),
    });
  /** Each Event entry of the timeline, as `<series or item id> <day>`. */
  const timeline = async (from: string, to: string): Promise<string[]> => {
    const { items } = await withTransaction(runtime, (client) =>
      readCalendarTimeline(client, { from, to, shape: "full" }),
    );
    return items.flatMap((entry: CalendarTimelineEntry) =>
      entry.kind !== "event" ? [] : [`${"seriesId" in entry ? entry.seriesId : entry.id} ${entry.date}`],
    );
  };
  return {
    cp,
    events,
    calendar,
    eventIn,
    accountCalendar,
    create,
    link,
    edgesOf,
    patch,
    stored,
    liveIds,
    materialize,
    end,
    split,
    timeline,
  };
}

describe("ending and splitting a local Event series from a day on", () => {
  beforeAll(async () => {
    admin = getTestPool();
    runtime = await createRuntimeRolePool(admin, "alldots_data");
  });

  beforeEach(async () => {
    await resetDatabase(admin);
    const seeded = await seededTenant();
    tenant = seeded.tenantId;
    userId = seeded.userId;
    foreign = (await seededTenant()).tenantId;
  });

  afterAll(async () => {
    await runtime.end();
    await admin.end();
  });

  describe("POST /api/events/series/:seriesId/end", () => {
    it.each([
      ["the series' own first day", "2026-10-12", "2026-10-12"],
      ["the first rule day of a series starting on a Saturday", "2026-10-10", "2026-10-12"],
      ["a day before the series starts", "2026-10-12", "2026-10-01"],
    ])("trashes the whole series row for %s, and answers a repeated call alike", (_label, start, from) =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const series = await f.eventIn(f.calendar("Work"), { ...STANDUP, date: start });

        const answer = await f.end(series, { from });
        const again = await f.end(series, { from });

        expect(answer).toEqual({ status: 200, body: { ended: true } });
        expect(again).toEqual({ status: 200, body: { ended: true } });
        expect((await f.stored(series)).deletedAt).not.toBeNull();
        expect((await f.stored(series)).properties).not.toHaveProperty("recurrenceEnd");
        expect(await f.timeline("2026-10-01", "2026-10-31")).toEqual([]);
      }),
    );

    it("ends the series the day before `from`, trashes its later occurrence items, keeps earlier ones and shows nothing from `from` on", () =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const series = await f.eventIn(f.calendar("Work"), STANDUP);
        const earlier = (await f.materialize(series, "2026-10-14")).item;
        await f.patch(earlier.id, { place: "Room 2" });
        const later = (await f.materialize(series, "2026-10-21")).item;

        const answer = await f.end(series, { from: "2026-10-19" });

        expect(answer).toEqual({ status: 200, body: { ended: true } });
        expect((await f.stored(series)).properties).toMatchObject({ recurrenceEnd: "2026-10-18", date: "2026-10-12" });
        expect((await f.stored(series)).deletedAt).toBeNull();
        expect((await f.stored(later.id)).deletedAt).not.toBeNull();
        expect((await f.stored(earlier.id)).deletedAt).toBeNull();
        expect(await f.timeline("2026-10-12", "2026-10-31")).toEqual([
          `${series} 2026-10-12`,
          `${series} 2026-10-14`,
          `${series} 2026-10-16`,
        ]);

        const version = (await f.stored(series)).version;
        expect(await f.end(series, { from: "2026-10-19" })).toEqual({ status: 200, body: { ended: true } });
        expect((await f.stored(series)).version).toBe(version);
      }));

    it("keeps an earlier end the series already has", () =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const series = await f.eventIn(f.calendar("Work"), { ...STANDUP, recurrenceEnd: "2026-10-16" });

        await f.end(series, { from: "2026-10-23" });

        expect((await f.stored(series)).properties.recurrenceEnd).toBe("2026-10-16");
      }));

    it("makes a materialization of a later day that waited for the series' lock refuse that day", () =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const series = await f.eventIn(f.calendar("Work"), STANDUP);
        const before = await f.liveIds();

        let release: () => void = () => {};
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        let ended: () => void = () => {};
        const endWritten = new Promise<void>((resolve) => {
          ended = resolve;
        });
        const ending = withTransaction(runtime, async (client) => {
          await endEventSeries(client, { seriesId: series, from: "2026-10-19", userId });
          ended();
          await released;
        });
        await Promise.race([endWritten, ending]);
        const materializing = rejection(f.materialize(series, "2026-10-21"));
        await waitForLockWaiter();
        release();
        await ending;

        expect(await materializing).toMatchObject({
          status: 400,
          code: "validation_failed",
          details: { field: "date" },
        });
        expect(await f.liveIds()).toEqual(before);
      }));
  });

  describe("POST /api/events/series/:seriesId/split", () => {
    it.each([
      ["without `to`", {}],
      ["with `to` equal to `from`", { to: "2026-10-12" }],
    ])("returns the series row itself with 200 for `from` on its first day %s, and writes nothing", (_label, body) =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const series = await f.eventIn(f.calendar("Work"), STANDUP);
        const before = await f.stored(series);
        const ids = await f.liveIds();

        const answer = await f.split(series, { from: "2026-10-12", ...body });

        expect(answer.status).toBe(200);
        expect(answer.item).toEqual(before);
        expect(await f.liveIds()).toEqual(ids);
      }),
    );

    it("splits off a series from Monday 19 Oct with the same rule and details, and keeps the old one until the 18th", () =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const series = await f.eventIn(f.calendar("Work"), STANDUP);
        const project = await f.create("projects", { name: "Platform" });
        await f.link(series, "project", project);
        const later = (await f.materialize(series, "2026-10-21")).item;

        const answer = await f.split(series, { from: "2026-10-19" });

        expect(answer.status).toBe(201);
        const next = answer.item;
        expect(next.id).not.toBe(series);
        expect(next.properties).toMatchObject({
          name: "Standup",
          type: "standup",
          date: "2026-10-19",
          timeFrom: "09:00",
          timeTo: "09:30",
          place: "Room 1",
          description: "Daily sync",
          recurrence: MON_WED_FRI,
          nextOccurrenceDate: expect.any(String),
        });
        expect(next.properties).not.toHaveProperty("recurrenceEnd");
        expect(next.properties).not.toHaveProperty("seriesId");
        expect(await f.edgesOf(next.id)).toEqual([`calendar:${f.calendar("Work")}`, `project:${project}`].sort());
        expect((await f.stored(series)).properties.recurrenceEnd).toBe("2026-10-18");
        expect((await f.stored(later.id)).properties).toMatchObject({
          seriesId: next.id,
          occurrenceDate: "2026-10-21",
          date: "2026-10-21",
        });
        expect(await f.timeline("2026-10-12", "2026-10-23")).toEqual([
          `${series} 2026-10-12`,
          `${series} 2026-10-14`,
          `${series} 2026-10-16`,
          `${next.id} 2026-10-19`,
          `${next.id} 2026-10-21`,
          `${next.id} 2026-10-23`,
        ]);
      }));

    it("splits once for a repeat with the same Idempotency-Key and answers the first new series with 201 again", () =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const series = await f.eventIn(f.calendar("Work"), STANDUP);

        const first = await f.split(series, { from: "2026-10-19" }, "split-1");
        const live = await f.liveIds();
        const repeat = await f.split(series, { from: "2026-10-19" }, "split-1");

        expect(first.status).toBe(201);
        expect(repeat).toEqual(first);
        expect(await f.liveIds()).toEqual(live);
        await expect(f.split(series, { from: "2026-10-21" }, "split-1")).rejects.toBeInstanceOf(ValidationError);
      }));

    it("moves the rule, the occurrence items and the end by the days from `from` to `to`", () =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const series = await f.eventIn(f.calendar("Work"), {
          ...STANDUP,
          endDate: "2026-10-13",
          recurrenceEnd: "2026-11-30",
        });
        const earlier = (await f.materialize(series, "2026-10-14")).item;
        const later = (await f.materialize(series, "2026-10-21")).item;
        await f.patch(later.id, { timeFrom: "10:00", timeTo: "10:30" });

        const answer = await f.split(series, { from: "2026-10-19", to: "2026-10-20" });

        expect(answer.status).toBe(201);
        const next = answer.item;
        expect(next.properties).toMatchObject({
          date: "2026-10-20",
          endDate: "2026-10-21",
          recurrence: { kind: "weekdays", days: ["tue", "thu", "sat"] },
          recurrenceEnd: "2026-12-01",
        });
        expect((await f.stored(series)).properties).toMatchObject({ recurrenceEnd: "2026-10-18" });
        expect((await f.stored(later.id)).properties).toMatchObject({
          seriesId: next.id,
          occurrenceDate: "2026-10-22",
          date: "2026-10-22",
          endDate: "2026-10-23",
          timeFrom: "10:00",
        });
        expect((await f.stored(earlier.id)).properties).toMatchObject({
          seriesId: series,
          occurrenceDate: "2026-10-14",
        });
        expect(await f.timeline("2026-10-12", "2026-10-26")).toEqual([
          `${series} 2026-10-12`,
          `${series} 2026-10-14`,
          `${series} 2026-10-16`,
          `${next.id} 2026-10-20`,
          `${next.id} 2026-10-22`,
          `${next.id} 2026-10-24`,
        ]);
        // The occurrence follows its new series.
        await f.patch(next.id, { place: "Room 9" });
        expect((await f.stored(later.id)).properties.place).toBe("Room 9");
        expect((await f.stored(earlier.id)).properties.place).toBe("Room 1");
      }));

    it("moves the exception dates from `from` on with the rule, and keeps the earlier ones on the old series", () =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const excluded = ["2026-10-14T09:00", "2026-10-21T09:00", "2026-10-23"];
        const series = await f.eventIn(
          f.calendar("Work"),
          { ...STANDUP, exceptionDates: excluded },
          CALENDAR_SYNC_WRITER,
        );
        await f.patch(series, { timeFrom: "10:00", timeTo: "10:30" });

        const { item: next } = await f.split(series, { from: "2026-10-19", to: "2026-10-20" });

        expect(next.properties).toMatchObject({
          exceptionDates: ["2026-10-22T10:00", "2026-10-24T10:00"],
          nextOccurrenceDate: expect.not.stringMatching(/^2026-10-2[24]$/),
        });
        expect((await f.stored(series)).properties.exceptionDates).toEqual([
          "2026-10-14T10:00",
          "2026-10-21T10:00",
          "2026-10-23T10:00",
        ]);
        expect(await f.timeline("2026-10-12", "2026-10-29")).toEqual([
          `${series} 2026-10-12`,
          `${series} 2026-10-16`,
          `${next.id} 2026-10-20`,
          `${next.id} 2026-10-27`,
          `${next.id} 2026-10-29`,
        ]);
      }));

    it("replaces the whole series when `from` is its first day and `to` moves it: the old row is trashed", () =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const series = await f.eventIn(f.calendar("Work"), STANDUP);

        const answer = await f.split(series, { from: "2026-10-12", to: "2026-10-13" });

        expect(answer.status).toBe(201);
        expect(answer.item.properties).toMatchObject({
          date: "2026-10-13",
          recurrence: { kind: "weekdays", days: ["tue", "thu", "sat"] },
        });
        expect((await f.stored(series)).deletedAt).not.toBeNull();
        expect(await f.timeline("2026-10-12", "2026-10-17")).toEqual([
          `${answer.item.id} 2026-10-13`,
          `${answer.item.id} 2026-10-15`,
          `${answer.item.id} 2026-10-17`,
        ]);
      }));

    it.each([
      [
        "monthDates moved past the 31st",
        { kind: "monthDates", dates: [1, 30, 31] },
        "2026-10-01",
        "2026-11-01",
        2,
        { kind: "monthDates", dates: [3, 31] },
      ],
      [
        "monthDates moved back before the 1st",
        { kind: "monthDates", dates: [1, 15] },
        "2026-10-01",
        "2026-11-15",
        -3,
        { kind: "monthDates", dates: [1, 12] },
      ],
      [
        "nthWeekday moved forward",
        { kind: "nthWeekday", n: -1, weekday: "fri" },
        "2026-10-30",
        "2026-11-27",
        1,
        { kind: "nthWeekday", n: -1, weekday: "sat" },
      ],
      [
        "weekdays moved back over Monday",
        { kind: "weekdays", days: ["mon", "thu"] },
        "2026-10-12",
        "2026-10-19",
        -1,
        { kind: "weekdays", days: ["wed", "sun"] },
      ],
    ])("moves a %s rule", (_label, rule, start, from, delta, moved) =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const series = await f.eventIn(f.calendar("Work"), { name: "Review", date: start, recurrence: rule });
        const to = new Date(Date.parse(`${from}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10);

        const answer = await f.split(series, { from, to });

        expect(answer.status).toBe(201);
        expect(answer.item.properties).toMatchObject({ date: to, recurrence: moved });
      }),
    );

    it("refuses a `from` after the series' end with 400 and writes nothing", () =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const series = await f.eventIn(f.calendar("Work"), { ...STANDUP, recurrenceEnd: "2026-10-16" });
        const ids = await f.liveIds();

        const answer = await rejection(f.split(series, { from: "2026-10-19" }));

        expect(answer).toMatchObject({ status: 400, code: "validation_failed", details: { field: "from" } });
        expect(await f.liveIds()).toEqual(ids);
      }));
  });

  describe("a series whose own day is excluded", () => {
    const FIRST_EXCLUDED = { ...STANDUP, exceptionDates: ["2026-10-12T09:00"] };

    it("starts on the next day it shows: a split there splits nothing off and an end there trashes the series", () =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const series = await f.eventIn(f.calendar("Work"), FIRST_EXCLUDED, CALENDAR_SYNC_WRITER);

        expect(await f.split(series, { from: "2026-10-14" })).toMatchObject({ status: 200, item: { id: series } });
        await f.end(series, { from: "2026-10-14" });

        expect((await f.stored(series)).deletedAt).not.toBeNull();
      }));

    it("still starts there when an occurrence item stands in for the day, which an end after it keeps", () =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const series = await f.eventIn(f.calendar("Work"), STANDUP);
        const { item } = await f.materialize(series, "2026-10-12");
        await withTransaction(runtime, (client) =>
          updateItemWithClient(
            client,
            {
              databaseId: f.events,
              itemId: series,
              propertiesPatch: { exceptionDates: FIRST_EXCLUDED.exceptionDates },
            },
            { writer: CALENDAR_SYNC_WRITER, allowedSystemKeys: ["exceptionDates"] },
          ),
        );

        await f.end(series, { from: "2026-10-14" });

        expect(await f.stored(series)).toMatchObject({ deletedAt: null, properties: { recurrenceEnd: "2026-10-13" } });
        expect((await f.stored(item.id)).deletedAt).toBeNull();
        expect(await f.timeline("2026-10-12", "2026-10-26")).toEqual([`${series} 2026-10-12`]);
      }));
  });

  describe("refusals of both routes", () => {
    const routes = [
      ["end", { from: "2026-10-19" }],
      ["split", { from: "2026-10-19", to: "2026-10-20" }],
    ] as const;

    it.each(routes)("%s answers 404 for an unknown id, another tenant's series and a Task", async (route, body) => {
      const foreignSeries = await runInTenant(foreign, async () => {
        const g = await setup();
        return g.eventIn(g.calendar("Work"), STANDUP);
      });
      await runInTenant(tenant, async () => {
        const f = await setup();
        const task = await f.create("tasks", { name: "Not an event", date: "2026-10-14" });
        const ids = await f.liveIds();
        for (const id of [randomUUID(), foreignSeries, task]) {
          const answer = await rejection(f[route](id, body));
          expect(answer, id).toBeInstanceOf(ChokePointError);
          expect(answer, id).toMatchObject({ status: 404, code: "not_found" });
          // The message names the requested id and nothing else, so a foreign id reads like a random one.
          expect(answer instanceof Error ? answer.message.replace(id, "<id>") : null).toBe("Series <id> not found");
        }
        expect(await f.liveIds()).toEqual(ids);
      });
      // Read through the superuser pool: this asserts that the foreign series is unchanged, not tenant isolation.
      const { rows } = await admin.query<{ deleted: boolean; end: string | null }>(
        "SELECT deleted_at IS NOT NULL AS deleted, properties->>'recurrenceEnd' AS end FROM items WHERE id = $1",
        [foreignSeries],
      );
      expect(rows).toEqual([{ deleted: false, end: null }]);
    });

    it.each(routes)(
      "%s answers 409 for an occurrence item, a plain Event, a synced series with a raw rule and a series in an account calendar",
      (route, body) =>
        runInTenant(tenant, async () => {
          const f = await setup();
          const series = await f.eventIn(f.calendar("Work"), STANDUP);
          const occurrence = (await f.materialize(series, "2026-10-14")).item.id;
          const plain = await f.eventIn(f.calendar("Work"), { name: "Dentist", date: "2026-10-14" });
          const account = await f.accountCalendar();
          const synced = await f.eventIn(
            account,
            { name: "Planning", date: "2026-10-12", recurrenceRule: "FREQ=WEEKLY;BYDAY=MO" },
            CALENDAR_SYNC_WRITER,
          );
          const inAccount = await f.eventIn(account, STANDUP);
          const ids = await f.liveIds();
          const versions = await Promise.all(ids.map(async (id) => (await f.stored(id)).version));

          for (const id of [occurrence, plain, synced, inAccount]) {
            const answer = await rejection(f[route](id, body));
            expect(answer, id).toBeInstanceOf(ChokePointError);
            expect(answer, id).toMatchObject({ status: 409, code: "conflict", details: { field: "seriesId" } });
          }
          expect(await f.liveIds()).toEqual(ids);
          expect(await Promise.all(ids.map(async (id) => (await f.stored(id)).version))).toEqual(versions);
        }),
    );

    it.each([
      ["end", "not-a-uuid", { from: "2026-10-19" }, "seriesId"],
      ["end", randomUUID(), { from: "2026-02-30" }, "from"],
      ["end", randomUUID(), { from: 20261019 }, "from"],
      ["end", randomUUID(), { from: "2026-10-19", to: "2026-10-20" }, "to"],
      ["end", randomUUID(), null, "body"],
      ["split", "not-a-uuid", { from: "2026-10-19" }, "seriesId"],
      ["split", randomUUID(), { from: "next monday" }, "from"],
      ["split", randomUUID(), { from: "2026-10-19", to: "2026-13-01" }, "to"],
      ["split", randomUUID(), {}, "from"],
    ] as const)("%s refuses %s / %j with 400 on %s", (route, id, body, field) =>
      runInTenant(tenant, async () => {
        const f = await setup();

        const answer = await rejection(f[route](id, body));

        expect(answer).toBeInstanceOf(ChokePointError);
        expect(answer).toMatchObject({ status: 400, code: "validation_failed", details: { field } });
      }),
    );
  });

  describe("recurrenceEnd", () => {
    it("stores a valid end, clears it with null, and refuses a materialization after it", () =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const series = await f.eventIn(f.calendar("Work"), { ...STANDUP, recurrenceEnd: "2026-10-16" });

        expect((await f.materialize(series, "2026-10-16")).status).toBe(201);
        expect(await rejection(f.materialize(series, "2026-10-19"))).toMatchObject({
          status: 400,
          code: "validation_failed",
          details: { field: "date" },
        });
        expect(await f.timeline("2026-10-12", "2026-10-23")).toEqual([
          `${series} 2026-10-12`,
          `${series} 2026-10-14`,
          `${series} 2026-10-16`,
        ]);

        await f.patch(series, { recurrenceEnd: null });
        expect((await f.materialize(series, "2026-10-19")).status).toBe(201);
      }));

    it("is a series' own end: equal to its date is allowed", () =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const series = await f.eventIn(f.calendar("Work"), { ...STANDUP, recurrenceEnd: "2026-10-12" });

        expect((await f.stored(series)).properties.recurrenceEnd).toBe("2026-10-12");
        expect(await f.timeline("2026-10-12", "2026-10-23")).toEqual([`${series} 2026-10-12`]);
      }));

    it.each([
      ["without a recurrence rule", { name: "Dentist", date: "2026-10-14", recurrenceEnd: "2026-10-20" }],
      ["before the series' date", { ...STANDUP, recurrenceEnd: "2026-10-11" }],
      ["that is no calendar date", { ...STANDUP, recurrenceEnd: "2026-10-16T10:00" }],
    ])("refuses a create %s with 400 on recurrenceEnd", (_label, properties) =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const ids = await f.liveIds();

        const answer = await rejection(f.eventIn(f.calendar("Work"), properties));

        expect(answer).toMatchObject({ status: 400, code: "validation_failed", details: { field: "recurrenceEnd" } });
        expect(await f.liveIds()).toEqual(ids);
      }),
    );

    it("refuses an end on an occurrence item, on a synced series with a raw rule, and a series date moved past its end", () =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const series = await f.eventIn(f.calendar("Work"), { ...STANDUP, recurrenceEnd: "2026-10-30" });
        const occurrence = (await f.materialize(series, "2026-10-14")).item.id;
        const synced = await f.eventIn(
          await f.accountCalendar(),
          { name: "Planning", date: "2026-10-12", recurrenceRule: "FREQ=WEEKLY;BYDAY=MO" },
          CALENDAR_SYNC_WRITER,
        );
        const refused = { status: 400, code: "validation_failed", details: { field: "recurrenceEnd" } };

        expect(await rejection(f.patch(occurrence, { recurrenceEnd: "2026-10-20" }))).toMatchObject(refused);
        expect(await rejection(f.patch(synced, { recurrenceEnd: "2026-10-20" }))).toMatchObject(refused);
        expect(await rejection(f.patch(series, { date: "2026-11-02" }))).toMatchObject(refused);
        expect((await f.stored(occurrence)).properties).not.toHaveProperty("recurrenceEnd");
        expect((await f.stored(synced)).properties).not.toHaveProperty("recurrenceEnd");
        expect((await f.stored(series)).properties.date).toBe("2026-10-12");
      }));

    it("gives a stored series no next occurrence after its end", () =>
      runInTenant(tenant, async () => {
        const f = await setup();
        const series = await f.eventIn(f.calendar("Work"), STANDUP);
        await f.patch(series, { recurrenceEnd: "2026-10-21" });
        const row = await f.stored(series);
        const nextOn = (day: string) =>
          withTransaction(runtime, (client) =>
            computeNextOccurrenceDate(row.properties, new Date(`${day}T12:00:00Z`), PRAGUE, {
              client,
              eventsDatabaseId: f.events,
              id: row.id,
              updatedAt: new Date(row.updatedAt),
              version: row.version,
            }),
          );

        expect(await nextOn("2026-10-20")).toBe("2026-10-21");
        expect(await nextOn("2026-10-22")).toBe("2026-10-21");
        expect(await nextOn("2026-12-01")).toBe("2026-10-21");
      }));
  });
});
