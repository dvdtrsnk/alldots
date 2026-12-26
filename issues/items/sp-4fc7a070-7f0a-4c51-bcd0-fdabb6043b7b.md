---
schemaVersion: 1
id: "sp-4fc7a070-7f0a-4c51-bcd0-fdabb6043b7b"
title: "[shared-spaces-12 14/23] Let every screen of the iPhone and iPad follow a shared project"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-076b81db-7ecc-48fe-a6e5-04c085cd023e"
assignees: []
milestone: null
createdAt: "2026-12-25T10:40:35.168Z"
updatedAt: "2026-12-26T17:01:53.321Z"
closedAt: "2026-12-26T14:39:16.349Z"
source: null
approval: {"specSha256":"f86b195e09360a3e73530292da2903d88db6bc6581777e8c82f7b981e5c1cb1b","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-26T17:01:53.321Z"}
resolution: {"pullRequests":[],"commit":"2af999bcffd56e14cd792f779de039f06c2b27be","at":"2026-12-26T14:39:16.349Z"}
---
**Blocked by:** sp-31848f25-7f5b-47cb-a13b-abd86b416e1f, sp-384c97b9-5b1b-4a67-97d8-55cfd9709af0, sp-1870f753-d8e7-4272-a5c0-0581564535a7, sp-bd7ccdad-6a8a-406d-8421-d018e4ee8f99, sp-ee0b9151-87b8-4953-a412-f1c069d51c35

## Context

Part of epic sp-076b81db-7ecc-48fe-a6e5-04c085cd023e. It gives the overview, the collections, the project page and the navigation of the iPhone and iPad a shared project that opens, looks and moves like any other: the mark behind its name, "Only for you", the question before a move, screens that follow an item to its new tenant, and the sentence for a lost project. sp-cd07c67e-bf38-4b68-b629-f4f673cf8248 follows with tasks, calendar and habits.

Today the app carries `space: String?` on almost every `AppDestination`, but the lists open a project personally, a stack cannot change an entry it holds, and nothing listens to `LostSpacesModel.moved()` of sp-455c33cd-798f-41f0-b976-8f26ac1dcc5f. A project shared under an open screen would leave that screen reading in the wrong tenant. The alert for a lost project does not name it, and the overview has a section "Sdílené prostory".

Interface: `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-client-contract.md`, sections 4 (personal links), 5 (something that moved), 6 (moving a single item). Screens: `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-approved-screens.md`, sections 1 and 5.

**Start:** when its blockers are merged; the server is a fake one until sp-3e23e46f-de27-4f4e-936f-069c4a51487a. sp-4c9ca67a-5566-4825-a3ce-fb0a4e8dd28d may run beside it: they share only `apple/Projects/App/Resources/Localizable.xcstrings`, `scripts/architecture-policy.json` and `docs/architecture.md`, each in entries of its own. Taken from sp-ee0b9151-87b8-4953-a412-f1c069d51c35 as they are: `.itemMoveQuestion`, `.holdsScreen`, `ScreenHold` and `LostSpacesModel.projectName(of:)`.
**Host:** Mac mini, for the trial by hand in a simulator as far as it goes (step 9).

Paths are under `mobile/`. `App/` = `apple/Projects/App/Sources/`, `Ov/` and `Co/` = `apple/Modules/Features/{Overview,Collections}/Sources/`.

## Task

### 1. Screens that follow an item

NavigatorUI can neither tell nor replace the entries of a path, so an entry stays and what it shows changes.

1. `App/Navigation/MovedScreens.swift` (new), `@MainActor final class MovedScreens: ObservableObject`, owned by `NavigationContext` as `let moved`: `@Published private(set) var moves: [MovedItem]`, `var count: Int`, `func opened() -> Int` (the `count`, and it notes that a screen was opened since the last entry), `func record(_ item: MovedItem)` (a repetition of the last entry is left out, unless `opened()` was called since it: only the repetition reaches a screen opened at the old address, step 1.8), `func address(of destination: AppDestination, openedAt: Int) -> AppDestination`, which applies every move after that position in order, and `reset()`, called by `NavigationContext.reset()`.
2. `App/Navigation/AppDestination+Moved.swift` (new): `func moved(by item: MovedItem) -> AppDestination`. A destination whose `space` is not `item.from` is returned as it is. The `switch` has no default.

