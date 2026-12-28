# Corrections to sp-cd07c67e-bf38-4b68-b629-f4f673cf8248 (whose task, the project of an item and the sheet that follows it, on the iPhone and iPad)

## What the code showed while it was written (2026-12-28)

Question: the implementer asked for three changes: the mark at every section of a space in the list of calendars, three files of CoreKit under *Touches*, and that "Details" opens nothing when leaving the card asks about a move. Asked by the controller; compared with the branch at dca7c15b8.

- **Every section of a space has the mark** (chosen). `CalendarSpaceSection` has an id and a name only. A space made by hand gets the mark too while such spaces exist; sp-095075f8-d646-4718-a275-e72b19a0fec9 takes them away before the program reaches anybody. *A new `isShared` from the shared layer* is rejected: it would tell apart what is gone two issues later. sp-8e3d9f01-bebd-4378-b350-c6974980f5b7 marks each section on the Mac already.
- **`RefusedTask` gets the assignees**, with the three files of CoreKit (chosen). The shared layer hands them back with the refused action and the bridge dropped them, so the card came back untouched and the task was sent again with the person themselves in the place of those they had picked. *Without them* is rejected: the choice is lost without a word.
- **"Details opens nothing" is refused; the question comes first and then the details** (chosen). The implementer is right that the question cannot be shown over the sheet of the details. But the person who tapped "Details" would answer the question and stand in the list with nothing opened, and where a move asks nothing (nobody else sees or loses the task) the button would do nothing at all. *The details at once and the question after them* is rejected: the task would be shown in a project it is not in yet, and the question would wait until the sheet is closed. The ViewModel of the shared layer already opens the details in the tenant the task has by then, so the screen only keeps an id.

Exact changes in `issues/items/sp-cd07c67e-bf38-4b68-b629-f4f673cf8248.md`:

- ````` Another tenant's project, or none, sets it back to untouched.⏎ ````` became ````` Another tenant's project, or none, sets it back to untouched. A new task that was refused comes back in its card with the people picked for it: CoreKit's `RefusedTask` gets `assignees: [String]?`, which its bridge dropped.⏎ `````
- ````` The card closes when it is left, as today; the row stays where it was until the move is done.⏎ ````` became ````` The card closes when it is left, as today; the row stays where it was until the move is done.⏎- **"Details" in a card whose project is of another tenant**: first the question, then the details. The card closes and its changes are sent; `TasksViewModel` keeps the id of the task and sends `.openDetails(taskId:)` once, when `state.move` has begun and is at rest again: no `offer`, not `working`, no `refusal` and no `failure`. So the details open after a confirmed move, in the new tenant (or in the old one while the move is `preparing`, and step 6 takes over), after "Cancel", after a refusal was read, and when nothing was asked. The kept id is dropped when another card is opened or other details are asked for. **Trap:** an alert cannot come over the sheet of the details, so opening both at once loses the question.⏎ `````
- ````` - `CalendarListScreen`: the header of a shared project's section has `SharedProjectMark` behind its name; ````` became ````` - `CalendarListScreen`: the header of every section of `state.spaces` has `SharedProjectMark` behind its name (`CalendarSpaceSection` does not say whether a person made its space by hand; those go with sp-095075f8-d646-4718-a275-e72b19a0fec9); `````
- ````` - Modules/Features/Habits: `Sources`, `Tests/HabitsViewModelTests.swift`⏎ ````` became ````` - Modules/Features/Habits: `Sources`, `Tests/HabitsViewModelTests.swift`⏎- Modules/Core/CoreKit: `Sources/Models/RefusedTask.swift`, `Sources/Shared/SharedTasksScreenModel.swift`, `Tests/SharedTasksActionMappingTests.swift` (the assignees of a refused task only)⏎ `````
- ````` `TasksViewModelTests`: both answers of the question are sent once, and three offers in a row each show. ````` became ````` `TasksViewModelTests`: both answers of the question are sent once, and three offers in a row each show; the details asked for with a move open once, after it was confirmed, cancelled, refused or made without a question, and not when another card was opened before; a refused new task keeps the people picked. `````

## The shared rule for a move, asked and not copied (2026-12-28)

Question: the review of the pull request found that `TaskDraft.leavesTenant` repeats `movesToAnotherTenant` of the shared layer in Swift. Asked by the controller; the review is right.

