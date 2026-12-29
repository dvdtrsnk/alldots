# Corrections: sp-dd2f2bb6-31b5-4e48-a6e8-c1c2b1232b02

## 2026-12-29: a bare detached row is no waiting document (request 161)

**Question.** Task 3 took every detached document that is not a prepared one for a waiting one. A move out to the person leaves a detached row in the space without a state and without a history, which says only where the document went. Is it a document to merge a page into?

**Decision.** No. Only a detached document with a history waits, told by `history_available_from`. The write-safety baseline joins the Touches, because a moved statement gets another fingerprint.

**Checked in the code.** Both writers of a document with content set `history_available_from`: `docs/docsStore.ts` and `insertDoc` in `projectTransfer/pageDocs.ts`. The retention sweep only moves it on, and a document carried between tenants keeps it. The one insert without it is that of `takeDocs` in `projectTransfer/returnPages.ts`, which writes no other row of the document. With this Task nothing writes into such a row afterwards, so it never holds a text of anybody.

**Rejected.** Merging the page into the bare row: the page would have a document without the beginning of its history, and no version of it could be opened.

**Exact changes** in `issues/items/sp-dd2f2bb6-31b5-4e48-a6e8-c1c2b1232b02.md`:

- ````` whose clean-up has not run; any other waits. ````` became ````` whose clean-up has not run; any other that has a history (`history_available_from` is set) waits. A move out to the person leaves a bare detached row with no state and no history; it holds no page, so the page gets the prepared document and its history starts at the move. `````
- ````` - backend/packages/data/src/__tests__/moveItemBetween.test.ts ````` became ````` - backend/packages/data/src/__tests__/moveItemBetween.test.ts
- .github/scripts/write-safety-baseline.json (one fingerprint replaced, count unchanged) `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-29.
