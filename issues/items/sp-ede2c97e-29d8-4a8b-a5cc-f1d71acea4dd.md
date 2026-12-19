---
schemaVersion: 1
id: "sp-ede2c97e-29d8-4a8b-a5cc-f1d71acea4dd"
title: "[shared-spaces-4 05/08] Show every space's calendar in the Apple Calendar tab"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-63df3d36-babe-435b-8689-93c1b0eafe51"
assignees: []
milestone: null
createdAt: "2026-12-19T11:01:03.691Z"
updatedAt: "2026-12-19T15:16:53.884Z"
closedAt: "2026-12-19T15:16:53.884Z"
source: null
approval: {"specSha256":"da77c118369dc1e1cc4f2fbc350370f5c68e8adb8f65607576e0e32973d26ff1","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-19T11:17:15.605Z"}
resolution: {"pullRequests":[],"commit":"9b36b7e9ca50e268738ed09fdcb0e9f8e5b412cd","at":"2026-12-19T15:16:53.884Z"}
---
**Blocked by:** sp-3a2e8184-4a09-4125-862c-4a8e39baf695, sp-6fab72be-407a-4cad-981d-55b79474f838

## Context

Part of the shared spaces program (sp-8f57fc03-6223-440a-a6b1-525a9f722da6), epic sp-63df3d36-babe-435b-8689-93c1b0eafe51. Issue sp-6fab72be-407a-4cad-981d-55b79474f838 serves a space's timeline, agenda and
a calendar's cancellation impact, with each member's own values and day; issue sp-3a2e8184-4a09-4125-862c-4a8e39baf695 gave the Apple test runs a
local server with an owner and the space `UI test space` (whose seeded calendar is its only one). Read both handovers.
This issue shows every active space's calendar in the Apple Calendar tab together with the personal calendars. Creating
and repeating items in a space's calendar, Today, search and the device's reminders follow in later issues.

Decisions of the epic (delegated): tenants are merged on the device, one request per tenant, each answer kept apart per
tenant; no server route merges tenants. The Calendar tab shows the merged timeline and agenda; the calendar list has a
section per active space whose calendar the member shows, hides and mutes for themselves; a space's item opens in its
space's screens; a viewer sees a space's items read-only; a space read that fails leaves that space out with a notice,
while a failed personal read fails the screen as today; a lost space's items disappear. Event participants, invitations,
attendance, an event's page and transcripts stay personal-only.

The mobile code today (`P` = `mobile/shared/presentation/src/commonMain/kotlin/cz/alldots/app/presentation`, `D` =
`…/shared/domain/…/domain`, `A` = `…/shared/data/…/data`, `U` = `…/shared/umbrella/…/sdk`):

- **Scope.** `ApiRequest.space` scopes a request (`null` = personal); `AuthenticatedApi.inSpace(spaceId, changes)` gives
  a space's api, whose answers, queued writes and pages are kept per space; `SpaceRoutes` (`A/SpaceRoutes.kt`) refuses
  `^/api/(tasks|events|overview|calendar|mail|accounts|inbox|semp|journal|sleep|habits)(?:[/-]|$)` in a space except
  `/api/calendar/reminders`, answering `NOT_FOUND` without a request. `HomeSDK.space(spaceId)` gives a `SpaceContentSDK`
  (`U/SpaceContentSDK.kt`) with `tasksViewModel`, `itemDetailsViewModel(kind, itemId)`, `collections` and `lost`;
  `HomeSDK.lostSpaces` emits a lost space's id after its kept data is deleted; `SpacesRepository.spaces()` lists the
  active spaces with the member's role; `SpaceAccess` holds a space's `readOnly`; `SyncChanges.changes(topic, tenant)`
  follows a topic per `Tenant` (`Personal` or `Space(id)`).
