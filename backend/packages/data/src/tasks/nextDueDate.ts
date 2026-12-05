import { DateTime } from "luxon";
import type {
  FixedRecurrenceRule,
  FloatingRecurrenceRule,
  TaskFixedRecurrenceRule,
  TaskRecurrenceRule,
  Weekday,
} from "./taskRecurrenceRule.js";

// The rule schema validates against the same seven names, so the map is total.
const WEEKDAY_TO_LUXON: Record<Weekday, number> = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 7 };

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Eight years covers a skipped Gregorian century for a February 29 rule. */
const FIXED_LOOKBACK_DAYS = 8 * 366;

/** No walk over calendar days goes further than this, so a rule that never matches again ends instead of hanging. */
const MAX_WALK_DAYS = 100 * 366;

type AnyFixedRule = TaskFixedRecurrenceRule | FixedRecurrenceRule;

/** Calendar days are compared in UTC: a `YYYY-MM-DD` value has no time zone of its own. */
function parseDay(value: string, label: string): DateTime {
  const day = CALENDAR_DATE.test(value) ? DateTime.fromISO(value, { zone: "utc" }) : null;
  if (!day?.isValid) throw new RangeError(`${label} must be a calendar date YYYY-MM-DD`);
  return day;
}

function toDay(day: DateTime): string {
  const iso = day.toISODate();
  if (iso === null) throw new RangeError("Invalid calendar date");
  return iso;
}

/** Fixed rules carry a `kind` discriminator; floating rules never do. */
function isFixedRule(rule: TaskRecurrenceRule): rule is AnyFixedRule {
  return "kind" in rule;
}

function isWeekend(day: DateTime): boolean {
  return day.weekday >= 6;
}

function intervalOf(rule: AnyFixedRule): number {
  return "interval" in rule && rule.interval !== undefined ? rule.interval : 1;
}

function skipsWeekends(rule: TaskRecurrenceRule): boolean {
  return "skipWeekends" in rule && rule.skipWeekends === true;
}

function untilOf(rule: TaskRecurrenceRule): DateTime | null {
  return "until" in rule && rule.until !== undefined ? parseDay(rule.until, "until") : null;
}

function countOf(rule: TaskRecurrenceRule): number | null {
  return "count" in rule && rule.count !== undefined ? rule.count : null;
}

function nthWeekdayOfMonth(monthStart: DateTime, weekday: Weekday, n: number): DateTime {
  const targetWeekday = WEEKDAY_TO_LUXON[weekday];
  if (n > 0) {
    const firstOfKind = monthStart.plus({ days: (targetWeekday - monthStart.weekday + 7) % 7 });
    return firstOfKind.plus({ weeks: n - 1 });
  }
  // n < 0: count backward from the last day of the month. n:-1 = last occurrence.
  const monthEnd = monthStart.endOf("month").startOf("day");
  const lastOfKind = monthEnd.minus({ days: (monthEnd.weekday - targetWeekday + 7) % 7 });
  return lastOfKind.plus({ weeks: n + 1 });
}

function isNthWeekday(day: DateTime, weekday: Weekday, n: number): boolean {
  const candidate = nthWeekdayOfMonth(day.startOf("month"), weekday, n).startOf("day");
  return candidate.month === day.month && candidate.hasSame(day, "day");
}

/** The first (n:1) or last (n:-1) Monday-to-Friday day of the month of `day`. */
function monthWorkday(day: DateTime, n: 1 | -1): DateTime {
  let candidate = n === 1 ? day.startOf("month") : day.endOf("month").startOf("day");
  while (isWeekend(candidate)) candidate = candidate.plus({ days: n });
  return candidate;
}

