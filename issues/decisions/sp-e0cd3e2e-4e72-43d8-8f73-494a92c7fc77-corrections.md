# Corrections of sp-e0cd3e2e-4e72-43d8-8f73-494a92c7fc77

## Which documents cross at the return (2026-12-28)

Question of the implementer (thr_m6nq4mbkzx) after the review of its pull request, agreed by the controller: the Task said that the content of a document crosses only when the document itself comes to the owner's tenant. That is more than the issue can do and more than its reason asks for. Compared with the branch `bb/shared-spaces-11-22-22-return-reads-less-thr_m6nq4mbkzx`, commit 74bbf7490.

- **Only the document of a page whose original waits with the owner stays behind** (chosen). Which pages those are is known before the move. They are the 200 pages of the measurement, and the cause of its time and memory.
- *Every document that does not come to the owner stays behind* is rejected. A copy that leaves with the space, as that of a person folded into the original, is found by the write half, after the rows were taken. The read half would have to repeat that decision in the scope of the space, which cannot see the owner's items.

The last criterion spoke of all pages. A page without an original still crosses whole, as the criterion on content and history needs it, so it now speaks of the measurement's pages.

Exact changes in `issues/items/sp-e0cd3e2e-4e72-43d8-8f73-494a92c7fc77.md`:

- ````` The content of a document crosses only when the document itself comes to the owner's tenant. A page whose original waits with the owner has its rows deleted in the space without being returned. Which those are, and what the preparation appended to each, is read ````` became ````` The content of the document of a page whose original waits with the owner does not cross: the page has its rows deleted in the space without being returned. Every other document is taken as today, also one that then leaves with the space. Which pages have a waiting original, and what the preparation appended to each, is read `````
- ````` and the process does not grow with the size of the pages. ````` became ````` and the process does not grow with the size of the pages, which all have an original there. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
