import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runAsSystem, runInSpace, runInTenant, type SpaceMemberRole } from "@alldots/shared";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { lockItemById, lockItemForShare } from "../chokePoint/itemsStore.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import { withTransaction } from "../db/pool.js";
import { createDuplicateCalendarItemRouteHandler } from "../calendar/duplicateCalendarItemRouteHandler.js";
import { createMaterializeEventOccurrenceRouteHandler } from "../calendar/eventOccurrenceRouteHandlers.js";
import {
  createEndEventSeriesRouteHandler,
  createSplitEventSeriesRouteHandler,
} from "../calendar/eventSeriesRouteHandlers.js";
import { createCalendarTimelineRouteHandler } from "../calendar/timelineRouteHandler.js";
import { EVENTS_MODULE_ID, TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { createSpace } from "../tenancy/createSpace.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { closeMissedOccurrence } from "../tasks/closeMissedOccurrences.js";
import {
  createTaskCompleteInEventRouteHandler,
  createTaskHostEventPutRouteHandler,
  createTaskHostEventRemoveRouteHandler,
  createTaskHostEventsClearRouteHandler,
} from "../tasks/taskHostEventRouteHandlers.js";
import { createTaskDayTimeRouteHandler } from "../tasks/taskDayTimeRouteHandler.js";
import { createTaskOccurrenceMaterializeRouteHandler } from "../tasks/taskOccurrenceRoutes.js";
import {
  createTaskRecurrenceClearRouteHandler,
  createTaskRecurrenceSetRouteHandler,
  createTaskRecurrenceSkipRouteHandler,
} from "../tasks/taskRecurrenceRoutes.js";
import { getTaskRecurrenceBySeriesId } from "../tasks/taskRecurrenceStore.js";
import { createTaskSeriesPatchRouteHandler } from "../tasks/taskSeriesRoutes.js";
import { readTrail, timeForDay } from "../tasks/taskTrail.js";
import { countBackendsWaitingForLock } from "../testSupport/lockWaits.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// The task and event series routes in a space: every call runs in the space's scope as one of its members, and
// the series keeps each member's personal values out of its template and occurrences.

pinServerDay("2026-12-01");

interface Member {
  userId: string;
  role: SpaceMemberRole;
}

interface Scope {
  tenantId: string;
  member: Member | null;
  tasksDatabaseId: string;
  eventsDatabaseId: string;
}

interface Space extends Scope {
  owner: Member;
  editor: Member;
  viewer: Member;
}

const WEEKDAYS = { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri"] };
const HEADERS = { req: { headers: {} } };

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

async function databaseIdOf(tenantId: string, moduleId: string): Promise<string> {
  const database = await runInTenant(tenantId, () =>
    withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId)),
  );
  if (!database) throw new Error(`The tenant has no ${moduleId} database`);
  return database.id;
}

async function newSpace(): Promise<Space> {
  const ownerId = (await newUser()).userId;
  const editorId = (await newUser()).userId;
  const viewerId = (await newUser()).userId;
  const tenantId = await createSpace(pool, { ownerUserId: ownerId, name: "Shared" });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      await activateMembership(client, tenantId, editorId, "editor");
      await activateMembership(client, tenantId, viewerId, "viewer");
    }),
  );
  return {
    tenantId,
    member: null,
    owner: { userId: ownerId, role: "owner" },
    editor: { userId: editorId, role: "editor" },
    viewer: { userId: viewerId, role: "viewer" },
    tasksDatabaseId: await databaseIdOf(tenantId, TASKS_MODULE_ID),
    eventsDatabaseId: await databaseIdOf(tenantId, EVENTS_MODULE_ID),
  };
}

/** The personal tenant of a new user, which a route serves with no member in its scope. */
async function newPersonalTenant(): Promise<{ scope: Scope; userId: string }> {
  const { userId, tenantId } = await newUser();
  return {
    userId,
    scope: {
      tenantId,
      member: null,
      tasksDatabaseId: await databaseIdOf(tenantId, TASKS_MODULE_ID),
      eventsDatabaseId: await databaseIdOf(tenantId, EVENTS_MODULE_ID),
    },
  };
}

function inScope<T>(scope: Scope, member: Member | null, fn: () => Promise<T>): Promise<T> {
  return member === null
    ? runInTenant(scope.tenantId, fn)
    : runInSpace(scope.tenantId, { userId: member.userId, role: member.role }, fn);
}

/** A request as `member`, or as the owner of a personal tenant. */
interface Caller {
  scope: Scope;
  member: Member | null;
  userId: string;
}

const asMember = (space: Space, member: Member): Caller => ({ scope: space, member, userId: member.userId });