| Destination | It is moved when | Result |
|---|---|---|
| `collectionItem`, `itemSheet`, `notes`, `transcript`, `sempProjectAgent` | its id is `itemId`, or `everything` | the same with `space: to` |
| `details` | its id, or the part before `@`, is `itemId`, or `everything` | the same with `space: to` |
| `tasks` | `start.projectId` is `itemId`, or `everything` | the same with `space: to` |
| `collection` | the target names `itemId` (`ofItem.itemId`, `matching.subtreeOf`, `matching.relatedTo`, or its id in quotes in `filterJson`), or `everything` | `space: to`, `databaseId: nil` |
| `collection` with no `databaseKey` | the same | `.collectionItem(itemId: item.itemId, databaseKey: everything ? "projects" : nil, tab, space: to)` |
| `recordings`, `space` | `everything` | `recordings(space: to)`; `.space` becomes the project page of `item.itemId` in `to` |
| `sempSpaceRun` | `everything` | with a `to` the same in `to`, else `.sempProjectAgent(projectId: item.itemId, tab, space: nil)` |
| `mailList` with `spaceProject` | its `projectId` is `itemId`, or `everything` | `to == nil`: `spaceProject: nil, projectId: <its project>`; else `spaceProject` in `to` |
| `mailList` with `projectId`, `projectMailSignals` | `from == nil` and it is `itemId` | the mail of the project in `to` (`spaceProject`), without its signals; for it `projectMailSignals` gets `tab: AppTab`, which `AppCollectionsRouter` passes |
| every other | never | itself |

   **Trap:** database ids differ in each tenant, so a target that keeps its `databaseId` asks the new tenant for a database it does not have. `ofItem` has none.
3. `NavigatorStackAdapter.swift` remembers with each pushed destination, and with the sheet it presents, what `moved.opened()` answers at that moment. `top`, `presented` and `holds(space:)` answer the current address. So no stack of any tab holds a dead address: a second tap on the item is still "already on top", and `closeLostSpaces()` compares with the project's present tenant. Its init gets, last, `moved: MovedScreens = MovedScreens()`; `NavigationContext.register(_:for:)` and `cover(_:with:)` in the same file pass the context's own.
4. `App/Screens/MovedDestination.swift` (new), the view every destination goes through in `AppScene.destinationView`: `@State opened` (the `count` when it was made), `@State shown`, `@StateObject hold = ScreenHold()`. It shows `destinationContent(shown)` with `.id(shown.screen)` and `\.screenHold`. When the address changes, and each time `hold.changes` changes, `shown` takes the address unless `hold.isHeld`.
   - Until then the old screen goes on working: its writes and its page text follow the item (sp-d12a5b12-3d71-4865-86da-c070fb91a9c8), its reads answer `UNAVAILABLE` over what it shows. So typed text is never thrown away, and the exchange comes when the field is left, sent, or its sheet closed.
   - `.sempSheetBubble` and `.coveredByLaterScreens` stay outside the `.id`. **Trap:** `CoveredByLaterScreens` remembers the depth of the stack when the screen appeared; made anew under later screens it would take their depth and count as uncovered.
   - A screen in a covered tab or under a sheet is exchanged as well. The sharing sheet of sp-31848f25-7f5b-47cb-a13b-abd86b416e1f is over the stack, so the project page changes under it and the sheet stays.
   - `AppDestination.screen`: the destination without its `space` for `tasks` with a `projectId` and for `details` of an event; every other one itself. Those two do not become new screens.
