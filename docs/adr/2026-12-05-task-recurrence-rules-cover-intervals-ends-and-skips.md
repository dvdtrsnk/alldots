---
status: accepted
date: 2026-12-05
area: [backend, mobile]
supersedes: []
superseded-by: null
---

# Task recurrence rules cover intervals, ends, skipped weekends and skips

## Context

A repeating task stored a fixed rule of four kinds (weekdays, month dates, nth weekday of a month, a yearly date) or a
floating rule (every n days, weeks or months from completion). The owner asked for the repeat model of established
task managers: every n-th day, week, month or year; the last day or the first and last workday of a month; a weekday
of a given month every year; a list of specific dates; skipping weekends; ending a series on a date or after a count;
and a skip that moves the current occurrence to the next date without leaving a record. Events share the four original
kinds, and their behaviour must not change.

## Decision

- Task rules are validated by `taskFixedRecurrenceRuleSchema` and `floatingRecurrenceRuleSchema`
  (`backend/packages/data/src/tasks/taskRecurrenceRule.ts`). Events keep `fixedRecurrenceRuleSchema` with the four
  original kinds and no extra fields. The date maths in `tasks/nextDueDate.ts` serves both, so an Event rule is
  read as a task rule without an interval or an end.
- New fixed kinds: `days`, `monthWorkday` (n 1 or -1, Monday to Friday, holidays unknown), `yearNthWeekday` and
  `dates`. `monthDates` accepts -1 for the last day of a month. Optional fields: `interval` (capped at 365 days,
  52 weeks, 24 months, 10 years), `skipWeekends` (on `days` and `monthDates`, and on floating `days`), and one of
  `until` (the last day an occurrence may fall on) and `count` (occurrences, the anchor included).
- An interval and a count are counted from the series' `anchor_date`, not from the moved or completed occurrence.
  A fixed rule's end is computed from the calendar alone. A floating rule's `count` limits the occurrences stored
  for the series, because its dates depend on completion days.
- `skipWeekends` drops a weekend occurrence of a fixed rule and moves a floating one to the following Monday. A
  series whose rule skips weekends, repeats on a workday or lists its dates starts on its first own day: setting
  such a rule moves the task's date and the anchor there.
- When a series has ended, `firstOccurrenceAfter` returns null: the completed or won't-do occurrence is the last one,
  the nightly close leaves the last occurrence open, and a reopened last occurrence is not marked missed.
- `POST /api/tasks/:id/recurrence/skip` moves the open current occurrence to the rule's next date. Unlike `wontDo`,
  no record of the skipped date is kept. The skip is refused on the last date of a series.
- The SQL prefilter `task_recurrence_due_for_rollover` matches only the original fields. For a rule carrying any new
  kind or field, it keeps every started series as a candidate, and `closeMissedOccurrence` decides from the rule.
  The prefilter is a superset of the due series, never a subset.
- Alldots keeps its own semantics where they already differ from other task managers: a missed occurrence is
  closed as `missed` and the latest due date is created by the nightly rollover, and deleting any occurrence trashes
  the whole series.

## Consequences

- One date-maths module answers every recurrence question, so the projection, the advance, the nightly close and the
  skip cannot disagree on a date.
- Fixed rules with a count walk the calendar from the anchor up to 100 years, which bounds the work per call.
- The mobile apps send `{mode, rule}` for anything beyond the presets and render a rule's label from its fields.
