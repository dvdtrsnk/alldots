import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { z } from "zod";
import { requireAffectedRows } from "../db/pool.js";
import type { Queryable } from "../db/pool.js";
import { assertKnownValue } from "../dbRowValidation.js";
import { getSystemTimezone } from "../systemSettings.js";
import { today as calendarToday } from "../calendarTime.js";
import {
  parseTaskRecurrenceRule,
  TASK_RECURRENCE_MODES,
  type TaskRecurrenceMode,
  type TaskRecurrenceRule,
} from "./taskRecurrenceRule.js";

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

const epochSchema = z.strictObject({
  from: z.string().regex(CALENDAR_DATE),
  mode: z.enum(TASK_RECURRENCE_MODES),
  rule: z.unknown(),
  anchorDate: z.string().regex(CALENDAR_DATE),
});

/** The schedule a habit's series followed from `from` until the next epoch starts. */
export interface HabitScheduleEpoch {
  from: string;
  mode: TaskRecurrenceMode;
  rule: TaskRecurrenceRule;
  anchorDate: string;
}

export interface TaskHabit {
  seriesId: string;
  enabledOn: string;
  endedOn: string | null;
  epochs: HabitScheduleEpoch[];
}

type TaskHabitDbRow = {
  series_id: string;
  enabled_on: string;
  ended_on: string | null;
  schedule_epochs: unknown;
};

const COLUMNS = "series_id, enabled_on::text AS enabled_on, ended_on::text AS ended_on, schedule_epochs";

function parseEpochs(raw: unknown): HabitScheduleEpoch[] {
  const parsed = z.array(epochSchema).safeParse(raw);
  if (!parsed.success) throw new Error("Malformed task habit schedule epochs in database row");
  return parsed.data.map((epoch) => {
    const mode = assertKnownValue(TASK_RECURRENCE_MODES, epoch.mode, "task habit epoch mode");
    return { from: epoch.from, mode, rule: parseTaskRecurrenceRule(mode, epoch.rule), anchorDate: epoch.anchorDate };
  });
}

function mapRow(row: TaskHabitDbRow): TaskHabit {
  return {
    seriesId: row.series_id,
    enabledOn: row.enabled_on,
    endedOn: row.ended_on,
    epochs: parseEpochs(row.schedule_epochs),
  };
}

/** The tenant's calendar day, the same clock the nightly close and the Today list use. */
export async function tenantToday(client: Queryable, at?: Date): Promise<string> {
  return calendarToday(await getSystemTimezone(client), at);
}

/** `forUpdate` needs a `PoolClient`: on a bare pool the lock would be released at once. */
export function getTaskHabit(client: PoolClient, seriesId: string, forUpdate: true): Promise<TaskHabit | null>;
export function getTaskHabit(client: Queryable, seriesId: string, forUpdate?: false): Promise<TaskHabit | null>;
export async function getTaskHabit(client: Queryable, seriesId: string, forUpdate = false): Promise<TaskHabit | null> {
  const { rows } = await client.query<TaskHabitDbRow>(
    `SELECT ${COLUMNS} FROM task_habits WHERE series_id = $1::uuid${forUpdate ? " FOR UPDATE" : ""}`,
    [seriesId],
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function listTaskHabits(client: Queryable): Promise<TaskHabit[]> {
  const { rows } = await client.query<TaskHabitDbRow>(
    `SELECT ${COLUMNS} FROM task_habits ORDER BY enabled_on, series_id`,
  );
  return rows.map(mapRow);
}

/**
 * Makes the series a habit, or reopens an ended one. The first epoch starts on the series' anchor day, so the habit
 * has the history of the series from its start under the schedule it has now. Call holding the series row lock.
 */
export async function enableTaskHabit(
  client: PoolClient,
  input: { seriesId: string; today: string; mode: TaskRecurrenceMode; rule: TaskRecurrenceRule; anchorDate: string },
): Promise<TaskHabit> {
  const existing = await getTaskHabit(client, input.seriesId, true);
  if (existing) {
    if (existing.endedOn === null) return existing;
    const epochs = appendEpoch(existing.epochs, {
      from: input.today,
      mode: input.mode,
      rule: input.rule,
      anchorDate: input.anchorDate,
    });
    const reopened = await client.query(
      "UPDATE task_habits SET ended_on = NULL, schedule_epochs = $2::jsonb WHERE series_id = $1::uuid",
      [input.seriesId, JSON.stringify(epochs)],
    );
    requireAffectedRows(reopened, "task_habits row");
    return { ...existing, endedOn: null, epochs };
  }
  const epochs: HabitScheduleEpoch[] = [
    { from: input.anchorDate, mode: input.mode, rule: input.rule, anchorDate: input.anchorDate },
  ];
  await client.query(
    `INSERT INTO task_habits (series_id, enabled_on, schedule_epochs) VALUES ($1::uuid, $2::date, $3::jsonb)`,
    [input.seriesId, input.today, JSON.stringify(epochs)],
  );
  return { seriesId: input.seriesId, enabledOn: input.today, endedOn: null, epochs };
}

/** Call holding the series row lock. A series that is no habit is left alone. */
export async function endTaskHabit(client: PoolClient, seriesId: string, today: string): Promise<boolean> {
  const result = await client.query(
    "UPDATE task_habits SET ended_on = $2::date WHERE series_id = $1::uuid AND ended_on IS NULL",
    [seriesId, today],
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Starts a new schedule epoch on `today` when the series is a running habit, so days before it keep the schedule they
 * had. Call holding the series row lock, in the transaction that replaces the series' rule.
 */
export async function recordHabitScheduleChange(
  client: PoolClient,
  seriesId: string,
  epoch: Omit<HabitScheduleEpoch, "from">,
  today: string,
): Promise<void> {
  const habit = await getTaskHabit(client, seriesId, true);
  if (!habit || habit.endedOn !== null) return;
  const epochs = appendEpoch(habit.epochs, { ...epoch, from: today });
  const result = await client.query("UPDATE task_habits SET schedule_epochs = $2::jsonb WHERE series_id = $1::uuid", [
    seriesId,
    JSON.stringify(epochs),
  ]);
  requireAffectedRows(result, "task_habits row");
}

/** An epoch that starts on the day the last one started replaces it; an unchanged schedule adds nothing. */
function appendEpoch(epochs: HabitScheduleEpoch[], next: HabitScheduleEpoch): HabitScheduleEpoch[] {
  const last = epochs[epochs.length - 1];
  if (
    last &&
    last.mode === next.mode &&
    last.anchorDate === next.anchorDate &&
    isDeepStrictEqual(last.rule, next.rule)
  ) {
    return epochs;
  }
  if (last && last.from >= next.from) return [...epochs.slice(0, -1), { ...next, from: last.from }];
  return [...epochs, next];
}
