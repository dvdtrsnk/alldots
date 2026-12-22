import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import ICAL from "ical.js";
import { DateTime } from "luxon";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runAsSystem, runInSpace, runInTenant, type SpaceMemberRole } from "@alldots/shared";
import { hashPassword } from "../auth/passwordHash.js";
import { hashToken } from "../auth/token.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import { CALENDAR_SYNC_WRITER } from "../chokePoint/writerKind.js";
import { withTransaction } from "../db/pool.js";
import { NotFoundError } from "../errors.js";
import { createMaterializeEventOccurrenceRouteHandler } from "../calendar/eventOccurrenceRouteHandlers.js";
import { logger } from "../calendar/logger.js";
import { readSpaceCalendarFeed, serveSpaceCalendarFeed } from "../calendar/spaceCalendarFeed.js";
import {
  createCalendarFeedLinkReplaceRouteHandler,
  createCalendarFeedLinkRevokeRouteHandler,
  createCalendarFeedLinkStatusRouteHandler,
} from "../calendar/spaceCalendarFeedLinkRouteHandlers.js";
import { readCalendarTimeline } from "../calendar/timelineRead.js";
import { EVENTS_MODULE_ID, TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getSystemTimezone } from "../systemSettings.js";
import { createSpace } from "../tenancy/createSpace.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { leaveSpace, removeSpaceMember } from "../tenancy/spaceMembers.js";
import { transitionTenantStatus, type TenantStatus } from "../tenancy/tenantsStore.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A member's calendar feed link of a space: making, replacing and revoking it, what the feed holds as that member's own
// day, and that no answer tells an ended link from an unknown one.

pinServerDay("2026-12-01");

/** The request time, which the feed counts its 30 days back and 365 days ahead from. */
const AT = new Date("2026-12-01T08:00:00Z");

const EVERY_DAY = { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] };

interface Caller {
  tenantId: string;
  userId: string;
  role: SpaceMemberRole;
}

interface Space {
  id: string;
  eventsDatabaseId: string;
  tasksDatabaseId: string;
  owner: Caller;
  editor: Caller;
  viewer: Caller;
}

const linkSchema = z.object({
  path: z.string().regex(/^\/api\/calendar\/feeds\/[A-Za-z0-9_-]{43}$/),
  createdAt: z.string(),
});
const statusSchema = z.object({ active: z.boolean(), createdAt: z.string().nullable() });

let adminPool: Pool;
let pool: Pool;
let chokePoint: ChokePoint;

async function newUser(): Promise<{ userId: string; tenantId: string }> {
  const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
  const user = await createUser(adminPool, {
    email: `${randomUUID()}@example.test`,
    passwordHash: await hashPassword("s3cret-password"),
    tenantId,
  });
  await provisionTenant(pool, tenantId);
  return { userId: user.id, tenantId };
}

async function newSpace(): Promise<Space> {
  const owner = await newUser();
  const editor = await newUser();
  const viewer = await newUser();
  const id = await createSpace(pool, { ownerUserId: owner.userId, name: "Family; home, base" });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      await activateMembership(client, id, editor.userId, "editor");
      await activateMembership(client, id, viewer.userId, "viewer");
    }),
  );
  const databaseId = async (moduleId: string): Promise<string> => {
    const database = await runInTenant(id, () =>
      withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId)),
    );
    if (!database) throw new Error(`The space has no ${moduleId} database`);
    return database.id;
  };
  return {
    id,
    eventsDatabaseId: await databaseId(EVENTS_MODULE_ID),
    tasksDatabaseId: await databaseId(TASKS_MODULE_ID),
    owner: { tenantId: id, userId: owner.userId, role: "owner" },
    editor: { tenantId: id, userId: editor.userId, role: "editor" },
    viewer: { tenantId: id, userId: viewer.userId, role: "viewer" },
  };
}

const inSpace = <T>(caller: Caller, fn: () => Promise<T>): Promise<T> =>
  runInSpace(caller.tenantId, { userId: caller.userId, role: caller.role }, fn);

async function createEvent(space: Space, properties: Record<string, unknown>): Promise<string> {
  const created = await inSpace(space.owner, () =>
    chokePoint.createItem({ databaseId: space.eventsDatabaseId, properties }),
  );
  return created.id;
}

