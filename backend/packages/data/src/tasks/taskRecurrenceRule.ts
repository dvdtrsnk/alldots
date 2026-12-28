import { DateTime } from "luxon";
import { z } from "zod";

/** Deliberately identical to scheduler/rule.ts's weekdays, which are not exported. */
const weekday = z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);
export type Weekday = z.infer<typeof weekday>;

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;
const calendarDate = z
  .string()
  .refine((value) => CALENDAR_DATE.test(value) && DateTime.fromISO(value, { zone: "utc" }).isValid, {
    message: "Must be a calendar date YYYY-MM-DD",
  });

/** The longest gap each kind of rule may repeat at, in its own period (days, weeks, months or years). */
const MAX_INTERVAL = { days: 365, weeks: 52, months: 24, years: 10 } as const;
/** The longest gap a floating rule may wait, in its unit; a floating year is twelve months. */
const MAX_FLOATING_N = { days: 365, weeks: 52, months: 120 } as const;
/** The most occurrences a series may be limited to, and the most specific dates it may list. */
const MAX_COUNT = 999;
const MAX_SPECIFIC_DATES = 366;

// n:-1 means "the last given weekday in the month"; 0 is not a valid ordinal, and no month has a sixth weekday.
const ordinal = z
  .number()
  .int()
  .min(-1)
  .max(5)
  .refine((v) => v !== 0, "n must not be 0");

// camelCase `kind` discriminators, as in scheduler/rule.ts's stored rules. The four kinds below are the ones Events
// share; their schemas stay exactly as Events accept them.
const weekdaysRule = z.object({ kind: z.literal("weekdays"), days: z.array(weekday).min(1) });
const monthDatesRule = z.object({
  kind: z.literal("monthDates"),
  dates: z.array(z.number().int().min(1).max(31)).min(1),
});
const nthWeekdayRule = z.object({
  kind: z.literal("nthWeekday"),
  n: z
    .number()
    .int()
    .refine((v) => v !== 0, "n must not be 0"),
  weekday,
});
const yearDatesFields = {
  kind: z.literal("yearDates"),
  month: z.number().int().min(1).max(12),
  day: z.number().int().min(1).max(31),
};
const yearDayExists = ({ month, day }: { month: number; day: number }) => day <= DAYS_IN_MONTH[month - 1]!;
const yearDayMessage = { message: "Day does not exist in month", path: ["day"] };
const yearDatesRule = z.object(yearDatesFields).refine(yearDayExists, yearDayMessage);

/** The fixed rules Events accept: no interval, no end, no task-only kinds. */
export const fixedRecurrenceRuleSchema = z.discriminatedUnion("kind", [
  weekdaysRule,
  monthDatesRule,
  nthWeekdayRule,
  yearDatesRule,
]);
export type FixedRecurrenceRule = z.infer<typeof fixedRecurrenceRuleSchema>;

/**
 * What every task rule may add. `interval` repeats every n-th period of the rule's kind, counted from the series'
 * anchor date; `until` is the last day an occurrence may fall on; `count` the number of occurrences, the anchor
 * included. `skipWeekends` drops a Saturday or Sunday occurrence instead of moving it.
 */
const endFields = {
  until: calendarDate.optional(),
  count: z.number().int().min(1).max(MAX_COUNT).optional(),
};
const intervalField = (max: number) => ({ interval: z.number().int().min(1).max(max).optional() });