async function createTask(caller: Caller, properties: Record<string, unknown>): Promise<string> {
  const { scope } = caller;
  const created = await inScope(scope, caller.member, () =>
    chokePoint.createItem({ databaseId: scope.tasksDatabaseId, properties }),
  );
  return created.id;
}

async function createEvent(caller: Caller, properties: Record<string, unknown>): Promise<string> {
  const { scope } = caller;
  const created = await inScope(scope, caller.member, () =>
    chokePoint.createItem({ databaseId: scope.eventsDatabaseId, properties }),
  );
  return created.id;
}

async function readTask(caller: Caller, id: string): Promise<Record<string, unknown>> {
  const item = await inScope(caller.scope, caller.member, () => chokePoint.getItem(caller.scope.tasksDatabaseId, id));
  if (!item) throw new Error(`Task ${id} is missing`);
  return item.properties;
}

/** What the row stores, which a read projects the reading member's values onto. */
async function storedProperties(id: string): Promise<Record<string, unknown>> {
  const { rows } = await adminPool.query<{ properties: Record<string, unknown> }>(
    "SELECT properties FROM items WHERE id = $1",
    [id],
  );
  if (!rows[0]) throw new Error(`Item ${id} is missing`);
  return rows[0].properties;
}

async function storedTemplate(seriesId: string): Promise<Record<string, unknown>> {
  const { rows } = await adminPool.query<{ template: Record<string, unknown> }>(
    "SELECT template FROM task_recurrence WHERE series_id = $1::uuid",
    [seriesId],
  );
  if (!rows[0]) throw new Error(`Series ${seriesId} is missing`);
  return rows[0].template;
}

async function memberValueCount(itemId: string): Promise<number> {
  const { rows } = await adminPool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM member_property_values WHERE item_id = $1",
    [itemId],
  );
  return Number(rows[0]?.count);
}

/** The task the series points at. */
async function currentTaskId(seriesId: string): Promise<string> {
  const { rows } = await adminPool.query<{ item_id: string }>(
    "SELECT item_id FROM task_recurrence WHERE series_id = $1::uuid",
    [seriesId],
  );
  if (!rows[0]) throw new Error(`Series ${seriesId} is missing`);
  return rows[0].item_id;
}

const taskContext = (caller: Caller) => ({ identity: { user: { id: caller.userId } }, ...HEADERS });

function setRecurrence(caller: Caller, id: string, body: unknown) {
  return inScope(caller.scope, caller.member, () =>
    createTaskRecurrenceSetRouteHandler(pool)({ params: { id }, body, ...taskContext(caller) }),
  );
}

async function startSeries(
  caller: Caller,
  properties: Record<string, unknown>,
): Promise<{ id: string; seriesId: string }> {
  const id = await createTask(caller, properties);
  const { item } = await setRecurrence(caller, id, { preset: "daily" });
  const seriesId = z.string().parse(item.properties.seriesId);
  return { id, seriesId };
}

function patchSeries(caller: Caller, seriesId: string, body: unknown) {
  return inScope(caller.scope, caller.member, () =>
    createTaskSeriesPatchRouteHandler(pool)({ params: { seriesId }, body, ...taskContext(caller) }),
  );
}

function materialize(caller: Caller, seriesId: string, date: string, body: unknown = {}) {
  return inScope(caller.scope, caller.member, () =>
    createTaskOccurrenceMaterializeRouteHandler(pool)({ params: { seriesId, date }, body, ...taskContext(caller) }),
  );
}

function duplicate(caller: Caller, id: string, body: unknown) {
  return inScope(caller.scope, caller.member, () =>
    createDuplicateCalendarItemRouteHandler(pool)({ params: { id }, body, ...taskContext(caller) }),
  );
}

const setPersonal = (caller: Caller, itemId: string, values: Record<string, unknown>) =>
  inScope(caller.scope, caller.member, () =>
    chokePoint.setPersonalValues({ itemId, values }, caller.userId, caller.userId, { writerKind: "user" }),
  );

const setStatus = (caller: Caller, itemId: string, status: "notDone" | "done") =>
  inScope(caller.scope, caller.member, () =>
    chokePoint.updateItem({ databaseId: caller.scope.tasksDatabaseId, itemId, propertiesPatch: { status } }),
  );

const complete = (caller: Caller, itemId: string) => setStatus(caller, itemId, "done");

/** Closes the missed occurrence as the nightly job does on `today`. */
const rollOver = (space: Space, itemId: string, today: string) =>
  inScope(space, null, () =>
    withTransaction(pool, (client) => closeMissedOccurrence(client, space.tasksDatabaseId, itemId, today)),
  );

