# A day trashed again before its restore was sent

Correction of `sp-0a576fc3-432b-4aa4-b699-1fb62708186f` ([shared-spaces-10 37/39]): one known limit, and the criterion of the isolation pass. Decided by the controller.

## Question

A day's deletion was sent, the day is restored, and it is trashed again before the push of the restore ran and before a pass read the calendar. At a provider that keeps the series' ETag when one instance is deleted, `cancelDay` then forgets the kept version, and the next restore brings the day without the exception's own description, link and alert. The rule of the isolation pass (sp-ae14697f-8dc3-4810-a02a-e5e8a6230913, Task 7) lets no such loss be a limit. Is it repaired here?

## Options considered

- Keep the row in `cancelDay`. Rejected: the same line forgets the row for a day the member set back to its series, whose old version would then come back with a later restore.
- Store with the row whether a restore was sent since. Rejected: new state for a sequence within seconds, at a provider of which it is not known that it exists. A CalDAV server changes the ETag with the deletion.
- **Accept it by name.** Taken.

## Decision and reason

The limit is accepted, as an exception to the rule of the isolation pass for this one sequence only. It needs two clicks before a push runs, and a provider that keeps the ETag, which is not verified for Google and Microsoft. The Event, its shared fields and everything in the space stay.

## Spec change

The exact old (`-`) and new (`+`) lines of `issues/items/sp-0a576fc3-432b-4aa4-b699-1fb62708186f.md`, in their order there:

```diff
+- **A day trashed again before its restore was sent.** A member's day with an exception is trashed and its deletion sent; it is restored, and trashed again before the push of the restore ran and before a sync pass read the calendar; the provider keeps the ETag of the series although one instance was deleted. Then `cancelDay` finds no exception and forgets the kept row, and the next restore makes the day from its series: the member loses the exception's own description, link and alert in their calendar. CalDAV is not such a provider, for its ETag changes with the deletion; for Google and Microsoft it is not verified. Accepted: the same line forgets a row for a day the member set back, and only new stored state would tell the two apart.
-- The record of the pass exists, and the pull request body names the passed CI run of the isolation suite on the head that is merged.
+- The record of the isolation pass exists. A finding of it that is the limit "A day trashed again before its restore was sent" is accepted and needs no fix in this pull request, although it is a loss of a member's data. The pull request body names the passed CI run of the isolation suite on the head that is merged.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-26
