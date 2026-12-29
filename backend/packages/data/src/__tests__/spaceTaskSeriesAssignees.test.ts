import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runAsSystem, runInSpace, runInTenant, type SpaceMemberRole } from "@alldots/shared";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { createCalendarAgendaRouteHandler } from "../calendar/agendaRouteHandler.js";
import { createCalendarTimelineRouteHandler } from "../calendar/timelineRouteHandler.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { closeMissedOccurrence } from "../tasks/closeMissedOccurrences.js";
import { createTaskOccurrenceMaterializeRouteHandler } from "../tasks/taskOccurrenceRoutes.js";
import { createTaskRecurrenceSetRouteHandler } from "../tasks/taskRecurrenceRoutes.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { createSeededSpace } from "../testSupport/spaceFixtures.js";

// The members a repeating task is assigned to, carried from the series' current task to each occurrence the server
// stores: on completion, at the nightly rollover and through the materialize route.

pinServerDay("2026-12-01");

const USER = { writerKind: "user" } as const;
const FROM = "2026-12-02";
const TO = "2026-12-08";
const DAYS = ["02", "03", "04", "05", "06", "07", "08"];

interface Caller {
  tenantId: string;
  tasksDatabaseId: string;
  userId: string;
  /** `null` for the owner of a personal tenant. */
  role: SpaceMemberRole | null;
}

interface Space {
  id: string;
  owner: Caller;
  b: Caller;
  c: Caller;
}

interface Series {
  id: string;
  seriesId: string;
}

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

async function tasksDatabaseOf(tenantId: string): Promise<string> {
  const database = await runInTenant(tenantId, () =>
    withTransaction(pool, (client) => getDatabaseByModuleId(client, TASKS_MODULE_ID)),
  );
  if (!database) throw new Error("The tenant has no Tasks database");
  return database.id;
}

/** A space of an owner and two editors. */
async function newSpace(): Promise<Space> {
  const [ownerId, bId, cId] = [(await newUser()).userId, (await newUser()).userId, (await newUser()).userId];
  const id = await createSeededSpace(pool, { ownerUserId: ownerId, name: "Shared" });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      await activateMembership(client, id, bId, "editor");
      await activateMembership(client, id, cId, "editor");
    }),
  );
  const tasksDatabaseId = await tasksDatabaseOf(id);
  const caller = (userId: string, role: SpaceMemberRole): Caller => ({ tenantId: id, tasksDatabaseId, userId, role });
  return { id, owner: caller(ownerId, "owner"), b: caller(bId, "editor"), c: caller(cId, "editor") };
}

function as<T>(caller: Caller, fn: () => Promise<T>): Promise<T> {
  return caller.role === null
    ? runInTenant(caller.tenantId, fn, caller.userId)
    : runInSpace(caller.tenantId, { userId: caller.userId, role: caller.role }, fn);
}

async function createTask(caller: Caller, properties: Record<string, unknown>): Promise<string> {
  const created = await as(caller, () =>
    chokePoint.createItem({ databaseId: caller.tasksDatabaseId, properties }, caller.userId, caller.userId, USER),
  );
  return created.id;
}

const patchTask = (caller: Caller, itemId: string, propertiesPatch: Record<string, unknown>) =>
  as(caller, () =>
    chokePoint.updateItem(
      { databaseId: caller.tasksDatabaseId, itemId, propertiesPatch },
      caller.userId,
      caller.userId,
      USER,
    ),
  );

/** A daily task from 2 December 2026, created by `caller`, so its creation tells the assignees who are not `caller`. */
async function dailyTask(caller: Caller, assignees?: string[]): Promise<Series> {
  const id = await createTask(caller, { name: "Bins", date: FROM, ...(assignees ? { assignees } : {}) });
  const { item } = await as(caller, () =>
    createTaskRecurrenceSetRouteHandler(pool)({
      params: { id },
      body: { preset: "daily" },
      identity: { user: { id: caller.userId } },
    }),
  );
  return { id, seriesId: z.string().parse(item.properties.seriesId) };
}

/** Closes the missed occurrence `itemId` as the nightly job does on `today`. */
const rollOver = (caller: Caller, itemId: string, today: string) =>
  runInTenant(caller.tenantId, () =>
    withTransaction(pool, (client) => closeMissedOccurrence(client, caller.tasksDatabaseId, itemId, today)),
  );

async function materialize(caller: Caller, seriesId: string, date: string): Promise<string> {
  const { status, item } = await as(caller, () =>
    createTaskOccurrenceMaterializeRouteHandler(pool)({
      params: { seriesId, date },
      body: { timeFrom: "10:00" },
      identity: { user: { id: caller.userId } },
    }),
  );
  expect(status).toBe(201);
  return item.id;
}

