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
- `skipWeekends` drops a weekend occurrence of a fixed rule and moves a floating one to the following Monday. A fixed
  series starts on its first own day on or after the task's date: setting a Monday-to-Friday rule on a Saturday task
  moves the task's date and the anchor to the Monday after. A floating series starts on the task's date, or on the
  Monday after when it skips weekends.
- When a series has ended, `firstOccurrenceAfter` returns null: the completed or won't-do occurrence is the last one,
  the nightly close leaves the last occurrence open, and a reopened last occurrence is not marked missed.
- `POST /api/tasks/:id/recurrence/skip` moves an open occurrence to the rule's next date: the current one, or a later
  one stored from the calendar, which stays a later one. The apps offer it only on a stored occurrence. Unlike `wontDo`,
  no occurrence is stored for the skipped date; the series row records it in `task_recurrence.skipped_dates`, and
  the projection shows no occurrence on a skipped date. The skip is refused on the last date of a series.
- An occurrence moved later (its `date` after its `occurrenceDate`) takes the place of the rule dates it passed: the
  projection shows none of them while it is current, and its completion or skip counts the next date from the day
  it was moved to and records the passed dates as skipped. An occurrence moved earlier counts from its own
  `occurrenceDate`. Lists and the calendar show an occurrence on its `date`.
- The advance and the skip pass over a date a closed occurrence already holds (one completed ahead in the calendar).
  When the advance meets an open stored occurrence, that one becomes the current occurrence and nothing is created.
- A floating series' future depends on completion, so the projection steps its virtual dates from the current
  occurrence's day (with what a `count` leaves), and a missed floating occurrence is followed by one due today.
- A user's or agent's change of `name`, times, `notifications`, `flagged` or `description` on the current occurrence
  of an active series is copied into the series template, so the next and projected occurrences show it, as editing
  a repeating task does in other task managers. A change to any other occurrence stays on that occurrence.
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
