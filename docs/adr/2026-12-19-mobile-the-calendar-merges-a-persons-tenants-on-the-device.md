---
status: accepted
date: 2026-12-19
area: [mobile]
supersedes: []
superseded-by: null
---

# The calendar merges a person's tenants on the device

## Context

A person's calendar items live in several tenants: their own and one per shared space they are a member of. The server
serves each tenant's timeline, agenda and calendars under that tenant's path and has no route that merges them. The
calendar screens (the window of days, the agenda, the list of calendars) show one stream of items, so something has to
merge, and an item's id alone no longer says whose it is: a screen that keys by `id` mixes two tenants' items, a write
sent to the personal path for a space's item is refused, and a space the person loses must take its items off the
screen at once.

## Decision

- **One request per tenant, merged on the device.** `MergedCalendarRepository`, `MergedCalendarAgendaRepository` and
  `MergedCalendarCatalogRepository` (`shared/data`) read the personal tenant and each active space with that tenant's
  `CalendarRepository` and put the answers together: the window's entries by date and time, the calendars side by side,
  the agenda's pages by time. The server stays unchanged and every answer stays kept per tenant by the offline layer.
- **The personal tenant decides the screen, a space does not.** A failed personal read fails the window as it did. A
  space whose read fails is left out and its name goes into `CalendarWindow.unavailableSpaces` (and the agenda's page),
  which the screens show as a notice; the other tenants show. A space list that cannot be read leaves the personal
  calendar alone.
- **An item knows its tenant, and every key includes it.** `CalendarEntry`, `CalendarInfo` and the agenda's entries
  carry a `Tenant`. The key of an item on screen (`CalendarItem.key`, `CalendarAgendaEntry.key`, the colour and lane
  maps) is the space's id and the item's id for a space and stays the item's own for the personal tenant. A hidden
  calendar is hidden by its tenant and id; the system calendars (sleep, tasks) hide only the personal tenant's items.
- **A tap, a move and a write go to the item's tenant.** `OpenDetails` and the agenda's effect carry the space id and
  the app opens the item in that space's screens (a space event as its Podrobnosti alone). A move or resize of a space's
  item is written in its space, and a viewer's items are read-only (`CalendarEntry.memberReadOnly`). A member's `hidden`
  and `notify` of a space calendar are personal values, written with `PUT .../personal` by the existing personal routing;
  a space calendar is not renamed, recoloured, added to or deleted from the list, and a viewer's is given no new event.
- **The screens follow every tenant.** They reload on the calendar and item changes of the personal tenant and of
  every space (`SyncChanges.changesOfSpaces`), and drop a space's items when `HomeSDK.lostSpaces` names it.

## Consequences

- A tenant added to the merge costs one request per load of each calendar screen, and a space list read per load.
- A screen that shows items of several tenants must key them by `key`, never by `id`.
- An editor creates items in a space (a space's calendar is a choice of the new item sheet under the space's name, and
  a task's space is a row of its form), repeats them, skips and moves occurrences, gives a day a time, hosts a task in
  an event, completes it there and duplicates, all sent to the item's space; a task and an event of one host stay in
  one tenant. What a space's calendar still cannot do (habits, attendance, Semp, the device's reminders) is refused by
  `SpaceRoutes` and not offered.