5. `App/Screens/EventSheet.swift`: the content of both pages gets `.id(target.space)`, on the root **inside** `ManagedNavigationStack`, never on the stack, whose pushed screens would go. When `target.space` changes `pageRefused` becomes `false`; the page in front stays.
6. `TasksDestination` in `App/Screens/AppDestinationScreens.swift`: with `start.projectId` the model is `composition.models.makeTasks(start:)`, the merged personal one, and the router has no space. The destination keeps the project's `space`, so that losing the project closes it.
7. `AppComposition.watchLostSpaces()`: two tasks in a group, `ids()` as in step 2 and `moved()`, which calls `navigation.moved.record(item)` and `sempChat.move(item)`. `SempChatPresenter.move(_ item: MovedItem)`: with `everything` and `to == nil` it does what `closeSpace(from)` does: the runs of a shared project end with the sharing and none of them comes back, so a page `.run` of it goes once it is on top. Otherwise it does nothing: runs made before the sharing stay with the owner, and the approvals and threads belong to no tenant. sp-4c9ca67a-5566-4825-a3ce-fb0a4e8dd28d does not touch `SempChatPresenter.swift`.
8. Nothing else keeps an address: the app stores no navigation between launches. A waiting route, a delivered notification and a search result can name the old tenant; their screen's first read answers `410`, sp-455c33cd-798f-41f0-b976-8f26ac1dcc5f emits the move again, and the screen is exchanged. A new screen opened at an old address counts only the moves after it.

### 2. A lost project

- `NavigationContext.closeSpace(_ id: String, name: String?)`; the name is kept with the id until the notice is raised. `LostSpacePresentation.projectName: String?`. What is closed and when stays as it is: a screen of something else in front, such as a mail being written, stays open.
- `App/Screens/LostSpaceNotice.swift`: `project.lost %@`, en "“%@” was deleted or is no longer shared with you.", cs "„%@“ někdo smazal, nebo už s tebou není sdílený."; without a name `project.lost.unnamed`, en "This project was deleted or is no longer shared with you.", cs "Tenhle projekt někdo smazal, nebo už s tebou není sdílený."; the button `project.lost.done`, OK / Rozumím. The keys `space.lost.title` and `space.lost.done` go.
- While the alert is shown another lost project closes its screens and raises no second one; its name does not replace the first.
- **A deletion whose sheet was closed.** A deletion of a shared project whose sheet was closed before it ended still leaves that project's page once the project is gone, when that page is what its tab shows; while a sheet of something else is over it, it waits until that sheet is closed, so that typed text stays. No alert is shown. A deletion that is refused, or that leaves the project shared after all, closes nothing. `AbandonedDeletion` (new, Sharing) keeps the model of the closed sheet until then; `SharingRouting.closeAbandonedProject()`.
- An own "Leave" shows no alert (sp-31848f25-7f5b-47cb-a13b-abd86b416e1f), a project that came back to its owner none either: `ids()` does not name it.

### 3. Opening in the right tenant

- `Co/Routing/CollectionsRouting.swift`: `showItem(itemId:databaseKey:spaceId:)` and `showEvent(itemId:spaceId:)`. `CollectionViewModel` and `ItemViewModel` pass the `spaceId` of the effect **as it is**; `AppCollectionsRouter` uses it verbatim, never its own `space`, because `nil` is the person's own item, such as a personal link on the page of a shared project.
- `ProjectDestination.project(ProjectLine)` in the place of the id: **trap:** `ItemViewModel.showProject` opens a parent or a subproject itself, without an effect, and a shared project can stand under a personal one. It passes `line.spaceId`.
- `AppCollectionsRouter.showProjectTasks` keeps `space: space` on the destination (step 1.6). The other routes keep the page's space.
- `NavigationContext.showItem(itemId:databaseKey:from:space:)`, `showDetails(kind:id:from:opening:space:)` and `showSharedProject(projectId:spaceId:name:)` of sp-31848f25-7f5b-47cb-a13b-abd86b416e1f are the three ways into an item; sp-4c9ca67a-5566-4825-a3ce-fb0a4e8dd28d calls them from its routers and adds none.

### 4. The overview

