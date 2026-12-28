# Corrections to sp-01b69e94-1796-4eed-8b73-12f6a153c2ce (mail, calendar events and people of a shared project on the iPhone and iPad)

## The sentence after a failed end, the subpage of a record and a file name (2026-12-28)

Questions of the implementer (thr_zchj4ikpr5) through the controller.

**1. Does the subpage of somebody else's health record say whose it is?**

- **No, it is read-only without the line** (chosen, a known limit). The state of the note editor says `readOnly` and no more, and the record's own page has the line. *The owner's name in the state of the editor* is rejected: a value through the shared layer and CoreKit for one line that stands a level above.

**2. What does a person read when the end of a sharing failed because of events?** `sharing.blocked.eventsNotSaved` ends with "then share the project".

- **A second key, `sharing.blocked.eventsNotSaved.end`** (chosen by the controller). Both screens know which of the two failed: a failed share leaves `ProjectSharingPhase.NONE`, a failed end `SHARED` (`ProjectSharingState`). The deletion of a shared project on the Mac is stopped by the obstacle of a failed end and uses the same sentence. `sharing.blocked.calendarSignIn` speaks of neither and serves both.
- *A known limit.* Rejected: the person would be told the opposite of what they do.
- *One sentence for both.* Rejected: "then try again" does not say what, and there is no such button.

**3. Which UI test has the project's list?** `SmokeFlowTests+SharedProject.swift`; a file `+SpaceMail` does not exist.

Exact changes in `issues/items/sp-01b69e94-1796-4eed-8b73-12f6a153c2ce.md`:

- ````` a file and a subpage of it likewise. ````` became ````` a file of it likewise; a subpage of it is read-only, without that line (known limit). `````
- ````` in the place of `sharing.failed.return`; `sharing.end` ````` became ````` in the place of `sharing.failed.return`, and for `eventsNotSaved` the sentence `sharing.blocked.eventsNotSaved.end`; `sharing.end` `````
- ````` | `sharing.blocked.calendarSignIn` | ````` became ````` | `sharing.blocked.eventsNotSaved.end` (after a failed end) | These events could not be saved to your connected calendar yet. Open each one, change or delete it, then end the sharing again. | Tyto události se zatím nepodařilo uložit do připojeného kalendáře. Každou otevři, uprav nebo smaž a pak sdílení ukonči znovu. |⏎| `sharing.blocked.calendarSignIn` | `````
- ````` each row of the table of step 4b, for both reasons; ````` became ````` each row of the table of step 4b, for both reasons; for `eventsNotSaved` the sentence after a failed end speaks of ending and in the other two places of sharing, `calendarSignIn` has one sentence for all three; `````
- ````` SmokeFlowTests+SpaceMail.swift ( ````` became ````` SmokeFlowTests+SharedProject.swift ( `````

Exact changes in `issues/items/sp-84bd84f8-1812-40cb-a373-a219e9327689.md`:

- ````` in `.none` and in `.shared` with an `obstacle` of events; there ````` became ````` in `.none` and in `.shared` with an `obstacle` of events, where the sentence for `eventsNotSaved` is `sharing.blocked.eventsNotSaved.end`; there `````
- ````` tells `sharing.failed.return.events` with the sentence of the reason in an alert ````` became ````` tells `sharing.failed.return.events` with the sentence of the reason after a failed end in an alert `````
- ````` in each of the three phases and for both reasons: the sentence, ````` became ````` in each of the three phases and for both reasons: the sentence (for `eventsNotSaved` after a failed end `sharing.blocked.eventsNotSaved.end`; `calendarSignIn` has one for all three), `````

## The hand trial and what could not be tried (2026-12-28)

The question, the options and the reasons are in `issues/decisions/sp-390f5223-6fda-4579-8d45-54a7fdacbdbe-corrections.md`, section *The hand trial and what could not be tried*. This record has the same rule for its criterion tried by hand.

Exact changes:

