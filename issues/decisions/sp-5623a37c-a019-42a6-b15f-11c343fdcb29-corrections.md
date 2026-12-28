# Corrections to sp-5623a37c-a019-42a6-b15f-11c343fdcb29

## One rule for which project a person may put elsewhere

Question: which project rows may a person who can only read drag to another section on the Mac? Asked by the controller. Read on the base at `ce863f3f1` (`CollectionSectionMoves.kt`, `ProjectItems.kt`, `CollectionItemDrag.swift`, `ProjectOutline.swift`).

- **The right to the section's property and `takesNewParent`** (chosen). *The property alone* is what the record said and is rejected: the area is the person's own at every project, so the Mac would offer to drag a subproject they only read, and the shared ViewModel would silently refuse it, because the drop takes the subproject out of its parent. *`takesNewParent` alone* is rejected: on a board by status the root of a shared project would be offered a status the person may not write.
- **A drag to Semp stays free** (chosen). Rows travel to a section and to Semp in one drag, and nothing is written by giving one to Semp. *No drag at all for such a row* is rejected for that reason.
- **The sidebar takes the shared value in this issue** (chosen). Its own expression says the same today, but it can come apart from the shared one, and the issue that wrote it is closed. *An issue of its own* is rejected: it is one field.
- **sp-4fc7a070-7f0a-4c51-bcd0-fdabb6043b7b is waited for**, because it brings `takesNewParent` to the row.

Exact changes in `issues/items/sp-5623a37c-a019-42a6-b15f-11c343fdcb29.md` (line breaks inside a quote are written as `⏎`):

- ````` **Blocked by:** sp-b145aeb8-7623-4fd6-9c5c-4c51ac273564, sp-ee0b9151-87b8-4953-a412-f1c069d51c35⏎ ````` became ````` **Blocked by:** sp-b145aeb8-7623-4fd6-9c5c-4c51ac273564, sp-ee0b9151-87b8-4953-a412-f1c069d51c35, sp-4fc7a070-7f0a-4c51-bcd0-fdabb6043b7b⏎ `````
- ````` a card and a row are dragged to another section or column only with `mayEdit(sectionPropertyKey)`. ````` became ````` a card and a row go to another section or column only with `mayEdit(sectionPropertyKey)`, and a project only when `CollectionRow.takesNewParent` (sp-4fc7a070-7f0a-4c51-bcd0-fdabb6043b7b) is true as well: the drop also takes a subproject out of its parent, so the shared ViewModel refuses it for one the person only reads. A drag of several rows moves those that may go and leaves the others; every row is still dragged to Semp. `````
- ````` "Move under…" and "Top level" with `parent`; ````` became ````` "Move under…" and "Top level", and a drop under another project or on the top level, with `takesNewParent`; `````
- ````` - **Notes** (`Mac/MacNotes/Sources/`): ````` became ````` - **Sidebar**: `ProjectOutline.Node` gets `takesNewParent` from the shared row in the place of its own `canMove` (`!readOnly || isShared`), and the menu in `MacSidebarProjects.swift` asks it; a pinned project, which has no row, has `true` as today. What the person sees stays the same.⏎- **Notes** (`Mac/MacNotes/Sources/`): `````
- ````` - Mac/MacShell: `Sources/Palette/{MacPaletteRows,MacPaletteModel,MacPalette,SearchSubtitle}.swift`, ````` became ````` - Mac/MacShell: `Sources/Sidebar/{ProjectOutline,MacSidebarProjects}.swift` (`takesNewParent`, step 5; test `ProjectOutlineTests.swift`), `Sources/Palette/{MacPaletteRows,MacPaletteModel,MacPalette,SearchSubtitle}.swift`, `````
- ````` `CollectionBulkEditTests.swift`, `MacCollectionsPagesTests.swift` ````` became ````` `CollectionBulkEditTests.swift`, `CollectionMovesTests.swift`, `MacCollectionsPagesTests.swift` `````
- ````` moved and lost projects, the sidebar: sp-b145aeb8-7623-4fd6-9c5c-4c51ac273564. ````` became ````` moved and lost projects, the sidebar but for `takesNewParent` (step 5): sp-b145aeb8-7623-4fd6-9c5c-4c51ac273564. `````
- ````` a mixed selection writes only what may be written.⏎ ````` became ````` a mixed selection writes only what may be written.⏎- `CollectionMovesTests`, with a person who can only read: the root of a shared project goes to another area, not to another status; a subproject goes to neither, nor under another project; a drag of both moves only the root and gives Semp what it gives today. `ProjectOutlineTests`: a node has the `takesNewParent` of its row, also where it differs from `!readOnly || isShared`.⏎ `````

