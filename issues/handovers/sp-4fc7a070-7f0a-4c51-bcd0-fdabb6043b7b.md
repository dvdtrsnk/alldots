# Handover: the iPhone and iPad follow a shared project

Repository-Issue: sp-4fc7a070-7f0a-4c51-bcd0-fdabb6043b7b

## Delivered behavior

- **Screens follow an item** (`Projects/App/Sources/Navigation/MovedScreens.swift`, `AppDestination+Moved.swift`,
  `Screens/MovedDestination.swift`): a stack keeps its entries, and each answers the tenant its item is in now. A screen
  is exchanged once nothing typed in it is held (`ScreenHold`); an event's sheet keeps the page it shows.
- **A lost project** closes its screens and a notice names it. A deletion whose sheet was closed before it ended leaves
  that project's page once it is gone (`AbandonedDeletion`, `SharingRouting.closeAbandonedProject()`), after any sheet
  of something else over the page has closed.
- **A shared row** carries `takesNewParent` and `takesNewSection` (`CollectionRow`), which the shared layer answers and
  Swift only reads: a row is lifted when it has one of them, and a drop sends only what the row takes.
- **Lists, overview and project page** show the mark of a shared project, open each row in its tenant, ask before a
  move (`.itemMoveQuestion`), name the projects that did not load and show "Only for you".
- The overview has no section of shared spaces.

## Notes for dependants

- `CollectionsRouting.showItem(itemId:databaseKey:spaceId:)` and `showEvent(itemId:spaceId:)` take the tenant the
  ViewModel's effect names, `nil` for the person's own.
- A screen that must not be exchanged while something typed in it is unsent marks itself with `.holdsScreen`.
- The diary and Semp view models still drop the `spaceId` of their open-item effects.
- A new `AppDestination` case is added to the `switch` of `AppDestination.moved(by:)`, which has no default.

## Known limits

- An item page does not name the projects that could not be loaded (`ItemState.unavailableProjects`).
- A project page under other screens, or under an event's sheet, stays after its deletion ended with the sheet closed.
- The fields of the meeting and transcript screens do not hold their screen, so text being typed there can be lost
  when their project moves.
- An exchanged page opens at its top, and can stay blank while its first read is slow.
- A deletion that ran for more than ten minutes after its sheet closed no longer leaves the page itself; the loss of
  the project then closes it with the notice.
- A cancelled drag of a row that takes no new parent leaves the parent targets refusing a drag from another window
  until the next drag or drop in this one.
- No production code creates `AppDestination.space` any more; it goes with the interface of spaces
  (sp-095075f8-d646-4718-a275-e72b19a0fec9).
- The rows of the trial not tried by hand are left to the final check of the epic.
- The test server seeds no shared project, so the UI flow of a shared project's line is skipped there.
- The Swift tests are compiled and not run (owner decision: Apple build-only).
