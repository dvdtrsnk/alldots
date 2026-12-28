# Corrections of [shared-spaces-10 39/39] found while it was built

Issue `sp-8517d2aa-f71b-4543-b33c-7577dd193ce9`. Its implementer sent fifteen points and the controller of the program accepted them. Each was compared here with the code of the implementer's branch at `6f2bf4873` and its uncommitted work, by reading. No test was run for this record.

## Question

Where does the record say something that the code of the server, or the building of the issue, showed to be untrue or too little? And is each of the new limits one in which nothing a person wrote is lost?

## Options considered

**An unknown key whose change names a version of the server**
- *Take the condition away, as the record said.* Rejected: with nothing to compare, an empty value is written and any other refused, after a request more. The server's check of the version is exact, because no own change of the key hid a newer value.
- *Keep it, also when an own change of the key was acknowledged.* Rejected: the version may then hold another member's value that the own change hid.
- *Keep it when no own change of the key was acknowledged.* Chosen.

**What counts as stored by an own create**
- *What the answer shows.* Rejected for a create that was answered with a later version: the first answer was lost, and the item may hold another member's text, which would count as the person's own and be replaced.
- *What was sent, when the version is not the first; for an occurrence of an event, a relation that was not sent stays unknown.* Chosen. The server copies the relations of the series into an occurrence of an event (`copyEventEdges`); an occurrence of a task gets none.

**The condition of a relation**
- *Only the target in `before`, or one a screen passed.* Rejected: a write that goes out without one is not checked by the server, since a relation advances no version.
- *Always the target known when it is sent, and otherwise the one just read.* Chosen.

**An archived database, or a module that is switched off**
- *Let a relation with one through, with the expectation `null`.* Rejected: the write is refused before that today, on both sides of the relation, and the issue has no reason to open it.
- *Say that the refusal comes first.* Chosen. Only a target in the trash and a satellite item of a switched-off module are hidden and still replaceable.

**Fields and pickers**
- *Pass on only the title and the place of the sheet.* Rejected: every field that is typed over time, and every picker that sends a whole set, has the same loss.
- *Pass what was shown from all of them.* Chosen, in the names the controller and the implementer agreed on. The repetition editor names a version instead, as Task 1 has it.

**A tick or a skip in the calendar (point 13)**
- *Call it a limit in which nothing is lost.* Rejected, because it is not quite so. The entry is read again before its turn, a tick turns round the status it finds, and the change is compared with that reading. When another member changed the status in that moment, their status is replaced and nobody is told.
- *Pass the status that was shown when the person tapped.* Not chosen here: behind an own tick it would refuse the second tap of a quick pair, unless the calendar also remembers what its own writes left. It can be done, as `AnsweredWrites` does it for the tasks, but it changes an order that is older than this issue.
- *A limit that says what is replaced.* Chosen: no text is lost, only a status, in the time one own write and its read take, and the calendar shows the result. The controller is told, and may ask for more.

## Decision

Fourteen of the fifteen points go in as they were sent, with these precisions; the thirteenth goes in as a limit that names what is replaced.

- Point 3: the bare `include=relations` is not refused everywhere. The server expands at most five relations (`relationExpansion.ts`), so it answers `400` for a database with more.
- Points 1 and 4 also change the paragraph of Task 2 on which writes lose their condition. It said that only a target passed by a screen is a condition, which contradicted both.
- Point 7 also changes the criterion of the backend tests.
- Point 9: `MoveProject.kt` and `ProjectTreeWrites.kt` are in `:shared:domain`, not in `:shared:data`. `ItemDetailsState.kt`, `NoteEditorViewModel.kt` and `mobile/scripts/architecture-policy.json` are named too.
- Point 8: the title of an item's page on iPhone is the one field that passes nothing, because it takes the other's text over as it arrives.
- Points 11 and 14 are part of limit 7, where the person is told, nothing is lost, and one tap writes the change.

## Reason

The review reads the pull request against the record word by word. A sentence that the server contradicts would be reported as a defect of right code, or would lead to a wrong repair.

No other open record needs a change: `sp-67069851-d27d-47bf-bc7d-8823a0b392a8` only waits for this issue.

## Exact changes

All in `issues/items/sp-8517d2aa-f71b-4543-b33c-7577dd193ce9.md`. A line break inside a quote is written as `⏎`.

1. old: ````` 5. Otherwise unknown. Never the item of the screen: it already carries the change. `````
   new: ````` 5. Otherwise unknown. Never the item of the screen: it already carries the change. An unknown key whose change names a version the server really gave, with no own change of the key acknowledged, keeps its condition: nothing hid a newer value of the key from the person, so the server's own check of that version is right. Own changes of other keys made against that version since move the condition on to the version they left. `````