- **Calendar.** `CalendarSDK` (`U/CalendarSDK.kt`) is built on the personal api only. `CalendarViewModel` loads a window
  through `LoadCalendarWindow` (`D/CalendarUseCases.kt`, which drops entries of hidden calendars) and
  `HttpCalendarRepository.window` (`A/HttpCalendarRepository.kt`): `GET /api/calendar/timeline`, the Calendars items
  (`POST /api/databases/:id/query`) and `GET /api/badge-counts`, the first failure failing the window. `CalendarEntry`
  (`D/CalendarEntry.kt`) and `CalendarItem` (`P/CalendarState.kt`) are identified by `id` only. It reloads on
  `sync.changes(CALENDAR)` and `INVITATIONS` of the personal tenant. Drags and edits write `PATCH /api/items/:id` with
  `ifVersion` through the same repository. `CalendarAgendaViewModel` pages `GET /api/calendar/agenda` with one cursor.
  `CalendarListViewModel` reads the calendars (`HttpCalendarCatalogRepository`) and writes `notify`, `hidden`, `name` and
  `color` with `PATCH /api/items/:calendarId`; adding uses `POST /api/databases/:id/items` and deleting reads the
  cancellation impact first.
- **Opening.** A tap emits `CalendarEffect.OpenDetails(itemId, kind, day)`; Apple's `AppCalendarRouter.showDetails`
  calls `context.showDetails(kind:id:from:)` without a space, although `showDetails` takes `space:` and
  `ItemDetailsTarget` carries it; `AppScene+Recordings.swift` `detailsContent` opens a space target with
  `composition.models(in: space).makeItemDetails` (a task only: "A shared space has no events") and a personal event in
  `EventSheet` (Podrobnosti plus the event's page).
- **In a space a calendar's `notify` and `hidden` are personal values**, written only through
  `PUT /api/items/:id/personal` `{values}`; `PersonalProperties.split` already routes item writes of a space this way.
- Every real shared ViewModel is listed `appleOnly` in `mobile/scripts/architecture-policy.json`; the offline ADRs and
  `docs/adr/2026-12-19-mobile-a-spaces-content-is-kept-apart-and-deleted-when-the-space-is-lost.md` describe kept data per
  tenant; `mobile/docs/architecture.md` has the Kept data and Live updates sections.

## Task

1. **Routes in a space.** `SpaceRoutes` serves in a space `GET /api/calendar/timeline`, `GET /api/calendar/agenda` and
   `GET /api/calendar/calendars/:id/cancellation-impact`; the rest of its families stays refused.
2. **Entries know their tenant.** `CalendarEntry`, the calendar rows and the agenda entries carry their `Tenant`, and
   every key of an entry on screen includes it.
3. **The merged window and agenda.** The calendar window reads the personal tenant as today and each active space's
   timeline and calendars (no invitation count in a space), one request per tenant, kept per tenant; it merges them by
   time and drops entries of calendars the member hid. A space whose read fails is left out and the state carries a
   notice naming it; the personal tenant's failure fails the window as today. The agenda pages each tenant with its own
   cursor and merges the pages by time. Both reload on the calendar changes of every tenant, and a lost space's entries
   leave the screen when `HomeSDK.lostSpaces` names it.
4. **The calendar list.** Below the personal sections, a section per active space, named by the space, lists its calendar;
   the member shows, hides and mutes it with their own `notify` and `hidden` (the personal route). A space calendar
   cannot be renamed, recolored, added or deleted from the list.
5. **Opening and moving.** A tapped space entry opens in its space: a task in the space's details, an event in an event
   sheet of the space with its Podrobnosti only (no page, participants, invitations or attendance) and the member's own
   alert, travel time, answer and private note. Moving or resizing a space's item writes in its space. A viewer's space
   items cannot be moved, resized or edited.
6. **Policy, copy and documents.** New ViewModels listed `appleOnly`; copy keys in `en` and `cs`; a new mobile ADR on
   merging a person's tenants on the device, and `mobile/docs/architecture.md` (Kept data, Live updates).
7. **Tests.** Shared tests of the merged window and agenda (order, a failed space, a lost space, hidden calendars, keys of
   two tenants), of the list's personal writes and of the refused and served routes; CoreKit mapping tests; an
   `AlldotsTests` case opening a space event and a space task from the calendar over scripted models; an `AlldotsUITests`
   flow on the local server of issue sp-3a2e8184-4a09-4125-862c-4a8e39baf695 that finds `UI test space`'s section in the calendar list.

## Touches

- mobile/shared/data/src/commonMain/kotlin/cz/alldots/app/data/: SpaceRoutes.kt, HttpCalendarRepository.kt,
  HttpCalendarAgendaRepository.kt, HttpCalendarCatalogRepository.kt, CalendarDtos.kt and their tests
- mobile/shared/domain/src/commonMain/kotlin/cz/alldots/app/domain/: CalendarEntry.kt, CalendarRepository.kt,
  CalendarAgenda.kt, CalendarUseCases.kt and their tests
- mobile/shared/presentation/: CalendarViewModel.kt, CalendarViewModelFactory.kt, CalendarWindowViewModel.kt,
  CalendarState.kt, CalendarItemMapping.kt, CalendarAgendaViewModel.kt, CalendarAgendaState.kt, CalendarListViewModel.kt,
  CalendarListState.kt, CalendarEffect.kt and their tests
- mobile/shared/umbrella/src/commonMain/kotlin/cz/alldots/app/sdk/: CalendarSDK.kt, HomeSDK.kt, SpaceContentSDK.kt
- mobile/apple/Modules/Core/CoreKit/Sources/ (the calendar, agenda and calendar list bridges and models, the factory) and
  CoreKit tests
- mobile/apple/Modules/Features/Calendar/ (screens, routing, String Catalog, identifiers, tests)
- mobile/apple/Projects/App/Sources/: Routing/AppCalendarRouter.swift, Screens/AppScene+Recordings.swift,
  Screens/EventSheet.swift, AppScene.swift, Navigation/ (as opening needs), Projects/App/Tests, Projects/App/UITests
- mobile/scripts/architecture-policy.json
- docs/adr/ (a new mobile ADR), mobile/docs/architecture.md

## Scope

### In scope

- Reading and showing every active space's calendar items with the personal ones, the calendar list's space sections,
  opening and moving a space's items, their tests and documents.

### Out of scope

- Creating items in a space's calendar, recurrence, series, day time, host events and duplicate in a space (a later issue
  of this epic).
