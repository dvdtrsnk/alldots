import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { handleNotificationFanoutTask } from "../notifications/notificationFanoutJob.js";
import type { PushSenders } from "../push/pushSenders.js";
import { upsertApnsSubscription } from "../push/pushSubscriptionsStore.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { remoteEvent } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// What the member is told of a change their calendar overwrote or deleted: which Event, in which calendar, and for an
// Event of a space also which space, since the notification lives in the member's personal tenant.

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;
let world: BoundWorld;
let member: Person;

/** The event of the member's calendar under `remoteId`; each version the provider gives it has its own etag. */
const meeting = (remoteId: string, name: string) =>
  remoteEvent(
    remoteId,
    { name, date: "2026-12-10", timeFrom: "12:00", timeTo: "13:00" },
    { etag: `"${randomUUID()}"` },
  );

async function calendarItemId(): Promise<string> {
  const { rows } = await admin.query<{ id: string }>(
    "SELECT calendar_item_id AS id FROM calendar_remote_state WHERE tenant_id = $1 AND remote_id = 'work'",
    [member.tenantId],
  );
  const [calendar] = rows;
  if (!calendar) throw new Error("The member's account has no calendar 'work'");
  return calendar.id;
}

/** Runs the fanout of the one notification about `eventId` and answers what the APNs sender got as its data. */
async function pushedData(eventId: string) {
  const { rows } = await admin.query<{ id: string }>(
    `SELECT id FROM notifications
      WHERE tenant_id = $1 AND kind = 'calendar_change_overwritten' AND source_id = $2`,
    [member.tenantId, eventId],
  );
  expect(rows).toHaveLength(1);
  const sendApns = vi.fn<PushSenders["sendApns"]>().mockResolvedValue({ outcome: "delivered" });
  for (const { id } of rows) {
    await runInTenant(member.tenantId, () =>
      handleNotificationFanoutTask(
        pool,
        { notificationId: id },
        {
          sendWebPush: async () => ({ outcome: "delivered" }),
          sendApns,
          // A Friday noon, outside every night of the default sleep plans.
          now: () => new Date("2026-10-16T12:00:00+02:00"),
        },
      ),
    );
  }
  expect(sendApns).toHaveBeenCalledTimes(1);
  return sendApns.mock.calls[0]?.[1].apns?.data;
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
  world = await worlds.newWorld();
  member = world.a;
  await runInTenant(member.tenantId, () =>
    upsertApnsSubscription(pool, {
      userId: member.userId,
      sessionId: null,
      platform: "ios",
      deviceToken: randomUUID(),
      apnsEnvironment: "sandbox",
    }),
  );
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await admin?.end();
});

it("names the Event, its calendar and its space for an Event of a space", async () => {
  const eventId = await worlds.attachRemote(world, member, meeting("shared", "Meeting"));
  member.fake.putEvent("work", meeting("shared", "Renamed at the provider"));
  await worlds.edit(world, member, eventId, { name: "Renamed in the space" });
  expect(await worlds.push(world, member, eventId)).toEqual({ kind: "merged", overwritten: ["name"] });

  expect(await pushedData(eventId)).toEqual({
    event_id: eventId,
    calendar_id: await calendarItemId(),
    space_id: world.space,
  });
});

