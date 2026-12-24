# Corrections of the held days

Correction of `sp-47e8b1cf-e899-4fe2-92c8-e6d79e080a23` ([shared-spaces-10 26/32]): the two tables of the Task, `## Touches`, the scope and the acceptance criteria. Asked by the implementing thread after its reviews. The six points were checked against its code at `667e93cbf`,
and both tables were read against it for each kind of exception (new, held, changed), each kind of copy (one that may not write, one that may, one beside the member's own source, the source) and each state of the day and of the series.

## Question

1. The series is in the trash. Which exception keeps the mark?
2. There is no item and the copy may write. Is the day held back?
3. The member changes a day whose state names an item. Does the table hold for it?
4. A held day meets a trash that waits for its push, and the item is restored, or the member leaves, before that push. What has the member?
5. Which table decides for a copy beside the member's own source, when the day's trash waits?
6. May two queries move to a new file?
7. Does every combination have exactly one outcome after that?
8. This issue and sp-3a7c3d30-6739-468d-a6f6-250796112161, which keeps the text of a trashed day, both say what becomes of a day in the trash. Do the two together keep the member's version?

## Decision and reason

Points 1 to 6 are granted as asked, 7 with changes of the text, which the code follows already.

- *1.* Without the mark the next pass takes a day held back for a new one: a day that the space gave up comes back, and an item with content of its own is replaced.
- *4.* A pass that offered the day from its stored version does not get it from the provider again. So a state that holds only the merge base has the member's version nowhere, and the binding's end would give the day at the series' time. The code keeps the version beside every
  merge base of a bound exception, not only that of a held day; the text says so.
- *6.* `boundEventSync.ts` would pass the limit of 900 lines of the lint rule.
- *7.* As asked, some combinations still had two outcomes or none:

  | Combination | Before | Now |
  |---|---|---|
  | the series is in the trash, and the day has a live item | two rows of the first table | the first row that fits decides, and that of the series comes first |
  | the same, and the day's trash waits, beside the member's own source | two rows | a changed exception goes on naming the item, any other goes by the row of the series |
  | the day's item is in a trash that waits for nothing, or that of any other copy | no row of the first table | *no live item* |
  | a changed exception of a copy that may write, whose item is in the trash | "makes the item" | it is held back; only a new one makes an item |
  | a held day of the source, or of a copy that may write, while the series is in the trash | no row of the second table, or that of a waiting change | a row of its own: nothing is made or changed |
  | a held day changed at the provider while the series is in the trash | marked by the first table, a new exception by the second | a new exception, without a mark |
  | a trash or a change that waits under an earlier source | not said | it waits for nothing |

- *8.* The two fit together, and neither has to change for it. Until the push of the trash runs, the held version is whole: a restore merges it, and the end of the binding brings it back. When the push runs, it reads the exception first and keeps its description, link and
  alert, for the state has no ETag; without an exception it keeps those of the merge base, which has the member's own. A restore after that gives these three back. The member's time, title and place are gone then: the space never had them, and a kept day has no
  room for them. That takes a trash between the takeover and the next pass. It is named as a limit, since repairing it needs another content of the kept day.

## Which states for a merge have no version of the member's

Asked by the implementing thread for its pull request #2450. The code was read at `200353248` for every place that stores a state without an ETag, or with a merge base.

| Where | Kept beside the base |
|---|---|
| a new or a held exception that meets a waiting change or a waiting trash (`applyBoundOperation`) | the member's version |
| the same state when another event takes the place of its series (`takenOver`) | the new version. A state that waited for no merge gets none: the same pass applies the version, and a pass that stops before it keeps the cursor |
| a version that an Event rule refuses, in a move between the member's own calendars (`writeUnlessRefused`, `leaveVersionToMerge`) | nothing. With the refused version beside it the end of the binding would offer that one to the member's calendar, which refuses it as well, and the day would be lost there. The base has the last valid values |
| an exception that met a waiting change in the personal calendar (`adoptLocalOccurrence`), attached or paired before that change is sent (`bindEventRemoteStates`) | nothing. The personal pass does not keep the cursor for it, so a provider with a sync token does not send it again |

The third is granted as asked. The fourth was there before this issue and is about a change of the member's own that was not sent yet. It takes an attach or a pairing before the waiting change is sent, and the member's leaving before the merge. So it is named as a limit. It was
found by reading; no test shows it.

## A day changed before the copy was paired

Asked by the controller of the program after the last review of pull request #2450. The tables hold for an exception that a pass reads after the pairing. One that the pairing itself met went past them: it named the item of its day at once, also an item that somebody had only
opened. The first change of that day in the space after the takeover then replaced the member's time, title and place. Three paths did it: a pass that pairs by the UID (`pairOne`), the job `calendarSpaceEventPairing`, and an accepted merge (both `spaceEventPairingJob.ts`).
The gap is older than this issue, but it is the loss this issue is about, so it belongs here. The implementing thread tried the repair at `3536ee27e`; it holds for all three, and no existing test changed.

- *Why the pairing marks the day held back.* The pairing and the change of the space are two transactions. Without the mark, a pass that stops between them leaves a new exception, and when the copy is the source by the next pass, that one replaces an item with content of its own.
- *Why not beside the member's own source.* There the days of both copies are the same member's, and `carryExceptions` compares them when the source moves. The job and an accepted merge do not tell such a copy from another, so they hold the day back there as well, and the next
  pass decides by the tables.
- *What stays as it was.* An item with content of its own is named. A copy with a changed day that has no item in the space is not paired by the job or a merge (`notPairable`).

One loss found beside it is a limit: the source sets a day back to its series, the space changes the title of that day, and the source leaves before that is sent. When the member of the new source then changes the day, if only its time, their whole version replaces the title
(`retakePatch`). The rule that takes such an item over whole is older than this issue, and the case takes all of these steps in this order.

## Spec change

`issues/items/sp-47e8b1cf-e899-4fe2-92c8-e6d79e080a23.md`: the sentence before the first table, five of its rows and their order; one new row and two changed ones of the second table and the paragraph after it; Touches; one line of Out of scope; four acceptance criteria. Later the paragraph after the second table again, for the states without the member's version. Last, for a day changed before the pairing: two paragraphs before the first table, the documents of Task 4, Touches, one limit in Out of scope and two acceptance criteria.

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-24
