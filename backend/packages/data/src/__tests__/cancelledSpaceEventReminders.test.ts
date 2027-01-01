import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runAsSystem, runInSpace, type SpaceMemberRole } from "@alldots/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { createRemindersFeedRouteHandler } from "../calendar/remindersFeedRouteHandler.js";
import { remindersResyncJobKey } from "../calendar/remindersResync.js";
import { readSpaceCalendarFeed } from "../calendar/spaceCalendarFeed.js";
import { readCalendarTimeline } from "../calendar/timelineRead.js";
import type { CalendarTimelineItem } from "../calendar/timelineSources.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { withTransaction } from "../db/pool.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import {
  FakeCalendarProvider,
  remoteEvent,
  runAccountSyncPass,
  runPassesUntilDecided,
  syncAccountCalendars,
} from "../testSupport/accountCalendarFixture.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { createSeededSpace } from "../testSupport/spaceFixtures.js";
import { bindSyncedEvent } from "../testSupport/boundEventAttach.js";

// The reminders of a space Event whose provider cancelled it: the reminders feed, the timeline the phones plan from,
// the resync that wakes them, and the members' own values, which stay.

interface Member {
  userId: string;
  role: SpaceMemberRole;
}

const REMINDERS_URL = `/api/calendar/reminders?from=${encodeURIComponent("2026-12-08T23:00:00Z")}&hours=168`;
const RANGE = { from: "2026-12-08", to: "2026-12-16" } as const;
const FEED_AT = new Date("2026-12-01T08:00:00Z");
const TIMES = { timeFrom: "12:00", timeTo: "13:00", timeZone: "Europe/Prague" } as const;
/** The days of a series that starts on 2026-12-09 and repeats daily five times. */
const SERIES_DAYS = ["2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"];
/** The day whose occurrence the provider changed, so the space stores it as an item of its own. */
const EXCEPTION_DAY = "2026-12-11";

let admin: Pool;
let pool: Pool;
let chokePoint: ChokePoint;
let space: string;
/** The member whose account calendar the Events come from. */
let source: Member & { tenantId: string };
let other: Member;
let fake: FakeCalendarProvider;
let accountId: string;

async function newUser(): Promise<{ userId: string; tenantId: string }> {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  const user = await createUser(admin, {
    email: `${randomUUID()}@example.test`,
    passwordHash: await hashPassword("s3cret-password"),
    tenantId,
    locale: "en",
  });
  await provisionTenant(pool, tenantId);
  return { userId: user.id, tenantId };
}

const asMember = <T>(member: Member, fn: () => Promise<T>): Promise<T> =>
  runInSpace(space, { userId: member.userId, role: member.role }, fn);

