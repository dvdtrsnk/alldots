import { DateTime } from "luxon";
import type { PoolClient } from "pg";
import { NotFoundError } from "../errors.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import * as propertiesStore from "../chokePoint/propertiesStore.js";
import * as relationsStore from "../chokePoint/relationsStore.js";
import { createRelationWithClient } from "../chokePoint/relationOps.js";
import { TASK_SERIES_WRITER, type WriterIdentity } from "../chokePoint/writerKind.js";
import type { SystemRelationWriteContext } from "../chokePoint/relationEdgeContext.js";
import { moveValueLinkItemSources } from "../chokePoint/valueLinksStore.js";
import { assertValidTimezone } from "../timezone.js";
import type { ItemRow } from "../types.js";
import { carriedAssignees } from "./carriedAssignees.js";
import { firstOccurrenceAfter, occurrenceDatesInRange } from "./nextDueDate.js";
import { followSeriesMove, lockStoredDaysOfSeriesTask } from "./taskOccurrenceFollow.js";
import {
  countSeriesOccurrences,
  getTaskRecurrenceBySeriesId,
  getTaskRecurrenceSkippedDates,
  addTaskRecurrenceSkippedDates,
  findSeriesOccurrence,
  moveTaskRecurrenceToItem,
  type TaskRecurrenceTemplate,
} from "./taskRecurrenceStore.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { withoutSpacePersonalValues } from "../personalValues/personalWriteGuard.js";

const TASKS_RELATION_CONTEXT: SystemRelationWriteContext = { ownerProcess: TASKS_MODULE_ID };

/** The `owner: 'system'` series properties the advance writes on the next instance. */
const SERIES_PROPERTY_KEYS = ["seriesId", "occurrenceDate", "recurrence"] as const;

/** Relations whose edges (with metadata) the next instance keeps; any other relation is not carried over. */
const CARRIED_RELATION_KEYS: readonly string[] = ["project", "people", "files"];

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Stored closed occurrences and skipped dates ahead of the current one that the advance passes over before it gives up. */
export const MAX_CLOSED_AHEAD = 1000;

export interface AdvanceTaskRecurrenceInput {
  databaseId: string;
  itemId: string;
  timezone: string;
}

/**
 * Injected rather than imported: `chokePoint/itemWrites.ts` calls this module, and importing it back would form
 * the cycle the `no-choke-point-rollup-cycle` dependency rule forbids.
 */
export type CreateTaskInstance = (
  client: PoolClient,
  input: { databaseId: string; properties: Record<string, unknown> },
  options: { allowedSystemKeys: readonly string[]; systemOwnerProcess: string; writer: WriterIdentity },
) => Promise<ItemRow>;

function isCalendarDate(value: unknown): value is string {
  return typeof value === "string" && CALENDAR_DATE.test(value) && DateTime.fromISO(value, { zone: "utc" }).isValid;
}

/**
 * Advances the series of a completed or `wontDo` occurrence in the caller's transaction, so the status write and
 * the next occurrence commit or roll back together. The old occurrence is left to the caller's write.
 *
 * - No `seriesId`, or a missing or inactive series row: no-op.
 * - Locks the item first, then in a space the stored occurrences that are open or later than it
 *   (`lockStoredDaysOfSeriesTask`), then the series row, then the memberships of the assignees the next instance takes
 *   over. A caller that locks the series row itself locks those occurrences before it (`lockStoredDaysBeforeAdvance`).
 * - Only the occurrence the locked row points at advances; any other occurrence is a no-op beyond its own write.
 * - The next date is the rule's first date after the occurrence, not before today in `input.timezone`. An
 *   occurrence moved later counts from the day it was moved to; a fixed series records the rule dates it passed as
 *   skipped, so they are neither repeated nor projected. A floating
 *   rule counts from `completedOn`, or today without one (`wontDo`).
 * - A series past its end (`until`, a fixed `count`, its last listed date, or a floating `count` its stored
 *   occurrences have reached) gets no next instance: the completed occurrence is its last.
 * - A stored done or won't-do occurrence on that date (closed ahead in the calendar) and a date the series skips are
 *   passed over to the date after it. A stored open one becomes the current occurrence and nothing is created, so at
 *   most one per date; in a space the other stored occurrences that are open or later than it then take a member's
 *   value on it where the member's was still the one of the closed task (`followSeriesMove`).
 * - Otherwise the next instance gets the date, `seriesId` and `recurrence`, template
 *   `name`/times/`notifications`/`alarm` (in a space, which has no template `notifications` and `alarm`, none) and the
 *   completed occurrence's `flagged`/`description` and those of its `assignees` who are still active members, who are
 *   not notified of it. The series row, carried edges and value-link sources move to it; the template is unchanged.
 *
 * All writes go through the choke point's own functions, so idempotency, ownership checks, triggers and rollup
 * recomputes happen as through the public API.
 */
