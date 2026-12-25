# Decision: what 12/14 does with a repeated move, a closed sheet of a deletion and the name of mail

Question: thr_3wffjgatn3 built `sp-4fc7a070-7f0a-4c51-bcd0-fdabb6043b7b` (12/14) and met three cases its record leaves open or answers wrongly. The controller accepted the corrections. Read at `4158ad24b` and in the branch of 12/14.

- **A repeated move is recorded when a screen opened since the last one** (chosen). Step 1.8 opens a screen from an old route at the old address and relies on the move being emitted again; left out as a repetition, that move would never reach the screen. *Record every repetition* is rejected: the list would grow with every refused read, and it is only the screens opened since that need it. The stack adapter notes each opening through `opened()`; `MovedDestination` reads `count` only, for a view that is made again opens nothing.
- **The page of a deleted project is left also when its sheet was closed before** (chosen). A deletion takes as long as the return of the project, so a person closes the sheet, and the page would stay on a project that is in the trash. *Keep the sheet open until the end* is rejected: nobody waits for it. *Raise the alert of a lost project* is rejected: it tells the person what they have just done. *Close the page under any sheet at once* is rejected: a sheet over it can hold typed text.
- **`project.links.threads` has its own text** (chosen). `sharing.database.*` lists what stays with the owner in the preview of a sharing, where mail is never told, so it has no name for it. *Add one there* is rejected: nothing would show it.

## Exact changes

`issues/items/sp-4fc7a070-7f0a-4c51-bcd0-fdabb6043b7b.md`:

- ````` `func record(_ item: MovedItem)` (a repetition of the last entry is left out) ````` became ````` `func opened() -> Int` (the `count`, and it notes that a screen was opened since the last entry), `func record(_ item: MovedItem)` (a repetition of the last entry is left out, unless `opened()` was called since it: only the repetition reaches a screen opened at the old address, step 1.8) `````
- ````` and with the sheet it presents, the `moved.count` of that moment. ````` became ````` and with the sheet it presents, what `moved.opened()` answers at that moment. `````
- ````` - An own "Leave" shows no alert (sp-31848f25-7f5b-47cb-a13b-abd86b416e1f) ````` became ````` - **A deletion whose sheet was closed.** A deletion of a shared project whose sheet was closed before it ended still leaves that project's page once the project is gone, when that page is what its tab shows; while a sheet of something else is over it, it waits until that sheet is closed, so that typed text stays. No alert is shown. A deletion that is refused, or that leaves the project shared after all, closes nothing. `AbandonedDeletion` (new, Sharing) keeps the model of the closed sheet until then; `SharingRouting.closeAbandonedProject()`.⏎- An own "Leave" shows no alert (sp-31848f25-7f5b-47cb-a13b-abd86b416e1f) `````
- ````` take the texts of `sharing.database.*` of sp-31848f25-7f5b-47cb-a13b-abd86b416e1f. ````` became ````` take the texts of `sharing.database.*` of sp-31848f25-7f5b-47cb-a13b-abd86b416e1f, but for `project.links.threads`, en "Mail", cs "E-maily", which has no entry there. `````
- ````` NavigationContext,NavigationContext+Items,StackNavigating ````` became ````` NavigationContext,NavigationContext+Items,NavigationContext+Sharing,StackNavigating `````
- ````` `Routing/{AppOverviewRouter,AppCollectionsRouter}.swift` ````` became ````` `Routing/{AppOverviewRouter,AppCollectionsRouter,AppSharingRouter}.swift` `````
- ````` `OverviewRoutingTests.swift`, `SpaceScreensNavigationTests.swift` ````` became ````` `OverviewRoutingTests.swift`, `SharingNavigationTests.swift`, `SpaceScreensNavigationTests.swift` `````
- ````` - scripts/architecture-policy.json, docs/architecture.md (the entries of step 8) ````` became ````` - apple/Modules/Features/Sharing: `SharingViewModel.swift`, `AbandonedDeletion.swift` (new) beside it, `Sources/Routing/SharingRouting.swift`, `Tests`⏎- scripts/architecture-policy.json, docs/architecture.md (the entries of step 8) `````
- ````` a repeated move changes nothing; the adapter's ````` became ````` a repeated move changes nothing, but for a screen opened at the old address since the first one, which follows it; the adapter's `````
- ````` - `SempChatMoveTests`: a run ````` became ````` - `SharingViewModelTests`, `SharingNavigationTests`: a deletion that ends after its sheet was closed leaves the project's page when it is in front, not another page; under a sheet of something else it leaves it once that sheet is closed; a refused one closes nothing; the project's loss afterwards raises no notice.⏎- `SempChatMoveTests`: a run `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-26.
