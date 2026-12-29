# Corrections to sp-3ed15c8d-afb6-43fa-805a-61586c0aa2e3

## Reverting with data in production

**Question.** The program summary was to say that a revert makes every database anew. Production holds real data since 2026-12-28. What does the summary say?

**Options.**

1. Keep the sentence. Rejected: it tells the reader to throw away real data.
2. Leave the database out. Rejected: the reader who reverts must know what becomes of it.
3. Say what a revert means for the database of production, which is not made anew. Chosen.

**Decision and reason.** The summary says how to revert the code and what that means for the database of production. Stored data must survive later versions.

**Exact changes.**

- ````` and how to revert: one merge, and every database is made anew from the baseline. ````` became ````` and how to revert: one merge, and what that means for the database of production, which holds data and is not made anew. `````

## An open finding outside the epics

**Question.** sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a records a leak that waits for a decision of the owner of the product and belongs to
no epic. The rule for findings of step 3 would make it an issue that blocks this one, and the summary had no place for it.

**Rejected.** Listing it among the known limits: nobody has accepted it.

**Decision and reason.** The last pass does not take it up again, and the summary, which becomes the description of the
final pull request, names it as open, so that the owner sees it before the merge. This is the controller's decision
(request 177, 2026-12-29), not a consent of the owner.

**Exact changes**

- Task, step 1: `````every exit criterion of epics 11 to 13 has its evidence in a handover.````` became
  `````every exit criterion of epics 11 to 13 has its evidence in a handover. sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a, which exit criterion 2 of epic 13 excepts, does not stop this issue.`````
- Task, step 3: `````A finding the rule makes an issue is written,````` became
  `````What sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a describes is recorded already and is open; it is no new finding and does not stop this issue. A finding the rule makes an issue is written,`````
- Task, step 4: `````defects of `develop` that were found and not changed;````` became
  `````apart from the limits, sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a as open, in plain words: what can leak, and, as long as it is so, that the owner of the product has been asked and has not decided; defects of `develop` that were found and not changed;`````
- Acceptance criteria: `````and the sentence that the final isolation review has passed.````` became
  `````and the sentence that the final isolation review has passed, which names sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a as open beside it while it is.`````
- Acceptance criteria: `````and each known limit in it is true of the code at that commit.````` became
  `````and each known limit in it is true of the code at that commit. It names sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a as open while it is, not as a limit.`````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
