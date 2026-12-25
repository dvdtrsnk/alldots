import { applyRecurrenceCommand, isCalendarDate, parseRequest } from "./taskRecurrenceOwner.js";
import { firstOccurrenceAfter, occurrenceDatesInRange } from "./nextDueDate.js";
import { MAX_CLOSED_AHEAD } from "./advanceTaskRecurrenceWithClient.js";
import {
  addTaskRecurrenceSkippedDates,
  findSeriesOccurrence,
  getTaskRecurrenceBySeriesId,
  getTaskRecurrenceSkippedDates,
} from "./taskRecurrenceStore.js";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { PERSON_READER } from "../agentGrants/agentDatabaseAccess.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { itemShownTo, versionConflictOf } from "../chokePoint/writeAnswer.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { ItemRow } from "../types.js";
import {
  requestUrl,
  type RouteBody,
  type RouteHeaders,
  type RouteParams,
  type RouteUrl,
  type RouteUser,
} from "../customRoute.js";
import { idempotencyKeyOf, itemResultCodec, withIdempotentTransaction } from "../idempotency/idempotentTransaction.js";

/** The `owner: 'system'` properties these routes write as the Tasks module. */
const SERIES_PROPERTY_KEYS = ["seriesId", "occurrenceDate", "recurrence"] as const;
function taskId(ctx: RouteParams & RouteBody & RouteUser): string {
  const result = z.uuid().safeParse(ctx.params.id);
  if (!result.success) throw new ValidationError("Task id must be a UUID", { field: "id" });
  return result.data;
}

/** `parseRequest` refuses `ifVersion` as an unknown field, so it is taken out first. A body that is no object stays. */
function splitIfVersion(body: unknown): { ifVersion: string | undefined; request: unknown } {
  const fields = z.record(z.string(), z.unknown()).safeParse(body);
  if (!fields.success) return { ifVersion: undefined, request: body };
  const { ifVersion, ...request } = fields.data;
  if (ifVersion !== undefined && typeof ifVersion !== "string") {
    throw new ValidationError("'ifVersion' must be a string", { field: "ifVersion" });
  }
  return { ifVersion, request };
}

/** Locked; foreign and trashed tasks are not found alike. An `ifVersion` other than the locked row's is a conflict. */
async function lockTask(
  client: PoolClient,
  id: string,
  ifVersion?: string,
): Promise<{ databaseId: string; task: ItemRow }> {
  const tasks = await getDatabaseByModuleId(client, TASKS_MODULE_ID);
  const task = tasks ? await itemsStore.lockItemById(client, tasks.id, id) : null;
  if (!tasks || !task || task.deletedAt) throw new NotFoundError(`Task ${id} not found`);
  if (ifVersion !== undefined && ifVersion !== task.version) {
    throw await versionConflictOf(client, PERSON_READER, "Task was modified since ifVersion was read", task);
  }
  return { databaseId: tasks.id, task };
}

async function writeSeriesProperties(
  client: PoolClient,
  ctx: RouteParams & RouteBody & RouteUser,
  databaseId: string,
  taskId: string,
  propertiesPatch: Record<string, unknown>,
): Promise<ItemRow> {
  const userId = ctx.identity.user.id;
  await updateItemWithClient(
    client,
    { databaseId, itemId: taskId, propertiesPatch },
    {
      allowedSystemKeys: SERIES_PROPERTY_KEYS,
      systemOwnerProcess: TASKS_MODULE_ID,
      writer: { writerKind: "user" },
      actingUserId: userId,
      humanWriterUserId: userId,
    },
  );
  const updated = await itemsStore.getItemById(client, databaseId, taskId);
  if (!updated) throw new Error(`Task ${taskId} disappeared during its recurrence write`);
  return updated;
}

/**
 * `PUT /api/tasks/:id/recurrence`: sets a recurrence from `{preset}` or `{mode, rule}`, optionally with a new
 * `date` and the `ifVersion` the caller read. Locks the task, then its `task_recurrence` row. A task without a series
 * gets a new one (or its inactive row restarted); a current occurrence gets the rule replaced. Task properties are
 * written through the Tasks write path in the same transaction; a sent `date` also moves the anchor. A task without a
 * date is refused on `date`.
 */
export function createTaskRecurrenceSetRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteBody & RouteUser): Promise<{ status: number; item: ItemRow }> => {
    const id = taskId(ctx);
    const { ifVersion, request } = splitIfVersion(ctx.body);
    parseRequest(request);
    return withTransaction(pool, async (client) => {
      const { databaseId, task } = await lockTask(client, id, ifVersion);
      const propertiesPatch = await applyRecurrenceCommand(client, task, {}, request, { writerKind: "user" }, true);
      const item = await writeSeriesProperties(client, ctx, databaseId, task.id, propertiesPatch);
      return { status: 200, item: await itemShownTo(client, PERSON_READER, item) };
    });
  };
}

