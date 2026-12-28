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

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28; *The shared rule for a move, asked and not copied* 2026-12-28.
