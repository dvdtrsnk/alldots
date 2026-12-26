# Decision: corrections of sp-ab4fa429-ca62-4a42-88a2-80eccc08f0f3

Question: How do the merged calendars get the project tree, on which calendar is an event of a personal project made, and which existing test changes with batched reads? Read at `0a87c1abf`.

- **Chosen:** all three merged repositories get the function `projects`, because the window and the agenda color their entries by the tree as the catalog colors its calendars. Rejected: only the catalog, which leaves the other two without the tree the same step tells them to read.
- **Chosen:** the tree is read only when an active space holds a project. Rejected: with every active space, because spaces made by hand keep their color and nothing would use the answer.
- **Chosen:** with a personal project the calendar of a space made by hand is dropped and the default calendar is used. Rejected: sending it, because the personal tenant does not have that calendar; refusing the form, because the project alone decides the tenant.
- **Chosen:** `OfferedSpacesLiveSDKTest.kt` runs its Main dispatcher on a real clock, because a batched read waits 20 ms for others. Rejected: no waiting in tests, which would test another path than the app's.
- **Chosen:** `OfferedSpacesLiveSDKTest.kt` is named among the files shared with sp-384c97b9-5b1b-4a67-97d8-55cfd9709af0, with the part each issue changes. Rejected: a dependency between the two, because only one test file overlaps.

## Exact changes

`issues/items/sp-ab4fa429-ca62-4a42-88a2-80eccc08f0f3.md`:

- ````` get, last, `private val api: AuthenticatedApi` (the personal one). ````` became ````` get `projects: suspend () -> RepositoryResult<ProjectTree>` (`shared.catalog::projectTree`) and `api: AuthenticatedApi` (the personal one). The order of the parameters is `personal, spaces, zones, spaceOf, projects, api, tenants` for the window and the agenda (`tenants` is of step 2) and `personal, spaces, spaceOf, projects, api` for the catalog. `````
- ````` the personal one and the project tree among them, side by side inside `api.batched { }` of sp-455c33cd-798f-41f0-b976-8f26ac1dcc5f. ````` became ````` the personal one among them, side by side inside `api.batched { }` of sp-455c33cd-798f-41f0-b976-8f26ac1dcc5f. The project tree is read beside them only when an active space holds a project. `````
- ````` in `shared.catalog.projectTree()`, read beside the windows; a failed read ````` became ````` in the tree of `projects`, read beside the windows; a failed read `````
- ````` `MergedCalendarCatalogRepository` gets `projects: suspend () -> RepositoryResult<ProjectTree>` (`shared.catalog::projectTree`) and sets `CalendarInfo.color` to `areaColor ?: color` of the node `space.project.id`, ````` became ````` `MergedCalendarCatalogRepository` sets `CalendarInfo.color` to `areaColor ?: color` of the node `space.project.id` in that tree, `````
- ````` | a personal project | personal | `calendarId`, the default one when it is empty | the project | ````` became ````` | a personal project | personal | `calendarId`; the default one when it is empty or the calendar of a space made by hand | the project | `````
- ````` two for an agenda page; without a space the requests of today; ````` became ````` two for an agenda page; without a space the requests of today; with only spaces made by hand the project tree is not read; `````
- ````` test `src/jvmTest/.../SharedCalendarLiveSDKTest.kt` (new) ````` became ````` tests `src/jvmTest/.../SharedCalendarLiveSDKTest.kt` (new), `OfferedSpacesLiveSDKTest.kt` (its Main dispatcher runs on a real clock, because a batched read waits 20 ms) `````
- ````` Of these only `HomeSDK.kt` and `docs/architecture.md` are touched by ````` became ````` Of these only `HomeSDK.kt`, `OfferedSpacesLiveSDKTest.kt` and `docs/architecture.md` are touched by `````
- ````` too, in other properties and paragraphs. `D/SearchCalendar.kt` ````` became ````` too, in other properties and paragraphs. In `OfferedSpacesLiveSDKTest.kt` this issue changes the Main dispatcher and what the calendar and its form need, sp-384c97b9-5b1b-4a67-97d8-55cfd9709af0 the cases on spaces, places and the batch. `D/SearchCalendar.kt` `````

## Files of 12/10 that 12/08 changes too

Question: Which files does 12/10 share with 12/08? Read at `4d99413cc`.

- `CalendarSpacesTest.kt` is named with the part each issue changes. *A dependency between the two* is rejected: one test file overlaps, in different cases.

Exact changes in `issues/items/sp-ab4fa429-ca62-4a42-88a2-80eccc08f0f3.md`:

- ````` Of these only `HomeSDK.kt`, `OfferedSpacesLiveSDKTest.kt` and `docs/architecture.md` ````` became ````` Of these only `HomeSDK.kt`, `OfferedSpacesLiveSDKTest.kt`, `CalendarSpacesTest.kt` and `docs/architecture.md` `````
- ````` the cases on spaces, places and the batch. `D/SearchCalendar.kt` ````` became ````` the cases on spaces, places and the batch; in `CalendarSpacesTest.kt` sp-384c97b9-5b1b-4a67-97d8-55cfd9709af0 changes the ids its search answers. `D/SearchCalendar.kt` `````

## The undo of a tick (2026-12-26)

Question: which file records the undo of a tick of a shared task? Asked by thr_awpmia5s2n; the controller accepted.

- **`CalendarTaskGestures.kt`** (chosen): only `tickInSpace` knows both the task and the event the tap was on. *Find the task again in `CalendarUndo.kt`* is rejected: it no longer knows which of the two the tap was on, so the undo could end up on the event's row.

Exact changes in `issues/items/sp-ab4fa429-ca62-4a42-88a2-80eccc08f0f3.md`:

- ````` - shared/presentation: `CalendarMapping.kt`, `CalendarUndo.kt`, ````` became ````` - shared/presentation: `CalendarMapping.kt`, `CalendarUndo.kt`, `CalendarTaskGestures.kt` (`tickInSpace` records the undo of a tick on the task's own row), `````

## The files the review of 12/10 added (2026-12-26)

Question: which files does 12/10 need beyond its list? Asked by thr_awpmia5s2n for pull request #2579; the controller accepted. Read at `cef4bd4a7`.

- **They are named in *Touches*** (chosen); the criteria stay, and of the Task only step 8 changes: it asks for the decision record and says what it records. *Leaving the list as it is* is rejected: an issue that runs beside this one reads it to see which files they share.
- **`QueuedWriteProjection.kt` is also in the list of sp-384c97b9-5b1b-4a67-97d8-55cfd9709af0**, for the places kept offline (its step 9), so the sentence about shared files names it with the part of each. *A dependency between the two* is rejected for one file.

Exact changes in `issues/items/sp-ab4fa429-ca62-4a42-88a2-80eccc08f0f3.md` (line breaks inside a quote are written as `⏎`):

- ````` `CalendarEntry.kt`, `DeviceReminders.kt`; tests ````` became ````` `CalendarEntry.kt`, `DeviceReminders.kt`, `NewItemPlacement.kt` and `TenantPrecedence.kt` (new); tests `````
- ````` `QueuedWriteInsertion.kt`, `BatchedReminderCalendars.kt` (new); tests `MergedCalendarsTest.kt`, ````` became ````` `QueuedWriteInsertion.kt`, `QueuedWriteProjection.kt`, `BatchedReminderCalendars.kt` (new); tests `MergedCalendarsTest.kt`, `QueuedWriteProjectionTest.kt`, `````
- ````` `CalendarTestSupport.kt`, `NewCalendarItemViewModelTest.kt`, ````` became ````` `CalendarTestSupport.kt`, `CalendarItemEditsShownTest.kt`, `NewCalendarItemViewModelTest.kt`, `````
- ````` - docs/architecture.md (one paragraph)⏎ ````` became ````` - docs/architecture.md (one paragraph)⏎- `docs/adr/2026-12-26-mobile-the-calendar-reads-shared-projects-in-batches-as-one.md` of the repository, not under `mobile/` (new)⏎ `````
- ````` Of these only `HomeSDK.kt`, `OfferedSpacesLiveSDKTest.kt`, `CalendarSpacesTest.kt` and ````` became ````` Of these only `HomeSDK.kt`, `QueuedWriteProjection.kt` and its test, `OfferedSpacesLiveSDKTest.kt`, `CalendarSpacesTest.kt` and `````
- ````` changes the ids its search answers. `D/SearchCalendar.kt` ````` became ````` changes the ids its search answers; in `QueuedWriteProjection.kt` and its test this issue changes what the calendar shows of a waiting write, sp-384c97b9-5b1b-4a67-97d8-55cfd9709af0 the kept places. `D/SearchCalendar.kt` `````
- ````` the form's project, and that the undo center follows the tenant. ````` became ````` the form's project, and that the undo center follows the tenant. A new `docs/adr/2026-12-26-mobile-the-calendar-reads-shared-projects-in-batches-as-one.md` (repository root) records why every tenant is read by its own repository inside one batch and merged on the device, and that an item both tenants answer is shown once, as the shared one has it (steps 1 and 2). `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25, *The undo of a tick* and *The files the review of 12/10 added* 2026-12-26.
