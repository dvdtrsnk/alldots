import "../../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { hashPassword } from "../../auth/passwordHash.js";
import { createUser } from "../../auth/usersStore.js";
import { createChokePoint, type ChokePoint } from "../../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { createViewTypeRegistry } from "../../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../../db/pool.js";
import { getOverviewSummary } from "../../overview/overviewSummary.js";
import { ForbiddenError, NotFoundError, ValidationError } from "../../errors.js";
import { seedSystem } from "../../seed/seedSystem.js";
import { TASKS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { enableAppModulesForTest, setAppModulesForTest } from "../../testSupport/appModuleFixtures.js";
import { createSeriesOccurrence, startTaskSeries } from "../../testSupport/taskSeriesFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import {
  createHabitDetailRouteHandler,
  createHabitsListRouteHandler,
  createTaskHabitDisableRouteHandler,
  createTaskHabitEnableRouteHandler,
} from "../taskHabitRoutes.js";
import { getHabitSummary } from "../taskHabitReads.js";
import { deactivateTaskRecurrenceSeries, replaceTaskRecurrenceRule } from "../taskRecurrenceStore.js";

interface SeededTenant {
  id: string;
  tasksId: string;
  identity: { user: { id: string } };
}

let admin: Pool;
let pool: Pool;
let cp: ChokePoint;
let tenant: SeededTenant;
let other: SeededTenant;

/** Friday 16 October 2026, 12:00 in the seeded zone (Europe/Prague is UTC+2 that day). */
const TODAY_NOON = "2026-10-16T10:00:00.000Z";

async function seededTenant(): Promise<SeededTenant> {
  const id = await createTestTenant(admin);
  const user = await createUser(admin, {
    email: `${randomUUID()}@example.test`,
    passwordHash: await hashPassword("s3cret-password"),
    tenantId: id,
  });
  await runInTenant(id, () => seedSystem(pool, createViewTypeRegistry()));
  await runInTenant(id, () => enableAppModulesForTest(pool, "habits"));
  return runInTenant(id, () =>
    withTransaction(pool, async (client) => {
      const tasks = await getDatabaseByModuleId(client, TASKS_MODULE_ID);
      if (!tasks) throw new Error("Tasks not seeded");
      return { id, tasksId: tasks.id, identity: { user: { id: user.id } } };
    }),
  );
}

/** A daily series whose current occurrence is Tuesday 13 October, with Wednesday and Thursday completed. */
async function dailySeries(owner: SeededTenant = tenant): Promise<string> {
  return runInTenant(owner.id, async () => {
    const item = await cp.createItem({
      databaseId: owner.tasksId,
      properties: { name: "Stretch", date: "2026-10-13" },
    });
    const seriesId = await startTaskSeries(pool, {
      databaseId: owner.tasksId,
      itemId: item.id,
      mode: "fixed",
      rule: { kind: "days" },
    });
    for (const occurrenceDate of ["2026-10-14", "2026-10-15"]) {
      await createSeriesOccurrence(pool, { databaseId: owner.tasksId, seriesId, occurrenceDate, status: "done" });
    }
    return seriesId;
  });
}

const enable = (seriesId: string, owner: SeededTenant = tenant) =>
  runInTenant(owner.id, () =>
    createTaskHabitEnableRouteHandler(pool)({ params: { seriesId }, identity: owner.identity }),
  );
const disable = (seriesId: string) =>
  runInTenant(tenant.id, () =>
    createTaskHabitDisableRouteHandler(pool)({ params: { seriesId }, identity: tenant.identity }),
  );
const list = (query = "", owner: SeededTenant = tenant) =>
  runInTenant(owner.id, () =>
    createHabitsListRouteHandler(pool)({ req: { url: `/api/habits${query}` }, identity: owner.identity }),
  );
const detail = (seriesId: string, query = "") =>
  runInTenant(tenant.id, () =>
    createHabitDetailRouteHandler(pool)({
      params: { seriesId },
      req: { url: `/api/habits/${seriesId}${query}` },
      identity: tenant.identity,
    }),
  );

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  cp = createChokePoint(pool);
}, 120_000);

beforeEach(async () => {
  await resetDatabase(admin);
  tenant = await seededTenant();
  other = await seededTenant();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(TODAY_NOON));
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await resetDatabase(admin);
  await pool?.end();
  await admin?.end();
});