/** Holds what `hold` locks until every contender, started one after another, waits for a lock; then lets all finish. */
async function whileHolding(
  space: Space,
  hold: (client: PoolClient) => Promise<unknown>,
  contenders: readonly (() => Promise<unknown>)[],
): Promise<void> {
  let holding: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    holding = resolve;
  });
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const holder = inScope(space, null, () =>
    withTransaction(pool, async (client) => {
      await hold(client);
      holding();
      await released;
    }),
  );
  await Promise.race([held, holder]);
  const running: Promise<unknown>[] = [];
  try {
    for (const contender of contenders) {
      running.push(contender());
      await vi.waitFor(async () => expect(await countBackendsWaitingForLock(adminPool)).toBe(running.length), {
        timeout: 20_000,
      });
    }
  } finally {
    release();
    await Promise.allSettled([holder, ...running]);
  }
  await Promise.all([holder, ...running]);
}

const timelineSchema = z.object({ items: z.array(z.looseObject({ kind: z.string() })) });

/** The Task entries of the caller's timeline of one day, which the device plans its reminders from. */
async function tasksOfDay(caller: Caller, day: string) {
  const { body } = await inScope(caller.scope, caller.member, () =>
    createCalendarTimelineRouteHandler(pool)({ req: { url: `/api/calendar/timeline?from=${day}&to=${day}` } }),
  );
  return timelineSchema.parse(body).items.filter((entry) => entry.kind === "task");
}

/** The open occurrence of a series. */
async function openOccurrenceId(scope: Scope, seriesId: string): Promise<string> {
  const { rows } = await adminPool.query<{ id: string }>(
    `SELECT id FROM items
      WHERE tenant_id = $1 AND properties->>'seriesId' = $2 AND properties->>'status' = 'notDone' AND deleted_at IS NULL
      ORDER BY properties->>'occurrenceDate' LIMIT 1`,
    [scope.tenantId, seriesId],
  );
  if (!rows[0]) throw new Error(`Series ${seriesId} has no open occurrence`);
  return rows[0].id;
}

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

