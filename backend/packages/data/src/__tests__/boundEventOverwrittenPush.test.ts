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
import { boundEventWorlds, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// What the push of a change the member's calendar overwrote tells the app: which Event, in which calendar, and for an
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
