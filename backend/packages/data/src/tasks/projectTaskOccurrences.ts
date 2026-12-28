import { DateTime } from "luxon";
import type { PoolClient } from "pg";
import { z } from "zod";
import { assertKnownValue } from "../dbRowValidation.js";
import { ValidationError } from "../errors.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { ItemRow } from "../types.js";
import { occurrenceDatesInRange } from "./nextDueDate.js";
import {
  parseTaskRecurrenceRule,
  TASK_RECURRENCE_MODES,
  type TaskRecurrenceMode,
  type TaskRecurrenceRule,
} from "./taskRecurrenceRule.js";
import { TASK_DISPLAY_DAY_SQL } from "./taskDisplayDaySql.js";
import { parseTaskRecurrenceTemplate } from "./taskRecurrenceStore.js";

/** Longest range, in days with both ends counted. */
const MAX_RANGE_DAYS = 400;

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface ProjectTaskOccurrencesInput {
  from: string;
  /** Inclusive. */
  to: string;
  /** The caller's today, `YYYY-MM-DD`: virtual occurrences before it are `missed`, the others `notDone`. */
  today: string;
}

/** The stored item when materialized, otherwise a virtual occurrence addressed as `<seriesId>@<occurrenceDate>`. */
export type ProjectedTaskOccurrence =
  | { virtual: false; seriesId: string; occurrenceDate: string; item: ItemRow }
  | { virtual: true; id: string; seriesId: string; occurrenceDate: string; properties: Record<string, unknown> };

const seriesRowSchema = z.object({
  series_id: z.string(),
  mode: z.string(),
  rule: z.unknown(),
  anchor_date: z.string(),
  template: z.unknown(),
  active: z.boolean(),
  last_occurrence: z.string().nullable(),
  skipped_dates: z.array(z.string()),
  current_occurrence: z.string().nullable(),
  current_date: z.string().nullable(),
  stored_count: z.number(),
});

const itemRowSchema = z.object({
  id: z.string(),
  database_id: z.string(),
  properties: z.record(z.string(), z.unknown()),
  computed: z.record(z.string(), z.unknown()),
  created_at: z.date(),
  updated_at: z.date(),
  version: z.string(),
  created_by: z.string().nullable(),
  last_edited_by: z.string().nullable(),
  series_id: z.string(),
  occurrence_date: z.string(),
});

function calendarDateOrNull(value: string | null): string | null {
  return value !== null && CALENDAR_DATE.test(value) && DateTime.fromISO(value, { zone: "utc" }).isValid ? value : null;
}

/**
 * A fixed series' rule dates from its anchor. A floating series steps from its current occurrence's day, after
 * that day, and with a `count` only as many as its stored occurrences leave; without a current occurrence it has
 * no virtual dates.
 */
function virtualDates(
  entry: {
    mode: TaskRecurrenceMode;
    rule: TaskRecurrenceRule;
    anchorDate: string;
    currentDay: string | null;
    storedCount: number;
  },
  from: string,
  to: string,
): string[] {
  if (entry.mode === "fixed") return occurrenceDatesInRange(entry.rule, entry.anchorDate, from, to);
  if (entry.currentDay === null) return [];
  const count = "count" in entry.rule ? entry.rule.count : undefined;
  if (count !== undefined && entry.storedCount >= count) return [];
  // The current occurrence is step 0 of the remaining count.
  const rule = count === undefined ? entry.rule : { ...entry.rule, count: count - entry.storedCount + 1 };
  const currentDay = entry.currentDay;
  return occurrenceDatesInRange(rule, currentDay, from, to).filter((date) => date > currentDay);
}

function requireCalendarDate(value: string, field: keyof ProjectTaskOccurrencesInput): DateTime {
  const day = CALENDAR_DATE.test(value) ? DateTime.fromISO(value, { zone: "utc" }) : null;
  if (!day?.isValid) throw new ValidationError(`'${field}' must be a calendar date YYYY-MM-DD`, { field });
  return day;
}

/**
 * Projects every recurring series over `[from, to]`. For each rule date in range and not before `anchor_date`,
 * returns the non-deleted materialized item, else a virtual occurrence from the template plus `date` and `status`
 * (`missed` before `today`, else `notDone`). The anchor bounds virtual dates only: materialized occurrences in range
 * are always returned, and so is one moved into the range from an `occurrenceDate` outside it. An inactive series
 * projects nothing after its last materialized occurrence.
 *
 * No virtual occurrence is projected on a date the series skipped (`skipped_dates`), nor on a rule date after the
 * current occurrence's `occurrenceDate` up to the day it was moved to: moving it later takes those dates' place.
 * A floating series' virtual dates step from the current occurrence's day, since its next dates depend on when
 * that one is completed; its `count` is what the stored occurrences have left.
 *
 * At most two queries whatever the range. Ranges over 400 days, inverted ranges and non-dates are a
 * `ValidationError`. Writes nothing.
 */
