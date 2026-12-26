# Decision: Which files outside its list the merged lists of 12/08 need, and where one item of a merged list is read

Question: Which files outside its list does 12/08 change, and in which tenant does `item` read an item of a merged list? Asked by thr_vwcbq2t99n, which builds it. The controller agreed. Read at `4d99413cc`.

- **`item` reads where the item is** (chosen): a list of several tenants answers items of all of them, and the port `item(itemId)` names no tenant. *Read it in the own tenant* is rejected: it answers `404` or `410` for every shared item. *Add the tenant to the port* is rejected: `ItemTenants` knows it already, and every caller would change.
- **It names the own database of the same key** (chosen), because the caller compares it with the schema of the own tenant, as for the rows of the list.
- **The data files** are named: `HttpSharedProjectsRepository.kt` (a person without a shared project asks for no places), `HttpSearchRepository.kt` (its request and mapping serve the batched search), `CollectionItemDtos.kt` (the space of a relation's target), `KeptSchema.kt` (the id of a database by its key, offline), `ComparedWrites.kt` and `QueuedAnswers.kt` (the waiting write of a place). *Copies of these parts in the new files* are rejected: two readers of one answer drift apart.
- **`ItemMoveFlow.kt`** gets the one function that takes over a move which the write of the parent did not make, for the list and the page. *One in each ViewModel* is rejected as a copy.
- **Two existing tests** change with the rules: `MergedCatalogRepositoryTest.kt` (its first pages go out in one batch) and `CalendarSpacesTest.kt` (a hit that the person and a space both have is shown once, so the test needs two ids). 12/10 changes `CalendarSpacesTest.kt` too, and its record says so now. The records of 12/09, 12/11, 12/12 and 12/13 name none of the added files.

## Exact changes

`issues/items/sp-384c97b9-5b1b-4a67-97d8-55cfd9709af0.md`:

- ````` A space made by hand (no `Space.project`) and an empty list of shared projects answer exactly as today, with the same requests. ````` became ````` A space made by hand (no `Space.project`) and an empty list of shared projects answer exactly as today, with the same requests. `item` of an item that `shared.tenants` places in another tenant than `own` is read in that tenant and names the own database of the same key. `````
- ````` `TenantReads.kt`, `SharedContent.kt`, `HttpOverviewRepository.kt`, `OfflineRoutes.kt`, `QueuedWriteProjection.kt`, `OfflineWarmup.kt` (step 9), and their tests ````` became ````` `TenantReads.kt`, `SharedContent.kt`, `HttpSharedProjectsRepository.kt`, `HttpSearchRepository.kt`, `HttpOverviewRepository.kt`, `CollectionItemDtos.kt`, `KeptSchema.kt`, `OfflineRoutes.kt`, `ComparedWrites.kt`, `QueuedAnswers.kt`, `QueuedWriteProjection.kt`, `OfflineWarmup.kt` (step 9), and their tests; `MergedCatalogRepositoryTest.kt` (its first pages go out in one batch) `````
- ````` `Overview*.kt`, `Search*.kt`, `SpaceReadOnly.kt`, and their tests ````` became ````` `Overview*.kt`, `Search*.kt`, `SpaceReadOnly.kt`, `ItemMoveFlow.kt`, and their tests; `CalendarSpacesTest.kt` (its search answers two ids) `````
- ````` `SharedItemMappingTests.swift`, `ProjectKotlinBuilders.swift` ````` became ````` `SharedItemMappingTests.swift`, `ProjectKotlinBuilders.swift`, `SharedProjectsMappingTests.swift` (new) `````

## Files that the limits on size made, and the database ids of a space offline (2026-12-26)

Question: thr_vwcbq2t99n needs seven more files. Are they part of 12/08? The controller agreed. Read at `6420d42e2` and in the worktree of thr_vwcbq2t99n.

- **`MergedCollectionReads` is split** into `MergedPages.kt`, `MergedFacets.kt` and `TenantSelections.kt` (chosen). *One file with suppressed size rules* is rejected: the linter's limits hold for new code. What the class does stays as the Task says.
- **Three files of CoreKit models** (chosen): the row of a list, the delete confirmation and the personal links. The first two only move. *A raised limit of SwiftLint* is rejected for the same reason.
- **`ItemsApi.databaseId`** answers from the kept schema of a space (chosen). The merged lists read a space's ids from there, so its databases may never have been read on their own, and a write made offline would find no id. *Reading the databases of every space beforehand* is rejected: it costs one request per space for something the device has. The personal tenant is left as it is.
- **`SharedSearchScreenModel.swift`** was missing in the list too: it maps the new field of a search result.
- sp-095075f8-d646-4718-a275-e72b19a0fec9 names `MergedCollectionReads`; its Touches are whole directories and cover the new files. No other open record names a file that moved.

### Exact changes of 2026-12-26

`issues/items/sp-384c97b9-5b1b-4a67-97d8-55cfd9709af0.md`:

- ````` `databaseId` answers from the kept `GET /api/schema` of the tenant; without one it reads as today. ````` became ````` `databaseId` answers from the kept `GET /api/schema` of the tenant; without one it reads as today. `ItemsApi.databaseId` (`X/ItemsApi.kt`) does the same for a space, after the ids it knows and before it reads the databases, so a write made offline finds the id; for the personal tenant it stays as it is. `````
- ````` - shared/data: `MergedCollectionReads.kt`, `MergedCollectionWrites.kt`, ````` became ````` - shared/data: `MergedCollectionReads.kt`, `MergedPages.kt`, `MergedFacets.kt` and `TenantSelections.kt` (new; parts of `MergedCollectionReads`, split for the limits on size), `ItemsApi.kt` (`databaseId` of a space), `MergedCollectionWrites.kt`, `````
- ````` the models of step 10, `Shared/Shared{Collection,Item,Overview}ScreenModel.swift`, ````` became ````` the models of step 10, `Models/CollectionRowModel.swift`, `Models/ItemDeletionModels.swift` and `Models/PersonalLinkModels.swift` (new; types moved out of the models of step 10, or added by it, for the limit on a file's length), `Shared/Shared{Collection,Item,Overview,Search}ScreenModel.swift`, `````

## Facet counts without an answer, and one rule for a close (2026-12-26)

Question: what do the facet counts show when a tenant does not answer, and who decides which subprojects a close offers? Asked by the controller. Read at `b9dbc7ce0` and in the branch of 12/08 at `2611ca1d1`.

- **A shared project that does not answer adds nothing, without a mark on the counts** (chosen). *A mark on each count* is rejected: the list beside it already names the project. *Failing the counts* is rejected: one unreachable project would take the filter from all the others.
- **A failed personal read stops the counting on the device for the whole request** (chosen). It is needed to tell which copies have their original in the list. *Counting without it* is rejected: a person would be counted twice. *Leaving out only the facet whose read failed* is rejected: counts of one answer would then stand for different sets of items.
- **One function of the domain for a close** (chosen). The count of the offer, the count after the page is read again and the writes each had a filter of their own, and the second one counted projects the person can only read. *Three filters kept alike by tests* is rejected: the next change would miss one.

Exact changes in `issues/items/sp-384c97b9-5b1b-4a67-97d8-55cfd9709af0.md` (line breaks inside a quote are written as `⏎`):

- ````` - Values keep the order of the personal answer, new ones follow by label. ````` became ````` - Values keep the order of the personal answer, new ones follow by label.⏎- A shared project that does not answer adds nothing to the facet counts; the list names it in `unavailableProjects`, the counts themselves carry no mark. When a personal read needed for counting on the device fails, nothing is counted on the device and the counts of the server's answer stay. That holds for all facets of the request, also when only one of the reads fails. When the personal facet route itself fails, `facets` fails. `````
- ````` "Close the subprojects too" writes each where it is. ````` became ````` "Close the subprojects too" writes each where it is. Which subprojects a close offers is one function of the domain (`D/CloseSubprojects.kt`), used by `CloseSubprojects` and `closeOffer`: every project below it that is not closed and that the person may write. `ItemStateFactory.kt` counts an offer that is still shown with it too. `````
- ````` and each facet's counts with and without its own selection; ````` became ````` and each facet's counts with and without its own selection;⏎  - facet counts: a shared project whose items cannot be read adds nothing to any value and the others are counted, while the list names it; with a list of People of a personal project that has copies, a failed personal read of the items, for all facets or for the one with a selection, leaves exactly the counts of the personal route; `````
- ````` a shared project under a personal one and back is a place write and no question. ````` became ````` a shared project under a personal one and back is a place write and no question.⏎- `CloseSubprojectsTest`, `CollectionCloseOffersTest`, `ItemProjectTest`: below a closed project stand an open one, a closed one and an open one of a space the person can only read. The offer counts one, in the list and on the page, also after the page is read again, and exactly that one is written; with only the last two there is no offer. `````
- ````` `MoveProject.kt`, `FindRelationTargets.kt`, ````` became ````` `MoveProject.kt`, `CloseSubprojects.kt`, `FindRelationTargets.kt`, `````
- ````` the search order and what an unreachable project does; ````` became ````` the search order and what an unreachable project does, to a list and to the facet counts; `````

## How a read learns that there is no shared project (2026-12-26)

Question: the record says that a space made by hand and an empty list of shared projects are answered "with the same requests". How does a read know that it is in one of these cases? Asked by the controller. Read in the branch of 12/08 at `6f41b56d4` (`SharedContent.listed`, `HttpSharedProjectsRepository.sharedProjects`, `SpaceMembership`).

- **The list of spaces may be read first, until the device knows it** (chosen). Nothing else says whether there is a shared project. *The same requests word by word* is rejected: a read before the list is known would have to answer without the shared projects, and they would be missing from the first list a person opens. *Wait for the sync socket* is rejected: without a connection to it no list would open.
- **The places only when the list names a shared project** (chosen, as the branch does). They are of shared projects alone, so a person without one never asks for them. *Both at the same moment* is rejected: it would be a second request for nothing.
- The answers stay those of today, and no space is asked anything for them. The first section of this file quotes the earlier wording as it was then.

Exact changes in `issues/items/sp-384c97b9-5b1b-4a67-97d8-55cfd9709af0.md`:

- ````` A space made by hand (no `Space.project`) and an empty list of shared projects answer exactly as today, with the same requests. ````` became ````` A space made by hand (no `Space.project`) and an empty list of shared projects answer exactly as today, and nothing is asked of a shared tenant for them. Only the list of spaces says that it is one of these two cases, so one request may be new: a read that runs before the device knows that list in this session (it learns it when the sync socket connects, and from every later read of the membership) asks for `GET /api/spaces` first, and for `GET /api/shared-projects/places` after it only when the list names a shared project. Until the list is known, each such read may ask again; from then on the requests are those of today. `````

## What a device learned belongs to the session it was learned in (2026-12-26)

Question: the review of PR #2574 found that what one account's requests told the device was answered to the next account, and that a late answer still told it. The fix reaches callers this issue does not list, and the review
then marked its scope as left. Which rule holds, and who follows it? Read at `6032d47f6`.

1. **Where it is kept apart.** Options: *clear everything at a sign-out* (rejected: an answer still on its way fills it again), *a new `HomeSDK` for each session* (rejected: a window keeps its SDK over a sign-out),
   **each value is kept with its session and the answer is told with the session its request started in** (chosen).
2. **Who passes the session.** Options: *only the lists of this issue* (rejected: a task or an event of the earlier account would still place an item for the next one), *an issue of its own for the other callers* (rejected:
   the merged lists read `ItemTenants` first, so they would be wrong until then), **every caller, with that argument only** (chosen). Tasks and calendar stay out of scope otherwise.
3. **Uploads.** `AuthenticatedApi.upload` handles its answer apart from `send`, and at that head without the check. An upload answers moves and refusals as any write does, so the rule names it.
4. **The other files** the branch changes outside the Touches: `MergedProjectParents.kt` is a part of `MergedCollectionReads.kt`, split for the limit on size; `WaitingEdits.kt` lets the item page
   ask nothing about a parent the person has replaced meanwhile; `OverviewRoutingTests.swift` tests the line of step 10 in `AppOverviewRouter.swift`.

`issues/items/sp-384c97b9-5b1b-4a67-97d8-55cfd9709af0.md`:

- ````` ⏎## Touches⏎ ````` became ````` ⏎### 12. The session an answer belongs to⏎⏎What the device learned from the server for one session is nothing to the next account. A session is the stored server and token; it is taken before the first request of a read or write.⏎⏎- `D/ItemTenants.kt` is made with the window's session. `of` answers only what was told in the present one. `asking()` answers the session to take before a request, and `learn(itemIds, tenant, asked)` drops what a request tells that started in another one.⏎- So every caller that tells `ItemTenants` what a request answered passes that session, also those outside this issue's lists: the catalog, the move of an item, tasks, calendars, diary, recordings, habits and the confirmation of an Inbox card. For them it is this argument and nothing else. The collector of `movedItems` (step 8) needs none, by the next point.⏎- `X/AuthenticatedApi.kt`: an answer that arrives after its session ended, to a request or an upload, records no move, tells no refusal to the access of a space and reads no list of the spaces again.⏎- `X/SpaceMembership.kt`: the list of the spaces, those of a shared project among them, and what the member may do in each belong to the session they were read in. A list that arrives after a sign-out is dropped, and no space counts as lost because another account is not in it.⏎- `X/TenantStates.kt` (new) is the one owner of what this issue remembers of a tenant (its schema, options, copies and the ids of a relation choice), for one session and one membership of its space.⏎⏎## Touches⏎ `````
- ````` is put back where it was and `ItemMoveFlow.request` starts; on `RefusedBySharing` `ItemMoveFlow.refuse`. ````` became ````` is put back where it was and `ItemMoveFlow.request` starts; on `RefusedBySharing` `ItemMoveFlow.refuse`. On the item page neither happens for a parent the person has chosen another one over since (`WaitingEdits.kt`). `````
- ````` `SearchCalendar.kt`, `PersonalLinks.kt` (new), and their tests ````` became ````` `SearchCalendar.kt`, `PersonalLinks.kt` (new), `ItemTenants.kt` and `InboxSpaces.kt` (step 12), and their tests `````
- ````` - shared/data: `MergedCollectionReads.kt`, `MergedPages.kt`, `MergedFacets.kt` and `TenantSelections.kt` (new; ````` became ````` - shared/data: `MergedCollectionReads.kt`, `MergedPages.kt`, `MergedFacets.kt`, `MergedProjectParents.kt` and `TenantSelections.kt` (new; `````
- ````` `QueuedWriteProjection.kt`, `OfflineWarmup.kt` (step 9), and their tests; ````` became ````` `QueuedWriteProjection.kt`, `OfflineWarmup.kt` (step 9), `TenantStates.kt` (new), `AuthenticatedApi.kt` and `SpaceMembership.kt` (step 12), `HttpCatalogRepository.kt`, `HttpItemMoveRepository.kt`, `MergedCalendars.kt`, `MergedTaskRepository.kt`, `MergedJournalRepository.kt`, `MergedRecordingsRepository.kt` and `MergedHabitsRepository.kt` (the session argument of step 12 only), and their tests; `````
- ````` `SpaceReadOnly.kt`, `ItemMoveFlow.kt`, and their tests; ````` became ````` `SpaceReadOnly.kt`, `ItemMoveFlow.kt`, `WaitingEdits.kt`, and their tests; `````
- ````` - the six Swift files of step 10, the named lines only⏎ ````` became ````` - the six Swift files of step 10, the named lines only; `Projects/App/Tests/OverviewRoutingTests.swift`⏎ `````
- ````` - Tasks, the Podrobnosti sheet, calendar, `TasksStart`: sp-1870f753-d8e7-4272-a5c0-0581564535a7, sp-ab4fa429-ca62-4a42-88a2-80eccc08f0f3. ````` became ````` - Tasks, the Podrobnosti sheet, calendar, `TasksStart`, except the session argument of step 12: sp-1870f753-d8e7-4272-a5c0-0581564535a7, sp-ab4fa429-ca62-4a42-88a2-80eccc08f0f3. `````
- ````` - `BatchedSpaceSearchesTest` (new, `shared/data`) ````` became ````` - `ItemTenantsTest`, `SharedMergeFailureTest`: after another account signs in, the tenant of an item, the list of the spaces and the access to a space learned before are not answered, and its first read asks for its own list. An answer that arrives after the sign-out tells the next account nothing: no tenant of an item, also from a move it names, no refused write, no list of spaces and no lost space.⏎- `BatchedSpaceSearchesTest` (new, `shared/data`) `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25, *Files that the limits on size made, and the database ids of a space offline*, *Facet counts without an answer, and one rule for a close*, *How a read learns that there is no shared project* and *What a device learned belongs to the session it was learned in* 2026-12-26.
