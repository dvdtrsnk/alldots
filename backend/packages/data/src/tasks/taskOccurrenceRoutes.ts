import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createItemWithClient, updateItemWithClient } from "../chokePoint/itemWrites.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { TASK_SERIES_WRITER } from "../chokePoint/writerKind.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { copyItemMemberValues } from "../personalValues/memberPropertyValuesStore.js";
import { withoutSpacePersonalValues } from "../personalValues/personalWriteGuard.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { ItemRow } from "../types.js";
import { carriedAssignees } from "./carriedAssignees.js";
import { occurrenceDatesInRange } from "./nextDueDate.js";
import { projectTaskOccurrences } from "./projectTaskOccurrences.js";
import { lockStoredDaysBeforeAdvance } from "./taskOccurrenceFollow.js";
import { isCalendarDate } from "./taskRecurrenceOwner.js";
import {
  findSeriesOccurrence,
  getTaskRecurrenceBySeriesId,
  listSeriesItemIds,
  updateTaskRecurrenceTemplate,
  type TaskRecurrenceTemplate,
} from "./taskRecurrenceStore.js";
import type { RouteParams, RouteBody, RouteUser } from "../customRoute.js";

/** Every other key is refused by name. */
const OCCURRENCE_FIELDS: ReadonlySet<string> = new Set(["status", "completedOn", "date", "timeFrom", "timeTo"]);

/** `missed` is written only by the Tasks module and the nightly job. */
const OCCURRENCE_STATUSES: readonly unknown[] = ["notDone", "done", "wontDo"];

/** The `owner: 'system'` properties a materialized occurrence is created with. */
const SERIES_PROPERTY_KEYS = ["seriesId", "occurrenceDate", "recurrence"] as const;

/** Lower-cased: occurrences store `seriesId` as PostgreSQL prints it, and the queries compare it as text. */
function seriesIdOf(ctx: RouteParams & RouteBody & RouteUser): string {
  const result = z.uuid().safeParse(ctx.params.seriesId);
  if (!result.success) throw new ValidationError("Series id must be a UUID", { field: "seriesId" });
  return result.data.toLowerCase();
}

function occurrenceDateOf(ctx: RouteParams & RouteBody & RouteUser): string {
  const date = ctx.params.date;
  if (!isCalendarDate(date)) {
    throw new ValidationError("The occurrence date must be a calendar date YYYY-MM-DD", { field: "occurrenceDate" });
  }
  return date;
}

function parsePatch(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ValidationError("The body must be an object", { field: "body" });
  }
  const fields = z.record(z.string(), z.unknown()).parse(body);
  const unknownKey = Object.keys(fields).find((key) => !OCCURRENCE_FIELDS.has(key));
  if (unknownKey !== undefined) {
    throw new ValidationError(`Field '${unknownKey}' cannot be written on one occurrence`, { field: unknownKey });
  }
  if (Object.hasOwn(fields, "status") && !OCCURRENCE_STATUSES.includes(fields.status)) {
    throw new ValidationError("Property 'status' must be notDone, done or wontDo", { field: "status" });
  }
  return fields;
}

/**
 * One statement finds and locks the row, so PostgreSQL re-checks it after the lock: a row trashed or taken out
 * of the series meanwhile is not returned.
 */