export async function projectTaskOccurrences(
  client: PoolClient,
  input: ProjectTaskOccurrencesInput,
): Promise<ProjectedTaskOccurrence[]> {
  const from = requireCalendarDate(input.from, "from");
  const to = requireCalendarDate(input.to, "to");
  requireCalendarDate(input.today, "today");
  if (to < from) throw new ValidationError("'to' must not be before 'from'", { field: "to" });
  if (to.diff(from, "days").days + 1 > MAX_RANGE_DAYS) {
    throw new ValidationError(`A projection covers at most ${MAX_RANGE_DAYS} days`, { field: "to" });
  }

  const seriesResult = await client.query<z.input<typeof seriesRowSchema>>(
    `SELECT r.series_id::text AS series_id, r.mode, r.rule, r.anchor_date::text AS anchor_date, r.template, r.active,
       CASE WHEN r.active THEN NULL ELSE (
         SELECT max(i.properties->>'occurrenceDate') FROM items i
         WHERE i.database_id = (SELECT id FROM databases WHERE owner_module_id = $1)
           AND i.deleted_at IS NULL AND i.properties->>'seriesId' = r.series_id::text
       ) END AS last_occurrence,
       r.skipped_dates::text[] AS skipped_dates,
       cur.properties->>'occurrenceDate' AS current_occurrence,
       cur.properties->>'date' AS current_date,
       CASE WHEN r.mode = 'floating' THEN (
         SELECT count(*)::int FROM items i
         WHERE i.database_id = (SELECT id FROM databases WHERE owner_module_id = $1)
           AND i.deleted_at IS NULL AND i.properties->>'seriesId' = r.series_id::text
       ) ELSE 0 END AS stored_count
     FROM task_recurrence r
     LEFT JOIN items cur ON cur.id = r.item_id AND cur.deleted_at IS NULL
       AND cur.properties->>'seriesId' = r.series_id::text
     WHERE r.series_id IS NOT NULL AND r.anchor_date IS NOT NULL
     ORDER BY r.series_id`,
    [TASKS_MODULE_ID],
  );
  const series = seriesResult.rows.map((raw) => {
    const row = seriesRowSchema.parse(raw);
    const mode = assertKnownValue(TASK_RECURRENCE_MODES, row.mode, "task recurrence mode");
    const currentOccurrence = calendarDateOrNull(row.current_occurrence);
    const currentDay = calendarDateOrNull(row.current_date) ?? currentOccurrence;
    return {
      seriesId: row.series_id,
      mode,
      rule: parseTaskRecurrenceRule(mode, row.rule),
      anchorDate: row.anchor_date,
      template: parseTaskRecurrenceTemplate(row.template),
      lastVirtualDate: row.active ? input.to : row.last_occurrence,
      skipped: new Set(row.skipped_dates),
      currentOccurrence,
      currentDay,
      storedCount: row.stored_count,
    };
  });
  if (series.length === 0) return [];

  // TASK_DISPLAY_DAY_SQL is a module constant built from hardcoded property keys; no user input reaches it.
  const itemsResult = await client.query<z.input<typeof itemRowSchema>>(
    `SELECT i.id, i.database_id, i.properties, i.computed, i.created_at, i.updated_at, i.version,
       i.created_by, i.last_edited_by, i.properties->>'seriesId' AS series_id, i.properties->>'occurrenceDate' AS occurrence_date
     FROM items i
     WHERE i.database_id = (SELECT id FROM databases WHERE owner_module_id = $1) AND i.deleted_at IS NULL
       AND i.properties->>'seriesId' = ANY($2::text[])
       AND (i.properties->>'occurrenceDate' BETWEEN $3 AND $4
            OR ${TASK_DISPLAY_DAY_SQL} COLLATE "C" BETWEEN $3 AND $4)
     ORDER BY i.properties->>'occurrenceDate', i.id`,
    [TASKS_MODULE_ID, series.map((entry) => entry.seriesId), input.from, input.to],
  );
  const occurrences: ProjectedTaskOccurrence[] = [];
  const materialized = new Set<string>();
  for (const raw of itemsResult.rows) {
    const row = itemRowSchema.parse(raw);
    materialized.add(`${row.series_id}@${row.occurrence_date}`);
    occurrences.push({
      virtual: false,
      seriesId: row.series_id,
      occurrenceDate: row.occurrence_date,
      item: {
        id: row.id,
        databaseId: row.database_id,
        properties: row.properties,
        computed: row.computed,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
        // The query reads non-deleted items only.
        deletedAt: null,
        version: row.version,
        createdBy: row.created_by,
        lastEditedBy: row.last_edited_by,
      },
    });
  }

  for (const entry of series) {
    if (entry.lastVirtualDate === null) continue;
    const end = entry.lastVirtualDate < input.to ? entry.lastVirtualDate : input.to;
    for (const date of virtualDates(entry, input.from, end)) {
      const id = `${entry.seriesId}@${date}`;
      if (materialized.has(id) || entry.skipped.has(date)) continue;
      const { currentOccurrence, currentDay } = entry;
      if (currentOccurrence !== null && currentDay !== null && date > currentOccurrence && date <= currentDay) continue;
      occurrences.push({
        virtual: true,
        id,
        seriesId: entry.seriesId,
        occurrenceDate: date,
        properties: {
          ...entry.template,
          date,
          status: date < input.today ? "missed" : "notDone",
        },
      });
    }
  }
  return occurrences.sort(
    (a, b) => a.occurrenceDate.localeCompare(b.occurrenceDate) || a.seriesId.localeCompare(b.seriesId),
  );
}
