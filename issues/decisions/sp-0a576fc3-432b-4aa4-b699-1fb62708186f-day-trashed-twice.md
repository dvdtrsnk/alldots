# A day trashed again before its restore was sent

Correction of `sp-0a576fc3-432b-4aa4-b699-1fb62708186f` ([shared-spaces-10 37/39]): one known limit, and the criterion of the isolation pass. Decided by the controller.

## Question

A day's deletion was sent, the day is restored, and it is trashed again before the push of the restore ran and before a pass read the calendar. At a provider that keeps the series' ETag when one instance is deleted, `cancelDay` then forgets the kept version, and a restore after that would bring the day without the exception's own description, link and alert. The rule of the isolation pass (sp-ae14697f-8dc3-4810-a02a-e5e8a6230913, Task 7) and the third exit criterion of the epic (sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8) let no reachable loss stay open. Is this one, and is it repaired here?

## Options considered

- Keep the row in `cancelDay`. Rejected: the same line forgets the row for a day the member set back to its series, whose old version would then come back with a later restore.
- Store with the row whether a restore was sent since. Rejected: new state for a sequence within seconds that no supported provider turns into a loss.
- **Accept it by name.** Taken.

## Decision and reason

It is accepted for good, and the exit check files no issue for it. It is no reachable loss, so the epic's criterion holds as it is:

- The loss needs a provider that keeps the series' ETag when an instance is deleted and also takes the deleted day back. None of the three kinds does both. A CalDAV server changes the ETag, so the write is refused and the row stays. Google and Microsoft may keep it, which is not verified, but take no deleted day back: their adapters find no occurrence at that start (`instanceAt`, `occurrenceAt`), and the restore ends `failed`, with the row or without it.
- What goes is the kept row in the member's tenant. It is missed only when the member, after the second trash, moves the series to a CalDAV calendar and restores the day there. This needs the second trash within the seconds before the push of the restore runs, a provider that keeps the ETag, and that move. The controller does not count it as a loss a person reaches. The Event, its shared fields and everything in the space stay.

A provider added later that does both needs this decided anew.

## Spec change

The exact old (`-`) and new (`+`) lines of `issues/items/sp-0a576fc3-432b-4aa4-b699-1fb62708186f.md`, in their order there:

```diff
+- **A day trashed again before its restore was sent.** A member's day with an exception is trashed and its deletion sent; it is restored, and trashed again before the push of the restore ran and before a sync pass read the calendar; the provider keeps the ETag of the series although one instance was deleted. Then `cancelDay` finds no exception and forgets the kept row, with the exception's own description, link and alert. A next restore would make the day from its series, but no provider that is supported comes that far: with CalDAV the ETag changes with the deletion, so the row stays, and Google and Microsoft take no deleted day back, whether the row is there or not (the first limit of this list). So the calendar of the day gets nothing less than without the second trash; the kept row is gone from the member's tenant. It is missed only when they then move the series to a CalDAV calendar and restore the day there: it comes back without those three. That Google and Microsoft keep the ETag is not verified. Accepted for good: the same line forgets a row for a day the member set back, and only new stored state would tell the two apart.
-- The record of the pass exists, and the pull request body names the passed CI run of the isolation suite on the head that is merged.
+- The record of the isolation pass exists. A finding of it that is the limit "A day trashed again before its restore was sent" is accepted for good: it is no reachable loss in the sense of the epic, for the reason given there, and it is neither fixed in this pull request nor made an issue. The pull request body names the passed CI run of the isolation suite on the head that is merged.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-26