describe("tracking a series as a habit", () => {
  it("lists a habit with the days the series scheduled and the streak of its completions", async () => {
    const seriesId = await dailySeries();
    expect(await enable(seriesId)).toEqual({ status: 200, body: { seriesId, habit: true } });

    const { body } = await list();
    expect(body.today).toBe("2026-10-16");
    expect(body.habits).toHaveLength(1);
    const habit = body.habits[0]!;
    expect(habit).toMatchObject({ seriesId, name: "Stretch", status: "active", endedOn: null });
    expect(habit.days).toEqual([
      { date: "2026-10-13", state: "missed" },
      { date: "2026-10-14", state: "done" },
      { date: "2026-10-15", state: "done" },
      { date: "2026-10-16", state: "pending" },
    ]);
    expect(habit.stats).toMatchObject({ currentStreak: 2, bestStreak: 2, doneCount: 2, today: "pending" });
  });

  it("is idempotent, and a series that is no habit is not listed", async () => {
    const seriesId = await dailySeries();
    await dailySeries();
    await enable(seriesId);
    await enable(seriesId);
    expect((await list()).body.habits.map((habit) => habit.seriesId)).toEqual([seriesId]);
  });

  it("limits the window of days to what the request asks for", async () => {
    const seriesId = await dailySeries();
    await enable(seriesId);
    expect((await list("?days=2")).body.habits[0]!.days.map((day) => day.date)).toEqual(["2026-10-15", "2026-10-16"]);
    await expect(list("?days=0")).rejects.toBeInstanceOf(ValidationError);
    await expect(list("?days=401")).rejects.toBeInstanceOf(ValidationError);
    await expect(list("?days=many")).rejects.toBeInstanceOf(ValidationError);
  });

  it("stops tracking on DELETE and lists the habit as ended with its history", async () => {
    const seriesId = await dailySeries();
    await enable(seriesId);
    expect(await disable(seriesId)).toEqual({ status: 200, body: { seriesId, habit: false } });

    const habit = (await detail(seriesId)).body.habit;
    expect(habit).toMatchObject({ status: "ended", endedOn: "2026-10-16" });
    expect(habit.stats.doneCount).toBe(2);
    expect(habit.days.at(-1)).toEqual({ date: "2026-10-16", state: "pending" });
  });

  it("ends a habit whose series no longer has a row", async () => {
    const seriesId = await dailySeries();
    await enable(seriesId);
    await admin.query("DELETE FROM task_recurrence WHERE series_id = $1", [seriesId]);
    expect(await disable(seriesId)).toEqual({ status: 200, body: { seriesId, habit: false } });
  });

  it("starts the habit again from the same history when it is turned on after it ended", async () => {
    const seriesId = await dailySeries();
    await enable(seriesId);
    await disable(seriesId);
    await enable(seriesId);
    expect((await detail(seriesId)).body.habit).toMatchObject({ status: "active", endedOn: null });
  });

  it("ends the habit when the series is switched off", async () => {
    const seriesId = await dailySeries();
    await enable(seriesId);
    await runInTenant(tenant.id, () =>
      withTransaction(pool, (client) => deactivateTaskRecurrenceSeries(client, seriesId)),
    );
    expect((await detail(seriesId)).body.habit).toMatchObject({ status: "ended", endedOn: "2026-10-16" });
  });

  it("keeps the days before a schedule change under the schedule they had", async () => {
    const seriesId = await dailySeries();
    await enable(seriesId);
    await runInTenant(tenant.id, () =>
      withTransaction(pool, (client) =>
        replaceTaskRecurrenceRule(client, seriesId, {
          mode: "fixed",
          rule: { kind: "weekdays", days: ["sat", "sun"] },
        }),
      ),
    );
    const days = (await detail(seriesId)).body.habit.days.map((day) => day.date);
    expect(days).toEqual(["2026-10-13", "2026-10-14", "2026-10-15"]);
  });

  it("summarizes the habits for the overview", async () => {
    const seriesId = await dailySeries();
    await enable(seriesId);
    await runInTenant(tenant.id, async () =>
      expect(await withTransaction(pool, (client) => getHabitSummary(client, tenant.identity.user.id))).toEqual({
        total: 1,
        scheduledToday: 1,
        doneToday: 0,
      }),
    );
  });
});

describe("the Habits app module", () => {
  const switchHabits = (enabled: boolean) =>
    runInTenant(tenant.id, () => setAppModulesForTest(pool, { habits: enabled }));
  const summary = () =>
    runInTenant(tenant.id, () => withTransaction(pool, (client) => getHabitSummary(client, tenant.identity.user.id)));

  it("refuses every habit route with 403 app_module_disabled while it is off", async () => {
    const seriesId = await dailySeries();
    await enable(seriesId);
    await switchHabits(false);
    for (const call of [() => enable(seriesId), () => disable(seriesId), () => list(), () => detail(seriesId)]) {
      const refused = await call().catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(ForbiddenError);
      expect(refused).toMatchObject({ status: 403, code: "app_module_disabled" });
    }
  });

  it("empties the habit summary of the Overview while it is off and counts the habits again once it is on", async () => {
    await enable(await dailySeries());
    const overviewHabits = () =>
      runInTenant(
        tenant.id,
        async () => (await getOverviewSummary(pool, { ownerUserId: tenant.identity.user.id })).habits,
      );
    expect(await overviewHabits()).toEqual({ total: 1, scheduledToday: 1, doneToday: 0 });
    await switchHabits(false);
    expect(await overviewHabits()).toEqual({ total: 0, scheduledToday: 0, doneToday: 0 });
    await switchHabits(true);
    expect((await overviewHabits()).total).toBe(1);
  });

  it("keeps the habits and their history when it is switched off and brings them back when it is switched on", async () => {
    const seriesId = await dailySeries();
    await enable(seriesId);
    const before = (await list()).body;
    await switchHabits(false);
    await switchHabits(true);
    expect((await list()).body).toEqual(before);
    expect(await summary()).toEqual({ total: 1, scheduledToday: 1, doneToday: 0 });
  });
});

describe("refusals", () => {
  it("answers 404 for a series that does not exist, is not a habit or belongs to another tenant", async () => {
    const seriesId = await dailySeries();
    const foreign = await dailySeries(other);
    await expect(enable(randomUUID())).rejects.toBeInstanceOf(NotFoundError);
    await expect(disable(seriesId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(detail(seriesId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(enable(foreign)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("refuses an id that is not a UUID", async () => {
    await expect(enable("not-a-uuid")).rejects.toBeInstanceOf(ValidationError);
  });

  it("shows a tenant only its own habits", async () => {
    await enable(await dailySeries());
    await enable(await dailySeries(other), other);
    expect((await list()).body.habits).toHaveLength(1);
    expect((await list("", other)).body.habits).toHaveLength(1);
  });
});
