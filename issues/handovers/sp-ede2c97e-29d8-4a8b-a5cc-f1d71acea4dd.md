# Handover: every space's calendar in the Apple Calendar tab

Repository-Issue: sp-ede2c97e-29d8-4a8b-a5cc-f1d71acea4dd

## Delivered behavior

- **Routes**: `SpaceRoutes` serves `GET /api/calendar/timeline`, `GET /api/calendar/agenda` and `GET /api/calendar/calendars/:id/cancellation-impact` in a space; the other families stay refused. The cancellation impact is served but no space calendar can be deleted, so nothing calls it yet.
- **Merge on the device**: `MergedCalendarRepository`, `MergedCalendarAgendaRepository` and `MergedCalendarCatalogRepository` (`shared/data/MergedCalendars.kt`) read the personal tenant and each active space (`SpacesRepository.activeSpaces`, read on each load) with one request per tenant, and merge by `(date, all-day first, start time)`. A failed personal read fails the window; a failed space is left out and its name lands in `CalendarWindow.unavailableSpaces` / `CalendarAgendaPage.unavailableSpaces`, shown as a notice on the Apple calendar and list. The agenda's cursor is a JSON map `{"": personal, "<spaceId>": cursor}`; a cursor that is not one is `INVALID_DATA`.
- **Keys**: `CalendarEntry`, `CalendarInfo` and the agenda entries carry a `Tenant`; `CalendarItem.key` and `CalendarAgendaEntry.key` are `<spaceId>:<id>` for a space and unchanged for the personal tenant; the colour and lane maps and the hidden-calendar filter are per tenant. The system calendars (sleep, tasks) of a space hide only that space's items.
- **Live**: the calendar, agenda and list reload on `SyncChanges.changesOfSpaces(CALENDAR | ITEMS)`; `HomeSDK.lostSpaces` removes a space's entries (`dropSpace`). The space's Podrobnosti sheet shares its `CalendarChanges` with the calendar so an edit shows at once.
- **List**: `CalendarGroup.SPACE`, `CalendarRow.spaceId/canRecolor`, `CalendarListState.spaces`; a space calendar is shown, hidden and muted through `PUT .../personal` (existing `PersonalProperties.split` routing) and offers no rename, colour, add or delete; `takesNewEvents` is false for it, so the new item sheet never offers it.
- **Opening and moving**: `CalendarEffect.OpenDetails` and the agenda effect carry the space id; `AppCalendarRouter` passes it to `NavigationContext.showDetails(space:)`; a space event opens as its Podrobnosti alone (no `EventSheet` page, no invitee picker) with the member's own alert, travel time, answer and private note. A move or resize writes in the item's space; a viewer's items are not editable (`memberReadOnly`); a move of a space's item registers no undo.
- **Documents**: ADR `2026-12-19-mobile-the-calendar-merges-a-persons-tenants-on-the-device.md`, `mobile/docs/architecture.md` (Kept data, Live updates, Decisions), copy keys in `architecture-policy.json`.

## Deviations and notes

- No new ViewModel class, so `architecture-policy.json` lists no new `appleOnly` ViewModel; only copy keys were added (the details sheet's own-value keys of the space event too).
- Out of scope and still refused in a space: creating items in a space calendar, series and repeating items, day time, host events, duplicate, search, Today and the device's reminders.
- The agenda and the calendar list show the unavailable-space notice; the list leaves a failed space out silently, because its sections are the spaces that answered.

## Verification

- `mobile/scripts/check-changed.mjs --base origin/feature/shared-spaces`: see the pull request description for each command.

## Notes for dependants

- A screen that shows items of several tenants keys them by `key`, never `id`.
- A later change that serves another calendar route in a space adds it to `SpaceRoutes.served` and to `MergedCalendars` where it needs the merge.