describe("the task routes in a space", () => {
  it("sets, skips and clears a recurrence whose template holds no personal value", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const id = await createTask(editor, { name: "Stretch", date: "2026-12-07" });

    const set = await setRecurrence(editor, id, { preset: "daily" });
    expect(set.status).toBe(200);
    const seriesId = z.string().parse(set.item.properties.seriesId);
    expect(await storedTemplate(seriesId)).toEqual({
      name: "Stretch",
      timeFrom: null,
      timeTo: null,
      flagged: false,
      description: null,
    });

    const skipped = await inScope(space, space.editor, () =>
      createTaskRecurrenceSkipRouteHandler(pool)({ params: { id }, body: {}, ...taskContext(editor) }),
    );
    expect(skipped.item.properties).toMatchObject({ date: "2026-12-08", occurrenceDate: "2026-12-08" });
    expect(await readTask(editor, id)).toMatchObject({ date: "2026-12-08", seriesId });

    const cleared = await inScope(space, space.editor, () =>
      createTaskRecurrenceClearRouteHandler(pool)({ params: { id }, body: undefined, ...taskContext(editor) }),
    );
    expect(cleared.item.properties).toMatchObject({ seriesId: null, recurrence: null });
    expect(await readTask(editor, id)).toMatchObject({ seriesId: null, date: "2026-12-08" });
  });

  it("patches a series, and refuses a patch naming a personal property with nothing changed", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const { id, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });

    const patched = await patchSeries(editor, seriesId, { name: "Stretch hard", timeFrom: "08:00", flagged: true });
    expect(patched.body).toMatchObject({ seriesId, currentInstanceId: id });
    expect(await readTask(editor, id)).toMatchObject({ name: "Stretch hard", timeFrom: "08:00", flagged: true });
    const template = await storedTemplate(seriesId);
    expect(template).toEqual({
      name: "Stretch hard",
      timeFrom: "08:00",
      timeTo: null,
      flagged: true,
      description: null,
    });

    const before = await readTask(editor, id);
    for (const body of [{ notifications: true }, { name: "Renamed", alarm: true }]) {
      await expect(patchSeries(editor, seriesId, body)).rejects.toMatchObject({ code: "validation_failed" });
    }
    expect(await storedTemplate(seriesId)).toEqual(template);
    expect(await readTask(editor, id)).toEqual(before);
    expect(await memberValueCount(id)).toBe(0);
  });

  it("materializes an occurrence that holds no personal value", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const { seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });

    const created = await materialize(editor, seriesId, "2026-12-09");
    expect(created.status).toBe(201);
    expect(created.item.properties).toMatchObject({ seriesId, occurrenceDate: "2026-12-09", status: "notDone" });
    const stored = await storedProperties(created.item.id);
    expect(stored).not.toHaveProperty("notifications");
    expect(stored).not.toHaveProperty("alarm");

    const again = await materialize(editor, seriesId, "2026-12-09", { status: "done" });
    expect(again.status).toBe(200);
    expect(await readTask(editor, created.item.id)).toMatchObject({ status: "done" });
  });

  it("sets a day time on the chain of a task", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    // A task planned for a day before the server's today lands on today and keeps the planned day as its chain.
    const created = await inScope(space, space.editor, () =>
      chokePoint.createItem(
        { databaseId: space.tasksDatabaseId, properties: { name: "Chain", date: "2026-11-28", timeFrom: "18:00" } },
        editor.userId,
        editor.userId,
        { writerKind: "user" },
      ),
    );

    const response = await inScope(space, space.editor, () =>
      createTaskDayTimeRouteHandler(pool)({
        params: { id: created.id, day: "2026-11-29" },
        body: { timeFrom: "09:00", timeTo: "10:00" },
        ...taskContext(editor),
      }),
    );
    expect(response.body).toEqual({ taskId: created.id, day: "2026-11-29", timeFrom: "09:00", timeTo: "10:00" });
    const trail = readTrail((await readTask(editor, created.id)).sinceTime);
    expect(timeForDay(trail, "2026-11-29")).toEqual({ from: "09:00", to: "10:00" });
    expect(timeForDay(trail, "2026-11-28")).toEqual({ from: "18:00", to: null });
  });

  it("adds, completes in and removes a host event, and clears them all", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const taskId = await createTask(editor, { name: "Hosted", date: "2026-12-07" });
    const eventId = await createEvent(editor, { name: "Host", date: "2026-12-07" });
    const hostEvents = (taskId: string, eventId: string) => ({ params: { id: taskId, eventId }, body: {} });

    const put = await inScope(space, space.editor, () =>
      createTaskHostEventPutRouteHandler(pool)({ ...hostEvents(taskId, eventId), ...taskContext(editor) }),
    );
    expect(put.body).toMatchObject({ taskId, hostEvents: [{ eventId }] });

    const completed = await inScope(space, space.editor, () =>
      createTaskCompleteInEventRouteHandler(pool)({ ...hostEvents(taskId, eventId), ...taskContext(editor) }),
    );
    expect(completed.body).toMatchObject({ eventId });
    expect(await readTask(editor, taskId)).toMatchObject({ status: "done" });

    const removed = await inScope(space, space.editor, () =>
      createTaskHostEventRemoveRouteHandler(pool)({ ...hostEvents(taskId, eventId), ...taskContext(editor) }),
    );
    expect(removed.body).toEqual({ taskId, hostEvents: [] });

    const other = await createTask(editor, { name: "Hosted again", date: "2026-12-07" });
    await inScope(space, space.editor, () =>
      createTaskHostEventPutRouteHandler(pool)({ ...hostEvents(other, eventId), ...taskContext(editor) }),
    );
    const cleared = await inScope(space, space.editor, () =>
      createTaskHostEventsClearRouteHandler(pool)({
        params: { id: other },
        body: { date: "2026-12-14", timeFrom: "09:00" },
        ...taskContext(editor),
      }),
    );
    expect(cleared.body).toEqual({ taskId: other, hostEvents: [] });
    expect(await readTask(editor, other)).toMatchObject({ date: "2026-12-14", timeFrom: "09:00" });
  });
});

describe("the event series routes in a space", () => {
  it("materializes an occurrence, splits the series and ends it", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const seriesId = await createEvent(editor, {
      name: "Standup",
      date: "2026-12-07",
      timeFrom: "09:00",
      timeTo: "09:30",
      recurrence: WEEKDAYS,
    });

    const occurrence = await inScope(space, space.editor, () =>
      createMaterializeEventOccurrenceRouteHandler(pool)({
        params: { seriesId, date: "2026-12-09" },
        identity: { user: { id: editor.userId } },
      }),
    );
    expect(occurrence.status).toBe(201);
    const stored = await inScope(space, space.editor, () =>
      chokePoint.getItem(space.eventsDatabaseId, occurrence.item.id),
    );
    expect(stored?.properties).toMatchObject({ name: "Standup", date: "2026-12-09", seriesId });

    const split = await inScope(space, space.editor, () =>
      createSplitEventSeriesRouteHandler(pool)({
        params: { seriesId },
        body: { from: "2026-12-16" },
        ...taskContext(editor),
      }),
    );
    expect(split.status).toBe(201);
    expect(split.item.id).not.toBe(seriesId);
    const first = await inScope(space, space.editor, () => chokePoint.getItem(space.eventsDatabaseId, seriesId));
    expect(first?.properties.recurrenceEnd).toBe("2026-12-15");

    const ended = await inScope(space, space.editor, () =>
      createEndEventSeriesRouteHandler(pool)({
        params: { seriesId },
        body: { from: "2026-12-10" },
        identity: { user: { id: editor.userId } },
      }),
    );
    expect(ended.body).toEqual({ ended: true });
    const last = await inScope(space, space.editor, () => chokePoint.getItem(space.eventsDatabaseId, seriesId));
    expect(last?.properties.recurrenceEnd).toBe("2026-12-09");
  });
});