async function lockOccurrence(
  client: PoolClient,
  databaseId: string,
  seriesId: string,
  occurrenceDate: string,
): Promise<ItemRow | null> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
     WHERE database_id = $1 AND deleted_at IS NULL
       AND properties->>'seriesId' = $2 AND properties->>'occurrenceDate' = $3
     ORDER BY id LIMIT 1 FOR NO KEY UPDATE`,
    [databaseId, seriesId, occurrenceDate],
  );
  return rows[0] ? itemsStore.getItemById(client, databaseId, rows[0].id) : null;
}

/**
 * Holds the task the series points at and returns its id; no row of the new day names it, so without the hold a move of
 * the series to another tenant would miss that day.
 */
async function holdCurrentTask(client: PoolClient, seriesId: string): Promise<string> {
  const taskId = (await listSeriesItemIds(client, [seriesId])).get(seriesId);
  const held = taskId === undefined ? [] : await itemsStore.holdItems(client, [taskId]);
  if (!held[0]) throw new NotFoundError(`Series ${seriesId} not found`);
  return held[0].id;
}

function templateProperties(template: TaskRecurrenceTemplate): Record<string, unknown> {
  const { name, ...rest } = template;
  return { ...(name === null ? {} : { name }), ...rest };
}

/**
 * `POST /api/tasks/series/:seriesId/occurrences/:date`: stores one occurrence as an item, or writes the item
 * already standing for it. Never writes the template or another occurrence.
 *
 * Locks the existing item, or without one holds the series' current task, then locks `task_recurrence` `FOR UPDATE`
 * (items before `task_recurrence`); in a space a body that closes the series' current occurrence locks the stored
 * occurrences the advance needs in between. Unknown, turned-off and foreign series are not found alike; a date the
 * projection does not show for the series (off the rule, skipped, passed by a moved occurrence) is 400 on
 * `occurrenceDate`.
 *
 * A missing item is created as the Tasks module from the template with `notDone`, and in a space gets every member's
 * own values of the series' current task; a stored item keeps the values it has. The body is then applied as
 * the caller's Tasks write, so `done`/`wontDo` on the current occurrence advances the series via the update hook.
 * Body schedule fields change this item only; `occurrenceDate` stays. A time written on the series' current occurrence
 * would otherwise reach the template through the update hook, so the template read under the series lock is written
 * back after the write.
 *
 * 201 when created here, 200 when already stored, 409 when another request stored it concurrently.
 */
export function createTaskOccurrenceMaterializeRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteBody & RouteUser): Promise<{ status: number; item: ItemRow }> => {
    const seriesId = seriesIdOf(ctx);
    const occurrenceDate = occurrenceDateOf(ctx);
    const propertiesPatch = parsePatch(ctx.body);
    const userId = ctx.identity.user.id;
    return withTransaction(pool, async (client) => {
      const tasks = await getDatabaseByModuleId(client, TASKS_MODULE_ID);
      if (!tasks) throw new NotFoundError(`Series ${seriesId} not found`);
      const stored = await lockOccurrence(client, tasks.id, seriesId, occurrenceDate);
      if (stored) await lockStoredDaysBeforeAdvance(client, stored, propertiesPatch);
      const heldTaskId = stored ? null : await holdCurrentTask(client, seriesId);
      const series = await getTaskRecurrenceBySeriesId(client, seriesId, true);
      if (!series || !series.active) throw new NotFoundError(`Series ${seriesId} not found`);
      if (heldTaskId !== null && heldTaskId !== series.itemId) {
        // The series went on while this request waited. An item is locked before `task_recurrence`, so its new task is
        // taken only when nobody has it.
        const [current] = await itemsStore.holdItems(client, [series.itemId], { skipLocked: true });
        if (!current) throw new ConflictError("The series is being changed", { seriesId, occurrenceDate });
      }
      if (series.anchorDate === null || series.template === null) {
        throw new Error(`Series ${seriesId} has no anchor date or template`);
      }
      // A stored occurrence of a fixed series stands on a date of the rule; a floating one is dated from completions,
      // off the anchor's steps, so it stands as stored. A missing one must be a date the projection shows: a
      // skipped date, one a moved occurrence passed, or a floating date off the current occurrence's steps is not
      // one, so it cannot be stored either. One stored while this request waited for the series row is a conflict.
      // The advance, the nightly close and this route all store occurrences under the series row lock, so none can
      // store one in between; a series edit re-reads open occurrences under the same lock.
      if (stored) {
        if (
          series.mode === "fixed" &&
          occurrenceDatesInRange(series.rule, series.anchorDate, occurrenceDate, occurrenceDate).length === 0
        ) {
          throw new ValidationError("The series has no occurrence on that date", { field: "occurrenceDate" });
        }
      } else {
        if (await findSeriesOccurrence(client, tasks.id, seriesId, occurrenceDate)) {
          throw new ConflictError("The occurrence was stored while this request waited", { seriesId, occurrenceDate });
        }
        const projected = await projectTaskOccurrences(client, {
          from: occurrenceDate,
          to: occurrenceDate,
          today: occurrenceDate,
        });
        if (!projected.some((entry) => entry.seriesId === seriesId && entry.virtual)) {
          throw new ValidationError("The series has no occurrence on that date", { field: "occurrenceDate" });
        }
      }

      let occurrence = stored;
      if (!occurrence) {
        // Like an advanced occurrence, it carries the series' rule as its current occurrence shows it, so a client
        // reads it as repeating (and does not offer to start a new series on it), and that occurrence's assignees.
        const current = await client.query<{ recurrence: unknown; assignees: unknown }>(
          "SELECT properties->'recurrence' AS recurrence, properties->'assignees' AS assignees FROM items WHERE database_id = $1 AND id = $2",
          [tasks.id, series.itemId],
        );
        const recurrence = current.rows[0]?.recurrence ?? { preset: null, mode: series.mode, rule: series.rule };
        occurrence = await createItemWithClient(
          client,
          {
            databaseId: tasks.id,
            properties: await withoutSpacePersonalValues(client, tasks.id, {
              ...templateProperties(series.template),
              ...(await carriedAssignees(client, current.rows[0]?.assignees)),
              status: "notDone",
              date: occurrenceDate,
              seriesId,
              occurrenceDate,
              recurrence,
            }),
          },
          {
            allowedSystemKeys: SERIES_PROPERTY_KEYS,
            systemOwnerProcess: TASKS_MODULE_ID,
            writer: TASK_SERIES_WRITER,
            actingUserId: userId,
          },
        );
        await copyItemMemberValues(client, { fromItemId: series.itemId, toItemId: occurrence.id });
      }
      const status = stored === null ? 201 : 200;
      if (Object.keys(propertiesPatch).length === 0) return { status, item: occurrence };
      const item = await updateItemWithClient(
        client,
        { databaseId: tasks.id, itemId: occurrence.id, propertiesPatch },
        { writer: { writerKind: "user" }, actingUserId: userId, humanWriterUserId: userId },
      );
      if (Object.hasOwn(propertiesPatch, "timeFrom") || Object.hasOwn(propertiesPatch, "timeTo")) {
        await updateTaskRecurrenceTemplate(client, seriesId, series.template);
      }
      return { status, item };
    });
  };
}