it("names no space for a personal Event", async () => {
  member.fake.putEvent("work", meeting("personal", "Dentist"));
  await worlds.pass(member);
  const { rows } = await admin.query<{ id: string }>(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = 'personal'",
    [member.tenantId],
  );
  const eventId = rows[0]?.id;
  if (eventId === undefined) throw new Error("The pass stored no personal Event");
  const events = await worlds.inTenant(member.tenantId, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
  if (!events) throw new Error("The member has no Events database");
  member.fake.putEvent("work", meeting("personal", "Renamed at the provider"));
  await runInTenant(member.tenantId, () =>
    createChokePoint(pool).updateItem(
      { databaseId: events.id, itemId: eventId, propertiesPatch: { name: "Renamed in the app" } },
      member.userId,
      member.userId,
      { writerKind: "user" },
    ),
  );
  expect(
    await runInTenant(member.tenantId, () =>
      handleCalendarEventPushTask(pool, { eventItemId: eventId }, { adapters: member.fake.registry() }),
    ),
  ).toEqual({ kind: "merged", overwritten: ["name"] });

  expect(await pushedData(eventId)).toEqual({ event_id: eventId, calendar_id: await calendarItemId() });
});

it("names the same for a change that a pass lost with the event the provider deleted", async () => {
  const eventId = await worlds.attachRemote(world, member, meeting("deleted", "Meeting"));
  await worlds.edit(world, member, eventId, { name: "Renamed in the space" });
  member.fake.deleteEvent("work", "deleted");
  await worlds.pass(member);

  expect(await pushedData(eventId)).toEqual({
    event_id: eventId,
    calendar_id: await calendarItemId(),
    space_id: world.space,
  });
});

/** The Events of the space the member was told a lost change of, by id. */
async function toldEvents(): Promise<string[]> {
  const { rows } = await admin.query<{ id: string }>(
    `SELECT source_id AS id FROM notifications
      WHERE tenant_id = $1 AND kind = 'calendar_change_overwritten' ORDER BY source_id`,
    [member.tenantId],
  );
  return rows.map((row) => row.id);
}

/** The space's item of the day of the series, opened when the provider has no exception of it. */
async function dayOf(seriesId: string, day: string): Promise<string> {
  const find = async () =>
    (await worlds.occurrencesOf(seriesId)).find(
      ({ properties }) => (properties.occurrenceDate ?? String(properties.recurrenceId).slice(0, 10)) === day,
    )?.id;
  const existing = await find();
  if (existing !== undefined) return existing;
  await worlds.openOccurrence(world, member, seriesId, day);
  const opened = await find();
  if (opened === undefined) throw new Error(`The series has no item of ${day}`);
  return opened;
}

const FIRST = "2026-12-09";
const SECOND = "2026-12-16";
const THIRD = "2026-12-23";
const OPENED = "2026-12-30";

it("tells every change a cancelled series lost, and no day whose change was none for the provider", async () => {
  const seriesId = await worlds.attachRemote(world, member, weekly("cancelled"), {
    others: [
      exceptionOf("cancelled", FIRST),
      exceptionOf("cancelled", SECOND),
      exceptionOf("cancelled", THIRD, { timeZone: null }),
    ],
  });
  const changed = [await dayOf(seriesId, FIRST), await dayOf(seriesId, SECOND)].sort();
  const zoneAlone = await dayOf(seriesId, THIRD);
  const neverSent = await dayOf(seriesId, OPENED);
  for (const id of [...changed, neverSent]) await worlds.edit(world, member, id, { place: "Room B" });
  // Taken back before its push, so only the zone the day would be sent with differs from the provider's.
  await worlds.edit(world, member, zoneAlone, { place: "Room B" });
  await worlds.edit(world, member, zoneAlone, { place: "Room A" });
  const before = await toldEvents();
  for (const day of [FIRST, SECOND, THIRD]) member.fake.deleteEvent("work", `cancelled-${day}`);
  member.fake.deleteEvent("work", "cancelled");

  await worlds.pass(member);

  const told = (await toldEvents()).filter((id) => !before.includes(id));
  expect(told).toEqual(changed);
  for (const id of [seriesId, ...changed, zoneAlone, neverSent]) {
    expect((await worlds.stored(id)).properties.cancelled).toBe(true);
    await worlds.push(world, member, id);
  }
  expect(await toldEvents()).toHaveLength(before.length + changed.length);
  const statuses = (await worlds.pushes(world)).filter((push) =>
    [...changed, zoneAlone, neverSent].includes(push.event_item_id),
  );
  expect(statuses.map((push) => push.status)).toEqual(["sent", "sent", "sent", "sent"]);
});

it("cancels a changed day the provider took off the series and tells it, and an unchanged one silently", async () => {
  const seriesId = await worlds.attachRemote(world, member, weekly("shortened"), {
    others: [FIRST, SECOND].map((day) => exceptionOf("shortened", day)),
  });
  const changed = await dayOf(seriesId, FIRST);
  const unchanged = await dayOf(seriesId, SECOND);
  await worlds.edit(world, member, changed, { place: "Room B" });
  const before = await toldEvents();
  member.fake.putEvent("work", weekly("shortened", { exceptionDates: [`${FIRST}T09:00`, `${SECOND}T09:00`] }));
  for (const day of [FIRST, SECOND]) member.fake.deleteEvent("work", `shortened-${day}`);

  await worlds.pass(member);
  expect((await worlds.stored(unchanged)).properties.cancelled).toBe(true);
  expect(await worlds.push(world, member, changed)).toMatchObject({ kind: "merged", overwritten: ["place"] });
  await worlds.pass(member);

  expect((await worlds.stored(changed)).properties.cancelled).toBe(true);
  expect((await worlds.stored(seriesId)).properties.cancelled ?? false).toBe(false);
  expect((await toldEvents()).filter((id) => !before.includes(id))).toEqual([changed]);
});