const inSpace = <T>(member: Member, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  asMember(member, () => withTransaction(pool, fn));

const pass = (): Promise<void> => runAccountSyncPass(pool, source.tenantId, accountId, fake);

const decideDeletion = () => runPassesUntilDecided(admin, pool, { tenantId: source.tenantId, accountId, fake });

const idRow = z.object({ id: z.uuid() });

/** Puts the event into the member's calendar, syncs it and binds it to the space; returns the space Event's id. */
async function bind(remoteId: string, fields: Partial<Parameters<typeof remoteEvent>[1]>): Promise<string> {
  fake.putEvent("work", remoteEvent(remoteId, { name: remoteId, date: "2026-12-10", ...TIMES, ...fields }));
  await pass();
  const { rows } = await admin.query(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [source.tenantId, remoteId],
  );
  const attached = await bindSyncedEvent(pool, {
    userId: source.userId,
    eventId: idRow.parse(rows[0]).id,
    spaceId: space,
    projectId: null,
    privateDetails: false,
  });
  return attached.eventId;
}

const exceptionRemoteId = (seriesRemoteId: string): string => `${seriesRemoteId}-${EXCEPTION_DAY}`;

const SERIES_FIELDS = { date: "2026-12-09", recurrenceRule: "FREQ=DAILY;COUNT=5" };

/** Binds a daily series with one occurrence the provider changed; returns the ids of the series and the occurrence. */
async function bindSeries(remoteId: string): Promise<{ seriesId: string; exceptionId: string }> {
  const seriesId = await bind(remoteId, SERIES_FIELDS);
  fake.putEvent(
    "work",
    remoteEvent(
      exceptionRemoteId(remoteId),
      {
        name: remoteId,
        date: EXCEPTION_DAY,
        ...TIMES,
        timeFrom: "12:30",
        recurrenceId: `${EXCEPTION_DAY}T12:00`,
      },
      { seriesRemoteId: remoteId },
    ),
  );
  await pass();
  const { rows } = await admin.query("SELECT id FROM items WHERE tenant_id = $1 AND properties->>'seriesId' = $2", [
    space,
    seriesId,
  ]);
  expect(rows).toHaveLength(1);
  return { seriesId, exceptionId: idRow.parse(rows[0]).id };
}

const setOwnValues = (member: Member, itemId: string, values: { alertMinutes: number; travelMinutes: number }) =>
  asMember(member, () =>
    chokePoint.setPersonalValues({ itemId, values }, member.userId, member.userId, { writerKind: "user" }),
  );

/** Both members get an alert and a travel time of their own on each item. */
async function remindBoth(...itemIds: string[]): Promise<void> {
  for (const itemId of itemIds) {
    await setOwnValues(source, itemId, { alertMinutes: 15, travelMinutes: 5 });
    await setOwnValues(other, itemId, { alertMinutes: 30, travelMinutes: 10 });
  }
}

/** The start days of the reminders the member's phone is given for the Event of this name, in order. */
async function remindedDays(member: Member, title: string): Promise<string[]> {
  const { body } = await asMember(member, () => createRemindersFeedRouteHandler(pool)({ req: { url: REMINDERS_URL } }));
  return body.filter((reminder) => reminder.title === title).map((reminder) => reminder.startsAt.slice(0, 10));
}

async function timelineEntries(member: Member, title: string) {
  const timeline = await inSpace(member, (client) =>
    readCalendarTimeline(client, { ...RANGE, shape: "full", includeSleep: false }),
  );
  return timeline.items
    .filter((item): item is CalendarTimelineItem => item.kind === "event")
    .filter((item) => item.title === title)
    .map(({ date, status, alertMinutes, travelMinutes }) => ({ date, status, alertMinutes, travelMinutes }));
}

async function storedMemberValues(...itemIds: string[]): Promise<unknown[]> {
  const { rows } = await admin.query<{ user_id: string; item_id: string; key: string; value: unknown }>(
    `SELECT m.user_id, m.item_id, p.key, m.value FROM member_property_values m JOIN properties p ON p.id = m.property_id
      WHERE m.tenant_id = $1 AND m.item_id = ANY($2::uuid[]) AND p.key IN ('alertMinutes', 'travelMinutes')
      ORDER BY m.user_id, m.item_id, p.key`,
    [space, itemIds],
  );
  return rows;
}

async function spaceResyncJobs(): Promise<number> {
  const { rows } = await admin.query<{ key: string }>(
    "SELECT key FROM graphile_worker.jobs WHERE task_identifier = $1 AND key = $2",
    [CORE_TASK_NAMES.REMINDERS_RESYNC, remindersResyncJobKey(space)],
  );
  return rows.length;
}

async function clearJobs(): Promise<void> {
  await admin.query(
    "SELECT graphile_worker.complete_jobs(ARRAY(SELECT id FROM graphile_worker.jobs WHERE locked_at IS NULL))",
  );
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  chokePoint = createChokePoint(pool);
});

afterAll(async () => {
  await pool.end();
});