export async function advanceTaskRecurrenceWithClient(
  client: PoolClient,
  input: AdvanceTaskRecurrenceInput,
  createItemWithClient: CreateTaskInstance,
): Promise<ItemRow | null> {
  const current = await itemsStore.lockItemById(client, input.databaseId, input.itemId);
  if (!current) throw new NotFoundError(`Task ${input.itemId} not found`);
  const seriesId = current.properties.seriesId;
  if (typeof seriesId !== "string") return null;

  const storedDays = await lockStoredDaysOfSeriesTask(client, current);
  const series = await getTaskRecurrenceBySeriesId(client, seriesId, true);
  if (!series || !series.active || series.itemId !== current.id) return null;
  const occurrenceDate = current.properties.occurrenceDate;
  if (!isCalendarDate(occurrenceDate) || series.template === null) {
    throw new Error(`Task ${input.itemId} of series ${seriesId} has no valid occurrenceDate or template`);
  }

  assertValidTimezone(input.timezone);
  const today = DateTime.now().setZone(input.timezone).toFormat("yyyy-MM-dd");
  const completedOn = current.properties.completedOn;
  const floatingBase = isCalendarDate(completedOn) ? completedOn : today;
  const anchorDate = series.anchorDate ?? occurrenceDate;
  const movedTo = current.properties.date;
  let after = isCalendarDate(movedTo) && movedTo > occurrenceDate ? movedTo : occurrenceDate;
  if (series.mode === "fixed" && after > occurrenceDate) {
    const passed = occurrenceDatesInRange(series.rule, anchorDate, occurrenceDate, after);
    await addTaskRecurrenceSkippedDates(
      client,
      seriesId,
      passed.filter((date) => date > occurrenceDate),
    );
  }
  const count = "count" in series.rule ? series.rule.count : undefined;
  if (series.mode === "floating" && count !== undefined) {
    if ((await countSeriesOccurrences(client, input.databaseId, seriesId)) >= count) return null;
  }
  const skippedDates = await getTaskRecurrenceSkippedDates(client, seriesId);
  let nextDate: string | null = null;
  for (let step = 0; step <= MAX_CLOSED_AHEAD; step++) {
    nextDate = firstOccurrenceAfter(series.rule, after, today, floatingBase, anchorDate);
    if (nextDate === null) return null;
    const stored = await findSeriesOccurrence(client, input.databaseId, seriesId, nextDate);
    if (stored === null && !skippedDates.has(nextDate)) break;
    if (stored?.status === "notDone") {
      await moveTaskRecurrenceToItem(client, seriesId, stored.id, input.itemId);
      await followSeriesMove(client, {
        databaseId: input.databaseId,
        fromItemId: input.itemId,
        to: { id: stored.id, occurrenceDate: nextDate },
        storedDays,
      });
      return null;
    }
    after = nextDate;
    nextDate = null;
  }
  if (nextDate === null) throw new Error(`Series ${seriesId} has over ${MAX_CLOSED_AHEAD} occurrences closed ahead`);

  const newItem = await createItemWithClient(
    client,
    {
      databaseId: input.databaseId,
      properties: await withoutSpacePersonalValues(client, input.databaseId, {
        ...templateProperties(series.template),
        ...completedOccurrenceProperties(current.properties),
        ...(await carriedAssignees(client, current.properties.assignees)),
        status: "notDone",
        date: nextDate,
        seriesId,
        occurrenceDate: nextDate,
        recurrence: current.properties.recurrence ?? null,
      }),
    },
    { allowedSystemKeys: SERIES_PROPERTY_KEYS, systemOwnerProcess: TASKS_MODULE_ID, writer: TASK_SERIES_WRITER },
  );
  await moveTaskRecurrenceToItem(client, seriesId, newItem.id, input.itemId);
  await copyCarriedRelationEdges(client, input.databaseId, input.itemId, newItem.id);
  await moveValueLinkItemSources(client, input.itemId, newItem.id);
  return newItem;
}

/**
 * Explicit allowlist of template keys; a null `name` is left out. A blank string `name` is passed on so the Tasks
 * transform refuses it and the completion rolls back.
 */
function templateProperties(template: TaskRecurrenceTemplate): Record<string, unknown> {
  return {
    ...(template.name !== null ? { name: template.name } : {}),
    timeFrom: template.timeFrom,
    timeTo: template.timeTo,
    notifications: template.notifications,
    alarm: template.alarm,
  };
}

/** `flagged` defaults to `false`, `description` to `null`. */
function completedOccurrenceProperties(properties: Record<string, unknown>): Record<string, unknown> {
  return {
    flagged: typeof properties.flagged === "boolean" ? properties.flagged : false,
    description: typeof properties.description === "string" ? properties.description : null,
  };
}

/**
 * Copies the edges of `CARRIED_RELATION_KEYS` from a task to a new occurrence of its series. Metadata is kept
 * unchanged. An edge whose counterpart was soft-deleted is dropped instead of letting endpoint validation abort the
 * caller's whole transaction over one stale link.
 */
export async function copyCarriedRelationEdges(
  client: PoolClient,
  tasksDatabaseId: string,
  fromItemId: string,
  toItemId: string,
): Promise<void> {
  const edges = await relationsStore.listAllRelationsForItem(client, fromItemId);
  for (const edge of edges) {
    const reldef = await relationsStore.getRelationDefinition(client, edge.relationDefinitionId);
    if (!reldef) continue;
    const taskIsItemA = edge.itemA === fromItemId;
    const taskPropertyId = taskIsItemA ? reldef.propertyIdA : reldef.propertyIdB;
    if (taskPropertyId === null) continue;
    const taskProperty = await propertiesStore.getProperty(client, taskPropertyId);
    if (
      !taskProperty ||
      taskProperty.databaseId !== tasksDatabaseId ||
      !CARRIED_RELATION_KEYS.includes(taskProperty.key)
    ) {
      continue;
    }
    const targetDatabaseId = taskProperty.config.targetDatabaseId;
    if (typeof targetDatabaseId !== "string") continue;
    const counterpartId = taskIsItemA ? edge.itemB : edge.itemA;
    const counterpart = await itemsStore.getItemById(client, targetDatabaseId, counterpartId);
    if (!counterpart || counterpart.deletedAt) continue;
    await createRelationWithClient(
      client,
      {
        relationPropertyId: taskProperty.id,
        callerItemId: toItemId,
        targetItemId: counterpartId,
        metadata: edge.metadata,
      },
      TASKS_RELATION_CONTEXT,
    );
  }
}