## A new section by `takesNewSection` (2026-12-26)

Question: sp-4fc7a070-7f0a-4c51-bcd0-fdabb6043b7b gives the shared row `takesNewSection`, true exactly when the shared move to a section would write something. Does the Mac keep its own rule, `mayEdit(sectionPropertyKey)` and `takesNewParent` together?

- **The shared field for a section, `mayEdit` for a column of the board** (chosen). A drop on a section sends `MoveToSection`. A drop on a column sends `setChoices` of the status (`CollectionBoardView.drop`), to which the field says nothing.
- *The rule of the section above.* Rejected: it refuses a subproject the person only reads in a list without the tree, where the shared move writes its area, and it is a second copy of the shared rule.

Dragging under another project and to the top level, the menu and the sidebar stay with `takesNewParent`. sp-4fc7a070-7f0a-4c51-bcd0-fdabb6043b7b is waited for already.

Exact changes:

- ````` a card and a row go to another section or column only with `mayEdit(sectionPropertyKey)`, and a project only when `CollectionRow.takesNewParent` (sp-4fc7a070-7f0a-4c51-bcd0-fdabb6043b7b) is true as well: the drop also takes a subproject out of its parent, so the shared ViewModel refuses it for one the person only reads. ````` became ````` a row goes to another section only with `CollectionRow.takesNewSection` (sp-4fc7a070-7f0a-4c51-bcd0-fdabb6043b7b), which says whether the shared move would write something, so nothing is worked out here; a card goes to another column of the board, whose drop writes the status, only with `mayEdit` of that property. `````
- ````` the root of a shared project goes to another area, not to another status; a subproject goes to neither, nor under another project; a drag of both moves only the root and gives Semp what it gives today. ````` became ````` the root of a shared project goes to another area, not to another status; in the list of all projects a subproject goes to neither, nor under another project, and a drag of both moves only the root and gives Semp what it gives today; in a list without the tree a subproject goes to another area; a drop on a section follows `takesNewSection` of the row, also where it differs from `takesNewParent`. `````

## The tenant of a row that is given to Semp (2026-12-28)

Question: step 1 gave the `SempTarget` of a row the tenant of the row, "else that of the page", for every database. A row of a personal project on a page of a shared one names no tenant. Which tenant does its target get? Asked by its implementer through the controller.

- **The one `itemTenant` answers, as for the link of the same row** (chosen): a project always says its own, so none is the person's; anything else falls back to the page. *The tenant of the page* is rejected: Semp would look for the personal project in the shared tenant and not find it, although a click on the same row opens it.
- The subject of a page has the tenant of the page, as before. sp-8e3d9f01-bebd-4378-b350-c6974980f5b7, sp-390f5223-6fda-4579-8d45-54a7fdacbdbe and sp-84bd84f8-1812-40cb-a373-a219e9327689 do not have the old words: they give a target the tenant of its item.

Exact changes in `issues/items/sp-5623a37c-a019-42a6-b15f-11c343fdcb29.md`:

- ````` the `SempTarget` gets `spaceId`: `row.spaceId`, else that of the page. ````` became ````` the `SempTarget` gets `spaceId`: for a row of a list `itemTenant(row.spaceId, databaseKey:, in: spaceId)`, for the subject of a page that of the page. `````

## Rights by the shared state, own health records and the title of nothing to delete (2026-12-28)

Questions of its implementer through the controller, after the review of its pull request.

**1. Does the role or the shared state say what a person who can only read may edit?** Step 5 asked for `editable` and `mayEdit` together.

- **The shared state, `mayEdit` only where it says nothing** (chosen). `CollectionItem.writableOn` and `ItemViewModel` already count the role in: `tags`, `pinned` and the `parent` of a root stay open at projects only, and a property with `personal` stays open to everybody. The title and a card of the board, which has no table, have no such value.
- *Both together.* Rejected: it takes the properties that are each person's own from a person who can only read.
- *`mayEdit` alone.* Rejected: it offers the areas of any item, which the shared layer then ignores, and it is a second copy of the shared rule.

**2. Which tenant does `.openItem` of a collection open in?**

- **The one the effect names, `nil` being the person's own** (chosen). `CollectionViewModel.open` names the tenant of every item and leaves it out only for the original of the person's own health record. A click on a row must therefore ask the shared layer there.
- *`itemTenant`, as for a row.* Rejected: for `healthRecords` it puts the tenant of the page in the place of `nil`, and the original is not there.

**3. What stands above the question when nothing of another collection can be deleted?**

- **A title of its own** (chosen), `collection.delete.none.other`. *`collection.delete.none.title`* is rejected: it speaks of projects.

**4. Who draws the question before a new health record is shown in a shared project?** `CollectionViewModel` makes the record as the person's own and sets `CollectionState.bring`. No screen of the iPhone or the Mac draws it, and sp-84bd84f8-1812-40cb-a373-a219e9327689 step 3a and sp-01b69e94-1796-4eed-8b73-12f6a153c2ce step 4a named only the pages of the project and of the record.

- **sp-84bd84f8-1812-40cb-a373-a219e9327689 on the Mac, sp-01b69e94-1796-4eed-8b73-12f6a153c2ce on the iPhone and iPad; until then the Mac offers no new record there** (chosen). They have the question, its texts and the module it lives in, and both wait for sp-82e201e5-b328-4b06-bf68-fca4ec89c5d3, which is merged.
- *Here.* Rejected: the alert and its texts would be made twice.
- *Offering "New" without the question.* Rejected: the record would be made and nobody would learn that it is not in the project.

Found on the way: `canCreate` and `canUpload` of the shared state do not know the role. The iPhone asks `controls.canEdit` beside them, the Mac asks nothing, so a person who can only read sees "New" in the files or people of a shared project and it does nothing. sp-84bd84f8-1812-40cb-a373-a219e9327689 step 3a takes it away, for it changes the same condition; nothing wrong is written until then.

Exact changes in `issues/items/sp-5623a37c-a019-42a6-b15f-11c343fdcb29.md`:

- ````` | `.item(id:databaseKey:spaceId: itemTenant(row.spaceId, …))` |⏎| the same, `route(.openItem(id, key, space))` | the same with `space` | ````` became ````` | `.item(id:databaseKey:spaceId: itemTenant(row.spaceId, …))`. A row of the health records of a shared project (`healthRecords` on a page with a `spaceId`) sends `.openItem(id:)` instead, and the answer opens the way the click asked for (tab, peek): the shared layer finds the original of the person's own record |⏎| the same, `route(.openItem(id, key, space))` | `.item(id:databaseKey:spaceId: space)` as the effect gives it: `nil` is the person's own, such as that original, never the tenant of the page | `````
- ````` ; else `tags` and `pinned`, and `parent` when `isShared`. The shared layer ignores every other write of such a person; the screen must not offer it. ````` became ````` ; else `tags` and `pinned`, and `parent` when `isShared`. The shared layer ignores every other write of such a person; the screen must not offer it.⏎⏎**The right to a property** below is what the shared state says: `editable` of a field and `isEditable` of a cell. It knows more than the role: a person who can only read still writes a property that is each person's own, and `tags`, `pinned` and the `parent` of a root only at projects. `mayEdit` answers only where the state says nothing: for the title, and for the status a drop on the board writes, for the board has no table. It is never asked for `tags` or `pinned` of an item that is not a project: the menus and the bar offer only columns of the table, and there every loaded row has a cell for each. The two are never asked together. `````
- ````` a field is edited only when it is `editable` and `mayEdit`; ````` became ````` a field is edited only with the right to it; `````
- ````` a cell opens its editor only with `mayEdit` of its row ( ````` became ````` a cell opens its editor only with the right to it ( `````
- ````` whose drop writes the status, only with `mayEdit` of that property. ````` became ````` whose drop writes the status, only with the right to that property. `````
- ````` - Nothing is left: `collection.delete.none.title` with these lines ````` became ````` - Nothing is left: `collection.delete.none.title`, in a collection other than projects `collection.delete.none.other`, with these lines `````
- ````` | `collection.unavailable %@` | Could ````` became ````` | `collection.delete.none.other` | These can’t be deleted | Tohle nejde smazat |⏎| `collection.unavailable %@` | Could `````
- ````` and who can only read is offered only what `mayEdit` allows. ````` became ````` and who can only read is offered what the shared state calls editable, with `mayEdit` where it says nothing. `````
- ````` - Restoring something personal links name, ````` became ````` - The question before a new health record is shown in a shared project (`CollectionState.bring`), and "New" in that list with it: sp-84bd84f8-1812-40cb-a373-a219e9327689 step 3a. The same step takes "New" and the upload in the other lists of a shared project from a person who can only read; until then the shared layer ignores what they do.⏎- Restoring something personal links name, `````
- ````` people and files of a shared project in the project's; tasks open ````` became ````` people and files of a shared project in the project's; a row of a shared project's health records opens what `.openItem` answers, one's own record as the personal original, also in a tab and in the peek; tasks open `````
- ````` sees neither "New subproject" nor "New task" nor an editor of another cell; ````` became ````` also edits a field and a cell the shared state calls editable for another reason (a property that is each person's own), sees neither "New subproject" nor "New task" nor an editor of another cell, and has none for the areas of an item that is not a project; `````
- ````` "no" sends nothing; items of another database as today; ````` became ````` "no" sends nothing; items of another database as today, and only read-only ones of it under the title that names no projects; `````
- ````` Share, pin, agent and the area stay.⏎ ````` became ````` Share, pin, agent and the area of a project stay.⏎ `````
- ````` offer a property only when one of them has it.⏎ ````` became ````` offer a property only when one of them has it.⏎- **New health record**: `CollectionState.offersCreation(in spaceId: String?)` (new, in `CollectionBulkEdit.swift`) is `canCreate`, but `false` for `healthRecords` on a page with a `spaceId`. It decides in the place of `canCreate` about "New" in the header, in the commands, in the sections of the table and on the empty list. The shared layer would make the record as the person's own and ask before it is shown in the project, and nothing on the Mac draws that question until sp-84bd84f8-1812-40cb-a373-a219e9327689 step 3a.⏎ `````
- ````` a person who can only read changes pin and area everywhere and the parent of the root only, ````` became ````` a person who can only read changes pin and area of every project and the parent of the root only, `````
- ````` the line of unavailable projects with the rows still there; ````` became ````` the line of unavailable projects with the rows still there; `offersCreation(in:)` is false for the health records of a shared project, true for one's own and for the people of a shared project; `````

Exact changes in `issues/items/sp-84bd84f8-1812-40cb-a373-a219e9327689.md`:

