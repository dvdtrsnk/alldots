# Decision: the files 10/41 touches

Question: the controller asked to add three files to *Touches* of `sp-422e7fdb-7851-4eb4-9757-ba8cc3506a1d`, found while it is built. Are they needed, and does the record stay true?

- **`docs/architecture/data-model-and-writes.md`, one sentence.** Since sp-8517d2aa-f71b-4543-b33c-7577dd193ce9 (`8734c6241`) *Item writes* says that a queued change is written only
  while the server holds what its person saw. The command that closes a task in an event takes no expectation (limit 1 of the issue), so the sentence is untrue for it. Options:
  *leave it for the check of the epic* (rejected: a document changes with the code), **correct it here** (chosen). The server's code stays out of scope.
- **`CalendarHostedMapping.kt`.** It gives the row of an event its status, and Task 1, point 5 reads that status. A second mapping in the gestures could differ from it.
- **`CalendarSpaceTicksTest.kt`.** A file for the ticks in a space beside the tests of the gestures.

The Task, the limits and the criteria stay.

## Exact changes

`issues/items/sp-422e7fdb-7851-4eb4-9757-ba8cc3506a1d.md`, *Touches*:

- ````` `CalendarWindowViewModel.kt` if the memory is cleared there; ````` became ````` `CalendarWindowViewModel.kt` if the memory is cleared there, `CalendarHostedMapping.kt` (the status of an event row, read by the gestures too); `````
- ````` `SpaceConflictFixture`, `MergedCalendarsTest` ````` became ````` `SpaceConflictFixture`, `MergedCalendarsTest`, a new `CalendarSpaceTicksTest.kt` `````
- ````` `mobile/docs/architecture.md` if a sentence becomes untrue ````` became ````` `mobile/docs/architecture.md` if a sentence becomes untrue; `docs/architecture/data-model-and-writes.md`, one sentence in *Item writes* `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