const propertiesRow = z.object({ properties: z.record(z.string(), z.unknown()) });

async function storedProperties(itemId: string): Promise<Record<string, unknown>> {
  const { rows } = await adminPool.query<{ properties: unknown }>("SELECT properties FROM items WHERE id = $1", [
    itemId,
  ]);
  return propertiesRow.parse(rows[0]).properties;
}

async function currentTaskOf(seriesId: string): Promise<string> {
  const { rows } = await adminPool.query<{ item_id: unknown }>(
    "SELECT item_id FROM task_recurrence WHERE series_id = $1::uuid",
    [seriesId],
  );
  return z.object({ item_id: z.string() }).parse(rows[0]).item_id;
}

async function assignmentsTold(taskId: string): Promise<string[]> {
  const { rows } = await adminPool.query<{ user_id: string }>(
    "SELECT user_id FROM notifications WHERE kind = 'task_assigned' AND source_id = $1 ORDER BY created_at",
    [taskId],
  );
  return rows.map((row) => row.user_id);
}

const entriesSchema = z.array(z.looseObject({ id: z.string(), kind: z.string(), date: z.string().optional() }));

/** The ids of the Tasks the member's timeline and agenda show; the two must agree. */
async function taskDayOf(caller: Caller): Promise<string[]> {
  const [timeline, agenda] = await as(caller, () =>
    Promise.all([
      createCalendarTimelineRouteHandler(pool)({ req: { url: `/api/calendar/timeline?from=${FROM}&to=${TO}` } }),
      createCalendarAgendaRouteHandler(pool)({
        req: { url: `/api/calendar/agenda?from=${FROM}&direction=forward&limit=200` },
      }),
    ]),
  );
  const { items: shown } = z.object({ items: entriesSchema }).parse(timeline.body);
  const { items: listed } = z.object({ items: entriesSchema }).parse(agenda.body);
  // The agenda has no end, so it is compared over the timeline's days.
  const tasks = (entries: z.infer<typeof entriesSchema>) =>
    entries.flatMap((entry) => (entry.kind === "task" && (entry.date ?? "") <= TO ? [entry.id] : []));
  const inTimeline = tasks(shown);
  expect(tasks(listed).sort()).toEqual([...inTimeline].sort());
  return inTimeline;
}

const virtualDays = (seriesId: string, days: readonly string[]) => days.map((day) => `${seriesId}@2026-12-${day}`);

/** The three ways an occurrence is stored; each answers the stored occurrence. */
const PATHS = [
  {
    path: "the completion of the current task",
    store: async (actor: Caller, { id, seriesId }: Series) => {
      await patchTask(actor, id, { status: "done" });
      return currentTaskOf(seriesId);
    },
  },
  {
    path: "the nightly rollover",
    store: async (actor: Caller, { id, seriesId }: Series) => {
      await rollOver(actor, id, "2026-12-05");
      return currentTaskOf(seriesId);
    },
  },
  {
    path: "the materialize route",
    store: (actor: Caller, { seriesId }: Series) => materialize(actor, seriesId, "2026-12-04"),
  },
] as const;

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

