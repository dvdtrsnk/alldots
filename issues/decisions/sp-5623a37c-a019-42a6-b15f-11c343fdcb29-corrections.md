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

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-26.
