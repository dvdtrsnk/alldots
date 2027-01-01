import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runAsSystem, runInSpace, runInTenant, type SpaceMemberRole } from "@alldots/shared";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { createCalendarAgendaRouteHandler } from "../calendar/agendaRouteHandler.js";
import { createCalendarTimelineRouteHandler } from "../calendar/timelineRouteHandler.js";
import { EVENTS_MODULE_ID, TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { createTaskRecurrenceSetRouteHandler } from "../tasks/taskRecurrenceRoutes.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { createSeededSpace } from "../testSupport/spaceFixtures.js";

// A space's timeline and agenda as each member reads them: the member's own values on every entry, and the member's
// own day of Tasks and Events.

pinServerDay("2026-12-01");

interface Member {
  userId: string;
  role: SpaceMemberRole;
}

interface Scope {
  tenantId: string;
  tasksDatabaseId: string;
  eventsDatabaseId: string;
}

/** A request as `member`, or as the owner of a personal tenant. */
interface Caller {
  scope: Scope;
  member: Member | null;
  userId: string;
}

interface Space {
  scope: Scope;
  owner: Caller;
  editor: Caller;
  viewer: Caller;
}

const FROM = "2026-12-02";
const TO = "2026-12-08";

const entrySchema = z.looseObject({
  id: z.string(),
  kind: z.string(),
  title: z.string().optional(),
  taskId: z.string().optional(),
  alertMinutes: z.number().nullable().optional(),
  travelMinutes: z.number().nullable().optional(),
  notifications: z.boolean().optional(),
  alarm: z.boolean().optional(),
});
const timelineSchema = z.object({ items: z.array(entrySchema) });
type Entry = z.infer<typeof entrySchema>;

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

async function scopeOf(tenantId: string): Promise<Scope> {
  const databaseId = async (moduleId: string): Promise<string> => {
    const database = await runInTenant(tenantId, () =>
      withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId)),
    );
    if (!database) throw new Error(`The tenant has no ${moduleId} database`);
    return database.id;
  };
  return {
    tenantId,
    tasksDatabaseId: await databaseId(TASKS_MODULE_ID),
    eventsDatabaseId: await databaseId(EVENTS_MODULE_ID),
  };
}

async function newSpace(): Promise<Space> {
  const ownerId = (await newUser()).userId;
  const editorId = (await newUser()).userId;
  const viewerId = (await newUser()).userId;
  const tenantId = await createSeededSpace(pool, { ownerUserId: ownerId, name: "Shared" });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      await activateMembership(client, tenantId, editorId, "editor");
      await activateMembership(client, tenantId, viewerId, "viewer");
    }),
  );
  const scope = await scopeOf(tenantId);
  const caller = (userId: string, role: SpaceMemberRole): Caller => ({ scope, member: { userId, role }, userId });
  return {
    scope,
    owner: caller(ownerId, "owner"),
    editor: caller(editorId, "editor"),
    viewer: caller(viewerId, "viewer"),
  };
}

async function newPersonalCaller(): Promise<Caller> {
  const { userId, tenantId } = await newUser();
  return { scope: await scopeOf(tenantId), member: null, userId };
}

function inScope<T>(caller: Caller, fn: () => Promise<T>): Promise<T> {
  return caller.member === null
    ? runInTenant(caller.scope.tenantId, fn)
    : runInSpace(caller.scope.tenantId, { userId: caller.member.userId, role: caller.member.role }, fn);
}

async function createTask(caller: Caller, properties: Record<string, unknown>): Promise<string> {
  const created = await inScope(caller, () =>
    chokePoint.createItem({ databaseId: caller.scope.tasksDatabaseId, properties }),
  );
  return created.id;
}

async function createEvent(caller: Caller, properties: Record<string, unknown>): Promise<string> {
  const created = await inScope(caller, () =>
    chokePoint.createItem({ databaseId: caller.scope.eventsDatabaseId, properties }),
  );
  return created.id;
}

