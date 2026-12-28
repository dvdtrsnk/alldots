import { DateTime } from "luxon";
import type { HabitScheduleEpoch } from "./taskHabitStore.js";
import { occurrenceDatesInRange } from "./nextDueDate.js";

/** How far back the schedule is walked, so a habit started years ago cannot make one read walk the calendar for ever. */
export const HABIT_HISTORY_DAYS = 3660;

/** The status a stored occurrence of the series holds, by `occurrenceDate`. */
export type StoredOccurrenceStatus = "notDone" | "done" | "wontDo" | "missed";

export type HabitDayState = "done" | "skipped" | "missed" | "pending";

export interface HabitDay {
  date: string;
  state: HabitDayState;
}

export interface HabitStats {
  currentStreak: number;
  bestStreak: number;
  doneCount: number;
  rate30: number | null;
  rate90: number | null;
  rateAll: number | null;
  /** The completion rate by ISO weekday, Monday first; `null` for a weekday with no judged day. */
  weekdayRates: (number | null)[];
  /** The last day the habit was done on, `null` before the first completion. */
  lastDoneOn: string | null;
  /** The state of today when it is a scheduled day. */
  today: HabitDayState | null;
}

export interface HabitStatsInput {
  epochs: readonly HabitScheduleEpoch[];
  /** `task_recurrence.skipped_dates` of the series: days the series moved past without a record. */
  skippedDates: ReadonlySet<string>;
  stored: ReadonlyMap<string, StoredOccurrenceStatus>;
  /** The last day the habit counts; `null` while it runs. */
  endedOn: string | null;
  today: string;
}

function addDays(day: string, days: number): string {
  const result = DateTime.fromISO(day, { zone: "utc" }).plus({ days }).toISODate();
  if (result === null) throw new RangeError(`Invalid calendar date ${day}`);
  return result;
}

/**
 * The days the schedule gives from the first epoch up to `last`, each under the epoch that was current on it. A
 * floating series has no dates before its occurrences exist, so only its stored occurrences count as scheduled.
 */
function scheduledDays(input: HabitStatsInput, last: string): Set<string> {
  const days = new Set<string>();
  const floor = addDays(input.today, -HABIT_HISTORY_DAYS);
  input.epochs.forEach((epoch, index) => {
    if (epoch.mode === "floating") return;
    const next = input.epochs[index + 1];
    const from = epoch.from < floor ? floor : epoch.from;
    const to = next && addDays(next.from, -1) < last ? addDays(next.from, -1) : last;
    for (const date of occurrenceDatesInRange(epoch.rule, epoch.anchorDate, from, to)) days.add(date);
  });
  for (const date of input.skippedDates) days.delete(date);
  for (const date of input.stored.keys()) if (date <= last && date >= floor) days.add(date);
  return days;
}

/**
 * The state of every scheduled day up to today, ascending. Days the schedule does not give are absent, so nothing
 * below can count one against the person.
 *
 * `wontDo` is a decision to skip and neither extends nor breaks a streak. A day that passed with no completion is
 * `missed` even when no occurrence was ever stored for it, because the nightly close stores only the latest missed
 * occurrence. The latest scheduled day stays `pending` while its occurrence is still open, as the occurrence is
 * closed only when the series repeats.
 */
export function habitDays(input: HabitStatsInput): HabitDay[] {
  const last = input.endedOn !== null && input.endedOn < input.today ? input.endedOn : input.today;
  const dates = [...scheduledDays(input, last)].sort();
  const latest = dates[dates.length - 1];
  return dates.map((date) => {
    const status = input.stored.get(date);
    if (status === "done") return { date, state: "done" };
    if (status === "wontDo") return { date, state: "skipped" };
    const stillOpen = date === latest && input.endedOn === null;
    return { date, state: date >= input.today || stillOpen ? "pending" : "missed" };
  });
}

function rate(days: readonly HabitDay[]): number | null {
  const done = days.filter((day) => day.state === "done").length;
  const judged = days.filter((day) => day.state === "done" || day.state === "missed").length;
  return judged === 0 ? null : done / judged;
}

export function computeHabitStats(input: HabitStatsInput): { days: HabitDay[]; stats: HabitStats } {
  const days = habitDays(input);

  let best = 0;
  let run = 0;
  for (const day of days) {
    if (day.state === "done") {
      run += 1;
      best = Math.max(best, run);
    } else if (day.state === "missed") {
      run = 0;
    }
  }
  let current = 0;
  for (let index = days.length - 1; index >= 0; index--) {
    const state = days[index]!.state;
    if (state === "done") current += 1;
    else if (state === "missed") break;
  }

  const since = (count: number): HabitDay[] => {
    const from = addDays(input.today, -(count - 1));
    return days.filter((day) => day.date >= from);
  };
  const weekdayRates = Array.from({ length: 7 }, (_, index) =>
    rate(days.filter((day) => DateTime.fromISO(day.date, { zone: "utc" }).weekday === index + 1)),
  );
  const lastDone = [...days].reverse().find((day) => day.state === "done");
  const todayDay = days.find((day) => day.date === input.today);

  return {
    days,
    stats: {
      currentStreak: current,
      bestStreak: best,
      doneCount: days.filter((day) => day.state === "done").length,
      rate30: rate(since(30)),
      rate90: rate(since(90)),
      rateAll: rate(days),
      weekdayRates,
      lastDoneOn: lastDone?.date ?? null,
      today: todayDay?.state ?? null,
    },
  };
}