- ````` The keys and menu commands that edit, delete or duplicate do nothing on it. ````` became ````` The keys and menu commands that edit, delete or duplicate do nothing on it. sp-5623a37c-a019-42a6-b15f-11c343fdcb29 hides "New" in the health records of a shared project (`CollectionState.offersCreation(in:)`), because nothing drew the question; it is offered there now as in any other list, and `MacCollectionPage` asks by `CollectionState.bring` with `.confirmBring`, `.linkOnlyForMe` and `.dismissBring`. **Trap:** `canCreate` and `canUpload` do not know the role. In every list of a shared project "New", the upload and the drop of files are there only without `state.readOnly`, as on the iPhone. `````
- ````` bring in, only for me, cancel; asked by the page while the popover is closed. ````` became ````` bring in, only for me, cancel; asked by the page while the popover is closed. The health records of a shared project offer "New"; a new record there asks the same question on the page of the list, and nothing of it is shown in the project before the answer. A viewer is offered neither "New" nor an upload in any list of a shared project. `````

Exact changes in `issues/items/sp-01b69e94-1796-4eed-8b73-12f6a153c2ce.md`:

- ````` from the page of the project and from the page of the record.⏎ ````` became ````` from the page of the project and from the page of the record.⏎- "New" in the list of health records of a shared project asks it too: the shared layer makes the record as the person's own and sets `CollectionState.bring`, which no screen draws yet. The alert is on `CollectionScreen`, with `.confirmBring`, `.linkOnlyForMe` and `.dismissBring`. After "Cancel" the record stays the person's own, without a link to the project.⏎ `````
- ````` taking out and bringing in send nothing before the answer.⏎ ````` became ````` taking out and bringing in send nothing before the answer. A new health record in the list of a shared project asks, with each of the three answers.⏎ `````

## The mark in the search (2026-12-28)

Question: the trial of the pull request showed the mark at subprojects, tasks and events of a shared project in the search panel. Section 1 of the approved screens gives it to the project alone. Where is it corrected? Decided by the controller.

- **In the shared search, by this issue** (chosen). `SearchEverywhere` set `shared` for every match of the space of a shared project. The comment in CoreKit already says that the value means the root. The iPhone draws the mark at every match of the kind project that has the value, so it marked subprojects too and is right with the same change.
- *A test for the root on the Mac.* Rejected: the panel does not know which project the space holds, and the iPhone would stay wrong.

Exact changes in `issues/items/sp-5623a37c-a019-42a6-b15f-11c343fdcb29.md`:

- ````` from `SearchResult.isShared`; the mark stands ````` became ````` from `SearchResult.isShared`; `SearchResult.isShared` is true only for the project a shared project is shared as, and the shared search says so: `SearchEverywhere.kt` (`mobile/shared/domain`) sets `shared` for the match whose `itemId` is that of `space.project`, not for every match of its space. A subproject, a task or an event has no mark and names the project. The iPhone, which draws the mark at any project with the value, follows by it; the comments at `shared` and `isShared` say the same. The mark stands `````
- ````` - mobile/docs/architecture.md (one bullet of *The Mac app*) ````` became ````` - mobile/shared: `domain/…/{SearchEverywhere,Search}.kt`, `presentation/…/SearchState.kt` (the comment), `presentation/src/commonTest/…/SearchSpacesTest.kt` (step 8)⏎- mobile/docs/architecture.md (one bullet of *The Mac app*) `````
- ````` ⌘Return and ⌥Return open it in its tenant. ````` became ````` ⌘Return and ⌥Return open it in its tenant. `SearchSpacesTest` (Kotlin, run): of one shared project the root is `shared`; its subproject, a task, an event and a mail without an item are not and have its name; nothing of a space made by hand is. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-26; *The tenant of a row that is given to Semp* and *Rights by the shared state, own health records and the title of nothing to delete* 2026-12-28; *The mark in the search* 2026-12-28.
