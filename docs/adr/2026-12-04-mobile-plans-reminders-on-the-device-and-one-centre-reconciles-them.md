---
status: accepted
date: 2026-12-04
area: [mobile]
supersedes: []
superseded-by: null
---

# The mobile app plans reminders on the device and one notification centre reconciles them

## Context

The Apple app scheduled its event and task reminders from the server's reminders feed (`GET
/api/calendar/reminders`), which the offline set kept
([[2026-11-23-mobile-keeps-the-answers-of-the-offline-set]]). The kept feed answered a window that started when it was
read, so a device that stayed offline for a day lost the reminders past that window, and an event edited offline kept
its old reminder until the queued write reached the server and the feed was read again. The plan was read only when a
scene appeared and when a silent `remindersResync` push arrived; pushes are not delivered reliably, and a write in one
window, a change the sync socket announced, a capture from the Action button or a time-zone change did not move the
reminders. The bedtime reminder of the sleep settings was stored but never shown. The sleep alarms
([[2026-11-26-sleep-alarms-ring-on-the-device-through-alarmkit]]) were kept in step by a separate scene modifier.

The owner asked for notifications that work primarily on the device and offline, reliably follow the reminder,
calendar and sleep settings, and are brought up to date whenever the app runs or a trigger (including one from the
Shortcuts app) fires, with the sleep alarms part of the same centre. Pushes the server sends as visible notifications
stay pushes.

Rejected: keeping the feed and widening its window. The device would still show the server's plan of the last read,
not of its own data with the queued writes on it, and the server's rules would still be the only implementation of
when an item reminds. Rejected too: AlarmKit alarms for events and tasks, and an alarm created from Shortcuts; the
owner limited the alarms of the centre to the sleep alarms and the wake missions.

## Decision

- **The device plans.** `PlanDeviceReminders` in `:shared:domain` decides which reminders the device shows, by the
  rules of the server's feed: a timed event its alert and travel minutes before its start, an all-day event its alert
  minutes before 09:00, a task with its notifications on at its time or 09:00 while it is open and not carried over;
  nothing for an event without an alert or of a calendar whose `notify` is off, and nothing of events and tasks while
  the person's `reminders` preference is off. Wall-clock times are read in the tenant's zone. With the sleep plan on,
  `muteSemp` moves a reminder inside a night to its wake time, and the bedtime reminder fires the chosen minutes
  before each bedtime. The plan covers seven days and holds at most 60 reminders, under the system's limit of 64
  pending notifications.
- **From the offline set.** `LoadDeviceReminders` reads the calendar timeline in the monthly windows the calendar
  screen loads (from the day before today through the days whose events can still remind within the horizon), the
  calendars, the notification preferences and the sleep settings and nights. The timeline carries each item's
  `alertMinutes`, `travelMinutes` and `notifications`, and queued writes project them, so an edit made offline moves
  its reminder at once. This changes the offline set listed in
  [[2026-11-23-mobile-answers-from-the-device-at-once-and-reads-again-behind]]: `/api/calendar/reminders` leaves it,
  since nothing on the device reads that feed any more, and `/api/notification-preferences` joins it. The rest of that
  record's decision stands as it is. A read that fails fails the plan, and the device keeps the reminders it holds.
- **Over the windows' offline layer.** `DevicePushSDK(dataDirectory:)` reads through `OfflineLayer.shared` of the
  windows' directory, which the Apple app passes (`OfflineDirectory`). `OfflineLayer.keptMayHaveChanged` emits on a
  write that reached the server or was queued, a sync frame, a connect and every change it tells the windows, and
  `DeviceNotifications.changes` hands it to the app.
- **One centre reconciles.** `AppNotifications` is the process's notification centre. `reconcile()` registers the
  device for pushes once per sign-in, schedules the planned reminders, sets the icon's number and keeps the sleep
  alarms in step; runs never overlap, and a request during a run makes it run once more. Scheduling is a difference:
  a held reminder that is still planned with the same content stays, others are removed or added. A trigger names
  its moment in UTC, so a time-zone change does not move it. A signed-in scene that becomes active asks for the
  permission to notify while the person has never been asked, because the preferences that turn reminders on are on
  by default and turning a switch on is otherwise the only moment the app asks.
- **Triggers.** A signed-in scene that shows or becomes active; two seconds after the last of a burst of kept-data
  changes; a change of the device's clock or time zone; a silent `remindersResync` push; the iOS app refresh task
  `cz.alldots.app.notifications.refresh`, which asks to run every four hours (and is listed in
  `BGTaskSchedulerPermittedIdentifiers`); the App Shortcut "Refresh Alldots" (`RefreshAlldotsIntent`), which sends
  the waiting captures and reconciles; and a text or a scan kept through `AddToInboxIntent` or
  `ScanIntoInboxIntent`. The server's silent pushes remain an extra trigger, not the source of the plan.
- **Shortcuts do not wait longer.** A capture's reconcile runs alongside its sending, and the action answers after
  both or after the same three seconds the sending alone was given, whichever comes first. A reconcile a Shortcuts
  action starts asks the system to keep the process running until it ends
  (`ProcessInfo.performExpiringActivity`), so it finishes in the background after the answer.

## Consequences

- Reminders follow the device's data, including queued writes, without a connection, and keep their rules in one
  shared place; the server's feed and its rules must stay in step with `PlanDeviceReminders` while both exist.
- A virtual occurrence of a `recurrence` series reminds too, as the calendar shows it, which the server's feed does not
  list.
- The plan reaches seven days ahead; a device that does not run the app or its refresh task for longer shows no
  reminders past that.
- Android plans nothing yet; it gets the same use case when it schedules local notifications.