describe("a duplicate in a space", () => {
  it("copies an event and a task with no personal value", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const eventId = await createEvent(editor, { name: "Lunch", date: "2026-12-07", timeFrom: "12:00" });
    const { id: taskId, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });
    await setPersonal(editor, taskId, { notifications: true, alarm: true, privateNote: "mine" });

    const eventCopy = await duplicate(editor, eventId, { date: "2026-12-14", timeFrom: "12:00" });
    expect(eventCopy.status).toBe(201);
    expect(eventCopy.item.properties).toMatchObject({ name: "Lunch", date: "2026-12-14", timeFrom: "12:00" });

    const taskCopy = await duplicate(editor, taskId, { date: "2026-12-14" });
    expect(taskCopy.status).toBe(201);
    const copySeriesId = z.string().parse((await readTask(editor, taskCopy.item.id)).seriesId);
    expect(copySeriesId).not.toBe(seriesId);
    const stored = await storedProperties(taskCopy.item.id);
    expect(stored).toMatchObject({ name: "Stretch", date: "2026-12-14" });
    expect(stored).not.toHaveProperty("notifications");
    expect(stored).not.toHaveProperty("alarm");
    expect(await storedTemplate(copySeriesId)).toEqual({
      name: "Stretch",
      timeFrom: null,
      timeTo: null,
      flagged: false,
      description: null,
    });
    expect(await memberValueCount(taskCopy.item.id)).toBe(0);
    expect(await memberValueCount(taskId)).toBe(3);
  });
});

describe("a series that moves to another task in a space", () => {
  it("gives the new task each member's values of the previous one when the task is completed", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const viewer = asMember(space, space.viewer);
    const { id, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });
    await setPersonal(editor, id, { notifications: true, alarm: true, privateNote: "editor's note" });
    await setPersonal(viewer, id, { notifications: true });

    await complete(editor, id);

    const next = await openOccurrenceId(space, seriesId);
    expect(next).not.toBe(id);
    expect(await readTask(editor, next)).toMatchObject({
      date: "2026-12-08",
      notifications: true,
      alarm: true,
      privateNote: "editor's note",
    });
    const viewed = await readTask(viewer, next);
    expect(viewed.notifications).toBe(true);
    expect(viewed.alarm).not.toBe(true);
    expect(viewed).not.toHaveProperty("privateNote");
    expect(await readTask(asMember(space, space.owner), next)).not.toMatchObject({ notifications: true });
    expect(await memberValueCount(next)).toBe(4);
    expect(await memberValueCount(id)).toBe(4);
    const stored = await storedProperties(next);
    expect(stored).not.toHaveProperty("notifications");
  });

  it("keeps what a member set on an open occurrence the series moves onto", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const viewer = asMember(space, space.viewer);
    const { id, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });
    const stored = await materialize(editor, seriesId, "2026-12-08");
    await setPersonal(editor, id, { notifications: true, alarm: true });
    await setPersonal(viewer, id, { notifications: true, alarm: true });
    await setPersonal(viewer, stored.item.id, { notifications: false });

    await complete(editor, id);

    expect(await openOccurrenceId(space, seriesId)).toBe(stored.item.id);
    expect(await readTask(editor, stored.item.id)).toMatchObject({ notifications: true, alarm: true });
    const viewed = await readTask(viewer, stored.item.id);
    expect(viewed.notifications).toBe(false);
    expect(viewed.alarm).toBe(true);
  });

  it("gives the new task each member's values of the previous one at the nightly rollover", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const viewer = asMember(space, space.viewer);
    const { id, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });
    await setPersonal(editor, id, { notifications: true });
    await setPersonal(viewer, id, { alarm: true });

    await rollOver(space, id, "2026-12-10");

    const next = await openOccurrenceId(space, seriesId);
    expect(next).not.toBe(id);
    expect(await readTask(editor, next)).toMatchObject({ date: "2026-12-10", notifications: true });
    expect(await readTask(viewer, next)).toMatchObject({ date: "2026-12-10", alarm: true });
    expect(await memberValueCount(next)).toBe(2);
    expect(await storedProperties(id)).toMatchObject({ status: "missed" });
  });
});