2. old: ````` all its properties and the relations sent, every other key being empty. An occurrence answered `200` `````
   new: ````` all its properties and the relations sent, every other key being empty; of an occurrence of an event, a relation that was not sent stays unknown, since the server gives it those of its series and the answer does not name them. A create answered with a version later than its first one counts as what was sent, not as what the answer shows: its first answer was lost, and another member may have changed the item since. An occurrence answered `200` `````
3. old: ````` The queue takes the condition away unless every key has the kept answer's own value (3 above, with no own change acknowledged after it laid over), because otherwise the version at hand does not belong to what the person saw: it may hold another member's value that the own change hid; only a target the screen passed is itself the condition. It puts one on the routes other than the item `PATCH`: the version of the kept answer, or the target in `before`. `````
   new: ````` The queue takes a version away unless every key has the kept answer's own value (3 above, with no own change acknowledged after it laid over) or is unknown and keeps its condition (5 above), all of them in one version, because otherwise the version at hand does not belong to what the person saw: it may hold another member's value that the own change hid. It puts one on the routes other than the item `PATCH`: that version, or, for a relation, always the target known by the time it is sent, from `before` or `over`. A target is itself the condition, and without it the server could not close the window, because the writes of a relation advance no version. A relation whose target is unknown is read first and names the target just read. `````
4. old: ````` (for a relation with `include=relations`) `````
   new: ````` (for a relation with `include=relations` and that relation named, `relations.<key>=`: the server expands at most five relations in one request, and answers `400` to the bare parameter for a database that has more) `````
5. old: ````` and is listed again when a third value came since. ⏎ - `KeptQueue.dropSpace` clears `before`, `over`, `stored` and `replaced` of the lost space. `````
   new: ````` and is listed again when a third value came since. A refused change with nothing in `replaced` (its person is a viewer by now, the item was gone) keeps its values and its condition. ⏎ - `KeptQueue.dropSpace` clears `before`, `over`, `stored` and `replaced` of the lost space, and the title of a refused change of that space, which is a member's text too. `````
6. old: ````` **An old target that a read hides (in the trash, of an archived database or a switched-off app module) counts as `null`**, by the conditions of `relationExpansion.ts`; otherwise a task whose project is in the trash could never get another one. `````
   new: ````` **An old target that a read hides (in the trash, or a satellite item of a switched-off app module) counts as `null`**, by the conditions of `relationExpansion.ts`; otherwise a task whose project is in the trash could never get another one. A write of a relation with an archived database is refused with `403 database_archived`, and one with a database that belongs wholly to a switched-off module with `403 app_module_disabled`, before the expectation is looked at, as today. `````
7. old: ````` | `NoteSubpageFlow.rename` | the title that was shown | `````
   new: ````` | `NoteSubpageFlow.rename` | the title the typing began with, on iPhone as on the Mac, whose fields keep what is typed while the page is renamed; for a page not renamed meanwhile its own title, never the shared `state.title` of a subpage | `````
8. old: ````` | the text the field showed when typing began (`ItemDetailsViewModel.swift`, `drafts`) | `````
   new: ````` | the text the field showed when typing began (`ItemDetailsViewModel.swift`, `drafts`) | ⏎ | every other field that is typed over time (the sheet's description, also as a note, and link; the texts of an item and the cells of a table; the card of a task; the calendar editor; the name of a project in the Mac sidebar), and every picker that sends a whole set (members, choices, tags) | what it showed when the person began, passed when the item shows something else by now. A picker confirmed as it opened writes nothing in a space. A field that takes the other's text over as it arrives, as the title of the item page on iPhone, passes nothing: what is typed on is typed over what is shown | ⏎ | the custom repetition editor | no `over`: the version of the item whose repetition it opened with (3 in Task 1) | ⏎ | an edit behind another of the same screen | what that one left, when the last answer or read holds something else | `````
9. old: ````` | title or place half typed in the Apple sheet, the other's arrives | replaced on leaving the field | listed | new shared test | `````
   new: ````` | title or place half typed in the Apple sheet, the other's arrives | replaced on leaving the field | listed | new shared test | ⏎ | another text half typed, or a picker of a whole set or the repetition editor open, the other's arrives | replaced on saving | listed | new shared tests | ⏎ | the same picker, confirmed as it opened | the other's set replaced | nothing is written | new shared test | ⏎ | an edit behind another of the same screen, the other changed that property before the first was answered | replaced | listed | new shared test | `````
