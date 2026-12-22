---
status: accepted
date: 2026-12-22
area: [mobile]
supersedes: []
superseded-by: null
---

# The calendar shows a space's times on the person's clock

Narrows `2026-12-19-mobile-the-calendar-merges-a-persons-tenants-on-the-device.md`, which stays accepted.
This record replaces one sentence of it, that the system calendars (sleep, tasks) hide only the personal tenant's items,
and the list of what a space's calendar cannot do yet; every other rule there still holds.

## Context

The server answers a tenant's timeline and agenda in that tenant's time zone and takes a write as that tenant's wall
clock. The owner of a space sets its zone, so the calendar merges entries whose times are in different zones into one
grid that has one "now" line. The server also computes the public holidays in every tenant, and a space has no calendar
that a member could hide them, its birthdays or its sleep and carried-over tasks with.

## Decision

- **One clock on the calendar: the person's.** The merging repositories convert the days and times of a space's timed
  entries from the space's zone to the personal tenant's before they merge, filter or order them, and convert the
  schedule of a write back, so a space's repository is given schedules on the space's wall clock. All-day entries name
  days and are not moved. The ids, the series and the occurrence's day are identities and stay the space's.
- **The zones come from the answers.** A window converts by the zones its timelines name, and a write by those of the
  last window read. The agenda and a write before any window take the space's zone from the spaces list and the person's
  from their own schema. A space whose zones are not both known is named as unavailable, and a write of a schedule to
  it fails, so its times are not drawn or sent on a guessed clock.
- **A task and a trace are cut at `24:00`.** The server keeps them on one day, so an end that passes midnight on the
  other clock becomes the end of the day the entry starts on. An event reaches into the next day instead.
- **What the other clock cannot express is refused.** A timed trace keeps its stored day, so a time that lies on another
  day in the space is refused. So is a new item that repeats from Monday to Friday, monthly around the turn of a month
  or yearly around the leap day, when the space starts it on another day: its rule would name other days than the person
  chose.
- **A space's own screens keep the space's clock.** Its tasks, its groups on Today and the Podrobnosti sheet show and
  write the space's times, because a series' rule and end are days in the space. The sheet names the zone unless
  the person's is known to be the same.
- **A holiday comes from the personal tenant only.** The merge leaves out the holidays of a space.
- **The personal system calendars hide the derived entries of every tenant.** A space's nights, traces and birthdays
  carry no calendar, so hiding Sleep, Tasks or Birthdays hides them together with the personal ones.
- **A space serves the whole calendar.** Creating an item in it, repeating items and series, a day's time, host events,
  duplicating and the device's reminders are served in a space. The writes are offered to a member who may write, the
  reminders to every member.

## Consequences

- A calendar screen of a person with a space reads the personal schema with every load, which the device keeps offline.
- A space in another zone is asked for a wider range than the screen shows, and what lies outside it is dropped.
- An entry keeps the schedule its space holds (`CalendarEntry.spaceSchedule`), so a write that keeps its times sends the
  stored end. A write that changes them, and a new task, has the length up to midnight.
- A series keeps the space's clock: on the weeks when only one of the zones has changed to summer time, its occurrences
  move by an hour on the person's calendar.