describe("an occurrence stored while the series stays on another task in a space", () => {
  const PERSONAL_KEYS = ["notifications", "alarm", "timelineVisibility", "privateNote", "manualOrder"];
  const EDITORS = { notifications: true, privateNote: "editor's note", manualOrder: 3 };
  const VIEWERS = { alarm: true, privateNote: "viewer's note", timelineVisibility: "shown" };

  const personalOf = (properties: Record<string, unknown>) =>
    Object.fromEntries(PERSONAL_KEYS.flatMap((key) => (key in properties ? [[key, properties[key]]] : [])));

  /** What the item gives each member, and that its shared row holds none of it. */
  async function expectMembersValues(space: Space, itemId: string): Promise<void> {
    const read = async (member: Member) => personalOf(await readTask(asMember(space, member), itemId));
    expect(await read(space.editor)).toEqual(EDITORS);
    expect(await read(space.viewer)).toEqual(VIEWERS);
    expect(await read(space.owner)).toEqual({});
    expect(personalOf(await storedProperties(itemId))).toEqual({});
    expect(await memberValueCount(itemId)).toBe(6);
  }

  async function seriesWithValues(space: Space): Promise<{ id: string; seriesId: string }> {
    const series = await startSeries(asMember(space, space.editor), { name: "Stretch", date: "2026-12-07" });
    await setPersonal(asMember(space, space.editor), series.id, EDITORS);
    await setPersonal(asMember(space, space.viewer), series.id, VIEWERS);
    return series;
  }

  it.each([
    ["an empty body", {}],
    ["a new time", { timeFrom: "10:00" }],
  ])("has each member's own values when the materialize route stores it with %s", async (_with, body) => {
    const space = await newSpace();
    const { id, seriesId } = await seriesWithValues(space);

    const { status, item } = await materialize(asMember(space, space.editor), seriesId, "2026-12-09", body);

    expect(status).toBe(201);
    expect(await storedProperties(item.id)).toMatchObject({ date: "2026-12-09", ...body });
    expect(await currentTaskId(seriesId)).toBe(id);
    await expectMembersValues(space, item.id);
    await expectMembersValues(space, id);
  });

  it("stays in the day of a viewer who showed the task there, with their reminder and at its new time", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const viewer = asMember(space, space.viewer);
    const { id, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07", timeFrom: "08:00" });
    await setPersonal(viewer, id, { notifications: true, alarm: true, timelineVisibility: "shown" });
    const reminder = { notifications: true, alarm: true };
    expect(await tasksOfDay(viewer, "2026-12-09")).toMatchObject([{ timeFrom: "08:00", ...reminder }]);

    const { item } = await materialize(editor, seriesId, "2026-12-09", { timeFrom: "10:00" });

    const shown = await tasksOfDay(viewer, "2026-12-09");
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ id: item.id, timeFrom: "10:00", ...reminder });
    // The editor neither showed the task in their day nor is assigned to it.
    expect(await tasksOfDay(editor, "2026-12-09")).toEqual([]);
  });

  it.each([
    ["missed", (space: Space, id: string) => rollOver(space, id, "2026-12-08"), false],
    ["done", (space: Space, id: string) => complete(asMember(space, space.editor), id), true],
  ] as const)("keeps the values after the occurrence before it is %s", async (status, close, moves) => {
    const space = await newSpace();
    const { id, seriesId } = await seriesWithValues(space);
    const { item } = await materialize(asMember(space, space.editor), seriesId, "2026-12-08", { timeFrom: "10:00" });

    await close(space, id);

    expect(await storedProperties(id)).toMatchObject({ status });
    expect(await currentTaskId(seriesId)).toBe(moves ? item.id : id);
    await expectMembersValues(space, item.id);
  });

  it("keeps what a member set or cleared on it when the route is called again for the day", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const viewer = asMember(space, space.viewer);
    const { seriesId } = await seriesWithValues(space);
    const { item } = await materialize(editor, seriesId, "2026-12-09");
    await setPersonal(viewer, item.id, { alarm: false, privateNote: null });

    const again = await materialize(editor, seriesId, "2026-12-09", { timeFrom: "10:00" });

    expect(again).toMatchObject({ status: 200, item: { id: item.id } });
    const viewed = await readTask(viewer, item.id);
    expect(viewed).toMatchObject({ alarm: false, timelineVisibility: "shown", timeFrom: "10:00" });
    expect(viewed).not.toHaveProperty("privateNote");
    expect(await readTask(editor, item.id)).toMatchObject(EDITORS);
  });

  it("has the values of the series' current task when a rollover stores it and the series stays on a later task", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const { id, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });
    const patch = (propertiesPatch: Record<string, unknown>) =>
      inScope(space, space.editor, () =>
        chokePoint.updateItem({ databaseId: space.tasksDatabaseId, itemId: id, propertiesPatch }),
      );
    // Moved to the 10th and completed there, it takes the series to the 11th; then it is opened again.
    await patch({ date: "2026-12-10" });
    await patch({ status: "done" });
    await patch({ status: "notDone" });
    const current = await currentTaskId(seriesId);
    expect(await storedProperties(current)).toMatchObject({ occurrenceDate: "2026-12-11" });
    await setPersonal(editor, id, { privateNote: "of the reopened task" });
    await setPersonal(editor, current, EDITORS);
    await setPersonal(asMember(space, space.viewer), current, VIEWERS);

    await rollOver(space, id, "2026-12-09");

    expect(await storedProperties(id)).toMatchObject({ status: "missed" });
    expect(await currentTaskId(seriesId)).toBe(current);
    const created = await openOccurrenceId(space, seriesId);
    expect(await storedProperties(created)).toMatchObject({ occurrenceDate: "2026-12-09", date: "2026-12-09" });
    await expectMembersValues(space, created);
  });
});

