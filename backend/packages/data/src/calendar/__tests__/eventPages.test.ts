import "../../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { runInTenant } from "@alldots/shared";
import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createUser } from "../../auth/usersStore.js";
import { createChokePoint } from "../../chokePoint/chokePoint.js";
import { itemDeleteWithClient } from "../../chokePoint/itemTrash.js";
import { createItemWithClient, updateItemWithClient } from "../../chokePoint/itemWrites.js";
import type { WriterIdentity } from "../../chokePoint/writerKind.js";
import { withTransaction } from "../../db/pool.js";
import { NotFoundError } from "../../errors.js";
import { createActionQueueAffinity } from "../../scheduler/actions.js";
import { CALENDARS_MODULE_ID, SUBSCRIBED_EVENTS_MODULE_ID } from "../../seed/calendarsKeys.js";
import { seedSystem } from "../../seed/seedSystem.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { CALENDAR_MODULE_ID } from "../calendarModuleId.js";
import { createEnsureEventPageRouteHandler } from "../eventPageRouteHandler.js";
import { importSubscribedEvents } from "../subscribedEventsImport.js";
import { readCalendarTimeline } from "../timelineRead.js";

let admin: Pool;
let runtime: Pool;
let tenant: string;
let foreign: string;
let userId: string;

const USER: WriterIdentity = { writerKind: "user" };