- The Tasks Today tab, search, the device's reminders and the `timelineVisibility` switch (a later issue of this epic).
- Event participants, invitations, attendance, an event's page and transcripts in a space.
- Android, the web and the backend.

## Acceptance criteria

- With a personal tenant and two spaces, the calendar window holds the entries of all three in time order, each with its
  tenant; an entry of a calendar the member hid is not shown; a space whose timeline fails is left out with its notice
  while the others show; the personal tenant failing fails the window (shared tests).
- After `HomeSDK.lostSpaces` names a space, its entries leave the window, the agenda and the calendar list (shared test).
- The agenda pages two tenants with their own cursors and shows their entries merged by time (shared test).
- Showing, hiding and muting a space calendar sends `PUT /api/items/:id/personal` to the space's path and changes no other
  member's value; the list offers no rename, color, add or delete for it (shared tests).
- A tapped space event opens its space's Podrobnosti without the event page; a tapped space task opens the space's task
  details (`AlldotsTests` over scripted models); a viewer cannot move a space's item (shared test).
- The space event sheet shows and writes the member's own alert, travel time, answer and private note through
  `PUT /api/items/:id/personal` to the space's path (shared test).
- The `AlldotsUITests` flow finds `UI test space` in the calendar list on the local server.
- `mobile/scripts/check-changed.mjs` passes with every command PASS on devices reserved through `bb device-lab`, its
  commands recorded in the pull request.

## Execution

- Model: `claude-sonnet-5-5`.
- The program integrates on the branch `feature/shared-spaces`. Work in a worktree created from
  `origin/feature/shared-spaces`; the pull request targets `feature/shared-spaces`, never `develop`.
- Load `implement-issue` first, then the topic skills the Task touches.
- Independent parts of the Task may be split across subagents or a workflow. This issue's thread
  integrates their work, runs the checks of `implement-issue` §4 and owns the pull request.
- Land with the `finish` skill, reading every `develop` in it as `feature/shared-spaces` (rebase, comparisons,
  pull request base, up-to-date check). That branch has no branch protection, so merge only when every
  check `docs/operations/required-checks.md` requires on `develop` is green on the head commit and the
  review bot's verdict has no blocking finding. The owner authorized finishing and merging program
  issues on these terms (program epic sp-8f57fc03-6223-440a-a6b1-525a9f722da6, Delivery process).
- When the Task cannot be delivered as written, stop as `implement-issue` §6 says and report BLOCKED
  with the reason and the smallest specification correction; the controller decides it under the
  Autonomy section of `issues/README.md` and retries. Never ask the owner.