describe("a member's change of their values of a series' task in a space", () => {
  const BEFORE = { notifications: true, alarm: true, timelineVisibility: "shown", privateNote: "before" };
  const AFTER = { notifications: false, alarm: null, timelineVisibility: "hidden", privateNote: "after" };

  /** A series on the 7th with the viewer's note, and an open day after it whose rollover moves the series off the 7th. */
  async function seriesWithDayToClose() {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const viewer = asMember(space, space.viewer);
    const { id, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });
    await setPersonal(viewer, id, { privateNote: "before" });
    const { item } = await materialize(editor, seriesId, "2026-12-08");
    return { space, viewer, id, seriesId, closed: item.id };
  }

  it("reaches a day stored before it, and holds for the rest of the series once that day is the current one", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const viewer = asMember(space, space.viewer);
    const { id, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });
    await setPersonal(viewer, id, BEFORE);
    await setPersonal(editor, id, BEFORE);
    const { item } = await materialize(editor, seriesId, "2026-12-08", { timeFrom: "10:00" });

    await setPersonal(viewer, id, AFTER);

    const { alarm: _cleared, ...changed } = AFTER;
    const expectChanged = async (taskId: string) => {
      const viewed = await readTask(viewer, taskId);
      expect(viewed).toMatchObject(changed);
      expect(viewed).not.toHaveProperty("alarm");
      expect(await readTask(editor, taskId)).toMatchObject(BEFORE);
    };
    await expectChanged(item.id);
    await complete(editor, id);
    expect(await currentTaskId(seriesId)).toBe(item.id);
    await expectChanged(item.id);
    expect(await tasksOfDay(viewer, "2026-12-11")).toEqual([]);
    expect(await tasksOfDay(editor, "2026-12-11")).toMatchObject([{ notifications: true, alarm: true }]);
    await complete(editor, item.id);
    await expectChanged(await currentTaskId(seriesId));
  });

  it("reaches a day that was closed ahead and is opened again", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const viewer = asMember(space, space.viewer);
    const { id, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });
    await setPersonal(viewer, id, BEFORE);
    const { item } = await materialize(editor, seriesId, "2026-12-08", { status: "done" });

    await setPersonal(viewer, id, AFTER);
    await setStatus(editor, item.id, "notDone");
    await complete(editor, id);

    expect(await currentTaskId(seriesId)).toBe(item.id);
    const viewed = await readTask(viewer, item.id);
    expect(viewed).toMatchObject({ notifications: false, timelineVisibility: "hidden", privateNote: "after" });
    expect(viewed).not.toHaveProperty("alarm");
  });

  it("leaves a day where the member set another value, a closed day before it and the days of another series", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const { id: closed, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });
    const other = await startSeries(editor, { name: "Read", date: "2026-12-07" });
    for (const task of [closed, other.id]) {
      await setPersonal(editor, task, { notifications: true, privateNote: "before" });
    }
    await complete(editor, closed);
    const id = await currentTaskId(seriesId);
    const own = (await materialize(editor, seriesId, "2026-12-09")).item.id;
    await setPersonal(editor, own, { privateNote: "of this day" });
    const elsewhere = (await materialize(editor, other.seriesId, "2026-12-09")).item.id;

    await setPersonal(editor, id, { notifications: false, privateNote: "after" });

    expect(await readTask(editor, own)).toMatchObject({ notifications: false, privateNote: "of this day" });
    for (const task of [closed, elsewhere, other.id]) {
      expect(await readTask(editor, task)).toMatchObject({ notifications: true, privateNote: "before" });
    }
  });

  it("stays on the one day when the member changes a stored occurrence that is not the series' current task", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const { id, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });
    await setPersonal(editor, id, { notifications: true });
    const [first, second] = [
      (await materialize(editor, seriesId, "2026-12-09")).item.id,
      (await materialize(editor, seriesId, "2026-12-10")).item.id,
    ];

    await setPersonal(editor, first, { notifications: false });

    expect(await readTask(editor, first)).toMatchObject({ notifications: false });
    for (const task of [id, second]) expect(await readTask(editor, task)).toMatchObject({ notifications: true });
  });

  it("reaches a day that is being stored while the member writes", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const viewer = asMember(space, space.viewer);
    const { id, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });
    await setPersonal(viewer, id, { privateNote: "before" });

    let stored = "";
    // The route waits for the series row first, then the member's write.
    await whileHolding(space, (client) => getTaskRecurrenceBySeriesId(client, seriesId, true), [
      async () => {
        stored = (await materialize(editor, seriesId, "2026-12-09")).item.id;
      },
      () => setPersonal(viewer, id, { privateNote: "after" }),
    ]);

    expect(await readTask(viewer, stored)).toMatchObject({ privateNote: "after" });
  });

  it("holds off a rollover that would move the series while the member writes, and is copied by its next run", async () => {
    const { space, viewer, id, seriesId, closed } = await seriesWithDayToClose();

    let reading: () => void = () => undefined;
    const read = new Promise<void>((resolve) => {
      reading = resolve;
    });
    let goOn: () => void = () => undefined;
    const rolledOver = new Promise<void>((resolve) => {
      goOn = resolve;
    });
    const writing = inScope(viewer.scope, viewer.member, () =>
      withTransaction(pool, async (client) => {
        // The write's own first lock: it has read the task and not yet reached the other occurrences.
        await lockItemForShare(client, space.tasksDatabaseId, id);
        reading();
        await rolledOver;
        await setPersonalValuesWithClient(client, { itemId: id, values: { privateNote: "after" } });
      }),
    );
    await Promise.race([read, writing]);
    try {
      await expect(rollOver(space, closed, "2026-12-10")).rejects.toMatchObject({ code: "55P03" });
    } finally {
      goOn();
      await writing;
    }
    expect(await currentTaskId(seriesId)).toBe(id);
    expect(await storedProperties(closed)).toMatchObject({ status: "notDone" });

    await rollOver(space, closed, "2026-12-10");
    const current = await currentTaskId(seriesId);
    expect([id, closed]).not.toContain(current);
    expect(await readTask(viewer, current)).toMatchObject({ privateNote: "after" });
  });

  it("waits for a rollover that moves the series and then changes the task the series has left", async () => {
    const { space, viewer, id, seriesId, closed } = await seriesWithDayToClose();

    await whileHolding(space, (client) => closeMissedOccurrence(client, space.tasksDatabaseId, closed, "2026-12-10"), [
      () => setPersonal(viewer, id, { privateNote: "after" }),
    ]);

    const current = await currentTaskId(seriesId);
    expect([id, closed]).not.toContain(current);
    expect(await readTask(viewer, id)).toMatchObject({ privateNote: "after" });
    expect(await readTask(viewer, current)).toMatchObject({ privateNote: "before" });
  });

  it("goes through for two members who write at once", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const viewer = asMember(space, space.viewer);
    const { id, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });
    const { item } = await materialize(editor, seriesId, "2026-12-09");

    await whileHolding(space, (client) => lockItemById(client, space.tasksDatabaseId, item.id), [
      () => setPersonal(editor, id, { privateNote: "editor's" }),
      () => setPersonal(viewer, id, { privateNote: "viewer's" }),
    ]);

    expect(await readTask(editor, item.id)).toMatchObject({ privateNote: "editor's" });
    expect(await readTask(viewer, item.id)).toMatchObject({ privateNote: "viewer's" });
  });
});

