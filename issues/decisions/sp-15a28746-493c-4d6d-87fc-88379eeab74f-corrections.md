# Corrections of the settling of a member's changed day

Correction of `sp-15a28746-493c-4d6d-87fc-88379eeab74f` ([shared-spaces-10 34/34]): Task 2, 4 and 5, `## Touches` and the acceptance criteria. Asked by the implementing thread before its pull request. The points were checked by reading its code and tests at `58dab4041`; no test was run for this record.

## Question

1. The space had cancelled the day. What becomes of a change of the cancelled item?
2. The member set the day back to its series, or took it off, before a pass settled it. What becomes of the item, and of a change that waits?
3. The member's series lacks the day while its exception is still there. Is the item cancelled?
4. How does a move remove the marks of a copy in another account?

## Decision and reason

1. The item stays cancelled and the change is told as lost. Else its push has a matching ETag, writes over the member's day and tells nobody. The rule holds after the settling too. The state has no mark by then, so it covers every cancelled day of which the source's calendar has an exception. The request
   did not say this. Only a change that somebody makes is told: one that comes from the series alone is nobody's loss. A restore of the day is merged with the exception.
2. Set back: the item gives back each field in which it still has the exception's value. Without this a place that a pass had brought stays in the space for good. What the space changed itself stays, and a change that waits is sent as one of a plain day. Taken off: the item is cancelled, and a change that waits
   is told as lost, which the request left out. A restore that waits brings the day back.
3. No, neither by the pass nor by a push that merges the series first. Else the member's day would be cancelled for the whole space before it is settled.
4. By one statement that removes the mark alone. The pass of the other account holds another guard, so a state that is read and written whole could replace a newer version that pass has just stored. The statement lives in `calendarSyncStore.ts`, where the state is written.

`docs/architecture/transactions-and-side-effects.md` says which pushes wait for a pass, so the Task names it beside the other document. Each new rule has an acceptance criterion.

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-25