- The section "Sdílené prostory" goes: `overview.section.spaces`, `OverviewRows.spaces`, `OverviewIdentifiers.spacePrefix`, `AppOverviewRouter.showSpace`, `follow` and `overview`, `AppComposition.makePersonalOverview`; `OverviewTab` uses `composition.models.makeOverview()`. `AppOverviewRouter.show(.space)` does nothing. The destination `.space` and `OverviewState.spaces` stay until sp-095075f8-d646-4718-a275-e72b19a0fec9.
- `OverviewRow` gets `isShared: Bool = false`, set from `OverviewProject.isShared`, and `Ov/.../OverviewRow.swift` draws `SharedProjectMark()` right behind the title, 4 pt apart; the title keeps `lineLimit(1)` and is cut before the mark.
- `Ov/.../SearchResultRow.swift`: a project with `isShared` has the mark behind its title. The line with `spaceName`, for every other kind, is the project's name and behind it the mark, both in `Theme.Colors.secondaryText`, instead of the `Label` in the brand color. A project shows no such line: it would repeat its title. The identifier `OverviewIdentifiers.resultSpace` stays.
- `OverviewState.unavailableProjects` not empty: the last section of the list is one row, `Label` with `exclamationmark.triangle`, `.footnote`, secondary: `overview.unavailableProjects %@`, en "Could not load: %@. The rest is shown.", cs "Nepodařilo se načíst: %@. Zbytek vidíš."; names joined with `.formatted(.list(type: .and))`; identifier `overview.unavailableProjects`. `search.unavailableSpaces` stays, its names are the projects'.

### 5. The lists of projects

- `SharedProjectMark()` behind the title, 4 pt apart, when `row.isShared`: `CollectionRowView` (which the tree uses), `CollectionGalleryView.badgeTile` (title and mark in one centered `HStack`, first baseline), `CollectionBoardView.card`, `MoveUnderSheet` (`MoveCandidate`), `RelationPickerSheet` and `TargetChips` (`FieldTarget`, only `databaseKey == "projects"`), `SubprojectsSection` and `ProjectParentButton` (`ProjectLine`). Subprojects have `isShared == false`; nothing in the views decides that.
- **What a row allows.** `CollectionState.readOnly` is `false` in the merged list, so the rows decide. `SpaceControls` gets in `Co/Extensions/SpaceControls.swift` `func controls(of row: CollectionRow) -> SpaceControls`, with `readOnly: readOnly || row.readOnly` and `inSpace: inSpace || row.spaceId != nil`. The shared `CollectionRow` gets, last, `takesNewParent: Boolean = true`, filled from the domain's `CollectionItem.takesNewParent`; the CoreKit value has the same field and default, and the bridge maps it. After it comes `takesNewSection: Boolean = true`, in all three places too: whether `CollectionAction.MoveToSection` would write something for this row in this list. `CollectionSectionMoves` and the row ask one shared function, so they cannot differ. It is `false` for a row that is not among the items of the list (a dimmed project of the tree), in a list whose sections do not move (`sectionsMovable`), for a derived value of the section property, and where the person may not write: a `readOnly` project keeps its area for the person, so it is `true` for it, unless the loaded projects hold a parent it would leave and the person may not change that parent; every other `readOnly` row, and every other row of a list that is itself `readOnly`, has `false`. **Trap:** `followReadOnly` shows the rows again only for a table today; now every layout does, because the role changes the field. `ProjectTreeRowView`: menu and custom actions by `row.takesNewParent`; dropping onto it by `controls(of:)`, so not onto a `readOnly` row. The drag to another section, which is an area, is the same drag as that under another project, so the row is lifted when it has one of the two fields, and a drop sends only what the row takes: under a project by `takesNewParent`, on a section by `takesNewSection`. So the root of a shared project moves between areas also for a person who can only read; a subproject they only read does not in the tree, because the drop would take it out of its parent. A row of a list without the tree is dragged to another section by `takesNewSection`, so there also a project the person only reads, for the area is their own. A section takes a drop where `sectionsMovable` is true, also in a list that is `readOnly`, because the rows decide. Swift works out neither field itself.
- The Semp bubble takes a row of a shared project like any other. `sempDropTarget(of:_:)` in `Co/Extensions/SpaceControls.swift` applies `dropTarget` always, without the condition on `showsPersonalFeatures`, and `CollectionAppearance.sempTarget(of:)` passes `spaceId: row.spaceId`; sp-bd7ccdad-6a8a-406d-8421-d018e4ee8f99 finds the item in its tenant.
- `CollectionScreen`: `.itemMoveQuestion(state.move, isReady: <no sheet of the screen is shown>)` with `.confirmMove` and `.dismissMove`; a last section with `collection.unavailableProjects %@`, the texts and look of step 4, below the list, the gallery and the board.