const hide = (caller: Caller, itemId: string) =>
  inSpace(caller, () =>
    chokePoint.setPersonalValues({ itemId, values: { timelineVisibility: "hidden" } }, caller.userId, caller.userId, {
      writerKind: "user",
    }),
  );

async function createLink(caller: Caller): Promise<string> {
  const answer = await inSpace(caller, () => createCalendarFeedLinkReplaceRouteHandler(pool)());
  expect(answer.status).toBe(200);
  return linkSchema.parse(answer.body).path.split("/").pop()!;
}

const feedOf = (token: string): Promise<string | null> => serveSpaceCalendarFeed(pool, token, AT);

async function readFeed(token: string): Promise<ICAL.Component[]> {
  const text = await feedOf(token);
  if (text === null) throw new Error("The link has no feed");
  return new ICAL.Component(ICAL.parse(text)).getAllSubcomponents("vevent");
}

const summaries = (events: ICAL.Component[]): string[] =>
  events.map((event) => z.string().parse(event.getFirstPropertyValue("summary")));

/** The days from `from` to `to`, both included, that fall on one of the ISO weekdays (Monday is 1). */
function daysBetween(from: string, to: string, weekdays: number[]): string[] {
  const days: string[] = [];
  const last = DateTime.fromISO(to, { zone: "utc" });
  for (let day = DateTime.fromISO(from, { zone: "utc" }); day <= last; day = day.plus({ days: 1 })) {
    if (weekdays.includes(day.weekday)) days.push(day.toFormat("yyyy-MM-dd"));
  }
  return days;
}

const feedRows = async (spaceId: string, caller?: Caller): Promise<number> =>
  Number(
    (
      await adminPool.query<{ n: string }>(
        `SELECT count(*) AS n FROM space_calendar_feeds
          WHERE tenant_id = $1 AND ($2::uuid IS NULL OR user_id = $2)`,
        [spaceId, caller?.userId ?? null],
      )
    ).rows[0]?.n,
  );

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  chokePoint = createChokePoint(pool);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

describe("a member's link", () => {
  it.each<SpaceMemberRole>(["editor", "viewer"])("is made, read, replaced and revoked by an %s", async (role) => {
    const space = await newSpace();
    const member = space[role as "editor" | "viewer"];
    const status = async () =>
      statusSchema.parse((await inSpace(member, () => createCalendarFeedLinkStatusRouteHandler(pool)())).body);
    expect(await status()).toEqual({ active: false, createdAt: null });

    const first = await createLink(member);
    expect(await status()).toEqual({ active: true, createdAt: expect.any(String) });
    expect(await feedRows(space.id, member)).toBe(1);
    expect(await feedOf(first)).not.toBeNull();

    const second = await createLink(member);
    expect(second).not.toBe(first);
    expect(await feedRows(space.id, member)).toBe(1);
    expect(await feedOf(first)).toBeNull();
    expect(await feedOf(second)).not.toBeNull();

    for (const attempt of [1, 2]) {
      const revoked = await inSpace(member, () => createCalendarFeedLinkRevokeRouteHandler(pool)());
      expect([attempt, revoked.status]).toEqual([attempt, 204]);
    }
    expect(await status()).toEqual({ active: false, createdAt: null });
    expect(await feedOf(second)).toBeNull();
    expect(await feedRows(space.id)).toBe(0);
  });

  it("stores only the hash of the token", async () => {
    const space = await newSpace();
    const token = await createLink(space.editor);

    const { rows } = await adminPool.query<{ token_hash: string }>(
      "SELECT token_hash FROM space_calendar_feeds WHERE tenant_id = $1",
      [space.id],
    );
    expect(rows).toEqual([{ token_hash: hashToken(token) }]);
  });

  it("belongs to a member of a space: the routes answer 404 in the personal form", async () => {
    const { tenantId, userId } = await newUser();
    const handlers = [
      createCalendarFeedLinkStatusRouteHandler(pool),
      createCalendarFeedLinkReplaceRouteHandler(pool),
      createCalendarFeedLinkRevokeRouteHandler(pool),
    ];

    for (const handler of handlers) {
      await expect(runInTenant(tenantId, () => handler(), userId)).rejects.toBeInstanceOf(NotFoundError);
    }
    expect(await adminPool.query("SELECT 1 FROM space_calendar_feeds WHERE user_id = $1", [userId])).toHaveProperty(
      "rowCount",
      0,
    );
  });
});