describe("a repeating task assigned to a member of the space", () => {
  it.each([
    ["done", "the assignee", (space: Space) => space.b],
    ["done", "another member", (space: Space) => space.c],
    ["wontDo", "the assignee", (space: Space) => space.b],
    ["wontDo", "another member", (space: Space) => space.c],
  ] as const)("stays in the assignee's day after it is set to %s by %s", async (status, _who, actorOf) => {
    const space = await newSpace();
    const { id, seriesId } = await dailyTask(space.owner, [space.b.userId]);
    expect(await taskDayOf(space.b)).toEqual([id, ...virtualDays(seriesId, DAYS.slice(1))]);

    await patchTask(actorOf(space), id, { status });

    const next = await currentTaskOf(seriesId);
    expect(next).not.toBe(id);
    expect(await storedProperties(next)).toMatchObject({
      date: "2026-12-03",
      status: "notDone",
      assignees: [space.b.userId],
    });
    expect((await taskDayOf(space.b)).filter((shown) => shown !== id)).toEqual([
      next,
      ...virtualDays(seriesId, DAYS.slice(2)),
    ]);
    // The member's own day of Tasks holds only what names them.
    expect(await taskDayOf(space.c)).toEqual([]);
  });

  it("stays in the assignee's day after the rollover closes a missed occurrence", async () => {
    const space = await newSpace();
    const { id, seriesId } = await dailyTask(space.owner, [space.b.userId]);

    await rollOver(space.owner, id, "2026-12-05");

    const next = await currentTaskOf(seriesId);
    expect(await storedProperties(id)).toMatchObject({ status: "missed", assignees: [space.b.userId] });
    expect(await storedProperties(next)).toMatchObject({ date: "2026-12-05", assignees: [space.b.userId] });
    // The dates between the closed occurrence and the next one stay virtual.
    expect((await taskDayOf(space.b)).filter((shown) => shown !== id)).toEqual([
      ...virtualDays(seriesId, DAYS.slice(1, 3)),
      next,
      ...virtualDays(seriesId, DAYS.slice(4)),
    ]);
  });

  it("keeps an occurrence stored through the materialize route in the assignee's day", async () => {
    const space = await newSpace();
    const { id, seriesId } = await dailyTask(space.owner, [space.b.userId]);

    const stored = await materialize(space.b, seriesId, "2026-12-04");

    expect(await storedProperties(stored)).toMatchObject({ timeFrom: "10:00", assignees: [space.b.userId] });
    const [before, after] = [DAYS.slice(1, 2), DAYS.slice(3)];
    expect(await taskDayOf(space.b)).toEqual([
      id,
      ...virtualDays(seriesId, before),
      stored,
      ...virtualDays(seriesId, after),
    ]);
  });

  it("gives the rollover's occurrence the assignees of the series' current task, not of the closed one", async () => {
    const space = await newSpace();
    const { seriesId } = await dailyTask(space.owner, [space.b.userId]);
    const stored = await materialize(space.owner, seriesId, "2026-12-03");
    await patchTask(space.owner, stored, { assignees: [space.c.userId] });

    await rollOver(space.owner, stored, "2026-12-05");

    expect(await storedProperties(stored)).toMatchObject({ status: "missed", assignees: [space.c.userId] });
    expect(await storedProperties(await currentTaskOf(seriesId))).toMatchObject({
      date: "2026-12-05",
      assignees: [space.b.userId],
    });
  });

  it("leaves a stored occurrence that becomes the current one its own assignees", async () => {
    const space = await newSpace();
    const { id, seriesId } = await dailyTask(space.owner, [space.b.userId]);
    const stored = await materialize(space.owner, seriesId, "2026-12-03");
    await patchTask(space.owner, stored, { assignees: [space.c.userId] });

    await patchTask(space.owner, id, { status: "done" });

    expect(await currentTaskOf(seriesId)).toBe(stored);
    expect((await storedProperties(stored)).assignees).toEqual([space.c.userId]);
  });
});

describe.each(PATHS)("an occurrence stored by $path", ({ store }) => {
  it("names only the assignee who is still a member when the other one left", async () => {
    const space = await newSpace();
    const series = await dailyTask(space.owner, [space.c.userId, space.b.userId]);
    await runAsSystem("test", () => leaveSpace(pool, space.id, space.c.userId));

    const stored = await store(space.owner, series);

    expect(stored).not.toBe(series.id);
    expect((await storedProperties(stored)).assignees).toEqual([space.b.userId]);
    // The first task was open when they left, so it lost the name too.
    expect((await storedProperties(series.id)).assignees).toEqual([space.b.userId]);
  });

  it("has no assignees when every assignee left", async () => {
    const space = await newSpace();
    const series = await dailyTask(space.owner, [space.b.userId, space.c.userId]);
    await runAsSystem("test", async () => {
      await leaveSpace(pool, space.id, space.b.userId);
      await leaveSpace(pool, space.id, space.c.userId);
    });

    const stored = await store(space.owner, series);

    expect(stored).not.toBe(series.id);
    expect(await storedProperties(stored)).not.toHaveProperty("assignees");
  });

  it("tells nobody of an assignment, while adding a member to it tells that member", async () => {
    const space = await newSpace();
    const series = await dailyTask(space.owner, [space.b.userId]);
    // Creating the task with an assignee is an assignment.
    expect(await assignmentsTold(series.id)).toEqual([space.b.userId]);

    // The owner completes or opens the task: an ordinary create by them would tell the assignee. The rollover has no actor.
    const stored = await store(space.owner, series);

    expect((await storedProperties(stored)).assignees).toEqual([space.b.userId]);
    expect(await assignmentsTold(stored)).toEqual([]);

    await patchTask(space.owner, stored, { assignees: [space.b.userId, space.c.userId] });
    expect(await assignmentsTold(stored)).toEqual([space.c.userId]);
  });

  it("has no assignees in a personal tenant", async () => {
    const { userId, tenantId } = await newUser();
    const caller: Caller = { tenantId, tasksDatabaseId: await tasksDatabaseOf(tenantId), userId, role: null };
    const series = await dailyTask(caller);

    const stored = await store(caller, series);

    expect(stored).not.toBe(series.id);
    expect(await storedProperties(stored)).toMatchObject({ name: "Bins", status: "notDone" });
    expect(await storedProperties(stored)).not.toHaveProperty("assignees");
  });
});