- **A bridge to the rule** (chosen): a function of the presentation layer, which is exported, and one of CoreKit. The rule stays where the shared ViewModels use it.
- *Exporting the domain module.* Rejected: the framework is narrow on purpose, and one function does not open a layer.
- *A value in the shared state.* Rejected: the answer depends on the project chosen in an open card, which the state does not know.
- *The shared ViewModel keeps the id of the task and opens the details itself.* Rejected here: it would move the waiting, which is built and tested, into another layer; the copy goes without it.
- *A copy with the same tests.* Rejected: the first one had already differed, for a project nobody offers.

sp-8e3d9f01-bebd-4378-b350-c6974980f5b7 has no such copy: "Details" of a card on the Mac leaves the card and opens the task in the peek at once, whatever its project. The peek is a panel beside the page, not a sheet over it, so the question of `TasksPage` comes over it and the page follows its item; nothing there has to know beforehand whether a move will ask. That another tenant's project drops the people picked compares the `spaceId` of two values on both platforms and is another rule.

The line about VoiceOver is explained in `issues/decisions/sp-4c9ca67a-5566-4825-a3ce-fb0a4e8dd28d-corrections.md`.

Exact changes in `issues/items/sp-cd07c67e-bf38-4b68-b629-f4f673cf8248.md`:

- ````` after "Cancel", after a refusal was read, and when nothing was asked. ````` became ````` after "Cancel", after a refusal was read, and when nothing was asked. Whether the card's project is of another tenant is the shared rule `movesToAnotherTenant` (`ProjectTree.kt`), by which the shared ViewModel decides about the move; Swift asks it and has no copy, for with another answer the details would wait for a move that never comes. The domain is not exported to Swift, so the presentation layer gets `taskLeavesTenant(spaceId: String?, currentProjectId: String?, projectId: String?, chosen: ProjectRef?): Boolean` (new `TaskMoves.kt`), which only calls it with `tenantOf(spaceId)`, and CoreKit `TaskRow.leavesTenant(choosing projectId: String?, of options: [TaskFilterOption]) -> Bool` (new `Sources/Shared/TaskRow+Tenant.swift`), which hands over the option with that id, or none when it is not among them. The screen calls that; `TaskDraft` has no such function. `````
- ````` (the assignees of a refused task only) ````` became ````` (the assignees of a refused task only); `Sources/Shared/TaskRow+Tenant.swift` and `Tests/TaskRowTenantTests.swift` (new)⏎- mobile/shared/presentation: `TaskMoves.kt` and `TaskMovesTest.kt` (new, step 5); nothing else of the shared layer `````
- ````` and set back by another project.⏎ ````` became ````` and set back by another project.⏎- `TaskMovesTest` (Kotlin) and `TaskRowTenantTests` (CoreKit): a row of a shared project with its own project, another one of its tenant, another shared project, a personal one, none, and one that is not offered; a personal row with a shared project, a personal one and none.⏎ `````
- ````` VoiceOver reads the title, the project, "shared project" and the assignees of a row; ````` became ````` The accessibility tree (label, value, traits, order) of a row, read on the running app, has the title, the project, "shared project" and the assignees; `````

## The mark at the project of the details (2026-12-28)

Question: the trial of the Mac found no shared mark in the row "Project" of a task or an event of a shared project. The mapper of an item makes its project from a relation, which has no such value, and nothing filled it, so the iPhone, which reads `state.project.isShared`, draws none either. Where is it filled? Decided by the controller: by this issue, which merges first.

- **In the shared ViewModel of the details, by the catalog** (chosen). The transcript already does the same, both apps get the value, and no route changes.
- *In each app, from the choices of the project.* Rejected: they are read only when the picker opens, and the rule would be there twice.
- *In the answer of the server.* Rejected: a relation of an item would have to know the space's project, for a value the app can read.
- *By sp-8e3d9f01-bebd-4378-b350-c6974980f5b7, where it was found.* Rejected: the iPhone would have no mark until the Mac lands.

Exact changes in `issues/items/sp-cd07c67e-bf38-4b68-b629-f4f673cf8248.md`:

- ````` - `ProjectPickerPage`: `SharedProjectMark` behind the path of a choice with `isShared`, and in the row "Project" of the Podrobnosti. ````` became ````` - `ProjectPickerPage`: `SharedProjectMark` behind the path of a choice with `isShared`, and in the row "Project" of the Podrobnosti. The project of a shown item comes from a relation (`WorkItemMapper.toProject()`), which does not say whether it is shared, so the shared layer fills `ItemDetailsState.project.isShared` for the iPhone and the Mac: new `ItemDetailsSharedMark.kt`, used by `ItemDetailsViewModel`. For an item of a space it asks the catalog of `ItemDetailsDependencies.choices` once, when there is a project to show, and marks the project whose id is that of a project with `isShared`, as `TranscriptViewModel.markShared()` does; a subproject has no mark. The mark stays right after every write and every choice of another project. When the catalog cannot be read there is no mark and no notice. An item of the person's own asks nothing. `````
- ````` - mobile/shared/presentation: `TaskMoves.kt` and `TaskMovesTest.kt` (new, step 5); nothing else of the shared layer ````` became ````` - mobile/shared/presentation: `TaskMoves.kt` and `TaskMovesTest.kt` (new, step 5); `ItemDetailsSharedMark.kt` and `ItemDetailsSharedMarkTest.kt` (new, step 5), `ItemDetailsViewModel.kt` (its use only); nothing else of the shared layer `````
- ````` - `TaskRowCopyTests`: the names for nobody ````` became ````` - `ItemDetailsSharedMarkTest` (Kotlin, run): the project of a task and of an event of a shared project says that it is shared, also after an edit and after the project is chosen again; its subproject does not; an item without a project and one of the person's own ask nothing; a catalog that cannot be read gives no mark and no notice.⏎- `TaskRowCopyTests`: the names for nobody `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28; *The shared rule for a move, asked and not copied* 2026-12-28; *The mark at the project of the details* 2026-12-28.

## The color of a new item in a shared project (2026-12-28)

Question of the controller: step 7 gives `#FF9500`, which is `SHARED_EVENT_COLOR` of the shared layer, and both forms wrote it into Swift. Where does Swift take it from? The review of the first answer added: the calendar draws the color of the person's area of the project before the project's own, which neither form did.

- **Chosen: `ProjectRef.eventColor`, worked out in the domain by `ProjectNode.eventColor`.** The project tree knows the area's color, and `SHARED_EVENT_COLOR` stands in the same layer. The form promises the color the calendar will draw, and a shared project in an area with a color is the usual case for its owner.
- *Rejected: a function of the presentation layer over the project's color.* It cannot know the area's color, so the form and the calendar differ.
- *Rejected: the promise dropped and the project's own color shown.* The item would change its color as soon as it is made.
- *Rejected: the constant exported to Swift, or a copy in DesignSystem.* Each form would repeat the order of the three colors.
- *Rejected: `ProjectRef.color` filled with it.* Everywhere else a project shows its own color, and none without one.

Exact changes in `issues/items/sp-cd07c67e-bf38-4b68-b629-f4f673cf8248.md`:

- ````` has the project's color, `#FF9500` without one, which is the color the calendar will draw. ````` became ````` has `project.eventColor`, which is the color the calendar will draw: that of the person's area of the project, else the project's, else `SHARED_EVENT_COLOR`. The shared layer works it out and Swift has no copy of the rule or of a color: `ProjectNode.eventColor: String?` (`ProjectTree.kt`) is that color for a project of a space and `null` for a personal one, `ProjectTree.refOf` hands it to the new last field `ProjectRef.eventColor: String? = null` (`WorkVocabulary.kt`), and CoreKit maps it. The calendar of a shared project in `MergedCalendars.kt` takes its color from `ProjectNode.eventColor` too. The dot of a project in the chooser stays in the project's own color. `````
- ````` `Sources/Shared/TaskRow+Tenant.swift` and `Tests/TaskRowTenantTests.swift` (new) ⏎ ````` became ````` `Sources/Shared/TaskRow+Tenant.swift` and `Tests/TaskRowTenantTests.swift` (new); `ProjectRef` in `Sources/Models/WorkValues.swift` and its mapping in `Sources/Shared/SharedWorkValues.swift`, `Tests/ProjectRefMappingTests.swift`, and the tests that build a `SharedSDK.ProjectRef` (one argument) (step 7) ⏎ `````
- ````` `ItemDetailsViewModel.kt` (its use only); nothing else of the shared layer ````` became ````` `ItemDetailsViewModel.kt` (its use only) ⏎ - mobile/shared, the color of step 7: `WorkVocabulary.kt` (core), `ProjectTree.kt` and `ProjectTreeTest.kt` (domain), `MergedCalendars.kt` (data), and the tests that compare a `ProjectRef` of a space; nothing else of the shared layer `````
- ````` the color, orange without one; ````` became ````` the color is `eventColor`, also where it differs from the project's own; `````
- ````` - The table of step 9 is in the pull request. ````` became ````` - `ProjectTreeTest` (Kotlin, run): `eventColor` of the reference of a shared project with an area's color and its own, with one of the two, and with none (`SHARED_EVENT_COLOR`), and `null` for a personal project; `MergedCalendarsTest` passes unchanged. `ProjectRefMappingTests` (CoreKit): the value arrives, and `null`. No Swift source draws a shared project with a color written there. ⏎ - The table of step 9 is in the pull request. `````

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.