describe("the feed", () => {
  it("holds the events and the occurrences of the member's own day, one VEVENT each, and no task", async () => {
    const space = await newSpace();
    const zone = await inSpace(space.owner, () => withTransaction(pool, (client) => getSystemTimezone(client)));
    const dinner = await createEvent(space, {
      name: "Dinner; with, friends \\ family",
      date: "2026-12-03",
      timeFrom: "19:00",
      timeTo: "21:00",
      place: "Café, Main St",
      description: "Bring wine\nand cheese",
    });
    await createEvent(space, { name: "Holiday", date: "2026-12-24", endDate: "2026-12-26" });
    const series = await createEvent(space, {
      name: "Standup",
      date: "2026-12-02",
      timeFrom: "09:00",
      timeTo: "09:30",
      recurrence: { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri"] },
    });
    await inSpace(space.owner, () =>
      chokePoint.createItem({
        databaseId: space.tasksDatabaseId,
        properties: { name: "A task", date: "2026-12-03", assignees: [space.editor.userId] },
      }),
    );
    const token = await createLink(space.editor);
    const text = (await feedOf(token))!;

    const events = await readFeed(token);
    const dinnerEvent = events.find(
      (event) => event.getFirstPropertyValue("summary") === "Dinner; with, friends \\ family",
    );
    expect(dinnerEvent?.getFirstPropertyValue("location")).toBe("Café, Main St");
    expect(dinnerEvent?.getFirstPropertyValue("description")).toBe("Bring wine\nand cheese");
    const dinnerUid = (
      await adminPool.query<{ uid: string }>("SELECT properties->>'icalUid' AS uid FROM items WHERE id = $1", [dinner])
    ).rows[0]!.uid;
    expect(dinnerEvent?.getFirstPropertyValue("uid")).toBe(dinnerUid);
    expect(dinnerEvent?.getFirstProperty("recurrence-id")).toBeNull();
    expect(text).toContain(
      `DTSTART:${DateTime.fromISO("2026-12-03T19:00", { zone }).toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'")}`,
    );
    expect(text).toContain("DTSTART;VALUE=DATE:20261224\r\nDTEND;VALUE=DATE:20261227\r\n");
    expect(text).toContain("X-WR-CALNAME:Family\\; home\\, base\r\n");

    const standups = events.filter((event) => event.getFirstPropertyValue("summary") === "Standup");
    const seriesUid = (
      await adminPool.query<{ uid: string }>("SELECT properties->>'icalUid' AS uid FROM items WHERE id = $1", [series])
    ).rows[0]!.uid;
    expect(standups).toHaveLength(261);
    for (const standup of standups) expect(standup.getFirstPropertyValue("uid")).toBe(seriesUid);
    const originalOf = (event: ICAL.Component): string =>
      z.string().parse(event.getFirstProperty("recurrence-id")?.toICALString());
    expect(originalOf(standups[0]!)).toBe(
      `RECURRENCE-ID:${DateTime.fromISO("2026-12-02T09:00", { zone }).toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'")}`,
    );
    expect(originalOf(standups[1]!)).toBe(
      `RECURRENCE-ID:${DateTime.fromISO("2026-12-03T09:00", { zone }).toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'")}`,
    );

    expect(summaries(events)).not.toContain("A task");
    for (const word of ["VALARM", "ATTENDEE", "ORGANIZER", "METHOD", "PRIVATE"]) expect(text).not.toContain(word);
  });

  it("gives a moved occurrence its series' UID and the start it replaced", async () => {
    const space = await newSpace();
    const zone = await inSpace(space.owner, () => withTransaction(pool, (client) => getSystemTimezone(client)));
    const series = await createEvent(space, {
      name: "Weekly",
      date: "2026-12-02",
      timeFrom: "10:00",
      timeTo: "11:00",
      recurrence: { kind: "weekdays", days: ["wed"] },
      recurrenceEnd: "2026-12-16",
    });
    const { item } = await inSpace(space.owner, () =>
      createMaterializeEventOccurrenceRouteHandler(pool)({
        params: { seriesId: series, date: "2026-12-09" },
        identity: { user: { id: space.owner.userId } },
      }),
    );
    await inSpace(space.owner, () =>
      chokePoint.updateItem({
        databaseId: space.eventsDatabaseId,
        itemId: item.id,
        propertiesPatch: { timeFrom: "14:00", timeTo: "15:00" },
      }),
    );
    const token = await createLink(space.viewer);

    const events = await readFeed(token);

    expect(summaries(events)).toEqual(["Weekly", "Weekly", "Weekly"]);
    const utc = (day: string, time: string): string =>
      DateTime.fromISO(`${day}T${time}`, { zone }).toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'");
    const moved = events.find(
      (event) => event.getFirstProperty("dtstart")?.toICALString() === `DTSTART:${utc("2026-12-09", "14:00")}`,
    );
    expect(moved?.getFirstProperty("recurrence-id")?.toICALString()).toBe(
      `RECURRENCE-ID:${utc("2026-12-09", "10:00")}`,
    );
    expect(new Set(events.map((event) => event.getFirstPropertyValue("uid"))).size).toBe(1);
  });

  it("holds from 30 days before to 365 days after the request", async () => {
    const space = await newSpace();
    for (const [name, date] of [
      ["Too early", "2026-10-31"],
      ["Earliest", "2026-11-01"],
      ["Latest", "2027-12-01"],
      ["Too late", "2027-12-02"],
    ] as const) {
      await createEvent(space, { name, date, timeFrom: "08:00" });
    }
    const token = await createLink(space.owner);

    expect(summaries(await readFeed(token))).toEqual(["Earliest", "Latest"]);
  });

  it.each([
    { rule: { recurrence: EVERY_DAY }, weekdays: [1, 2, 3, 4, 5, 6, 7], count: 396 },
    { rule: { recurrenceRule: "FREQ=DAILY" }, weekdays: [1, 2, 3, 4, 5, 6, 7], count: 396 },
    {
      rule: { recurrence: { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri"] } },
      weekdays: [1, 2, 3, 4, 5],
      count: 283,
    },
    { rule: { recurrence: { kind: "weekdays", days: ["tue", "thu"] } }, weekdays: [2, 4], count: 113 },
  ])("holds every occurrence of an open-ended series with $rule in the window", async ({ rule, weekdays, count }) => {
    const space = await newSpace();
    const properties = { name: "Repeats", date: "2026-10-05", timeFrom: "09:00", timeTo: "09:30", ...rule };
    // Only the calendar sync writes a raw rule.
    await inSpace(space.owner, () =>
      withTransaction(pool, (client) =>
        createItemWithClient(
          client,
          { databaseId: space.eventsDatabaseId, properties },
          { writer: CALENDAR_SYNC_WRITER, allowedSystemKeys: ["recurrenceRule"] },
        ),
      ),
    );

    const events = await readFeed(await createLink(space.editor));

    const shown = events.map((event) => String(event.getFirstPropertyValue("dtstart")).slice(0, 10));
    expect(shown).toHaveLength(count);
    expect(shown).toEqual(daysBetween("2026-11-01", "2027-12-01", weekdays));
    const timeline = await inSpace(space.editor, () =>
      withTransaction(pool, (client) =>
        readCalendarTimeline(client, { from: "2026-11-01", to: "2027-12-01", shape: "full", includeSleep: false }),
      ),
    );
    expect(timeline.items.filter((item) => item.kind === "event")).toHaveLength(100);
  });

  it("stops at 1000 entries of one series and logs the series without its content", async () => {
    const space = await newSpace();
    // Each occurrence lasts three years, so far more than a thousand of them overlap the window.
    const series = await createEvent(space, {
      name: "Endless retreat",
      date: "2024-01-01",
      endDate: "2026-12-31",
      recurrence: EVERY_DAY,
    });
    const token = await createLink(space.editor);
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      expect(await readFeed(token)).toHaveLength(1000);
      expect(warn.mock.calls.map(([fields]) => fields)).toEqual([{ seriesId: series, maxEntries: 1000 }]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain("Endless retreat");
    } finally {
      warn.mockRestore();
    }
  });

  it("leaves out an event the member hid, for that member only, and reads each member's own day", async () => {
    const space = await newSpace();
    const shared = await createEvent(space, { name: "Shared", date: "2026-12-03", timeFrom: "09:00" });
    await createEvent(space, { name: "Kept", date: "2026-12-04", timeFrom: "09:00" });
    await hide(space.editor, shared);
    const editorToken = await createLink(space.editor);
    const ownerToken = await createLink(space.owner);
    const viewerToken = await createLink(space.viewer);

    expect(summaries(await readFeed(editorToken))).toEqual(["Kept"]);
    expect(summaries(await readFeed(ownerToken))).toEqual(["Shared", "Kept"]);
    expect(summaries(await readFeed(viewerToken))).toEqual(["Shared", "Kept"]);
  });
});

describe("a link that ended", () => {
  it("answers like an unknown token after the member left or was removed, and leaves no row", async () => {
    const space = await newSpace();
    const leaver = space.editor;
    const removed = space.viewer;
    const stays = space.owner;
    const tokens = new Map<Caller, string>();
    for (const member of [leaver, removed, stays]) tokens.set(member, await createLink(member));
    await createEvent(space, { name: "Dinner", date: "2026-12-03", timeFrom: "19:00" });

    await runAsSystem("test", () => leaveSpace(pool, space.id, leaver.userId));
    await runAsSystem("test", () =>
      removeSpaceMember(pool, { spaceId: space.id, actorUserId: space.owner.userId, memberUserId: removed.userId }),
    );

    const unknown = await feedOf(randomUUID());
    expect(unknown).toBeNull();
    expect(await feedOf(tokens.get(leaver)!)).toBe(unknown);
    expect(await feedOf(tokens.get(removed)!)).toBe(unknown);
    expect(summaries(await readFeed(tokens.get(stays)!))).toEqual(["Dinner"]);
    expect(await feedRows(space.id, leaver)).toBe(0);
    expect(await feedRows(space.id, removed)).toBe(0);
    expect(await feedRows(space.id, stays)).toBe(1);
  });

  it.each<TenantStatus>(["suspended", "deleting"])(
    "answers like an unknown token while the member's account is %s, and keeps its row",
    async (status) => {
      const space = await newSpace();
      await createEvent(space, { name: "Dinner", date: "2026-12-03", timeFrom: "19:00" });
      const token = await createLink(space.viewer);
      const otherToken = await createLink(space.editor);
      const { rows } = await adminPool.query<{ tenant_id: string }>("SELECT tenant_id FROM users WHERE id = $1", [
        space.viewer.userId,
      ]);
      const accountTenantId = rows[0]!.tenant_id;
      const moveAccount = (from: TenantStatus, to: TenantStatus) =>
        runAsSystem("test", () =>
          withTransaction(pool, (client) => transitionTenantStatus(client, accountTenantId, [from], to)),
        );
      expect(summaries(await readFeed(token))).toEqual(["Dinner"]);

      await moveAccount("active", status);

      expect(await feedOf(token)).toBeNull();
      expect(summaries(await readFeed(otherToken))).toEqual(["Dinner"]);
      expect(await feedRows(space.id, space.viewer)).toBe(1);

      await moveAccount(status, "active");
      expect(summaries(await readFeed(token))).toEqual(["Dinner"]);
    },
  );

  it("refuses the read of a member whose membership ended after the link was looked up", async () => {
    const space = await newSpace();
    await runAsSystem("test", () => leaveSpace(pool, space.id, space.editor.userId));

    await expect(
      inSpace(space.editor, () => withTransaction(pool, (client) => readSpaceCalendarFeed(client, AT))),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      inSpace(space.owner, () => withTransaction(pool, (client) => readSpaceCalendarFeed(client, AT))),
    ).resolves.toContain("BEGIN:VCALENDAR");
  });

  it("is not made again by a former member joining back", async () => {
    const space = await newSpace();
    const token = await createLink(space.editor);
    await runAsSystem("test", () => leaveSpace(pool, space.id, space.editor.userId));
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => activateMembership(client, space.id, space.editor.userId, "editor")),
    );

    expect(await feedOf(token)).toBeNull();
    const status = await inSpace(space.editor, () => createCalendarFeedLinkStatusRouteHandler(pool)());
    expect(status.body).toEqual({ active: false, createdAt: null });
  });
});