describe("a space Event its provider cancelled", () => {
  beforeEach(async () => {
    const owner = await newUser();
    source = { ...(await newUser()), role: "editor" };
    other = { userId: owner.userId, role: "owner" };
    space = await createSeededSpace(pool, { ownerUserId: owner.userId, name: "Family" });
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => activateMembership(client, space, source.userId, "editor")),
    );
    fake = new FakeCalendarProvider();
    fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
    accountId = await syncAccountCalendars(pool, source.tenantId, source.userId, fake);
  });

  it("reminds no member, while their own values stay and a live event still reminds them", async () => {
    const single = await bind("Single", {});
    const alive = await bind("Alive", {});
    await remindBoth(single, alive);
    const valuesBefore = await storedMemberValues(single);
    expect(valuesBefore).toHaveLength(4);
    for (const member of [source, other]) expect(await remindedDays(member, "Single")).toEqual(["2026-12-10"]);

    fake.deleteEvent("work", "Single");
    await decideDeletion();

    for (const [member, alertMinutes, travelMinutes] of [
      [source, 15, 5],
      [other, 30, 10],
    ] as const) {
      expect(await remindedDays(member, "Single")).toEqual([]);
      expect(await remindedDays(member, "Alive")).toEqual(["2026-12-10"]);
      expect(await timelineEntries(member, "Single")).toEqual([
        { date: "2026-12-10", status: "cancelled", alertMinutes: null, travelMinutes: null },
      ]);
      expect(await timelineEntries(member, "Alive")).toEqual([
        { date: "2026-12-10", status: null, alertMinutes, travelMinutes },
      ]);
    }
    expect(await storedMemberValues(single)).toEqual(valuesBefore);
    const feed = await inSpace(other, (client) => readSpaceCalendarFeed(client, FEED_AT));
    const cancelled = feed.split("BEGIN:VEVENT").filter((event) => event.includes("STATUS:CANCELLED"));
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]).toContain("SUMMARY:Single");
  });

  it("reminds of no occurrence of a cancelled series, neither a virtual nor a stored one", async () => {
    const { seriesId, exceptionId } = await bindSeries("Series");
    await remindBoth(seriesId, exceptionId);
    for (const member of [source, other]) expect(await remindedDays(member, "Series")).toEqual(SERIES_DAYS);

    fake.deleteEvent("work", "Series");
    fake.deleteEvent("work", exceptionRemoteId("Series"));
    await decideDeletion();

    for (const member of [source, other]) {
      expect(await remindedDays(member, "Series")).toEqual([]);
      expect(await timelineEntries(member, "Series")).toEqual(
        SERIES_DAYS.map((date) => ({ date, status: "cancelled", alertMinutes: null, travelMinutes: null })),
      );
    }
  });

  it("stops reminding of the one occurrence the provider deleted and keeps the others", async () => {
    const { seriesId, exceptionId } = await bindSeries("Series");
    await remindBoth(seriesId, exceptionId);
    expect(await remindedDays(other, "Series")).toEqual(SERIES_DAYS);

    fake.deleteEvent("work", exceptionRemoteId("Series"));
    const exceptionDates = [`${EXCEPTION_DAY}T12:00`];
    fake.putEvent("work", remoteEvent("Series", { name: "Series", ...TIMES, ...SERIES_FIELDS, exceptionDates }));
    await pass();

    const kept = SERIES_DAYS.filter((day) => day !== EXCEPTION_DAY);
    for (const member of [source, other]) expect(await remindedDays(member, "Series")).toEqual(kept);
    expect(await timelineEntries(other, "Series")).toEqual(
      SERIES_DAYS.map((date) =>
        date === EXCEPTION_DAY
          ? { date, status: "cancelled", alertMinutes: null, travelMinutes: null }
          : { date, status: null, alertMinutes: 30, travelMinutes: 10 },
      ),
    );
  });

  it("wakes the space's phones once, by the pass that cancels", async () => {
    await bind("Single", {});
    await clearJobs();
    fake.deleteEvent("work", "Single");

    await pass();
    await pass();
    expect(await spaceResyncJobs()).toBe(0);
    await pass();
    expect(await spaceResyncJobs()).toBe(1);

    await clearJobs();
    await pass();
    expect(await spaceResyncJobs()).toBe(0);
  });
});
