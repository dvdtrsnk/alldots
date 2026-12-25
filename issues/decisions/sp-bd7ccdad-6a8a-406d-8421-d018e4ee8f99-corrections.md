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

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
