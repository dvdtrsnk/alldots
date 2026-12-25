# Decision: which files 12/17 touches and how the mark in the sidebar is proved

Question: thr_57dwxi4k9r built `sp-b145aeb8-7623-4fd6-9c5c-4c51ac273564` (12/17) and changes files its record does not name; one criterion cannot be tested as written. The controller accepted the corrections. Read at `acdef6625`.

- **`MacDestinationTenantTests.swift` lies in the tests of MacShell** (chosen): its literals of today are read by `MacWindowSnapshot` and `MacRecents`, which are MacShell's. *Keep it in MacKit* is rejected: MacKit must not depend on the shell.
- **Four test targets get `DesignSystem`** (chosen), because the tests of step 3 hold a page through `ScreenHold`. *A second hold for tests in MacKit* is rejected: it would prove something else than the app uses.
- **The further files** are the parts of steps 3 to 5 that got files of their own, the sheet that hands `SharingSession` the project it leaves, and the tests beside them.
- **That the mark is whole is seen in the preview** (chosen): a row is one accessibility element, so a test cannot read the frame of the mark. The preview has the smallest width and names longer than their rows, else nothing is cut and it proves nothing. It names no language: the mark is a symbol and the name is the person's own text. *Give the mark an element of its own* is rejected: VoiceOver reads the row as "name, Shared project". *Drop the demand* is rejected: a cut mark would hide that others see the project.

## Exact changes

`issues/items/sp-b145aeb8-7623-4fd6-9c5c-4c51ac273564.md`:

- ````` tests `MacDestinationTenantTests.swift` (new), `MacPageWorkTests.swift`, ````` became ````` tests `MacPageWorkTests.swift`, `````
- ````` - Mac/MacShell: `Project.swift` (one dependency), `Sources/Model/{MacMoves,MacWindowModel+Moves (new),MacWindowModel, ````` became ````` - Mac/MacShell: `Project.swift` (`ItemMoves`, and `DesignSystem` for its tests), `Sources/Model/{MacMoves,MacWindowModel+Moves (new),MacWindowModel+Reading (new),MacLostNotice (new),MacWindowModel, `````
- ````` `Sources/Window/{MacShellView,MacMoveProjectView}.swift`, ````` became ````` `Sources/Window/{MacShellView,MacMoveProjectView,MacLostAlert (new),MacSharedProjectPreviews (new)}.swift`, `````
- ````` tests `MacMovesTests.swift`, `MacLostProjectTests.swift`, ````` became ````` tests `MacDestinationTenantTests.swift` (new), `MacFollowTestCase.swift` (new), `MacMovesTests.swift`, `MacMovesTypingTests.swift` (new), `MacSidebarInvitationsTests.swift`, `MacLostProjectTests.swift`, `````
- ````` - Mac/MacSharing: `Sources/Model/SharingSession.swift`; test `Tests/OwnDepartureTests.swift` (new) ````` became ````` - Mac/MacSharing: `Sources/Model/SharingSession.swift`, `Sources/Sheet/MacSharingSheet.swift` (it hands the session the `projectId` of the departure); tests `Tests/OwnDepartureTests.swift` (new), `Tests/MacSharingSheetTests.swift` `````
- ````` `NoteEditorPageTests.swift`, `MacNotesPagesTests.swift` ````` became ````` `NoteEditorPageTests.swift`, `NoteEditorPageTests+Keyboard.swift` (new), `MacNotesPagesTests.swift` `````
- ````` `Sources/Project/NewProjectPanel.swift`; test `MacCollectionsPagesTests.swift` ````` became ````` `Sources/Project/NewProjectPanel.swift`; tests `MacCollectionsPagesTests.swift`, `ProjectDeletionTests.swift` `````
- ````` - mobile/scripts/architecture-policy.json: `allowed` of `MacShell`; mobile/docs ````` became ````` - mobile/scripts/architecture-policy.json: `allowed` of `MacShell` (`ItemMoves`) and of `MacKitTests`, `MacShellTests`, `MacNotesTests`, `MacCollectionsTests` (`DesignSystem`); `Project.swift` of MacKit, MacNotes, MacCollections (that test dependency); mobile/docs `````
- `````  at a width of 200 in Czech the mark is whole; ````` is gone.
- ````` - Previews: a sidebar with a shared, a read-only and a pinned shared project; ````` became ````` - Previews: a sidebar at its smallest width, 200, with a shared, a read-only and a pinned shared project, each with a name longer than its row: the name is cut and the mark behind it is whole; `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
