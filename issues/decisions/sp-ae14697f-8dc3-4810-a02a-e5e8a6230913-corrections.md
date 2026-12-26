# Corrections of the held deletion and the return

Correction of `sp-ae14697f-8dc3-4810-a02a-e5e8a6230913` ([shared-spaces-10 35/39]): the end of Task 2, Task 3, Task 6, the states, `## Touches` and the acceptance criteria. Asked by the implementing thread before its pull request. The points were checked by reading its code and tests at `e485a27de`; no test was run for this record.

## Question

1. The source's binding ended while the deletion was held, and the event is there after all. What is the member's copy?
2. Which items does the cancellation record, and which does the return clear?
3. When does the copy that comes back leave a day out?

## Decision and reason

1. An event the pass does not know. The pairing at the sync looks its UID up, as for any copy: a viewer's follows the live Event as an `observer`, and the copy of a member who left is personal. The record called it personal in every case, which would show a viewer the event twice. The end of Task 2 said so too; the request did not name it.
2. It records the items that were `cancelled` before, and the return clears all others. The record of the items it marked misses one that somebody opens while the series is cancelled: `materializeEventOccurrence` creates it with the mark, so it would stay cancelled for good. This does what the rejected option "clear `cancelled` on every day the returned copy has" of
   `sp-ae14697f-8dc3-4810-a02a-e5e8a6230913-cancellation.md` does not: a day that an observer's calendar had taken off before, or one outside the window, is in the record and stays cancelled. The last sentence of that option, that the cancellation records which items it marked, holds no more.
3. When it has no exception of the day and either its exception dates name the day, or neither its rule nor that of the space's series has it. The words asked for, "by its own rule or the space's", could be read as "one of the two is enough". Then a day of a rule that was changed in the space and never sent would stay cancelled, although the space shows its series with that rule.

`calendarAccountSyncEnqueue.ts` is in `## Touches` for its comment only: the syncs of all accounts of a member are queued in `heldDeletions.ts`. `docs/architecture/tenancy-and-security.md` lists the columns of `space_event_bindings`, so Task 6 names it as well.

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-25
