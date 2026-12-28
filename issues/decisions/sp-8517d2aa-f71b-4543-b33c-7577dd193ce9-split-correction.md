# Decision: what the write to a stored occurrence passes after a split

Question: thr_e6m38vsak4 found while building sp-8517d2aa-f71b-4543-b33c-7577dd193ce9 that a longer event is refused although nobody else
wrote, when the row "this and following" of Task 5 is read literally. What does the write to the stored occurrence pass?

The split on the server moves a stored occurrence together with its `endDate`, before the write to it is sent. The value the
screen showed then names the days from before the move.

Options considered:

- *The value as it was shown.* Rejected. `endDate` differs from the stored one by the days of the split, so the own move is taken for
  another member's change (`SpaceCalendarConflictTest`, "a stored occurrence moved and made longer with the later ones is written").
- *No `endDate` in the comparison.* Rejected. Another member's change of the length would be replaced without a word.
- **The shown schedule, moved by as many days as the split moved the occurrence.** Chosen. It is what the server holds when nobody else
  wrote; `HttpItemRepository.updateFollowing` of the branch does it.

No acceptance criterion and no limit repeats the old sentence. Limit 9 names the issue that closes it, which was written after it
(sp-422e7fdb-7851-4eb4-9757-ba8cc3506a1d).

## Exact changes

`issues/items/sp-8517d2aa-f71b-4543-b33c-7577dd193ce9.md`:

- ````` The write to the stored occurrence passes it as it is, the `PATCH` ````` became ````` The write to the stored occurrence passes it, a schedule moved by as many days as the split moved the occurrence, the `PATCH` `````
- ````` the calendar shows the result with its next read, and one tap sets it again. ````` became ````` the calendar shows the result with its next read, and one tap sets it again. sp-422e7fdb-7851-4eb4-9757-ba8cc3506a1d closes this. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