const setPersonal = (caller: Caller, itemId: string, values: Record<string, unknown>) =>
  inScope(caller, () =>
    chokePoint.setPersonalValues({ itemId, values }, caller.userId, caller.userId, { writerKind: "user" }),
  );

const setVisibility = (caller: Caller, itemId: string, value: "shown" | "hidden") =>
  setPersonal(caller, itemId, { timelineVisibility: value });

async function repeatDaily(caller: Caller, id: string): Promise<string> {
  const { item } = await inScope(caller, () =>
    createTaskRecurrenceSetRouteHandler(pool)({
      params: { id },
      body: { preset: "daily" },
      identity: { user: { id: caller.userId } },
    }),
  );
  return z.string().parse(item.properties.seriesId);
}

async function readTimeline(caller: Caller, from = FROM): Promise<Entry[]> {
  const answer = await inScope(caller, () =>
    createCalendarTimelineRouteHandler(pool)({ req: { url: `/api/calendar/timeline?from=${from}&to=${TO}` } }),
  );
  expect(answer.status).toBe(200);
  return timelineSchema.parse(answer.body).items;
}

async function readAgenda(caller: Caller): Promise<Entry[]> {
  const answer = await inScope(caller, () =>
    createCalendarAgendaRouteHandler(pool)({
      req: { url: `/api/calendar/agenda?from=${FROM}&direction=forward&limit=200` },
    }),
  );
  expect(answer.status).toBe(200);
  return timelineSchema.parse({ items: answer.body.items }).items;
}

const stored = (entries: Entry[]): Entry[] =>
  entries.filter((entry) => entry.kind === "event" || entry.kind === "task");

/** The titles of the Events and Tasks of the member's own day, in the timeline's order. */
async function dayOf(caller: Caller): Promise<string[]> {
  return stored(await readTimeline(caller)).map((entry) => entry.title ?? "");
}

async function entryOf(caller: Caller, title: string): Promise<Entry> {
  const entry = stored(await readTimeline(caller)).find((candidate) => candidate.title === title);
  if (!entry) throw new Error(`${title} is not in the timeline`);
  return entry;
}

