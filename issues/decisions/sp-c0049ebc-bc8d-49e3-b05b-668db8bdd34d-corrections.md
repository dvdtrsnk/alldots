# Corrections of the issue sp-c0049ebc-bc8d-49e3-b05b-668db8bdd34d

## Two sentences of a second document (2026-12-28)

Request of the implementer (thr_wkeeq5p224, #2639): `docs/architecture/tenancy-and-security.md` says that a return appends the pages to their originals, and what a failed return may have written into them. The Task merges the whole state into an original of an earlier share, so both sentences would be too narrow.

- **The document joins the Touches, `pageDocs.ts` leaves them** (chosen). The merge itself removes the stale entries of `trashedPages`, so no helper is needed there.
- *Only `data-model-and-writes.md`.* Rejected: two documents would describe one step differently.
- The documents are shared with other issues that run at the same time. The exception about shared files in epic sp-5c245428-a287-4510-a69a-8b09b356ad28 names them too: each changes paragraphs of its own, and whoever merges second takes the base in.

Exact changes in `issues/items/sp-c0049ebc-bc8d-49e3-b05b-668db8bdd34d.md`:

- ````` , returnMove.ts (`bringPages` gets the id of the space), pageDocs.ts (a helper that removes an entry of `trashedPages`) ````` became ````` , returnMove.ts (`bringPages` gets the id of the space) `````
- ````` - docs/architecture/data-model-and-writes.md (_Documents and their items_)⏎ ````` became ````` - docs/architecture/data-model-and-writes.md (_Documents and their items_)⏎- docs/architecture/tenancy-and-security.md (the two sentences on preparing and failing a return)⏎ `````

Exact change in `issues/items/sp-5c245428-a287-4510-a69a-8b09b356ad28.md`:

- ````` and `returnPages.ts`, `returnTake.ts` and `returnMove.ts` (18 and 22 with 13/13). This is ````` became ````` and `returnPages.ts`, `returnTake.ts` and `returnMove.ts` (18 and 22 with 13/13). Each also changes paragraphs of its own in the documents of `docs/architecture/`, which the others and epic 13 change elsewhere. This is `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
