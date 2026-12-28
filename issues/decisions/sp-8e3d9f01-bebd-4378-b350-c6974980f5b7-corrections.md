# Corrections to sp-8e3d9f01-bebd-4378-b350-c6974980f5b7 (tasks, events and habits together on the Mac)

## Six points from the implementation (2026-12-28)

Question: the implementer (thr_nj34d5n337) found four places where the record does not fit the code and two findings of the review of their own work. Compared with `origin/feature/shared-spaces`, with the branch at `fd511714f` and with `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-approved-screens.md`.

1. **The picker of people in the calendar** comes from `MacTasksPages.memberPicker`, given to each page by the app (chosen), as step 6 wants: no module of the Mac imports another, and each page of a window is hosted apart. *A second picker in MacCalendar* is rejected.
2. **The description under a locked calendar** is the note editor, read only (chosen). sp-5623a37c-a019-42a6-b15f-11c343fdcb29 made the editor read only by the role in every way of changing it; it needs one more reason. *Markdown as selectable text* is rejected: the marks of headings, lists and check boxes would show, and the same description would look different for an editor and for a viewer.
3. **`tasks.mark.done` and `tasks.mark.open`** are added: step 2 wants the value of a ring without a button and named no key.
4. **The project of a new item stands above the title** (chosen), for the Mac shows the calendar as a dot beside the title and has no row of it. The place is the one meant: right above the calendar.
5. **No typed text is lost by a move.** `ItemDetailsViewModel.staying()` refuses every edit from the moment a move is sent, and for good once it was made. So a title still in its field when the page is replaced is dropped, though step 5 and sp-cd07c67e-bf38-4b68-b629-f4f673cf8248 both want it written first; the iPhone has the same fault.
   - **The typed texts are written nevertheless** (chosen), in the shared layer, so both platforms have it. The repository already sends a write to the tenant that has the item, and section 5 of the client contract forwards one to the old address. *Fields that cannot be edited while the move is out* is rejected: the text typed before and still in its field would be lost all the same, because it is sent only when the field is left, after the move. *Every edit* is rejected: people, files and assignees differ between the tenants. *A known limit* is rejected by the rule of the epic. A share and an accepted merge stay as they are: there the event is another one afterwards.
6. **A person who can only read.**
   - The habit is theirs (approved screens; sp-43490af8-c2c2-4099-aa81-b1aa860332c8 serves it to a viewer). The shared layer drops `SetHabit` from a viewer, so a rule was missing: it takes it for a task that repeats. *For every task* is rejected: a habit on a task without a repeat writes the repeat.
   - The reminder is theirs and the shared layer takes it already; the Mac offers it.
   - The ring of a task inside an event takes no click of a viewer. *By `editable` alone* is rejected: it is false under a locked calendar too, where an editor closes the task. A viewer of an event with a lock therefore still has a ring, whose write is refused with a notice; that is a known limit, for the item does not tell the role.
   - The iPhone gets the habit and the ring in sp-01b69e94-1796-4eed-8b73-12f6a153c2ce, which changes the same two features after sp-cd07c67e-bf38-4b68-b629-f4f673cf8248. *In sp-cd07c67e-bf38-4b68-b629-f4f673cf8248* is rejected: it is being finished, and the switch would do nothing before the shared rule.

Exact changes in `issues/items/sp-8e3d9f01-bebd-4378-b350-c6974980f5b7.md`:

- ````` the same entries of the menu and of `commands` are not there. The row "Habit" stays by its own flag. ````` became ````` the same entries of the menu and of `commands` are not there. The reminder, the alarm and the habit are each person's own and stay usable for a person who can only read; the switch of the habit is disabled for them only while the task does not repeat, for turning it on would write a repeat. The description of an event whose calendar is locked (`state.bindingReadOnly` without `state.readOnly`) is the note itself, read only: `MacNoteView` gets `readOnly: Bool = false`, and `NoteEditor` is read only with it or with the role, through everything sp-5623a37c-a019-42a6-b15f-11c343fdcb29 made for the role. `````
- ````` Popovers of `macPopover` and `MacNoteView` hold by themselves.⏎ ````` became ````` Popovers of `macPopover` and `MacNoteView` hold by themselves.⏎- **No typed text is lost by a move** (shared layer, so the iPhone has it too). In `ItemDetailsViewModel.kt` a move that was sent, and one that was made, refuses every edit today, so a text still in its field is dropped when the page goes. `SetTitle`, `SetPlace`, `SetDescription` and `SetPrivateNote`, and `ApplyScope` for one of them, are written nevertheless: `TenantItemRepository` sends them to the tenant that has the item, and the server forwards one that comes to the old address. Every other edit is refused as today, and while an event is shared or merged those texts too. This replaces what sp-1870f753-d8e7-4272-a5c0-0581564535a7 says of `staying()` for a move.⏎- In `SpaceReadOnly.kt` and `ItemDetailsViewModel.kt` `SetHabit` is taken from a person who can only read when the task repeats, and dropped otherwise. The server takes it with sp-43490af8-c2c2-4099-aa81-b1aa860332c8; until then the switch goes back and the notice of the page says that it failed.⏎ `````
- ````` - `Model/CalendarItem+Words.swift`: both targets of `sempTarget` get the item's `spaceId`.⏎ ````` became ````` - `Model/CalendarItem+Words.swift`: both targets of `sempTarget` get the item's `spaceId`.⏎- `Timeline/CalendarTimelineView+Mouse.swift`: the ring of a task inside an event takes no click when the event has a `spaceId`, is not `editable` and has no `calendarLock`: the person can only read the project. With a lock the ring stays, for an editor closes the task there; a viewer's click under a lock is refused with the notice (known limit: the item does not tell the role).⏎ `````
- ````` directly above the calendar a row `newItem.project` that opens ````` became ````` above the title a row `newItem.project` that opens `````
- ````` With a project whose `spaceId` is not `nil` the calendar row is not shown and ````` became ````` With a project whose `spaceId` is not `nil` the dot of the calendar beside the title is not shown and `````
- ````` | `member.former` | no longer in the project | už není v projektu |⏎ ````` became ````` | `tasks.mark.done` (value of a ring without a button) | Done | Hotovo |⏎| `tasks.mark.open` (the same) | Open | Nehotovo |⏎| `member.former` | no longer in the project | už není v projektu |⏎ `````
- ````` - MacTasks: the files named in steps 2–5, ````` became ````` - MacTasks: the files named in steps 2–5, `MacTasksPages.swift` with the public `memberPicker(spaceId:chosen:models:done:)`, `````
- ````` - MacHabits: `List/HabitsPage.swift` ````` became ````` - MacNotes: `MacNoteView.swift`, `NoteBody.swift`, `Editor/{NoteEditor,NoteEditorOptions}.swift` (read only for its owner's reason); Tests⏎- `mobile/apple/Projects/MacApp/Sources`: new `MacCalendarWithPeople.swift`, which gives each page of the calendar the picker, `MacAppComposition.swift`⏎- `mobile/shared/presentation/src/`: `commonMain/…/{ItemDetailsViewModel,SpaceReadOnly}.kt`, `commonTest/…/ItemDetailsMoveTest.kt` and the test of what a person who can only read may do⏎- MacHabits: `List/HabitsPage.swift` `````
- ````` - `TaskQuickCreateTests`, `CalendarNewItemTests`: the people ````` became ````` - `ItemDetailsMoveTest` (shared, run): while a sent move is out and after it was made, with and without a question, each of the four typed texts is written once and no notice shows; a text of a repeating event is written after the answer about the series; a flag, a date and the assignees are refused as today; after a refused move everything is taken. `ItemDetailsMergeTest` passes unchanged. A person who can only read tracks and ends the habit of a task that repeats, and nothing is written for one that does not.⏎- Written: the locked description shows headings, lists and check boxes as in the editor and takes no key, paste, drop or click on a box; a viewer sets a reminder; the ring of a task in an event takes a click of an editor, with a lock too, and none of a viewer when the event has no lock.⏎- `TaskQuickCreateTests`, `CalendarNewItemTests`: the people `````

Exact changes in `issues/items/sp-01b69e94-1796-4eed-8b73-12f6a153c2ce.md`:

- ````` sp-4c9ca67a-5566-4825-a3ce-fb0a4e8dd28d⏎⏎## Context ````` became ````` sp-4c9ca67a-5566-4825-a3ce-fb0a4e8dd28d, sp-8e3d9f01-bebd-4378-b350-c6974980f5b7, sp-43490af8-c2c2-4099-aa81-b1aa860332c8⏎⏎## Context `````
- ````` - `MailNavigationTests`, `CollectionsNavigationTests`, `MovedScreensTests`: the row ````` became ````` - A viewer turns the habit of a repeating task on and off, and the switch is disabled for a task that does not repeat; the ring of a task in an event is enabled for an editor, with a lock too, and disabled for a viewer when the event has no lock.⏎- `MailNavigationTests`, `CollectionsNavigationTests`, `MovedScreensTests`: the row `````
- Before `### 5. Texts` the section that begins with ````` ### 4e. What a person who can only read may do ````` was added.

## The mark at the project of the details (2026-12-28)

Question: who fills the mark of the project in the details? sp-cd07c67e-bf38-4b68-b629-f4f673cf8248 does, in the shared layer, and merges first; its corrections have the options. This issue only draws it and changes no file for it, so it waits for that one, and both change `ItemDetailsViewModel.kt`.

Exact changes in `issues/items/sp-8e3d9f01-bebd-4378-b350-c6974980f5b7.md`:

- ````` The mark stands 4 pt behind the name of a value with `isShared` (`projectShared` at a `TaskRow`) ````` became ````` The mark stands 4 pt behind the name of a value with `isShared` (`projectShared` at a `TaskRow`; the project of the details has it from the shared layer since sp-cd07c67e-bf38-4b68-b629-f4f673cf8248) `````
- ````` **Blocked by:** sp-1870f753-d8e7-4272-a5c0-0581564535a7, ````` became ````` **Blocked by:** sp-cd07c67e-bf38-4b68-b629-f4f673cf8248, sp-1870f753-d8e7-4272-a5c0-0581564535a7, `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28; *The mark at the project of the details* 2026-12-28.

## The color of a shared project without one (2026-12-28)

The form of a new item takes `ProjectRef.eventColor`, not a literal; the options and the reason are in `issues/decisions/sp-cd07c67e-bf38-4b68-b629-f4f673cf8248-corrections.md`.

Exact changes in `issues/items/sp-8e3d9f01-bebd-4378-b350-c6974980f5b7.md`:

- ````` `color` is the project's, `#FF9500` without one; ````` became ````` `color` is `project.eventColor` (CoreKit, sp-cd07c67e-bf38-4b68-b629-f4f673cf8248), the project's own or the shared default; the Mac writes no such color itself; `````

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
