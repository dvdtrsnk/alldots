import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { requireAppModuleOn } from "../appModules/appModulesStore.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import {
  requestUrl,
  requireUuidParam,
  type CustomRouteResult,
  type RouteParams,
  type RouteUrl,
  type RouteUser,
} from "../customRoute.js";
import { requireSingleRow, withTransaction } from "../db/pool.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { scopeMemberUserId } from "../personalValues/personalContext.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { DEFAULT_HABIT_WINDOW_DAYS, loadHabits, MAX_HABIT_WINDOW_DAYS, type HabitView } from "./taskHabitReads.js";
import { enableTaskHabit, endTaskHabit, getTaskHabit, tenantToday } from "./taskHabitStore.js";
import { getTaskRecurrenceBySeriesId } from "./taskRecurrenceStore.js";

/** Lower-cased, as occurrences store `seriesId` as PostgreSQL prints it. */
function seriesIdOf(params: Record<string, string>): string {
  return requireUuidParam(params, "seriesId").toLowerCase();
}

const windowSchema = z.coerce.number().int().min(1).max(MAX_HABIT_WINDOW_DAYS);

function windowDaysOf(req: { url?: string }): number {
  const raw = requestUrl(req).searchParams.get("days");
  if (raw === null) return DEFAULT_HABIT_WINDOW_DAYS;
  const parsed = windowSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError(`'days' must be a whole number from 1 to ${MAX_HABIT_WINDOW_DAYS}`, { field: "days" });
  }
  return parsed.data;
}

/**
 * Takes the series' locks in the order the Tasks module keeps everywhere: the current occurrence item first, then
 * the series row. Returns the locked series, or `null` when the series is switched off or has no row.
 */
async function lockSeries(client: PoolClient, seriesId: string) {
  const tasks = await getDatabaseByModuleId(client, TASKS_MODULE_ID);
  const found = tasks ? await getTaskRecurrenceBySeriesId(client, seriesId) : null;
  if (!tasks || !found) return null;
  await itemsStore.lockItemById(client, tasks.id, found.itemId);
  const series = await getTaskRecurrenceBySeriesId(client, seriesId, true);
  if (!series || series.itemId !== found.itemId) {
    throw new ConflictError("The series changed while it was being edited", { seriesId });
  }
  return series;
}

/**
 * One transaction of the tenant in scope, refused while the person has Habits switched off. A space has the switch off,
 * so for a member it is read in their personal tenant, in a transaction of its own that ends before this one.
 */
async function withHabitsOn<T>(pool: Pool, userId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const member = scopeMemberUserId() !== null;
  if (member) await requireHabitsOnAtHome(pool, userId);
  return withTransaction(pool, async (client) => {
    if (!member) await requireAppModuleOn(client, "habits");
    return work(client);
  });
}

async function requireHabitsOnAtHome(pool: Pool, userId: string): Promise<void> {
  const { rows } = await pool.query<{ tenant_id: string }>("SELECT tenant_id FROM users WHERE id = $1", [userId]);
  const { tenant_id: tenantId } = requireSingleRow(rows, "user of the request");
  await runDetachedAsSystem("habits-switch", () =>
    runInTenant(tenantId, () => withTransaction(pool, (client) => requireAppModuleOn(client, "habits")), userId),
  );
}

/** `PUT /api/tasks/series/:seriesId/habit`: tracks the series as a habit; repeating it changes nothing. */
export function createTaskHabitEnableRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteUser): Promise<CustomRouteResult> => {
    const seriesId = seriesIdOf(ctx.params);
    const userId = ctx.identity.user.id;
    return withHabitsOn(pool, userId, async (client) => {
      const series = await lockSeries(client, seriesId);
      if (!series || !series.active || !series.anchorDate) throw new NotFoundError(`Series ${seriesId} not found`);
      const today = await tenantToday(client);
      await enableTaskHabit(client, userId, {
        seriesId,
        today,
        mode: series.mode,
        rule: series.rule,
        anchorDate: series.anchorDate,
      });
      return { status: 200, body: { seriesId, habit: true } };
    });
  };
}

/** `DELETE /api/tasks/series/:seriesId/habit`: stops tracking; the history stays and the habit is listed as ended. */
export function createTaskHabitDisableRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteUser): Promise<CustomRouteResult> => {
    const seriesId = seriesIdOf(ctx.params);
    const userId = ctx.identity.user.id;
    return withHabitsOn(pool, userId, async (client) => {
      // A habit outlives a series that has no row; there is then nothing to lock and the habit can still be ended.
      await lockSeries(client, seriesId);
      const habit = await getTaskHabit(client, userId, seriesId, true);
      if (!habit) throw new NotFoundError(`Series ${seriesId} is not a habit`);
      await endTaskHabit(client, userId, seriesId, await tenantToday(client));
      return { status: 200, body: { seriesId, habit: false } };
    });
  };
}

/** `GET /api/habits?days=`: every habit of the person with its stats and the scheduled days of the last `days` days. */
export function createHabitsListRouteHandler(pool: Pool) {
  return async (ctx: RouteUser & RouteUrl): Promise<CustomRouteResult<{ today: string; habits: HabitView[] }>> => {
    const windowDays = windowDaysOf(ctx.req);
    const userId = ctx.identity.user.id;
    const body = await withHabitsOn(pool, userId, (client) => loadHabits(client, { userId, windowDays }));
    return { status: 200, body };
  };
}

/** `GET /api/habits/:seriesId?days=`: one habit; `404` for a series that is not a habit. */
export function createHabitDetailRouteHandler(pool: Pool) {
  return async (
    ctx: RouteParams & RouteUser & RouteUrl,
  ): Promise<CustomRouteResult<{ today: string; habit: HabitView }>> => {
    const seriesId = seriesIdOf(ctx.params);
    const windowDays = windowDaysOf(ctx.req);
    const userId = ctx.identity.user.id;
    const { today, habits } = await withHabitsOn(pool, userId, (client) =>
      loadHabits(client, { userId, windowDays, seriesId }),
    );
    const habit = habits[0];
    if (!habit) throw new NotFoundError(`Series ${seriesId} is not a habit`);
    return { status: 200, body: { today, habit } };
  };
}