/**
 * `DELETE /api/tasks/:id/recurrence`, optionally with `?ifVersion=`: locks the task, then its series row, deactivates
 * the series and clears the series properties; the task keeps its `date`. A task without a series is returned
 * unchanged.
 */
export function createTaskRecurrenceClearRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteBody & RouteUser & RouteUrl): Promise<{ status: number; item: ItemRow }> => {
    const id = taskId(ctx);
    const ifVersion = requestUrl(ctx.req).searchParams.get("ifVersion") ?? undefined;
    return withTransaction(pool, async (client) => {
      const { databaseId, task } = await lockTask(client, id, ifVersion);
      const propertiesPatch = await applyRecurrenceCommand(client, task, {}, null, { writerKind: "user" }, true);
      const item =
        Object.keys(propertiesPatch).length === 0
          ? task
          : await writeSeriesProperties(client, ctx, databaseId, task.id, propertiesPatch);
      return { status: 200, item: await itemShownTo(client, PERSON_READER, item) };
    });
  };
}

/**
 * `POST /api/tasks/:id/recurrence/skip`: moves an open occurrence of a series to the rule's next date after it (after
 * the day it was moved to, when later), passing over dates a closed occurrence holds or the series skips. No occurrence is
 * stored for the skipped date (unlike `wontDo`, which keeps it and stores the next); the series records it, and the
 * rule dates up to the day the occurrence was moved to, as skipped so the projection leaves them out. Locks the task,
 * then the series row. Only an open stored occurrence of an active series is skipped: its current one, or a later one
 * stored from the calendar, which stays a later one and does not become current. On its last date the series
 * has nothing to skip to and the skip is refused on `occurrenceDate`, as is a next date another open stored
 * occurrence already holds.
 */
export function createTaskRecurrenceSkipRouteHandler(pool: Pool) {
  return async (
    ctx: RouteParams & RouteBody & RouteUser & Partial<RouteHeaders>,
  ): Promise<{ status: number; item: ItemRow }> => {
    const id = taskId(ctx);
    const call = {
      key: idempotencyKeyOf(ctx),
      userId: ctx.identity.user.id,
      route: "POST /api/tasks/:id/recurrence/skip",
      request: { id },
    };
    return withIdempotentTransaction(pool, call, itemResultCodec, async (client) => {
      const { databaseId, task } = await lockTask(client, id);
      const seriesId = typeof task.properties.seriesId === "string" ? task.properties.seriesId : null;
      const occurrenceDate = task.properties.occurrenceDate;
      const series = seriesId ? await getTaskRecurrenceBySeriesId(client, seriesId, true) : null;
      if (!seriesId || !series || !series.active || !isCalendarDate(occurrenceDate)) {
        throw new ValidationError("Only an occurrence of a repeating task can be skipped", { field: "id" });
      }
      if (task.properties.status !== "notDone") {
        throw new ValidationError("Only an open occurrence can be skipped", { field: "status" });
      }
      const anchorDate = series.anchorDate ?? occurrenceDate;
      const movedTo = task.properties.date;
      let after = isCalendarDate(movedTo) && movedTo > occurrenceDate ? movedTo : occurrenceDate;
      const skipped = [occurrenceDate];
      if (series.mode === "fixed" && after > occurrenceDate) {
        const passed = occurrenceDatesInRange(series.rule, anchorDate, occurrenceDate, after);
        skipped.push(...passed.filter((date) => date > occurrenceDate));
      }
      const skippedDates = await getTaskRecurrenceSkippedDates(client, seriesId);
      let next: string | null = null;
      for (let step = 0; step <= MAX_CLOSED_AHEAD && next === null; step++) {
        const candidate = firstOccurrenceAfter(series.rule, after, after, after, anchorDate);
        if (candidate === null) {
          throw new ValidationError("The series has no occurrence after this one", { field: "occurrenceDate" });
        }
        const stored = await findSeriesOccurrence(client, databaseId, seriesId, candidate);
        if (stored === null && !skippedDates.has(candidate)) next = candidate;
        else if (stored?.status === "notDone") {
          throw new ConflictError("The next occurrence is already stored", { seriesId, occurrenceDate: candidate });
        } else after = candidate;
      }
      if (next === null) throw new Error(`Series ${seriesId} has over ${MAX_CLOSED_AHEAD} occurrences closed ahead`);
      await addTaskRecurrenceSkippedDates(client, seriesId, skipped);
      const item = await writeSeriesProperties(client, ctx, databaseId, task.id, { date: next, occurrenceDate: next });
      return { status: 200, item };
    });
  };
}
