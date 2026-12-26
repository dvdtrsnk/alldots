# Decision: corrections of sp-bd7ccdad-6a8a-406d-8421-d018e4ee8f99

Question: Which Mac files show the shared trash and name the new agent actions? Read at `0a87c1abf`.

- **Chosen:** the row's detail text is composed in `TrashRow.swift` (`TrashEntry`), so the project's name is added there; `TrashPage.swift` shows the line about projects that could not be read. Rejected: composing the name in `TrashPage.swift`, which would build the detail text in two places.
- **Chosen:** `SempAgentPage.swift` is touched, because its switch over the actions is exhaustive and does not compile without the new `.acceptProposal` and `.discardProposal`. Nothing on that page sends them yet; sp-390f5223-6fda-4579-8d45-54a7fdacbdbe adds the buttons. Rejected: a `default` branch, which would hide the next new action.

## Exact changes

`issues/items/sp-bd7ccdad-6a8a-406d-8421-d018e4ee8f99.md`:

- ````` `TrashScreen.swift` (`meta(of:)`) and the Mac's `Pages/Trash/TrashPage.swift` add the name behind that of the database, and one line `trash.unavailableProjects %@`, ````` became ````` `TrashScreen.swift` (`meta(of:)`) and the Mac's `Pages/Trash/TrashRow.swift` add the name behind that of the database. `TrashScreen.swift` and the Mac's `Pages/Trash/TrashPage.swift` show one line about the unavailable projects, `trash.unavailableProjects %@`, `````
- ````` `Modules/Mac/MacSettings/Sources/Pages/Trash/TrashPage.swift`, ````` became ````` `Modules/Mac/MacSettings/Sources/Pages/Trash/TrashPage.swift`, `Modules/Mac/MacSettings/Sources/Pages/Trash/TrashRow.swift`, `````
- ````` `apple/Modules/Mac/MacInbox/Sources/Page/InboxPage.swift` (`.openItem` of the diary) ````` became ````` `apple/Modules/Mac/MacInbox/Sources/Page/InboxPage.swift` (`.openItem` of the diary)⏎- `apple/Modules/Mac/MacSemp/Sources/Agent/SempAgentPage.swift` (its exhaustive switch names the new `.acceptProposal` and `.discardProposal`; the page does what it did) `````

## The number of Swift files of step 9

Question: How many Swift files does step 9 of 12/12 name since `SempAgentPage.swift` joined them? Read at `4d99413cc`.

- *Touches* refers to them without a number (chosen). *Nine* is rejected: the number goes wrong with the next file.

Exact changes in `issues/items/sp-bd7ccdad-6a8a-406d-8421-d018e4ee8f99.md`:

- ````` - the eight Swift files of step 9 ````` became ````` - the Swift files of step 9 `````

## The policy file 12/11 changes too

Question: Which files does 12/12 share with 12/11? Read at `4c5a1d093`.

- `scripts/architecture-policy.json` is named (chosen): both change entries of their own. *A dependency between the two* is rejected for one file.

Exact changes in `issues/items/sp-bd7ccdad-6a8a-406d-8421-d018e4ee8f99.md`:

- ````` Of these only `HomeSDK.kt`, `SpaceContentSDK.kt` and `docs/architecture.md` are touched by ````` became ````` Of these only `HomeSDK.kt`, `SpaceContentSDK.kt`, `scripts/architecture-policy.json` and `docs/architecture.md` are touched by `````
- ````` too, in other properties and paragraphs. `TenantReads.kt` ````` became ````` too, in other properties, entries and paragraphs. `TenantReads.kt` `````

## The files of the trash and of the diary (2026-12-26)

Question: which files and members do steps 6 and 7 need beyond the record? Asked by thr_bid8g3mkck; the controller accepted. Read at `6fb5bdf7c`.

- **One mapping of a row of the trash for both repositories** (chosen), `internal` in `HttpAccountTrashRepository.kt`. *A copy in `MergedTrashRepository.kt`* is rejected: two mappings of one answer drift apart. The schema may be unread, so that a shared tenant's things are listed without the name of their database and not left out.
- **`sharedCount()` and `unavailableProjects` on the repository, with defaults** (chosen): the count of the profile and the notice of the page do not depend on the page that was read last, and the personal repository stays as it is. *A second interface* is rejected: the factory would carry the same object twice.
- `unavailableProjects` of the diary is in `JournalState.kt`, where the period and its content are. `ProfileViewModelTest.kt` is named too, since step 7 changes what it tests.

Exact changes in `issues/items/sp-bd7ccdad-6a8a-406d-8421-d018e4ee8f99.md`:

- ````` `P/JournalContentState.kt`: the event's `spaceId`, the page's `unavailableProjects`. ````` became ````` `P/JournalContentState.kt`: the event's `spaceId`; `P/JournalState.kt`: `unavailableProjects` of the shown period and of `JournalPeriodContent`. `````
- ````` `AccountTrashPage` gets `val unavailableProjects: List<String> = emptyList()`.⏎ ````` became ````` `AccountTrashPage` gets `val unavailableProjects: List<String> = emptyList()`.⏎- `AccountTrashRepository` also gets `val unavailableProjects: List<String> get() = emptyList()` and `suspend fun sharedCount(): Int = 0`.⏎ `````
- ````` tests `SempApprovalUseCasesTest.kt`, `SempProjectAgentModelsTest.kt` ````` became ````` tests `SempApprovalUseCasesTest.kt`, `SempProjectAgentModelsTest.kt`, `SempUseCasesTest.kt` (its fake repository needs `answerProposal`) `````
- ````` `Journal{Action,ViewModel,ContentState,Mapping}.kt` ````` became ````` `Journal{Action,ViewModel,State,ContentState,Mapping}.kt` `````
- ````` `MergedJournalRepositoryTest.kt` (new)⏎ ````` became ````` `MergedJournalRepositoryTest.kt` (new), `PersonScreensFixture.kt` (new)⏎ `````
- ````` shared/data `MergedTrashRepository.kt` (new), shared/presentation ````` became ````` shared/data `MergedTrashRepository.kt` (new) and `HttpAccountTrashRepository.kt` (its mapping of a row and of the status of a restore becomes `internal` for it, and takes a schema that could not be read), shared/presentation `````
- ````` tests `MergedTrashRepositoryTest.kt` (new), `TrashViewModelTest.kt`, ````` became ````` tests `MergedTrashRepositoryTest.kt` (new), `TrashViewModelTest.kt`, `ProfileViewModelTest.kt`, `AccountUnusedRepositories.kt` (its factory takes a trash repository), `````
- ````` `P/ProfileViewModel.kt` adds the `totalCount` of the shared tenants, read with `limit=1`; one that fails adds nothing. ````` became ````` `MergedTrashRepository.sharedCount()` is the sum of the `totalCount` of the shared tenants alone, each read with `limit=1`; one that fails adds nothing. `P/ProfileViewModel.kt` adds it to the personal number. `````

## A cursor that holds the place, and a restore that fails in part (2026-12-26)

Question: where is the place of an unfinished list of the trash kept, and what does a restore report when one tenant's request fails? Asked by thr_bid8g3mkck; the controller accepted. Read at `83a8e7cc0`, the implementation on its branch.

- **The cursor holds the place** (chosen). *Listings kept in the class* are rejected: several screens page the trash at once, so the class would have to decide how many it keeps, and one it dropped would start anew in the middle of a list. The price is that a page not listed to its end is read again.
- **A cursor that cannot be read is an error** (chosen). *Starting anew* is rejected: the page would add the first rows once more below the last ones.
- **An id whose request failed is `FAILED`, with the kind** (chosen). *`NOT_FOUND`* is rejected: it says that the thing is gone or not the person's to restore, when the server was not reached. *Failing the whole restore* is rejected: the things of the other tenants are restored, and the person would read that nothing was. Only when no tenant answered is the restore a failure.
- The list is read again after a restore, which clears the state, so the record says that the failure stays shown.

Exact changes in `issues/items/sp-bd7ccdad-6a8a-406d-8421-d018e4ee8f99.md`:

- ````` `cursor` is opaque: the class keeps, per tenant, what was read and not yet shown and the server's cursor, and reads a tenant's next page before it goes on past its last item. A cursor it does not know starts anew. ````` became ````` `cursor` is opaque and holds everything a next page needs: each tenant's server cursor (of the page its first unlisted item is on), the last listed item (its time and id), the total and the failed tenants; the class keeps no listing. A next page reads those pages again and goes on behind the last listed item; a tenant's next page is read before the list goes past its last item. A cursor that cannot be read is an error. `````
- ````` count as `NOT_FOUND`, which the page already reports as not restored. ````` became ````` count as `NOT_FOUND`, which the page already reports as not restored. A request that fails otherwise is never reported as `NOT_FOUND`: when nothing answered (a refusal is an answer), `restore` fails with its kind, the personal tenant's first; otherwise its ids get the status `FAILED` with the kind (`core/AccountEnums.kt`, `AccountRestoreStatus.FAILED`; `AccountRestoreResult` gets, last, `val failure: FailureKind? = null`), and the page reports the restored ones and shows the failure: `TrashEffect.Restored.refused` does not count the ids of `FAILED`, and their kind is in `writeFailure`, also after the list was read again. `````
- ````` - the trash: shared/domain `AccountTrash.kt`, ````` became ````` - the trash: shared/core `AccountEnums.kt` (`AccountRestoreStatus.FAILED`), shared/domain `AccountTrash.kt`, `````
- ````` each once, with a tenant that ends early; a restore of items of two tenants; a viewer's refusal is counted; ````` became ````` each once, with a tenant that ends early; a second instance goes on from the cursor of the first; a cursor that cannot be read fails; a restore of items of two tenants; a viewer's refusal is counted; a restore of which one request fails marks its ids `FAILED` with the kind, one of which every request fails is a failure; `````
- ````` `TrashViewModelTest`: the project's name on the row and in the notice. ````` became ````` `TrashViewModelTest`: the project's name on the row and in the notice; a restore that failed in one tenant reports the restored ones and still shows the failure after the list was read again. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25, *The files of the trash and of the diary* and *A cursor that holds the place, and a restore that fails in part* 2026-12-26.