### 6. The project page

- Title: `SharedProjectMark` behind it. The page has its title in the bar, which takes no view, so the mark stands in the first line of the page: a row `SharedProjectMark` and `project.shared` as text, `.footnote`, secondary, shown for `header.isShared`; key in the catalog of Collections, en "Shared project", cs "Sdílený projekt"; identifier `project.sharedLine`. A tap opens the sharing sheet through `showProjectSharing`.
- **"Only for you"**, after the related collections, when `state.personalLinks` is not empty: `ProjectSection(title: "project.personalLinks")`, en "Only for you", cs "Jen pro tebe", open by default, identifier `project.personalLinks`. In it one `ProjectSection` of `level: .two` for each group, closed at first, with the name and `count` as its heading (`ProjectSection` gets a second init that takes a `ProjectHeading`, because its `title` is a catalog key); the name is that of the related collection of the same key, else `databaseName`; keys `project.links.journal` / `.threads` / `.healthRecords` / `.books` / `.movies` / `.recipes` / `.other` take the texts of `sharing.database.*` of sp-31848f25-7f5b-47cb-a13b-abd86b416e1f, but for `project.links.threads`, en "Mail", cs "E-maily", which has no entry there. Under it a button for each item, which sends `.navigate(.openPersonalLink(itemId:databaseKey:))`; with `count` over the number of items a last line `project.links.more %lld`, en "and %lld more", cs "a dalších %lld". Footer `project.personalLinks.footer`, en "The others do not see these links.", cs "Tyhle vazby ostatní nevidí."
- `project.linkedMail`, shown for `ownsSpace`, stays until sp-01b69e94-1796-4eed-8b73-12f6a153c2ce, which opens the project's own mail for every member.
- A viewer: `space.readOnly` becomes `project.readOnly`, en "You can only read this project", cs "Tenhle projekt můžeš jen číst". `ProjectSettingsSheet` leaves "pinned" and the areas enabled for a project of a shared one, and the parent for `header.isShared`; everything else is disabled as today.
- `ItemScreen`: `.itemMoveQuestion(state.move, isReady: <no sheet of the screen is shown>)`. After `Moved` the page follows by step 1; the ViewModel closes nothing.
- `NoteEditor`'s `noteEditor.readOnly` takes the same texts.

### 7. What holds a screen here

`.holdsScreen(…)` with: `NoteEditorScreen`: a block is edited, the style list or the link dialog is open; `ItemScreen`: settings, relation picker, file preview or page editor open; the title fields of `ItemContent` and `MediaItemContent`: focused; `NotesField`, `FieldRowView`: focused, or the member picker is open; `CollectionScreen`: `NewItemSheet`, `AreaEditSheet` or the filter sheet open, a search field focused; `EventSheet`: nothing of its own.

**Trap:** both `titleDraft`s are sent only on submit today, so leaving the field and then exchanging the page would lose the title. They are sent on losing focus too when they differ from the header; a blank one goes back to the header's title.

### 8. Documents and policy

- `scripts/architecture-policy.json`: the changed keys of `OverviewFeature`, `CollectionsFeature`, `NoteEditor` and `Alldots`.
- `docs/architecture.md`: *Navigation*: a paragraph on `MovedScreens` and `MovedDestination`, and the text on a lost project in the words of step 2.

### 9. The trial

