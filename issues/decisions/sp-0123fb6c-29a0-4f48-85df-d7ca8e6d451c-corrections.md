# Corrections to sp-0123fb6c-29a0-4f48-85df-d7ca8e6d451c

## A new ledger can name the space of a project that lives (2026-12-31, request 220)

**Question.** The record said that a ledger the changed script wrote names only spaces that were deleted for good. Its implementer, thr_fw8qhcpm83, reproduced a case in `spaceDeletion.test.ts` where that is false: the owner ends the sharing, shares the project again, hands it over to another person and deletes their account. The row of the return goes with that account, so the ledger names the first space again, while the project lives with the new owner. What does the operator do with such a ledger?

**Rejected.** Replaying it without a look: a snapshot from the time of the first sharing holds the only restored copy of the project in that space, and the replay erases it. Taking ids out by rule 2 there too: a project that was handed over, came home and was deleted with its new owner would come back.

**Decision.** The statement is run for every ledger. For one the changed script wrote only rule 1 applies, so the owner of the product decides where a handover cannot be ruled out, and every other id stays in. The query of the script does not change.

Exact changes:

- *Task, step 2, the introduction*: ````` A ledger the changed script wrote names only spaces that were deleted for good, so no id is taken out of it: ````` became ````` A ledger the changed script wrote names a space that ended by a return only once the account that got the project back is deleted. The project is then usually gone with it, but it can live with another owner (shared again after the return and handed over), so rule 1 applies to it too; no id is taken out of it without the owner of the product: `````
- *Task, step 2, the first bullet*: ````` It was made after: the step ends here and step 4 replays the ledger as it is. ````` became ````` It was made after: the statement is run all the same. For each listed id that has no active owner, or where the operator cannot rule out a handover after the snapshot, the operator stops and asks the owner of the product (rule 1). Every other id, listed or not, stays in; rules 2 and 3 are not applied. `````
- *Task, step 2, the bullet on the copy*: ````` and for a ledger the changed script wrote an unchanged copy. ````` became ````` from which, for a ledger the changed script wrote, no id was taken out unless the owner of the product decided it under rule 1. `````
- *Task, step 4*: ````` names no space that ended by a return, and why; ````` became ````` names no space that ended by a return while the account that got the project back exists, and why; `````
- *Acceptance criteria, the row on a handover, a return and the deletion of the new owner*: ````` This is why no id is taken out of a ledger the changed script wrote, and the runbook says so. ````` became ````` This is why rule 2 does not apply to a ledger the changed script wrote, and the runbook says so.
- **A return, a second share handed over, then the deletion of the first owner:** the query names the first space again and the project is still there. This is why rule 1 also applies to a ledger the changed script wrote. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-31.
