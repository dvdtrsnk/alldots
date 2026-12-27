import type { PoolClient } from "pg";
import { z } from "zod";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import {
  computeHabitStats,
  HABIT_HISTORY_DAYS,
  type HabitDay,
  type HabitStats,
  type StoredOccurrenceStatus,
} from "./habitStats.js";
import { firstOccurrenceAfter } from "./nextDueDate.js";
import { listTaskHabits, tenantToday, type TaskHabit } from "./taskHabitStore.js";
import type { TaskRecurrenceMode } from "./taskRecurrenceRule.js";

/** The most days of history one answer carries, whatever the request asks for. */
export const MAX_HABIT_WINDOW_DAYS = 400;
export const DEFAULT_HABIT_WINDOW_DAYS = 84;

export interface HabitView {
  seriesId: string;
  name: string | null;
  /** `ended` once the person stopped tracking, the series was switched off or its last occurrence has passed. */
  status: "active" | "ended";
  enabledOn: string;
  endedOn: string | null;
  /** The open occurrence a client can complete today, `null` when the series has none. */
  currentItemId: string | null;
  schedule: { mode: TaskRecurrenceMode; rule: unknown };
  stats: HabitStats;
  /** The scheduled days of the requested window, ascending; unscheduled days are absent. */
  days: HabitDay[];
}

const STATUSES = ["notDone", "done", "wontDo", "missed"] as const;
const occurrenceRowSchema = z.object({
  series_id: z.string(),
  occurrence_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(STATUSES).nullable(),
  name: z.string().nullable(),
});
const seriesRowSchema = z.object({
  series_id: z.string(),
  active: z.boolean(),
  item_id: z.string(),
  template_name: z.string().nullable(),
  skipped: z.array(z.string()),
});

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * Every habit the user tracks in the tenant in scope, with its stats and the scheduled days of the last `windowDays` days. A habit whose
 * occurrences are all trashed and whose series is off is not listed, so a trashed series leaves the list with its
 * tasks and returns with them.
 */
export async function loadHabits(
  client: PoolClient,
  options: { userId: string; windowDays: number; seriesId?: string; at?: Date },
): Promise<{ today: string; habits: HabitView[] }> {
  const today = await tenantToday(client, options.at);
  const all = await listTaskHabits(client, options.userId);
  const habits = options.seriesId ? all.filter((habit) => habit.seriesId === options.seriesId) : all;
  const tasks = await getDatabaseByModuleId(client, TASKS_MODULE_ID);
  if (!tasks || habits.length === 0) return { today, habits: [] };
  const seriesIds = habits.map((habit) => habit.seriesId);

  const occurrences = await client.query<Record<string, unknown>>(
    `SELECT properties->>'seriesId' AS series_id, properties->>'occurrenceDate' AS occurrence_date,
            properties->>'status' AS status, properties->>'name' AS name
     FROM items
     WHERE database_id = $1 AND deleted_at IS NULL AND properties->>'seriesId' = ANY($2::text[])
       AND properties->>'occurrenceDate' >= $3`,
    [tasks.id, seriesIds, addDays(today, -HABIT_HISTORY_DAYS)],
  );
  const series = await client.query<Record<string, unknown>>(
    `SELECT series_id::text AS series_id, active, item_id::text AS item_id, template->>'name' AS template_name,
            skipped_dates::text[] AS skipped
     FROM task_recurrence WHERE series_id = ANY($1::uuid[])`,
    [seriesIds],
  );
  const occurrenceRows = z.array(occurrenceRowSchema).parse(occurrences.rows);
  const seriesRows = new Map(
    z
      .array(seriesRowSchema)
      .parse(series.rows)
      .map((row) => [row.series_id, row]),
  );

  const views: HabitView[] = [];
  for (const habit of habits) {
    const own = occurrenceRows.filter((row) => row.series_id === habit.seriesId);
    const row = seriesRows.get(habit.seriesId);
    if (own.length === 0 && !row?.active) continue;
    views.push(habitView(habit, own, row, today, options.windowDays));
  }
  views.sort(
    (a, b) =>
      Number(a.status === "ended") - Number(b.status === "ended") ||
      (a.name ?? "").localeCompare(b.name ?? "") ||
      a.seriesId.localeCompare(b.seriesId),
  );
  return { today, habits: views };
}

function habitView(
  habit: TaskHabit,
  occurrences: readonly z.infer<typeof occurrenceRowSchema>[],
  series: z.infer<typeof seriesRowSchema> | undefined,
  today: string,
  windowDays: number,
): HabitView {
  const stored = new Map<string, StoredOccurrenceStatus>(
    occurrences.flatMap((row) => (row.status === null ? [] : [[row.occurrence_date, row.status] as const])),
  );
  const { days, stats } = computeHabitStats({
    epochs: habit.epochs,
    skippedDates: new Set(series?.skipped ?? []),
    stored,
    endedOn: habit.endedOn,
    today,
  });
  const schedule = habit.epochs[habit.epochs.length - 1]!;
  const latest = [...occurrences].sort((a, b) => b.occurrence_date.localeCompare(a.occurrence_date))[0];
  const seriesOn = series?.active === true;
  const futureDay =
    seriesOn && schedule.mode === "fixed"
      ? firstOccurrenceAfter(schedule.rule, today, addDays(today, 1), addDays(today, 1), schedule.anchorDate)
      : "floating";
  const finished = futureDay === null && stats.today !== "pending";
  const status = habit.endedOn !== null || !seriesOn || finished ? "ended" : "active";
  const from = addDays(today, -(windowDays - 1));
  return {
    seriesId: habit.seriesId,
    name: series?.template_name ?? latest?.name ?? null,
    status,
    enabledOn: habit.enabledOn,
    endedOn: habit.endedOn,
    currentItemId: seriesOn ? (series?.item_id ?? null) : null,
    schedule: { mode: schedule.mode, rule: schedule.rule },
    stats,
    days: days.filter((day) => day.date >= from),
  };
}

/** What the Overview shows: how many habits exist and how today stands. */
export interface HabitSummary {
  total: number;
  scheduledToday: number;
  doneToday: number;
}

export async function getHabitSummary(client: PoolClient, userId: string, at?: Date): Promise<HabitSummary> {
  const { habits } = await loadHabits(client, { userId, windowDays: 1, at });
  const active = habits.filter((habit) => habit.status === "active");
  return {
    total: habits.length,
    scheduledToday: active.filter((habit) => habit.stats.today !== null).length,
    doneToday: active.filter((habit) => habit.stats.today === "done").length,
  };
}
