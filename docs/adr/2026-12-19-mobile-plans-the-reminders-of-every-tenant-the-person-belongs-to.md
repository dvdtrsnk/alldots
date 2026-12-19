---
status: accepted
date: 2026-12-19
area: [mobile]
supersedes: []
superseded-by: null
---

# The mobile app plans the reminders of every tenant the person belongs to

## Context

The device plans its own event and task reminders from the personal tenant's calendar timeline
([[2026-12-04-mobile-plans-reminders-on-the-device-and-one-centre-reconciles-them]]). A person is also a member of shared
spaces, whose events and tasks live in other tenants, are served under the space's path and carry the member's own
`alertMinutes`, `travelMinutes` and `notifications`. Left as it was, the plan never rang for an item of a space, a
reminder had no way to say which tenant its item is in, a tap on one opened the item over the personal data and was
answered `404`, and a reminder of a space the person had lost kept ringing until something else triggered a reconcile.

## Decision

- **One plan over all tenants.** `LoadDeviceReminders` reads the personal tenant's monthly windows and then the windows
  of each active space with that space's `CalendarRepository` (`SpaceReminderCalendars`, `shared/domain`), and
  `PlanDeviceReminders` plans over the entries of all of them. The rules, the horizon, the limit of 60 and the sleep plan
  stay as they were; a space's entry is planned with the member's own alert, travel and notification values the space's
  timeline carries.
- **A muted calendar rings nothing.** A calendar whose `notify` is off, whether personal or a space's, mutes its entries
  by the calendar's id.
- **A failed read fails the plan.** A space list that cannot be read, a space's window that fails and a space whose
  timeline names no time zone fail the plan with the same result a failed personal read gave, and the device keeps the
  reminders it holds. A space is never left out of a plan, because a plan that lacks it would remove its reminders from
  the device.
- **A reminder names its space.** `UpcomingReminder.spaceId` is set for a space's entry. A scheduled notification carries
  `space_id` next to `event_id` or `task_id` in its payload; `target` reads `space_id` with either, so
  `NotificationTarget.Event` and `NotificationTarget.Task` carry the space and a tap opens the item in that space's
  screens, over that space's models. A task's alarm keeps its identity from the reminder's key, which stays
  `<entryId>:<fireAt>`.
- **Wall-clock times are read in the entry's own tenant zone** (`ReminderSources.spaceZones`); the personal zone applies
  to the personal tenant's entries and the sleep plan only.
- **Losing a space reconciles.** `OfflineLayer.forgetSpaces` signals the kept-data changes `DeviceNotifications.changes`
  hands to the app, and `DevicePushSDK` merges `HomeSDK.lostSpaces` into them. The reconcile that follows plans without
  the space and removes its scheduled reminders and its task alarms through the difference the centre already applies.

## Consequences

- The reminder load costs a space list read and one set of monthly windows per active space, each answered from the
  offline layer's kept answers per tenant.
- A plan can only be made while every tenant it covers can be read; a space whose kept answer is unreadable holds the
  whole plan back until it can.
- Muting is matched by calendar id, so it relies on calendar ids being unique across tenants, which the server's ids are.
- What the server's `GET /api/calendar/reminders` feed would do for a space is not needed: nothing reads that feed.