/** Whether `day` is on the rule's pattern, ignoring its interval, weekends and end. */
function matchesPattern(rule: AnyFixedRule, day: DateTime): boolean {
  switch (rule.kind) {
    case "weekdays":
      return rule.days.some((weekday) => WEEKDAY_TO_LUXON[weekday] === day.weekday);
    case "monthDates":
      return rule.dates.some((date) => (date === -1 ? day.day === day.daysInMonth : date === day.day));
    case "yearDates":
      return rule.month === day.month && rule.day === day.day;
    case "nthWeekday":
      return isNthWeekday(day, rule.weekday, rule.n);
    case "days":
      return true;
    case "monthWorkday":
      return monthWorkday(day, rule.n).hasSame(day, "day");
    case "yearNthWeekday":
      return rule.month === day.month && isNthWeekday(day, rule.weekday, rule.n);
    case "dates":
      return rule.dates.includes(toDay(day));
  }
}

/** Whether `day` falls in a period the rule repeats in: every `interval`-th day, week, month or year from `anchor`. */
function inRepeatedPeriod(rule: AnyFixedRule, anchor: DateTime, day: DateTime): boolean {
  const interval = intervalOf(rule);
  if (interval === 1) return true;
  const steps = (() => {
    switch (rule.kind) {
      case "days":
        return Math.round(day.diff(anchor, "days").days);
      case "weekdays":
        // Weeks start on Monday, as Luxon's ISO weeks do.
        return Math.round(day.startOf("week").diff(anchor.startOf("week"), "days").days / 7);
      case "monthDates":
      case "nthWeekday":
      case "monthWorkday":
        return (day.year - anchor.year) * 12 + day.month - anchor.month;
      case "yearDates":
      case "yearNthWeekday":
        return day.year - anchor.year;
      case "dates":
        return 0;
    }
  })();
  return ((steps % interval) + interval) % interval === 0;
}

/** An occurrence day of the rule from `anchor` on, before any `until` or `count` end. */
function isCandidate(rule: AnyFixedRule, anchor: DateTime, day: DateTime): boolean {
  return (
    day >= anchor &&
    matchesPattern(rule, day) &&
    inRepeatedPeriod(rule, anchor, day) &&
    !(skipsWeekends(rule) && isWeekend(day))
  );
}

/** The most calendar days between two occurrences of the rule, for bounding a walk to the next one. */
function gapHorizonDays(rule: AnyFixedRule): number {
  const interval = intervalOf(rule);
  switch (rule.kind) {
    case "days":
    case "weekdays":
      return 7 * interval + 7;
    case "monthDates":
    case "nthWeekday":
    case "monthWorkday":
      return 366 * interval + 31;
    case "yearDates":
    case "yearNthWeekday":
      return FIXED_LOOKBACK_DAYS * interval;
    case "dates":
      return MAX_WALK_DAYS;
  }
}

/**
 * The last day an occurrence may fall on, or `null` when the series does not end: the earlier of `until` and the
 * `count`-th occurrence (the anchor counted when it is on the rule), or the last listed date.
 */
function lastAllowedDay(rule: TaskRecurrenceRule, anchor: DateTime): DateTime | null {
  const until = untilOf(rule);
  if (!isFixedRule(rule)) return until;
  if (rule.kind === "dates") return parseDay(rule.dates[rule.dates.length - 1]!, "dates");
  const count = countOf(rule);
  if (count === null) return until;
  // Steps from one occurrence to the next, each step within the rule's largest gap, so a long interval or a high
  // count costs `count` steps rather than one long day-by-day walk.
  const gap = gapHorizonDays(rule);
  let day = anchor.minus({ days: 1 });
  for (let seen = 0; seen < count; seen++) {
    let next: DateTime | null = null;
    for (let offset = 1; offset <= gap && next === null; offset++) {
      const candidate = day.plus({ days: offset });
      if (until !== null && candidate > until) return until;
      if (isCandidate(rule, anchor, candidate)) next = candidate;
    }
    if (next === null) throw new Error("Fixed recurrence matched no date within its horizon");
    day = next;
  }
  return until !== null && until < day ? until : day;
}

