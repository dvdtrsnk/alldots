# Corrections of the issue sp-08e66a87-9cf5-4c75-a7db-632a64fd3731

## A second paragraph and a comment that the Task makes untrue (2026-12-28)

Question of the implementer (thr_zrcqrs3tpa): the Touches name neither the paragraph _Back to the owner_ of `docs/architecture/domain-calendar-tasks-and-media.md` nor `calendar/cancelledOccurrences.ts`, and steps 1 and 2 of the Task make a sentence of each untrue.

- **Both join the Touches** (chosen). _Back to the owner_ says "a date a mark stood for leaves the series unless the provider excludes it too", which holds after step 1 only for a day whose item the owner still has. The comment of `lockSeriesOfTrashedItem` says of trashed items that "only live ones move to the new series of a split", which the return does not follow after step 2. No code of that file changes.
- *The document only in _The set_.* Rejected: two paragraphs of one document would say different things.
- *The comment left as it is.* Rejected: a comment that the code does not make true is a defect here.

Exact changes in `issues/items/sp-08e66a87-9cf5-4c75-a7db-632a64fd3731.md`:

- ````` the move's _The set_: state the condition. ````` became ````` the move's _The set_ and _Back to the owner_: state the condition. `````
- ````` (_The set_ of a moved project's Events) ````` became ````` (_The set_ and _Back to the owner_ of a moved project's Events)⏎- backend/packages/data/src/calendar/cancelledOccurrences.ts (the lock-order comment of `lockSeriesOfTrashedItem` only) `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