What can be tried by hand in a simulator is tried; no row below has to be, and a row not tried holds up neither the pull request nor this issue. A small proxy under `mobile/build/moved-screens-trial/` (ignored by Git, not committed), like that of sp-31848f25-7f5b-47cb-a13b-abd86b416e1f section 8, serves for it: before `ui-test-server.mjs` it answers itself `GET /api/spaces`, the places, `batch-read`, `personal-links`, the items of two shared projects and the `410`, and sends the frames `spaces` and `doc:moved` on a request. The build runs against it on a standard iPhone and, where it can, an iPad, both reserved through `bb device-lab`. The body of the pull request has a table that says for each row what was tried, on which device and what was seen, or NOT TRIED; sp-3e23e46f-de27-4f4e-936f-069c4a51487a tries those rows at the end of the epic. The rows: share the open project with the notes being typed and then left; end the sharing the same way; the event sheet on its page with a transcript open while its project moves; a covered tab; a project lost while in front and while a mail is written; a project that cannot be reached; a move under a shared project with each audience and one refusal; "Only for you" with diary, mail and a book; a viewer's row and page; dark, and the largest text size, of the overview, the list, the gallery and the page.

## Touches

- apple/Modules/Core/NoteEditor: `NoteEditorScreen.swift`, `Resources/Localizable.xcstrings`
- App: `AppScene.swift` (`destinationView`), `AppComposition.swift`, `Navigation/{MovedScreens,AppDestination+Moved}.swift` (new), `Navigation/{AppDestination,NavigationContext,NavigationContext+Items,NavigationContext+Sharing,StackNavigating,NavigatorStackAdapter,LostSpacePresentation}.swift`, `Screens/MovedDestination.swift` (new), `Screens/{EventSheet,AppDestinationScreens,LostSpaceNotice}.swift`, `Routing/{AppOverviewRouter,AppCollectionsRouter,AppSharingRouter}.swift`, `Tabs/OverviewTab.swift`, `Semp/SempChatPresenter.swift`, `apple/Projects/App/Resources/Localizable.xcstrings`
- apple/Projects/App/Tests: `MovedScreensTests.swift`, `MovedDestinationTests.swift` (new), `LostSpaceNavigationTests*.swift`, `CollectionsNavigationTests.swift`, `OverviewRoutingTests.swift`, `SharingNavigationTests.swift`, `SpaceScreensNavigationTests.swift`, `SempChatMoveTests.swift` (new)
- apple/Projects/App/UITests: `SmokeFlowTests+{Spaces,SpaceMail,SpaceRecordings}.swift`: the three tests that enter through the row of a space go
- apple/Modules/Features/Overview, apple/Modules/Features/Collections: `Sources`, `Resources/Localizable.xcstrings`, `Tests`
- apple/Modules/Features/Sharing: `SharingViewModel.swift`, `AbandonedDeletion.swift` (new) beside it, `Sources/Routing/SharingRouting.swift`, `Tests`
- shared/presentation: `CollectionState.kt`, `CollectionRows.kt` (`takesNewParent`, `takesNewSection`, step 5), `CollectionStateFactory.kt`, `CollectionProjectTree.kt`, `CollectionSectionMoves.kt`, `CollectionViewModel.kt`, `SpaceReadOnly.kt` (`takesNewSection`); test `SharedPlaceViewerTest.kt`
- apple/Modules/Core/CoreKit: `Models/CollectionRowModel.swift`, `Shared/SharedCollectionScreenModel.swift` (the same fields); tests `SharedCollectionMappingTests.swift`, `SharedProjectsMappingTests.swift`
- scripts/architecture-policy.json, docs/architecture.md (the entries of step 8)

## Scope

### In scope

- What the Task lists.

### Out of scope