const taskWeekdaysRule = weekdaysRule.extend({ ...intervalField(MAX_INTERVAL.weeks), ...endFields });
const taskMonthDatesRule = z.object({
  kind: z.literal("monthDates"),
  // -1 is the last day of each month.
  dates: z
    .array(
      z
        .number()
        .int()
        .min(-1)
        .max(31)
        .refine((v) => v !== 0, "0 is not a day of the month"),
    )
    .min(1),
  skipWeekends: z.boolean().optional(),
  ...intervalField(MAX_INTERVAL.months),
  ...endFields,
});
const taskNthWeekdayRule = nthWeekdayRule.extend({ ...intervalField(MAX_INTERVAL.months), ...endFields });
const taskYearDatesRule = z.object({ ...yearDatesFields, ...intervalField(MAX_INTERVAL.years), ...endFields });
const taskDaysRule = z.object({
  kind: z.literal("days"),
  skipWeekends: z.boolean().optional(),
  ...intervalField(MAX_INTERVAL.days),
  ...endFields,
});
/** The first (n:1) or last (n:-1) Monday-to-Friday day of the month; holidays are not known here. */
const taskMonthWorkdayRule = z.object({
  kind: z.literal("monthWorkday"),
  n: z.union([z.literal(1), z.literal(-1)]),
  ...intervalField(MAX_INTERVAL.months),
  ...endFields,
});
const taskYearNthWeekdayRule = z.object({
  kind: z.literal("yearNthWeekday"),
  month: z.number().int().min(1).max(12),
  n: ordinal,
  weekday,
  ...intervalField(MAX_INTERVAL.years),
  ...endFields,
});
/** An explicit list of days; the series ends after the last one. */
const taskSpecificDatesRule = z.object({
  kind: z.literal("dates"),
  dates: z.array(calendarDate).min(1).max(MAX_SPECIFIC_DATES),
});

export const taskFixedRecurrenceRuleSchema = z
  .discriminatedUnion("kind", [
    taskWeekdaysRule,
    taskMonthDatesRule,
    taskNthWeekdayRule,
    taskYearDatesRule,
    taskDaysRule,
    taskMonthWorkdayRule,
    taskYearNthWeekdayRule,
    taskSpecificDatesRule,
  ])
  .superRefine((rule, context) => {
    if (rule.kind === "yearDates" && !yearDayExists(rule)) {
      context.addIssue({ code: "custom", ...yearDayMessage });
    }
    if ("until" in rule && "count" in rule && rule.until !== undefined && rule.count !== undefined) {
      context.addIssue({ code: "custom", message: "A series ends either by a date or by a count", path: ["count"] });
    }
  })
  .transform((rule) => {
    if (rule.kind !== "dates") return rule;
    return { ...rule, dates: [...new Set(rule.dates)].sort() };
  });
export type TaskFixedRecurrenceRule = z.infer<typeof taskFixedRecurrenceRuleSchema>;

export const floatingRecurrenceRuleSchema = z
  .object({
    unit: z.enum(["days", "weeks", "months"]),
    n: z.number().int().positive(),
    /** Only for `days`: a next date on a Saturday or Sunday moves to the Monday after. */
    skipWeekends: z.boolean().optional(),
    ...endFields,
  })
  .superRefine((rule, context) => {
    if (rule.skipWeekends !== undefined && rule.unit !== "days") {
      context.addIssue({ code: "custom", message: "Only a rule in days skips weekends", path: ["skipWeekends"] });
    }
    if (rule.n > MAX_FLOATING_N[rule.unit]) {
      context.addIssue({ code: "custom", message: "n exceeds the longest interval for its unit", path: ["n"] });
    }
    if (rule.until !== undefined && rule.count !== undefined) {
      context.addIssue({ code: "custom", message: "A series ends either by a date or by a count", path: ["count"] });
    }
  });
export type FloatingRecurrenceRule = z.infer<typeof floatingRecurrenceRuleSchema>;

export const TASK_RECURRENCE_MODES = ["fixed", "floating"] as const;
export type TaskRecurrenceMode = (typeof TASK_RECURRENCE_MODES)[number];

/** Event rules are a subset of task rules, so the date maths in `nextDueDate.ts` serves both. */
export type TaskRecurrenceRule = TaskFixedRecurrenceRule | FixedRecurrenceRule | FloatingRecurrenceRule;

export function parseTaskRecurrenceRule(mode: TaskRecurrenceMode, raw: unknown): TaskRecurrenceRule {
  return mode === "fixed" ? taskFixedRecurrenceRuleSchema.parse(raw) : floatingRecurrenceRuleSchema.parse(raw);
}