## The project nodes of `MergedCalendarsTest` (2026-12-28)

Question of the implementer (thr_jwq2jxi753), agreed by the controller: the test should pass unchanged, but it builds the projects of spaces as personal nodes, for which `ProjectNode.eventColor` is `null`, so a calendar would get the default color.

- **The nodes of the test are placed in a space** (chosen). `HttpCatalogRepository` gives every node of a shared project the tenant of its space, so the test had a tree that cannot occur. The cases and the expected colors stay, so what the test proves stays too.
- *`eventColor` for a personal project too* is rejected: the events of a personal project have the color of their calendar, and a value there would say otherwise.
- *`MergedCalendars.kt` keeps its own order of the colors* is rejected: the rule would stand in two places.

Exact changes in `issues/items/sp-cd07c67e-bf38-4b68-b629-f4f673cf8248.md`:

- ````` `MergedCalendarsTest` passes unchanged. ````` became ````` `MergedCalendarsTest` passes with the same cases and expected colors; its project nodes of a shared project are placed in a space (`tenant = Tenant.Space(...)`), as the tree has them. `````
- ````` `MergedCalendars.kt` (data), and the tests ````` became ````` `MergedCalendars.kt` and `MergedCalendarsTest.kt` (data; in the test the tenant of the project nodes only), and the tests `````

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.

## When the details asked for with a move do not open (2026-12-28)

Question of the implementer (thr_jwq2jxi753) after the review of its pull request, agreed by the controller: the Task says when the details open after a move, but not what becomes of the kept id when the move does not come to an end that answers the person. Compared with `TasksViewModel.swift` on the branch `bb/shared-spaces-12-15-ios-whose-task`, commit bbbe56d0b.

- **The id is dropped** (chosen) when the move fails, when a change of the card is refused before a move began, and it is not kept while an earlier move is still out, whose end cannot be told from the end of this one.
- *Keeping the id until some later move is at rest* is rejected: the details then open long after the tap, over something the person does by then.
- *Opening the details at once after a failure* is rejected: the notice of the failure is what the person has to read, and it cannot come over the sheet.

A move that is refused (`refusal`, a question that names the reason) stays as it was: the details open once it was read. The other reasons to drop the id name now also a later change that can move a task, as the code does it. The row "Project" during a move needed no change.

Exact changes:

- ````` after a refusal was read, and when nothing was asked. Whether ````` became ````` after a refusal was read, and when nothing was asked. A move that fails drops the id, and so does a refused change of the card that starts no move: nothing opens then. While an earlier move is still out no id is kept. Whether `````
- ````` The kept id is dropped when another card is opened or other details are asked for. ````` became ````` The kept id is dropped when another card is opened, other details are asked for or another change that can move a task is sent. `````
- ````` the details asked for with a move open once, after it was confirmed, cancelled, refused or made without a question, and not when another card was opened before; ````` became ````` the details asked for with a move open once, after it was confirmed, cancelled, refused (once the refusal was read) or made without a question; they do not open when the move failed, when a change of the card was refused and no move began, when an earlier move was still out as they were asked for, or when another card was opened, other details were asked for or another task was moved before; `````

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