/** The first occurrence strictly after `reference`, on or before the series' end, or `null` when there is none. */
function nextFixedDate(rule: AnyFixedRule, anchor: DateTime, reference: DateTime): DateTime | null {
  const end = lastAllowedDay(rule, anchor);
  if (rule.kind === "dates") {
    const next = rule.dates.find((date) => date > toDay(reference) && date >= toDay(anchor));
    return next === undefined ? null : parseDay(next, "dates");
  }
  const horizon = Math.min(
    gapHorizonDays(rule) + Math.max(0, Math.round(anchor.diff(reference, "days").days)),
    MAX_WALK_DAYS,
  );
  for (let offset = 1; offset <= horizon; offset++) {
    const candidate = reference.plus({ days: offset }).startOf("day");
    if (end !== null && candidate > end) return null;
    if (isCandidate(rule, anchor, candidate)) return candidate;
  }
  // A rule without an end that has no next day is impossible (as `nthWeekday` n:6 is), not finished.
  if (end === null) throw new Error("Fixed recurrence matched no date within its horizon");
  return null;
}

/** A Saturday or Sunday moves to the Monday after, when the floating rule skips weekends. */
function floatingLanding(rule: FloatingRecurrenceRule, day: DateTime): DateTime {
  if (!skipsWeekends(rule) || !isWeekend(day)) return day;
  return day.plus({ days: 8 - day.weekday });
}

/** The k-th date of a floating rule counted from `base`: always computed from `base`, so month ends do not drift. */
function floatingDate(rule: FloatingRecurrenceRule, base: DateTime, k: number): DateTime {
  return base.plus({ [rule.unit]: k * rule.n });
}

/** A starting step count near the smallest `k` whose floating date reaches `bound`; callers correct it by stepping. */
function estimateFloatingStep(rule: FloatingRecurrenceRule, base: DateTime, bound: DateTime): number {
  return Math.floor(bound.diff(base, rule.unit).as(rule.unit) / rule.n);
}

/**
 * The first date after `occurrenceDate` and not before `notBefore`, as `YYYY-MM-DD`, or `null` once the series has
 * ended (`until`, `count`, or past its last listed date). Fixed rules use the calendar alone, with any interval and
 * count counted from `anchorDate` (default: the occurrence itself, which is on the rule); floating rules step from
 * `floatingBase` (the advance passes `completedOn` for `done`, the write day for `wontDo`; defaults to
 * `notBefore`). A floating `count` needs the series' stored occurrences and is the caller's. Pure: no clock here.
 */
export function firstOccurrenceAfter(
  rule: TaskRecurrenceRule,
  occurrenceDate: string,
  notBefore: string,
  floatingBase: string = notBefore,
  anchorDate: string = occurrenceDate,
): string | null {
  const occurrence = parseDay(occurrenceDate, "occurrenceDate");
  const floor = parseDay(notBefore, "notBefore");
  const anchor = parseDay(anchorDate, "anchorDate");
  if (isFixedRule(rule)) {
    const next = nextFixedDate(
      rule,
      DateTime.min(anchor, occurrence),
      DateTime.max(occurrence, floor.minus({ days: 1 })),
    );
    return next === null ? null : toDay(next);
  }
  const base = parseDay(floatingBase, "floatingBase");
  const bound = DateTime.max(occurrence.plus({ days: 1 }), floor);
  let k = Math.max(1, estimateFloatingStep(rule, base, bound));
  while (k > 1 && floatingDate(rule, base, k - 1) >= bound) k--;
  while (floatingDate(rule, base, k) < bound) k++;
  const next = floatingLanding(rule, floatingDate(rule, base, k));
  const until = untilOf(rule);
  return until !== null && next > until ? null : toDay(next);
}

/**
 * The last date on or before `today` and not before `anchorDate` (the anchor itself included), or `null`. Dates
 * after the series' end are never returned. Pure.
 */
