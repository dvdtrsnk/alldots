# Corrections to sp-1a75fc47-7720-4b0e-b94e-d709e3bd0c76

## 1. The files that connect the parts of the Task (request 168)

**Question.** *Touches* left out the files that hand the new parts to each other: the composition of the two apps, the view models of the three screens, the protocol of the device's notifications, the page context and the shell of the Mac, and in the shared data the loss of a space and the items the Mac names. The Task cannot be wired without them.

**Rejected.** Putting the wiring into the files *Touches* had: they do not own it.

**Decision.** *Touches* names them. Task, scope and acceptance criteria stay.

**Exact changes** in *Touches*:

- ````` - `mobile/apple/Modules/Features/`: `Tasks/` (`ItemDetailsScreen`), `Collections/` (`ItemScreen`), `Recordings/` (`MeetingScreen`): the line that tells of a write ````` became ````` - `mobile/apple/Modules/Features/`: `Tasks/` (`ItemDetailsScreen.swift`, `ItemDetailsViewModel.swift`), `Collections/` (`ItemScreen.swift`, `ItemViewModel.swift`), `Recordings/` (`MeetingScreen.swift`, `MeetingViewModel.swift`), each in `Sources/Layers/PresentationLayer/Screens/<screen>/`: only what tells of a write `````
- ````` - `mobile/apple/Projects/App/Sources/`: `Screens/MovedDestination.swift`, `Notifications/`; `Projects/App/Tests/` ````` became ````` - `mobile/apple/Projects/App/Sources/`: `AppComposition.swift` (the wiring), `Screens/MovedDestination.swift`, `Notifications/`; `Projects/App/Tests/` `````
- ````` - `mobile/apple/Projects/MacApp/Sources/Notifications/`, `Projects/MacApp/Tests/` ````` became ````` - `mobile/apple/Projects/MacApp/Sources/`: `MacAppComposition.swift` (the wiring), `Notifications/`; `Projects/MacApp/Tests/` `````
- ````` - `mobile/apple/Modules/Core/CoreKit/Sources/`: `LostSpacesModel.swift`, ````` became ````` - `mobile/apple/Modules/Core/CoreKit/Sources/`: `DeviceNotificationService.swift`, `LostSpacesModel.swift`, `````
- ````` - `mobile/apple/Modules/Mac/MacShell/Sources/Model/`: `MacMoves.swift`, `MacRecents.swift`, `MacWindowModel.swift`; MacShell tests ````` became ````` - `mobile/apple/Modules/Mac/MacKit/Sources/Page/MacPageContext.swift`
- `mobile/apple/Modules/Mac/MacShell/Sources/Model/`: `MacMoves.swift`, `MacRecents.swift`, `MacShellModel.swift`, `MacWindowModel.swift`; MacShell tests `````
- ````` `SyncPositions.kt`, `KeptRecords.kt`) ````` became ````` `SyncPositions.kt`, `KeptRecords.kt`, `SpaceMembership.kt`, `NamedItems.kt`, a new file) `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-29.
