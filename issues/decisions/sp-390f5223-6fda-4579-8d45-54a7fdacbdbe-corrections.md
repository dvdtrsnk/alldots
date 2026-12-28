# Corrections of sp-390f5223-6fda-4579-8d45-54a7fdacbdbe

## The button that copies an attachment, and the word for members (2026-12-28)

Question: the tile of an attachment has no menu to put the copy entries into, and the button that holds them needs words no table lists. And the last criterion forbids every word for the members of a space, while three texts of the sharing sheet and its messages use one. Agreed by the controller, compared with commit f52a969acb7bd05ffbecd542cc339292973b2574 of `bb/shared-spaces-12-20-pr`.

- **A button with a menu of its own** (chosen), `mail.space.copy.menu`: "Copy to a shared project", "Zkopírovat do sdíleného projektu". *A context menu of the tile* is rejected: nothing would show that a file can be copied. *A button per project* is rejected: the tile is too narrow for several.
- **The search looks for a space** (chosen). `sharing.calendar` and `sharing.calendar.detail` (MacSharing) and `sharing.refusal.alreadyShared` (MacKit) speak of the members of a shared project, whom the person knows, and none of the three has the word space or prostor in en or cs. They are the only texts the search finds in the catalogs of the Mac at that commit. *Rewriting the three here* is rejected: they are right, and their catalogs are not in *Touches*. *Taking members out of the search* is rejected: a text about the members of a space would no longer be seen.

Exact changes:

- ````` per usable link an entry in the menu of the tile, `mail.space.copy` with the title, ````` became ````` with at least one usable link a button `person.2` with the tooltip and the words for VoiceOver `mail.space.copy.menu`, whose menu has per usable link an entry, `mail.space.copy` with the title, `````
- ````` | `mail.space.copy` | Copy to %@ | Zkopírovat do projektu %@ | ````` became ````` | `mail.space.copy.menu` | Copy to a shared project | Zkopírovat do sdíleného projektu |⏎| `mail.space.copy` | Copy to %@ | Zkopírovat do projektu %@ | `````
- ````` finds nothing that means a space or its members. ````` became ````` finds nothing that means a space. The members of a shared project may stay where a text means them, as in `sharing.calendar`, `sharing.calendar.detail` and `sharing.refusal.alreadyShared`. `````

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.

## The hand trial and what could not be tried (2026-12-28)

Question: the record asks for a trial by hand of a long list of scenarios, and some cannot be tried there: a notification on the owner's Mac, a recording by its microphone, a second person, a real server. Is the pull request held up for them? The question is the same for sp-390f5223-6fda-4579-8d45-54a7fdacbdbe (12/20), sp-01b69e94-1796-4eed-8b73-12f6a153c2ce (12/25) and sp-84bd84f8-1812-40cb-a373-a219e9327689 (12/26). Agreed by the controller.

- **A table with PASS, or NOT TRIED with its reason; the rest is tried later** (chosen). sp-3e23e46f-de27-4f4e-936f-069c4a51487a (12/23) waits for the three and takes over their open rows, as it does for sp-4fc7a070-7f0a-4c51-bcd0-fdabb6043b7b. A row that needs a second person or a real server goes on to sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d (13/08), which has both and names a test for what its preview cannot show. A FAIL still blocks, for it is a defect of the pull request.
- **What can be tried nowhere is a known limit** (chosen), with its reason and the test behind it: a notification posted on the owner's Mac, a recording by its microphone. *A finding* is rejected: no change of the code would close it, and the epic would never end.
- **The table is a file too**, so that the row is found with its evidence when the pull request is long closed.
- *Every scenario before the merge* is rejected: a criterion nobody can meet on that machine stops the issue and all that wait for it.
- *Taking the scenarios out* is rejected: nobody would try them.
- *NOT TRIED without a reason* is rejected: a row that was only forgotten would look the same.

Exact changes:

- ````` A table in the pull request has a row for each: every list ````` became ````` The pull request body has the trial table: every scenario is PASS, or NOT TRIED with its reason. A scenario that is NOT TRIED here is tried by sp-3e23e46f-de27-4f4e-936f-069c4a51487a or sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d and does not block this pull request; a FAIL does. The same table, with the evidence of each row, is the file `trials/sp-390f5223-6fda-4579-8d45-54a7fdacbdbe/table.md` in a thread's storage on the Mac mini, and the pull request names its folder. These are the scenarios: every list `````
- ````` - By hand: step 9 on the Mac mini, with previews of ````` became ````` - The trial table of step 9 is in the pull request body, by the rule of that step for PASS, NOT TRIED and FAIL. Its scenarios include the previews of `````

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.

## Which projects can take a task or a copy (2026-12-28)

Question: the review of #2665 found that the Mac and the iPhone each decide in Swift which linked projects are offered a task or a copy, and differ for a person who can only read. Where does the rule belong? Agreed by the controller.

- **In the shared state, `MailThreadSpaceState.targets`, drawn by both apps** (chosen): every usable link with `canLink`, none without it. *A filter by the right in each project* is rejected here: a link does not carry it, and the server refuses in words.
- *The rule of the Mac copied to the iPhone* is rejected: the next change would part them again.
- *The iPhone in an issue of its own* is rejected: it would go on offering what the server refuses.

Exact changes:

- ````` Every change of shared Kotlin: sp-095075f8-d646-4718-a275-e72b19a0fec9 removes `offersSpaces` and the interface of spaces. ````` became ````` sp-095075f8-d646-4718-a275-e72b19a0fec9 removes `offersSpaces` and the interface of spaces. The one change of shared Kotlin here is `MailThreadSpaceState.targets`, the linked projects that can take a task or a copy (none for a person who may edit no shared project), which the Mac and the iPhone Mail views both draw. `````
- ````` - mobile/docs/architecture.md: the one bullet ````` became ````` - shared/presentation: `MailSpaceState.kt`, `MailThreadSpaceFlow.kt`, `MailThreadFetchFlow.kt`, test `MailThreadSpaceTest.kt`; apple/Modules/Core/CoreKit: `MailSpaceValues.swift`, `SharedMailSpaceValues.swift`, test `MailSpaceMappingTests.swift`; apple/Modules/Features/Mail: `MailSpaceTaskSection.swift`, `MailThreadScreen.swift`, `PreviewMail+Space.swift`⏎- mobile/docs/architecture.md: the one bullet `````
- ````` `madeTask`, `creatingTask`, `writingLink`). ````` became ````` `madeTask`, `creatingTask`, `writingLink`). This issue adds `targets` to it (`MailThreadSpaceState`, shared/presentation), the projects a task or a copy is offered for: every usable link with `canLink`, none without it. A link does not say the person's right in its project, so one they can only read stays among them beside another they may edit, and the server's refusal is shown. The Mac views below and the iPhone's `MailSpaceTaskSection` and `MailThreadScreen` draw `targets`, and the shared layer sends no task and no copy for another project. `````
- ````` while there is a usable link or a `madeTask` ````` became ````` while there is a target or a `madeTask` `````
- ````` and per usable link a button `mail.space.task.add` ````` became ````` and per target a button `mail.space.task.add` `````
- ````` with at least one usable link a button ````` became ````` with at least one target a button `````
- ````` whose menu has per usable link an entry ````` became ````` whose menu has per target an entry `````
- ````` - `MailConversationTests`, `MailKeepingTests`: ````` became ````` - `MailThreadSpaceTest`: for a person who may edit no shared project `targets` is empty while the links stay, and neither a task form nor a copy is sent.⏎- `MailConversationTests`, `MailKeepingTests`: `````

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