export function latestOccurrenceOnOrBefore(rule: TaskRecurrenceRule, anchorDate: string, today: string): string | null {
  const anchor = parseDay(anchorDate, "anchorDate");
  const end = lastAllowedDay(rule, anchor);
  const last = end !== null && end < parseDay(today, "today") ? end : parseDay(today, "today");
  if (last < anchor) return null;
  if (isFixedRule(rule)) {
    const earliest = DateTime.max(anchor, last.minus({ days: Math.max(FIXED_LOOKBACK_DAYS, gapHorizonDays(rule)) }));
    for (let day = last; day >= earliest; day = day.minus({ days: 1 })) {
      if (isCandidate(rule, anchor, day)) return toDay(day);
    }
    return null;
  }
  let k = Math.max(0, estimateFloatingStep(rule, anchor, last));
  while (k > 0 && floatingLanding(rule, floatingDate(rule, anchor, k)) > last) k--;
  while (floatingLanding(rule, floatingDate(rule, anchor, k + 1)) <= last) k++;
  return toDay(floatingLanding(rule, floatingDate(rule, anchor, k)));
}

/**
 * Ascending dates in `[from, to]`, not before `anchorDate` and not after the series' end. The caller bounds the
 * range; fixed rules walk it daily. A floating rule's `count` limits the steps counted from the anchor.
 */
export function occurrenceDatesInRange(
  rule: TaskRecurrenceRule,
  anchorDate: string,
  from: string,
  to: string,
): string[] {
  const anchor = parseDay(anchorDate, "anchorDate");
  const start = DateTime.max(anchor, parseDay(from, "from"));
  const ruleEnd = lastAllowedDay(rule, anchor);
  const requested = parseDay(to, "to");
  const end = ruleEnd !== null && ruleEnd < requested ? ruleEnd : requested;
  const dates: string[] = [];
  if (end < start) return dates;
  if (isFixedRule(rule)) {
    if (rule.kind === "dates") return rule.dates.filter((date) => date >= toDay(start) && date <= toDay(end));
    for (let day = start; day <= end; day = day.plus({ days: 1 })) {
      if (isCandidate(rule, anchor, day)) dates.push(toDay(day));
    }
    return dates;
  }
  const count = countOf(rule);
  let k = Math.max(0, estimateFloatingStep(rule, anchor, start) - 1);
  while (floatingLanding(rule, floatingDate(rule, anchor, k)) < start) k++;
  for (; count === null || k < count; k++) {
    const day = floatingLanding(rule, floatingDate(rule, anchor, k));
    if (day > end) break;
    const iso = toDay(day);
    if (dates[dates.length - 1] !== iso) dates.push(iso);
  }
  return dates;
}

/**
 * Whether `date` may start a series of `rule`. A fixed series starts only on one of its own days, so a Saturday
 * task given a Monday-to-Friday rule starts on the Monday after; a floating series starts any day except a weekend
 * one when it skips weekends.
 */
export function startsOnRule(rule: TaskRecurrenceRule, date: string): boolean {
  if (!isFixedRule(rule)) return !(skipsWeekends(rule) && isWeekend(parseDay(date, "date")));
  if (rule.kind === "dates") return rule.dates.includes(date);
  const day = parseDay(date, "date");
  return isCandidate(rule, day, day);
}

/** The first day on or after `date` a series of `rule` may start on (see `startsOnRule`), or `null`. */
export function firstStartOnOrAfter(rule: TaskRecurrenceRule, date: string): string | null {
  const day = parseDay(date, "date");
  if (startsOnRule(rule, date)) return date;
  if (!isFixedRule(rule)) return toDay(floatingLanding(rule, day));
  // Counted from the requested day, so a skipped weekend start keeps the interval's own sequence of days.
  const next = nextFixedDate(rule, day, day.minus({ days: 1 }));
  return next === null ? null : toDay(next);
}