10. old: ````` `HttpNotePageRepository.kt`, one new file for the comparison `````
   new: ````` `HttpNotePageRepository.kt`, `QueuedWriteProjection.kt`, `DeviceMadeIds.kt`, `EventClock.kt`; new, because of detekt's limits on size: `SeenValues.kt`, `ComparedWrites.kt`, `OwnWrites.kt`, `KeptSchema.kt`, `ValueComparison.kt`, `RefusedValues.kt` `````
11. old: ````` `NotePageRepository.kt`, `OfflineStatus.kt` `````
   new: ````` `NotePageRepository.kt`, `OfflineStatus.kt`, `MoveProject.kt`, `ProjectTreeWrites.kt` `````
12. old: ````` `ItemDetailsChanges.kt`, `SyncStatusViewModel.kt`; the test fakes take the new parameter `````
   new: ````` `ItemDetailsChanges.kt`, `ItemDetailsState.kt`, `SyncStatusViewModel.kt`, `ItemAction.kt`, `ItemChanges.kt`, `ItemChoiceFlow.kt`, `ItemSubtasksFlow.kt`, `CollectionAction.kt`, `TasksAction.kt`, `TaskWrite.kt`, `CalendarViewModel.kt`, `CalendarWritesShown.kt`, `NotePageStore.kt`, `NoteEditorState.kt`, `NoteEditorViewModel.kt`; new: `AnsweredWrites.kt`; the test fakes take the new parameter `````
13. old: ````` the sheet's `ItemDetailsViewModel.swift`, the string catalogs `````
   new: ````` the sheet's `ItemDetailsViewModel.swift`, the string catalogs; the fields and pickers of Task 5 in Collections, Tasks, Inbox, NoteEditor, MacCalendar, MacCollections, MacInbox, MacNotes, MacShell and MacTasks, and their models and mappings in CoreKit ⏎ - `mobile/scripts/architecture-policy.json`, for the new files `````
14. old: ````` `relationOps.ts`, `genericOperations/schemas.ts`, `itemsHandler.ts` `````
   new: ````` `relationOps.ts`, `relationEdgeContext.ts`, `genericOperations/schemas.ts`, `itemsHandler.ts`; the test support `heldTransaction.ts` `````
15. old: ````` the half-typed title and place; `before` naming `````
   new: ````` the half-typed title and place; a text typed and a set picked over another value than the item holds by now, and a picker confirmed as it opened; an edit behind another of the same screen; `before` naming `````
16. old: ````` A relation whose old target is in the trash, of an archived database or of a switched-off app module takes a new one with the expectation `null`. `````
   new: ````` A relation whose old target is in the trash or a satellite item of a switched-off app module takes a new one with the expectation `null`; one with an archived database is refused with `403 database_archived`, and one with a database that belongs wholly to a switched-off module with `403 app_module_disabled`, whatever is expected. `````
17. old: ````` - No assertion of an existing mobile test changes. In `````
   new: ````` - No assertion of an existing mobile test changes what it asserts; a constructor of an SDK value in the Swift mapping tests names the new parameter, and a fake, a callback or a call in a test takes it. In `````
18. old: `````    - somebody wrote between the comparison and the `PATCH` (as today). `````
   new: `````    - somebody wrote between the comparison and the `PATCH` (as today); or ⏎    - a set of members was picked of whom the server no longer names one; or ⏎    - a choice was removed just before a waiting edit of the same choices; or ⏎    - two refused changes of one property were sent again one after the other; or ⏎    - the server gave a row a default, and its create was answered late, after another member had changed the row; or ⏎    - a second edit of a task or of a row of a table was made while the list was read again between the two; or ⏎    - the own change before it was acknowledged by today's version of the app, which left no `stored` in the queue file: once after the update, and no code makes up for it. `````
19. old: ````` listing the change would list every such change of an occurrence with its own value. `````
   new: ````` listing the change would list every such change of an occurrence with its own value. ⏎ 9. **A tick or a skip of a calendar entry that was read again before its turn is compared with the later reading.** The calendar makes its own writes one after the other and reads the window again after each (`CalendarGestureViewModel.queued`); a tick turns round the status it finds then, so that the second tap of a quick pair acts on what the first one left. That order is older than this issue and is left as it is. No text a person wrote is lost, because both write the status only. But a status that another member set in that moment is replaced and not listed; the calendar shows the result with its next read, and one tap sets it again. `````

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-25
