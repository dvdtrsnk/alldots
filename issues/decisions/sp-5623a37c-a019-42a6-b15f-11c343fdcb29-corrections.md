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

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-26; *The tenant of a row that is given to Semp* 2026-12-28.
