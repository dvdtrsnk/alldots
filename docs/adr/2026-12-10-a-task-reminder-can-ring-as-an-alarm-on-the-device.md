---
status: accepted
date: 2026-12-10
area: [mobile, backend]
supersedes: []
superseded-by: null
---

# A task reminder can ring as an alarm on the device

## Context

[[2026-12-04-mobile-plans-reminders-on-the-device-and-one-centre-reconciles-them]] made the device plan its own
reminders and one notification centre reconcile them, and rejected AlarmKit alarms for events and tasks: at the time
the owner limited the centre's alarms to the sleep alarms and the wake missions. The owner has since asked for a
stronger reminder for single tasks: one that rings as a system alarm, through silent mode and a Focus, the way the
sleep alarms of [[2026-11-26-sleep-alarms-ring-on-the-device-through-alarmkit]] do. It is switched on per task, on the
task's details, and it has to follow the task when its time moves, also when another device moves it.

This narrows the rejection of the 2026-12-04 decision for tasks only. Events still remind by notification alone, and
nothing in Shortcuts creates an alarm. The rest of that decision stands.

Rejected: a per-account switch that turns every task reminder into an alarm. An alarm rings through silent mode, so
the owner wants it for the few tasks that must not be missed, not for all of them. Rejected too: a time-sensitive or
critical notification. A time-sensitive notification is still silenced by the ring switch, and a critical alert needs
an entitlement Apple grants to health and safety apps.

## Decision

- **The stored switch.** The `tasks` database has a seed-defined checkbox `alarm` next to `notifications`. A task
  rings as an alarm only with both on; `alarm` without `notifications` reminds of nothing. The task recurrence
  template carries `alarm` like `notifications`, so later occurrences of a series ring too. The timeline's
  `reminderInputs` carries `alarm` (always `false` for an event), and a change of `alarm` sends the silent
  `remindersResync` push, as a change of the other keys that decide a reminder does.
- **One choice on the details.** The app shows the two switches as one `TaskReminder` choice: off, notification or
  alarm. Choosing one writes both switches in one update. Only a task with a day offers the choice.
- **The plan.** `PlanDeviceReminders` marks the reminder of a task with `alarm` on. `PlanTaskAlarms` in
  `:shared:domain` decides which of those ring: the 20 soonest that are still ahead. Each alarm is recorded in the
  shared `SleepAlarmLedger` under the key prefix `task:`, next to `sleep:` and `debug:`
  ([[2026-11-27-the-sleep-alarm-sync-leaves-the-alarms-of-other-owners-alone]]). The key holds the reminder's key,
  which includes its moment, and a hash of the title, so a moved or renamed task cancels its old alarm and rings a new
  one. An alarm that rings now is kept; one the device no longer holds is forgotten.
- **The sync.** `TaskAlarmSync` in `:shared:presentation` applies the plan under the same `WakeMissions` lock as the
  sleep alarm sync, so the two never write the ledger at once. It asks the device nothing while no task rings and the
  ledger holds no task alarm, so a person who never chose an alarm is never asked for the alarm permission.
- **The centre.** Every reconcile of the notification centre (`AppNotifications`) first runs `TaskAlarmSync`, whether
  or not notifications are allowed. It schedules a notification for every reminder except those whose alarm the device
  holds, and removes a notification it scheduled before the alarm rang. A refused or failed alarm leaves the reminder
  to its notification. Signing out removes the task alarms, except one that rings now.

## Consequences

- A task moved, renamed, done or switched back on another device moves or cancels its alarm on the next reconcile:
  after the silent push, the sync socket, the app becoming active, the refresh task or the Shortcuts refresh. Until
  then the old alarm rings.
- The alarm rings at the reminder's moment as the device plans it, offline and with queued writes included, like the
  notification it replaces.
- macOS has no AlarmKit, so a task with an alarm reminds there by its notification.
- The debug alarm tool lists task alarms as alarms of an unknown owner.
- A tenant created before `alarm` existed has no such property until it is added to its `tasks` database; without it
  the app reads every task as one without an alarm, and choosing an alarm fails to save.