/** A Standup that repeats Monday to Friday from Monday 12 October 2026, 9:00-9:30. */
const STANDUP = {
  name: "Standup",
  date: "2026-10-12",
  timeFrom: "09:00",
  timeTo: "09:30",
  place: "Room 1",
  recurrence: { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri"] },
};

const TEAM_MEETING =
  "UID:team-meeting@example.test\r\nSUMMARY:Team meeting\r\nLOCATION:Room 2\r\nDTSTART:20261020T090000\r\nDTEND:20261020T100000";
const WEEKLY =
  "UID:weekly@example.test\r\nSUMMARY:Weekly\r\nDTSTART:20261020T140000\r\nDTEND:20261020T150000\r\nRRULE:FREQ=WEEKLY";

function feed(...vevents: string[]): string {
  const body = vevents.map((lines) => `BEGIN:VEVENT\r\n${lines}\r\nEND:VEVENT\r\n`).join("");
  return `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\n${body}END:VCALENDAR\r\n`;
}

const itemRow = z.object({
  id: z.string(),
  properties: z.record(z.string(), z.unknown()),
  deleted_at: z.date().nullable(),
});

function inTenant<T>(fn: (client: PoolClient) => Promise<T>, tenantId = tenant): Promise<T> {
  return runInTenant(tenantId, () => withTransaction(runtime, fn));
}

async function databaseId(moduleId: string, tenantId = tenant): Promise<string> {
  const databases = await runInTenant(tenantId, () => createChokePoint(runtime).listDatabases());
  const found = databases.find((row) => row.ownerModuleId === moduleId);
  if (!found) throw new Error(`Missing ${moduleId}`);
  return found.id;
}

async function seededTenant(): Promise<{ tenantId: string; userId: string }> {
  const tenantId = await createTestTenant(admin);
  const user = await createUser(admin, {
    tenantId,
    email: `${randomUUID()}@example.com`,
    passwordHash: "unused",
    locale: "en",
  });
  await runInTenant(tenantId, () => seedSystem(runtime));
  return { tenantId, userId: user.id };
}

function ensurePage(ref: string, tenantId = tenant) {
  return runInTenant(tenantId, () =>
    createEnsureEventPageRouteHandler(runtime)({ params: { ref }, identity: { user: { id: userId } } }),
  );
}

async function refusal(ref: string, tenantId = tenant): Promise<unknown> {
  return ensurePage(ref, tenantId).catch((error: unknown) => error);
}

async function eventsRows(): Promise<z.infer<typeof itemRow>[]> {
  const events = await databaseId(EVENTS_MODULE_ID);
  const { rows } = await admin.query<Record<string, unknown>>(
    "SELECT id, properties, deleted_at FROM items WHERE database_id = $1 ORDER BY created_at, id",
    [events],
  );
  return z.array(itemRow).parse(rows);
}

async function event(id: string): Promise<Record<string, unknown>> {
  const row = (await eventsRows()).find((candidate) => candidate.id === id);
  if (!row) throw new Error(`No Event ${id}`);
  return row.properties;
}

async function createEvent(properties: Record<string, unknown>): Promise<string> {
  const events = await databaseId(EVENTS_MODULE_ID);
  return inTenant((client) =>
    createItemWithClient(client, { databaseId: events, properties }, { writer: USER }).then((item) => item.id),
  );
}

async function patchEvent(id: string, patch: Record<string, unknown>): Promise<void> {
  const events = await databaseId(EVENTS_MODULE_ID);
  await inTenant((client) =>
    updateItemWithClient(client, { databaseId: events, itemId: id, propertiesPatch: patch }, { writer: USER }),
  );
}

/** Written as the calendar module (only it may write `kind`); without an address, no sweep requests it. */
async function subscription(): Promise<string> {
  const calendars = await databaseId(CALENDARS_MODULE_ID);
  return inTenant((client) =>
    createItemWithClient(
      client,
      { databaseId: calendars, properties: { name: `Feed ${randomUUID()}`, color: "#8E8E93", kind: "subscription" } },
      { allowedSystemKeys: ["kind"], systemOwnerProcess: CALENDAR_MODULE_ID },
    ).then((item) => item.id),
  );
}

function runImport(calendarItemId: string, body: string) {
  return inTenant((client) => importSubscribedEvents(client, { calendarItemId, body }));
}

/** The live subscribed rows of the feed, keyed by UID. */
async function feedRows(): Promise<Map<string, string>> {
  const subscribed = await databaseId(SUBSCRIBED_EVENTS_MODULE_ID);
  const { rows } = await admin.query<{ id: string; uid: string }>(
    "SELECT id, properties->>'uid' AS uid FROM items WHERE database_id = $1 AND deleted_at IS NULL",
    [subscribed],
  );
  return new Map(rows.map((row) => [row.uid, row.id]));
}

async function feedRow(uid: string): Promise<string> {
  const id = (await feedRows()).get(uid);
  if (id === undefined) throw new Error(`No subscribed row ${uid}`);
  return id;
}

async function timelineIds(from: string, to: string): Promise<string[]> {
  const timeline = await inTenant((client) => readCalendarTimeline(client, { from, to, shape: "full" }));
  return z
    .object({ items: z.array(z.object({ id: z.string() }).passthrough()) })
    .parse(timeline)
    .items.map((item) => item.id);
}

describe("the page of a calendar event", () => {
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

  it("is the stored Event itself, and nothing is created", async () => {
    const lunch = await createEvent({ name: "Lunch", date: "2026-10-14", timeFrom: "12:00" });
    const before = await eventsRows();

    expect(await ensurePage(lunch)).toEqual({ status: 200, body: { eventId: lunch } });
    expect(await eventsRows()).toEqual(before);
  });

  it("of a virtual occurrence is its occurrence item, made once and then found again", async () => {
    const series = await createEvent(STANDUP);

    const first = await ensurePage(`${series}@2026-10-14`);
    const second = await ensurePage(`${series}@2026-10-14`);

    expect(first.status).toBe(201);
    expect(second).toEqual({ status: 200, body: first.body });
    expect(await event(first.body.eventId)).toMatchObject({
      name: "Standup",
      date: "2026-10-14",
      seriesId: series,
      occurrenceDate: "2026-10-14",
    });
    expect((await eventsRows()).map((row) => row.id)).toEqual([series, first.body.eventId]);
  });

  it.each([
    ["no id at all", () => "not-an-event"],
    ["an unknown id", () => randomUUID()],
    ["a day the series skips", (series: string) => `${series}@2026-10-17`],
  ])("is refused for %s, and nothing is created", async (_case, ref) => {
    const series = await createEvent(STANDUP);
    const before = await eventsRows();

    const error = await refusal(ref(series));

    expect(error).toBeInstanceOf(Error);
    expect(await eventsRows()).toEqual(before);
  });

  it("is refused for a cancelled occurrence and for a trashed Event", async () => {
    const series = await createEvent(STANDUP);
    const { body } = await ensurePage(`${series}@2026-10-14`);
    const events = await databaseId(EVENTS_MODULE_ID);
    await inTenant((client) =>
      itemDeleteWithClient(client, events, body.eventId, { writer: USER, queueAffinity: createActionQueueAffinity() }),
    );
    const lunch = await createEvent({ name: "Lunch", date: "2026-10-14" });
    await inTenant((client) =>
      itemDeleteWithClient(client, events, lunch, { writer: USER, queueAffinity: createActionQueueAffinity() }),
    );

    expect(await refusal(`${series}@2026-10-14`)).toBeInstanceOf(NotFoundError);
    expect(await refusal(lunch)).toBeInstanceOf(NotFoundError);
  });

  it("of another tenant's Event is not found, and nothing is created in either tenant", async () => {
    const lunch = await createEvent({ name: "Lunch", date: "2026-10-14" });
    const series = await createEvent(STANDUP);
    const before = await eventsRows();

    expect(await refusal(lunch, foreign)).toBeInstanceOf(NotFoundError);
    expect(await refusal(`${series}@2026-10-14`, foreign)).toBeInstanceOf(NotFoundError);
    expect(await eventsRows()).toEqual(before);
  });

  describe("of an occurrence that keeps following its series", () => {
    it("takes the series' new name, time and place, and keeps the fields it changed itself", async () => {
      const series = await createEvent(STANDUP);
      const { body: tuesday } = await ensurePage(`${series}@2026-10-13`);
      const { body: wednesday } = await ensurePage(`${series}@2026-10-14`);
      await patchEvent(wednesday.eventId, { place: "Room 9" });

      await patchEvent(series, { name: "Daily", timeFrom: "10:00", timeTo: "10:30", place: "Room 2" });

      expect(await event(tuesday.eventId)).toMatchObject({
        name: "Daily",
        date: "2026-10-13",
        timeFrom: "10:00",
        timeTo: "10:30",
        place: "Room 2",
      });
      expect(await event(wednesday.eventId)).toMatchObject({
        name: "Daily",
        date: "2026-10-14",
        timeFrom: "10:00",
        place: "Room 9",
      });
    });
  });

  describe("of a subscribed calendar's event", () => {
    it("is a companion Event with the feed event's fields, made once, and the calendar does not show it", async () => {
      const calendar = await subscription();
      await runImport(calendar, feed(TEAM_MEETING));
      const row = await feedRow("team-meeting@example.test");

      const first = await ensurePage(row);
      const second = await ensurePage(row);

      expect(first.status).toBe(201);
      expect(second).toEqual({ status: 200, body: first.body });
      expect(await event(first.body.eventId)).toMatchObject({
        name: "Team meeting",
        place: "Room 2",
        date: "2026-10-20",
        timeFrom: "09:00",
        timeTo: "10:00",
        subscribedEventKey: JSON.stringify([calendar, "team-meeting@example.test", null]),
      });
      const shown = await timelineIds("2026-10-19", "2026-10-21");
      expect(shown).toContain(row);
      expect(shown).not.toContain(first.body.eventId);
    });

    it("gives each occurrence of a feed series its own page on its day", async () => {
      const calendar = await subscription();
      await runImport(calendar, feed(WEEKLY));
      const row = await feedRow("weekly@example.test");

      const first = await ensurePage(`${row}@2026-10-27`);
      const second = await ensurePage(`${row}@2026-11-03`);

      expect(first.body.eventId).not.toBe(second.body.eventId);
      expect(await event(first.body.eventId)).toMatchObject({ name: "Weekly", date: "2026-10-27", timeFrom: "14:00" });
      expect(await event(second.body.eventId)).toMatchObject({ name: "Weekly", date: "2026-11-03" });
    });

    it("stays the same page when the feed renames and moves the event, and takes its new fields", async () => {
      const calendar = await subscription();
      await runImport(calendar, feed(TEAM_MEETING));
      const { body } = await ensurePage(await feedRow("team-meeting@example.test"));

      await runImport(
        calendar,
        feed(
          "UID:team-meeting@example.test\r\nSUMMARY:Team sync\r\nLOCATION:Room 3\r\nDTSTART:20261022T110000\r\nDTEND:20261022T120000",
        ),
      );

      expect((await ensurePage(await feedRow("team-meeting@example.test"))).body).toEqual(body);
      expect(await event(body.eventId)).toMatchObject({
        name: "Team sync",
        place: "Room 3",
        date: "2026-10-22",
        timeFrom: "11:00",
        timeTo: "12:00",
      });
    });

    it("finds its page again when the feed drops the event and lists it again", async () => {
      const calendar = await subscription();
      await runImport(calendar, feed(TEAM_MEETING));
      const { body } = await ensurePage(await feedRow("team-meeting@example.test"));

      await runImport(calendar, feed());
      await runImport(calendar, feed(TEAM_MEETING));

      expect(await ensurePage(await feedRow("team-meeting@example.test"))).toEqual({ status: 200, body });
    });

    it("of a series occurrence keeps its day when the series changes, and follows the series' new time", async () => {
      const calendar = await subscription();
      await runImport(calendar, feed(WEEKLY));
      const { body } = await ensurePage(`${await feedRow("weekly@example.test")}@2026-10-27`);

      await runImport(
        calendar,
        feed(
          "UID:weekly@example.test\r\nSUMMARY:Weekly review\r\nDTSTART:20261020T150000\r\nDTEND:20261020T160000\r\nRRULE:FREQ=WEEKLY",
        ),
      );

      expect(await event(body.eventId)).toMatchObject({
        name: "Weekly review",
        date: "2026-10-27",
        timeFrom: "15:00",
        timeTo: "16:00",
      });
    });
  });
});