- Tasks, the Podrobnosti sheet, habits, calendar and the new item form: sp-cd07c67e-bf38-4b68-b629-f4f673cf8248. Inbox, mail, Semp, diary, recordings and their routers: sp-4c9ca67a-5566-4825-a3ce-fb0a4e8dd28d. The Mac: sp-b145aeb8-7623-4fd6-9c5c-4c51ac273564, sp-8e3d9f01-bebd-4378-b350-c6974980f5b7, sp-390f5223-6fda-4579-8d45-54a7fdacbdbe.
- The destination `.space`, `SpaceDestination`, `OverviewState.spaces`, the pages "Prostory": sp-095075f8-d646-4718-a275-e72b19a0fec9.
- The scroll position and the folded sections of a page that was exchanged: it opens at its top.

## Acceptance criteria

- `MovedScreensTests`: a table with every case of `AppDestination` for a move of one item, of another item, and with `everything`, in both directions; an occurrence id; a target by key, by id only, by filter; there and back again is the first address, but for a `collection` with a `databaseId`, `projectMailSignals`, `.space` and `sempSpaceRun`; a repeated move changes nothing, but for a screen opened at the old address since the first one, which follows it; the adapter's `top`, `presented` and `holds(space:)` after a move, in a covered tab and in the stack of an event's sheet; `reset()`.
- `MovedDestinationTests`, over `RecordingSpaceModels`: the screen asks the new tenant's factory once for a move told twice; while a field holds text it does not, and does so once the text is sent; the text typed meanwhile is sent exactly once; a page under later screens and under a sheet is exchanged and still counts as covered; the tasks of a project are made once, personally; the event's sheet keeps the page it shows and what that page pushed.
- `LostSpaceNavigationTests`: the alert names the project, and has its other sentence without a name; it is not raised for a project that came back, nor for one that nothing in front shows; the wake guard as today.
- `SharingViewModelTests`, `SharingNavigationTests`: a deletion that ends after its sheet was closed leaves the project's page when it is in front, not another page; under a sheet of something else it leaves it once that sheet is closed; a refused one closes nothing; the project's loss afterwards raises no notice.
- `SempChatMoveTests`: a run of a project whose sharing ended leaves the chat once it is on top; a move of one item, or one with a `to`, changes nothing.
- `CollectionsNavigationTests`, `OverviewRoutingTests`: a shared project opens in its tenant from the list, the tree, the overview, a parent and a subproject; a personal link of a shared project opens personally.
- `ItemViewModelTests`, `CollectionViewModelTests`: the `spaceId` reaches the router as the effect has it; both answers of the question are sent once. `SpaceControlsTests`: what a viewer may do with the root and with a subproject of a shared project, and an editor with both; the Semp target of a row names its tenant, `nil` for a personal one.
- `SharedPlaceViewerTest`: in the list of projects `takesNewParent` is true for a personal project and for the root of a shared one the person can only read, and false for a subproject they can only read. A table in the same test proves that `takesNewSection` and the move agree: for each row the field is read, `MoveToSection` to another section is sent, and something was written exactly when the field was true. Its rows, in the tree and in a list without it: a personal project, an editor's subproject, the root and a subproject of a shared project the person only reads, such a subproject whose parent is not among the loaded projects, a dimmed project, a derived value of the section property, a board, an item of another database in a list that is `readOnly`; and the field follows a role that changes while the list is open, in the list and in the gallery. `SharedProjectsMappingTests`: the CoreKit row has what the shared row says, for both fields. `ProjectTreeDropTests`, `CollectionViewModelTests`: a row with only one of the two fields is lifted, and a drop of the other kind sends nothing.
- `OverviewRowsTests`: no section of spaces, the mark of a pinned project, the row of projects that did not load.
- Every new key has a text in English and in Czech. The label of a row, a tile and a card for VoiceOver is the name, then "shared project".
- The table of step 9 is in the body of the pull request with every row, each with what was tried and seen or with NOT TRIED.
- The checks of *how Apple work is checked in epic 12* in `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md` are green. The Swift tests named here are written and compile; they are listed as "NOT RUN (owner decision: Apple build-only)".

## Execution

- Model: `claude-sonnet-5-6`.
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
  Autonomy section of `issues/README.md` and retries. A correction that changes what a person sees compared with the
  approved screens is the owner's: the controller takes it to him. This thread never asks the owner itself.