describe("the same calls in a personal tenant", () => {
  it("keep notifications and alarm in the template, the occurrences and the duplicates", async () => {
    const { scope, userId } = await newPersonalTenant();
    const caller: Caller = { scope, member: null, userId };
    const { id, seriesId } = await startSeries(caller, {
      name: "Stretch",
      date: "2026-12-07",
      notifications: true,
      alarm: true,
    });
    expect(await storedTemplate(seriesId)).toEqual({
      name: "Stretch",
      timeFrom: null,
      timeTo: null,
      notifications: true,
      alarm: true,
      flagged: false,
      description: null,
    });

    await patchSeries(caller, seriesId, { notifications: false });
    expect(await storedTemplate(seriesId)).toMatchObject({ notifications: false, alarm: true });
    expect(await readTask(caller, id)).toMatchObject({ notifications: false, alarm: true });

    const created = await materialize(caller, seriesId, "2026-12-09");
    expect(created.item.properties).toMatchObject({ notifications: false, alarm: true });
    expect(await memberValueCount(created.item.id)).toBe(0);

    const copy = await duplicate(caller, id, { date: "2026-12-14" });
    expect(copy.item.properties).toMatchObject({ date: "2026-12-14", notifications: false, alarm: true });
    const copySeriesId = z.string().parse(copy.item.properties.seriesId);
    expect(await storedTemplate(copySeriesId)).toMatchObject({ notifications: false, alarm: true });

    await complete(caller, id);
    const next = await openOccurrenceId(scope, seriesId);
    expect(await readTask(caller, next)).toMatchObject({ notifications: false, alarm: true });
    expect(await memberValueCount(next)).toBe(0);
  });
});