async function storedPropertyKeys(databaseId: string): Promise<string[]> {
  const { rows } = await adminPool.query<{ key: string }>("SELECT key FROM properties WHERE database_id = $1", [
    databaseId,
  ]);
  return rows.map((row) => row.key);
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

describe("the tasks of a member's day in a space", () => {
  it("holds a task assigned to the member and not one assigned to another member", async () => {
    const { owner, editor } = await newSpace();
    await createTask(owner, { name: "Mine", date: "2026-12-03", assignees: [owner.userId] });
    await createTask(owner, { name: "Theirs", date: "2026-12-03", assignees: [editor.userId] });
    await createTask(owner, { name: "Nobody's", date: "2026-12-03", assignees: [] });

    expect(await dayOf(owner)).toEqual(["Mine", "Nobody's"]);
    expect(await dayOf(editor)).toEqual(["Nobody's", "Theirs"]);
  });

  it.each([
    { visibility: undefined, held: ["nobody", "member", "both"] },
    { visibility: "shown" as const, held: ["nobody", "member", "both", "other"] },
    { visibility: "hidden" as const, held: [] },
  ])(
    "holds the stored task, the trace and the virtual occurrence of $held with the member's visibility $visibility",
    async ({ visibility, held }) => {
      const { owner: member, editor: other } = await newSpace();
      /** The name of each moved task, by its id: a trace carries no title of its own. */
      const movedNames = new Map<string, string>();
      const assignees = {
        nobody: [],
        member: [member.userId],
        both: [member.userId, other.userId],
        other: [other.userId],
      };
      for (const [name, ids] of Object.entries(assignees)) {
        const task = await createTask(member, { name: `${name} stored`, date: "2026-12-03", assignees: ids });
        // Planned before today and moved ahead, so the days behind it show its trace.
        const moved = await createTask(member, { name: `${name} trace`, date: "2026-11-28", assignees: ids });
        movedNames.set(moved, `${name} trace`);
        await inScope(member, () =>
          chokePoint.updateItem({
            databaseId: member.scope.tasksDatabaseId,
            itemId: moved,
            propertiesPatch: { date: "2026-12-07" },
          }),
        );
        const repeating = await createTask(member, { name: `${name} virtual`, date: "2026-12-02", assignees: ids });
        await repeatDaily(member, repeating);
        if (visibility) {
          for (const id of [task, moved, repeating]) await setVisibility(member, id, visibility);
        }
      }
      await createEvent(other, { name: "Dinner", date: "2026-12-03", timeFrom: "19:00" });

      const forms = (entries: Entry[]): string[] =>
        [
          ...new Set(
            entries.flatMap((entry) => {
              if (entry.kind === "trace") return [`${movedNames.get(entry.taskId ?? "")} as trace`];
              if (entry.kind !== "task") return [];
              return [`${entry.title} as ${entry.id.includes("@") ? "occurrence" : "item"}`];
            }),
          ),
        ].sort();
      const formsOf = (names: readonly string[]): string[] =>
        names
          .flatMap((name) => [
            `${name} stored as item`,
            `${name} trace as item`,
            `${name} trace as trace`,
            `${name} virtual as item`,
            `${name} virtual as occurrence`,
          ])
          .sort();

      const past = "2026-11-28";
      expect(forms(await readTimeline(member, past))).toEqual(formsOf(held));
      // The agenda starts today, so it holds no trace of the days behind.
      expect(forms(await readAgenda(member))).toEqual(formsOf(held).filter((form) => !form.endsWith(" as trace")));
      expect(forms(await readTimeline(other, past))).toEqual(formsOf(["nobody", "both", "other"]));
      expect(await dayOf(member)).toContain("Dinner");
      expect(await dayOf(other)).toContain("Dinner");
    },
  );

  it("gives a reminder to whose task it is, with that member's own value, and follows a new assignment", async () => {
    const { owner, editor } = await newSpace();
    const theirs = await createTask(owner, {
      name: "Theirs",
      date: "2026-12-03",
      timeFrom: "10:00",
      assignees: [owner.userId],
    });
    const nobodys = await createTask(owner, {
      name: "Nobody's",
      date: "2026-12-04",
      timeFrom: "10:00",
      assignees: [],
    });
    for (const caller of [owner, editor]) {
      for (const id of [theirs, nobodys]) await setPersonal(caller, id, { notifications: true, alarm: true });
    }
    await setPersonal(editor, theirs, { alarm: false });
    const reminders = async (caller: Caller) =>
      stored(await readTimeline(caller)).map((entry) => [entry.title, entry.notifications, entry.alarm]);
    const nobodysReminder = ["Nobody's", true, true];

    expect(await reminders(owner)).toEqual([["Theirs", true, true], nobodysReminder]);
    expect(await reminders(editor)).toEqual([nobodysReminder]);

    await inScope(owner, () =>
      chokePoint.updateItem({
        databaseId: owner.scope.tasksDatabaseId,
        itemId: theirs,
        propertiesPatch: { assignees: [editor.userId] },
      }),
    );
    expect(await reminders(owner)).toEqual([nobodysReminder]);
    expect(await reminders(editor)).toEqual([["Theirs", true, false], nobodysReminder]);
  });

  it("lets a member switch a task on, and an assigned task off, in their own day only", async () => {
    const { owner, editor } = await newSpace();
    const both = await createTask(owner, {
      name: "Both",
      date: "2026-12-03",
      assignees: [owner.userId, editor.userId],
    });
    const mine = await createTask(owner, { name: "Mine", date: "2026-12-04", assignees: [owner.userId] });
    expect(await dayOf(editor)).toEqual(["Both"]);

    await setVisibility(editor, mine, "shown");
    expect(await dayOf(editor)).toEqual(["Both", "Mine"]);
    expect(await dayOf(owner)).toEqual(["Both", "Mine"]);

    await setVisibility(owner, both, "hidden");
    expect(await dayOf(owner)).toEqual(["Mine"]);
    expect(await dayOf(editor)).toEqual(["Both", "Mine"]);

    await setVisibility(owner, both, "shown");
    expect(await dayOf(owner)).toEqual(["Both", "Mine"]);
  });

  it("follows the series' task for the entries of a recurring task", async () => {
    const { owner, editor } = await newSpace();
    const id = await createTask(owner, { name: "Stretch", date: "2026-12-02", assignees: [owner.userId] });
    const seriesId = await repeatDaily(owner, id);
    await setPersonal(owner, id, { notifications: true, alarm: true });

    const ownEntries = stored(await readTimeline(owner));
    expect(ownEntries.map((entry) => entry.id)).toEqual([
      id,
      ...["03", "04", "05", "06", "07", "08"].map((day) => `${seriesId}@2026-12-${day}`),
    ]);
    expect(ownEntries.map((entry) => [entry.notifications, entry.alarm])).toEqual(ownEntries.map(() => [true, true]));
    expect(await dayOf(editor)).toEqual([]);

    await setVisibility(editor, id, "shown");
    await setPersonal(editor, id, { notifications: true });
    const editorEntries = stored(await readTimeline(editor));
    expect(editorEntries).toHaveLength(7);
    expect(editorEntries.map((entry) => [entry.notifications, entry.alarm])).toEqual(
      editorEntries.map(() => [true, false]),
    );
    expect(stored(await readTimeline(owner)).map((entry) => entry.alarm)).toEqual(ownEntries.map(() => true));

    await setVisibility(owner, id, "hidden");
    expect(await dayOf(owner)).toEqual([]);
    expect(stored(await readTimeline(editor))).toHaveLength(7);
  });
});

describe("the events of a member's day in a space", () => {
  it("holds every event until a member hides it, and the event and its occurrences leave that member's day only", async () => {
    const { owner, editor } = await newSpace();
    const single = await createEvent(owner, { name: "Dinner", date: "2026-12-03", timeFrom: "19:00" });
    const series = await createEvent(owner, {
      name: "Standup",
      date: "2026-12-02",
      timeFrom: "09:00",
      timeTo: "09:30",
      recurrence: { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri"] },
    });
    const everyone = ["Standup", "Standup", "Dinner", "Standup", "Standup", "Standup"];
    expect(await dayOf(owner)).toEqual(everyone);
    expect(await dayOf(editor)).toEqual(everyone);

    await setVisibility(owner, single, "hidden");
    await setVisibility(editor, series, "hidden");
    expect(await dayOf(owner)).toEqual(["Standup", "Standup", "Standup", "Standup", "Standup"]);
    expect(await dayOf(editor)).toEqual(["Dinner"]);

    await setVisibility(editor, series, "shown");
    expect(await dayOf(editor)).toEqual(everyone);
  });
});

describe("the reminders of an entry in a space", () => {
  it("are the requesting member's own", async () => {
    const { owner, editor } = await newSpace();
    const event = await createEvent(owner, { name: "Dinner", date: "2026-12-03", timeFrom: "19:00" });
    const task = await createTask(owner, {
      name: "Call",
      date: "2026-12-03",
      timeFrom: "10:00",
      assignees: [owner.userId, editor.userId],
    });
    await setPersonal(owner, event, { alertMinutes: 10, travelMinutes: 20 });
    await setPersonal(editor, event, { alertMinutes: 30 });
    await setPersonal(owner, task, { notifications: true, alarm: true });
    await setPersonal(editor, task, { notifications: true });

    expect(await entryOf(owner, "Dinner")).toMatchObject({ alertMinutes: 10, travelMinutes: 20 });
    expect(await entryOf(editor, "Dinner")).toMatchObject({ alertMinutes: 30, travelMinutes: null });
    expect(await entryOf(owner, "Call")).toMatchObject({ notifications: true, alarm: true });
    expect(await entryOf(editor, "Call")).toMatchObject({ notifications: true, alarm: false });
  });
});

describe("the agenda of a member in a space", () => {
  it("holds exactly the events and tasks of the member's timeline", async () => {
    const { owner, editor } = await newSpace();
    await createEvent(owner, { name: "Dinner", date: "2026-12-03", timeFrom: "19:00" });
    const hidden = await createEvent(owner, { name: "Hidden", date: "2026-12-04", timeFrom: "19:00" });
    await createTask(owner, { name: "Mine", date: "2026-12-03", assignees: [owner.userId] });
    const theirs = await createTask(owner, { name: "Theirs", date: "2026-12-05", assignees: [editor.userId] });
    await setVisibility(owner, hidden, "hidden");
    await setVisibility(owner, theirs, "shown");

    for (const caller of [owner, editor]) {
      const timeline = stored(await readTimeline(caller)).map((entry) => entry.id);
      expect(timeline.length).toBeGreaterThan(0);
      expect((await readAgenda(caller)).map((entry) => entry.id)).toEqual(timeline);
    }
    expect(await dayOf(owner)).toEqual(["Mine", "Dinner", "Theirs"]);
    expect(await dayOf(editor)).toEqual(["Dinner", "Hidden", "Theirs"]);
  });
});

describe("a viewer of a space", () => {
  it("reads the events and the tasks the viewer switched on", async () => {
    const { owner, viewer } = await newSpace();
    await createEvent(owner, { name: "Dinner", date: "2026-12-03", timeFrom: "19:00" });
    const task = await createTask(owner, { name: "Mine", date: "2026-12-03", assignees: [owner.userId] });
    const assigned = await createTask(owner, { name: "Viewer's", date: "2026-12-04", assignees: [viewer.userId] });

    expect(await dayOf(viewer)).toEqual(["Dinner", "Viewer's"]);
    await setVisibility(viewer, task, "shown");
    await setVisibility(viewer, assigned, "hidden");
    expect(await dayOf(viewer)).toEqual(["Mine", "Dinner"]);
    expect((await readAgenda(viewer)).map((entry) => entry.title)).toEqual(["Mine", "Dinner"]);
  });
});

describe("a personal tenant", () => {
  it("keeps its timeline and agenda, and its Tasks and Events have no timelineVisibility", async () => {
    const caller = await newPersonalCaller();
    await createTask(caller, {
      name: "Plain",
      date: "2026-12-03",
      timeFrom: "10:00",
      notifications: true,
      alarm: true,
    });
    await createEvent(caller, { name: "Dinner", date: "2026-12-03", timeFrom: "19:00", alertMinutes: 15 });

    expect(await dayOf(caller)).toEqual(["Dinner", "Plain"]);
    expect(await entryOf(caller, "Plain")).toMatchObject({ notifications: true, alarm: true });
    expect(await entryOf(caller, "Dinner")).toMatchObject({ alertMinutes: 15 });
    expect((await readAgenda(caller)).map((entry) => entry.title)).toEqual(["Dinner", "Plain"]);
    for (const databaseId of [caller.scope.tasksDatabaseId, caller.scope.eventsDatabaseId]) {
      expect(await storedPropertyKeys(databaseId)).not.toContain("timelineVisibility");
    }
  });

  it("is told apart from a space, whose Tasks and Events declare timelineVisibility as a personal select", async () => {
    const { scope } = await newSpace();
    for (const databaseId of [scope.tasksDatabaseId, scope.eventsDatabaseId]) {
      const { rows } = await adminPool.query<{
        type: string;
        personal: boolean;
        owner: string;
        name: string | null;
        config: unknown;
      }>(
        "SELECT type, personal, owner, name, config FROM properties WHERE database_id = $1 AND key = 'timelineVisibility'",
        [databaseId],
      );
      expect(rows).toEqual([
        {
          type: "select",
          personal: true,
          owner: "user",
          name: null,
          config: { options: [{ key: "shown" }, { key: "hidden" }] },
        },
      ]);
    }
  });
});
