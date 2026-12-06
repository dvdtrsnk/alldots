import type { Pool } from "pg";
import { DateTime } from "luxon";
import { z } from "zod";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import type { WriterIdentity } from "../chokePoint/writerKind.js";
import type { CustomRouteResult, RouteBody, RouteParams, RouteUser } from "../customRoute.js";
import { withTransaction } from "../db/pool.js";
import { NotFoundError, ValidationError } from "../errors.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getSystemTimezone } from "../systemSettings.js";
import { assertValidTimezone, normalizeWallClockTime } from "../timezone.js";
import { taskDisplayDay } from "./taskDisplayDay.js";
import { appendLog, readTrail, timeForDay, withSegment } from "./taskTrail.js";
import { writeTrail } from "./taskTrailWrites.js";

const USER_WRITER: WriterIdentity = { writerKind: "user" };
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const bodySchema = z
  .object({ timeFrom: z.string().nullable().optional(), timeTo: z.string().nullable().optional() })
  .strict();

export interface TaskDayTimeBody {
  taskId: string;
  day: string;
  timeFrom: string | null;
  timeTo: string | null;
}

/**
 * `PUT /api/tasks/:id/day-time/:day`: the time of a task on a day of its chain, `null` for all day. From that day on
 * every later day has the time (the last choice wins), the days before keep theirs. The task's own time follows
 * when it is open and its display day is that day or later. Locks the task and writes the trail and the time in one
 * transaction. A task without a chain (no `since`), a day before its first day or a day after today (in the tenant's
 * zone) is refused.
 */
export function createTaskDayTimeRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteBody & RouteUser): Promise<CustomRouteResult<TaskDayTimeBody>> => {
    const id = z.uuid().safeParse(ctx.params.id);
    if (!id.success) throw new ValidationError("Path parameter 'id' must be a UUID", { field: "id" });
    const day = ctx.params.day;
    if (typeof day !== "string" || !DAY_PATTERN.test(day) || !DateTime.fromISO(day, { zone: "utc" }).isValid) {
      throw new ValidationError("Path parameter 'day' must be a calendar date YYYY-MM-DD", { field: "day" });
    }
    const body = bodySchema.safeParse(ctx.body ?? {});
    if (!body.success) throw new ValidationError("The body names timeFrom and timeTo only", { field: "body" });
    const timeFrom = normalizeWallClockTime(body.data.timeFrom ?? null, { field: "timeFrom" });
    const timeTo = normalizeWallClockTime(body.data.timeTo ?? null, { field: "timeTo", allow2400: true });
    if (timeTo !== null && timeFrom === null) {
      throw new ValidationError("Property 'timeTo' requires a 'timeFrom'", { field: "timeTo" });
    }
    if (timeFrom !== null && timeTo !== null && timeTo <= timeFrom) {
      throw new ValidationError("Property 'timeTo' must be later than 'timeFrom'", { field: "timeTo" });
    }
    const userId = ctx.identity.user.id;
    return withTransaction(pool, async (client) => {
      const tasks = await getDatabaseByModuleId(client, TASKS_MODULE_ID);
      const task = tasks ? await itemsStore.lockItemById(client, tasks.id, id.data.toLowerCase()) : null;
      if (!tasks || !task || task.deletedAt) throw new NotFoundError(`Task ${id.data} not found`);
      const since = task.properties.since;
      const zone = await getSystemTimezone(client);
      assertValidTimezone(zone);
      const today = DateTime.now().setZone(zone).toFormat("yyyy-MM-dd");
      if (typeof since !== "string" || since === "" || day < since || day > today) {
        throw new ValidationError("The day is not on the chain of the task", { field: "day" });
      }
      const trail = appendLog(withSegment(readTrail(task.properties.sinceTime), day, timeFrom, timeTo), {
        at: new Date().toISOString(),
        kind: "time",
        day,
        from: timeFrom,
        to: timeTo,
      });
      const open = task.properties.status !== "done" && task.properties.status !== "wontDo";
      const displayDay = taskDisplayDay(task);
      const current = displayDay !== null && displayDay >= day ? timeForDay(trail, displayDay) : null;
      const extra: Record<string, unknown> = {};
      if (open && current !== null) {
        const stored = (key: "timeFrom" | "timeTo"): string | null => {
          const value = task.properties[key];
          return typeof value === "string" && value !== "" ? value : null;
        };
        if (current.from !== stored("timeFrom") || current.to !== stored("timeTo")) {
          extra.timeFrom = current.from;
          extra.timeTo = current.to;
        }
      }
      await writeTrail(client, tasks.id, task.id, trail, extra, {
        writer: USER_WRITER,
        actingUserId: userId,
        humanWriterUserId: userId,
      });
      const result = timeForDay(trail, day);
      return { status: 200, body: { taskId: task.id, day, timeFrom: result.from, timeTo: result.to } };
    });
  };
}
