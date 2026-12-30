# Corrections to sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b

## The hand-over whose note cannot be written, and three more files (2026-12-31, request 210)

**Question.** The record asks `RecordingSurvivalLiveSDKTest` for a hand-over whose note cannot be written. The names of the temporary files are random, so no state of the file system makes only that write fail. Where is it tested, and which files does the change need?

**Rejected.** A public switch for tests in `RecordingOutbox`, which the first version of pull request 2777 had: production code would carry a state only a test sets. To leave the case out: a take would be lost without a test that sees it.

**Decision.** The live test keeps the closed screen and its one hand-over. The note that cannot be written is tested in `:shared:data`, where the write of a kept file has a seam. The behavior the Task asks for does not change.

Exact changes:

- *Touches, the domain line*: ````` - `mobile/shared/domain/src/commonMain/kotlin/cz/alldots/app/domain/SpaceTakes.kt` ````` became ````` - `mobile/shared/domain/src/commonMain/kotlin/cz/alldots/app/domain/`: `SpaceTakes.kt`, `RecordingUpload.kt` (new), `WorkItem.kt` (one function for the rule that a day of a repeating event is named `<id>@<date>`) `````
- *Touches, the data line*: ````` `ItemSweep.kt` (its comment), `RecordingOutbox.kt`; ````` became ````` `ItemSweep.kt` (its comment), `RecordingOutbox.kt`, `KeptRecordingFiles.kt` (the seam through which a test lets the write of a note fail); `````
- *The criterion of `RecordingSurvivalLiveSDKTest`, its last sentence*: ````` An editor closes the screen while the take runs and the note of the hand-over cannot be written: a later round of the same process hands it over once, and none deletes it before. ````` became ````` An editor closes the screen while the take runs: it is handed over once. In `:shared:data`, a hand-over whose note cannot be written is made by a later round of the same process once, and none deletes the take before (`RecordingOwedTest`). `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-31.