- ````` the pull request names the folder in the thread's storage on the Mac mini, outside the worktree, that holds a picture of each, and the pictures are not attached to the pull request: ````` became ````` the pull request names the folder in the thread's storage on the Mac mini, outside the worktree, that holds a picture of each scenario tried, and the pictures are not attached to the pull request. The pull request body has the trial table: every scenario is PASS, or NOT TRIED with its reason. A scenario that is NOT TRIED here is tried by sp-3e23e46f-de27-4f4e-936f-069c4a51487a or sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d and does not block this pull request; a FAIL does. The same table, with the evidence of each row, is the file `trials/sp-01b69e94-1796-4eed-8b73-12f6a153c2ce/table.md` in a thread's storage on the Mac mini, and the pull request names its folder. These are the scenarios: `````

## Whose record it is without a name, and the shared layer (2026-12-28)

Question: the person a shared health record belongs to can have no display name, and the line read "Shared by .". And two things this issue draws need the shared layer, which is not in *Touches*. Agreed by the controller.

- **A sentence of its own without a name** (chosen), `record.sharedBy.unnamed`. *The e-mail address in the place of the name* is rejected: the answer does not have it, and it would show an address. *No line* is rejected: nothing would say why the record cannot be changed. *A word put into the sentence with a name* is rejected: Czech needs another sentence.
- **The shared layer in *Touches*** (chosen). The list under the person's own "Mail" is merged from several tenants in `MergedCollectionReads`, as every other list is, and who is invited beyond the people of an event is a rule both apps need. *The two in Swift* is rejected: the rule would be written twice, against the rule that logic lives in the shared layer. CoreKit carries the new field to Swift.

Exact changes:

- ````` with one line below the title, `record.sharedBy %@`; a file ````` became ````` with one line below the title, `record.sharedBy %@`, or `record.sharedBy.unnamed` when that person has no name; a file `````
- ````` | `record.sharedBy %@` | Shared by %@. Only the person it belongs to can change it. | Sdílí %@. Změnit záznam může jen ten, komu patří. | ````` became ````` | `record.sharedBy %@` | Shared by %@. Only the person it belongs to can change it. | Sdílí %@. Změnit záznam může jen ten, komu patří. |⏎| `record.sharedBy.unnamed` | Shared by another member. Only the person it belongs to can change it. | Sdílí ho jiný člen. Změnit záznam může jen ten, komu patří. | `````
- ````` which hides them there, goes. ````` became ````` which hides them there, goes. The organizer and the attendees who are not among the people of the event, by name or address and each once, come from the shared layer as `MeetingState.invitedNames`. `````
- ````` The rows of the shared projects below a personal one stand under its "Mail". ````` became ````` The rows of the shared projects below a personal one stand under its "Mail"; the shared layer brings them (`MergedCollectionReads`). `````
- ````` - mobile/scripts/architecture-policy.json, mobile/docs/architecture.md ````` became ````` - mobile/shared/{data,presentation} with their tests (`MergedCollectionReads`: the rows of the shared projects under the person's own "Mail"; `MeetingState.invitedNames`), mobile/apple/Modules/Core/CoreKit with its tests (the same field)⏎- mobile/scripts/architecture-policy.json, mobile/docs/architecture.md `````
- ````` does the Mac beside it. ````` became ````` does the Mac after it. `````

## The name of a refused new item (2026-12-28)

Question: the sheet for a new item closes before the answer, so a refusal lost the typed name. Agreed by the controller.

- **The list keeps the name for its next New sheet** (chosen).
- *The sheet waits for the answer* is rejected: it would hold up every new item.
- *Losing it* is rejected: nothing typed is lost on a refusal.

Exact changes:

- ````` After "Cancel" the record stays the person's own, without a link to the project. ````` became ````` After "Cancel" the record stays the person's own, without a link to the project.⏎- A refused new item of a list keeps its typed name for the next New sheet of that list (`CollectionViewModel.refusedName`, `NewItemSheet.initialName`). `````
- ````` asks, with each of the three answers. ````` became ````` asks, with each of the three answers.⏎- `CollectionViewModelTests`: after a refused new item its typed name is there for the next New sheet of that list; the next try to create one clears it. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.

Actor of *The hand trial and what could not be tried*: the same, 2026-12-28.

Actor of *Whose record it is without a name, and the shared layer*: the same, 2026-12-28.

Actor of *The name of a refused new item*: the same, 2026-12-28.
