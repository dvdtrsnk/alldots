# Corrections of sp-de1fcaa0-ba73-474f-9c17-0a2ffb23a92e

## A file that stays in the first project (2026-12-28)

Question of the implementer (thr_kyux49kqjn), agreed by the controller: the Task says what happens to a file of the set, but not to one that the moved item uses and that stays in A because something else uses it there. Without a rule the moved task has no file in B.

- **As a person is treated** (chosen): B takes its copy of the same original, or a new one made from the original. The way out (sp-c3dd6585-716f-478e-a47c-313d4b248808) does the same with a file as with a person. Its record said so for people and companies only, and says it for files now. Its code on the branch `bb/shared-spaces-13-13-move-a-single-item-out-of-an-thr_4e3buz8c3v` (commit a95589915, not merged yet) works like that already: `readOriginals` in `projectTransfer/moveItemOut.ts` maps the copies of both to what they stand for, and the item is linked to that.
- **A file without an original stays behind a pointer** (added). The implementer's sentence speaks of a copy only. A file uploaded in A and used by both tasks has no original; on the way out `splitEdges` in the same file of that branch makes a pointer of its edge, and the Task has the same for a person without an original.
- *A new file in B from the bytes in A* is rejected: the person would have the same file twice after both sharings end, which the map of copies is there to prevent.
- *Moving the file along* is rejected: what stays in A is unchanged, row by row.

Two sentences would have contradicted the rule and are changed with it: the bytes of a file's original, and the page of a person's or company's, are read in the personal tenant (`parts/files.ts`, `listPageOwnerIds`), so "never in P" holds for writing only; and the rows of the map stay for A's files that stay, not only for its people and companies.

## Touches (2026-12-28)

`sharedMailStore.ts` takes and writes the records of the kept mail of a moved project, and the fixtures of the move tests are in `testSupport/`. Of the open issues only sp-c3dd6585-716f-478e-a47c-313d4b248808 changes the store, and this one waits for it. Fixtures of other issues lie in `testSupport/` too; an edge between them would order work that has nothing in common, so epic sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b names it as an exception.

## The review rule about the third tenant (2026-12-28)

The implementer asked to let the exception in `backend/review-rules/rules.md` say that "all" tenants, not "both", belong to the owner of the transfer. No change: that sentence is the one before the corrections of sp-929bcb78-87d6-4d43-9da6-a271f6aca09d. The integration branch has since said that the function takes every tenant from the transfer it locks, holds the person's right in each under lock, and may work in "their personal tenant and two spaces they both own". The proposed sentence would drop the lock and the right from the rule, and is wrong for an editor who moves an item in. A branch that still has the old sentence takes the one of the base.

## Exact changes

In `issues/items/sp-de1fcaa0-ba73-474f-9c17-0a2ffb23a92e.md`:

- ````` those of A's people and companies stay as they are. ````` became ````` those of A's people and companies, and of its files that stay, stay as they are. `````
- ````` read in A and written for B, never in P. The request is answered with 202, and the item stays in A for everybody while it waits. ````` became ````` read in A and written for B. For a new copy that B gets from an original, the bytes of the file's original, and the page of the person's or company's original, are read in P; nothing is written there. The request is answered with 202, and the item stays in A for everybody while it waits. A copy of a file in A that stays there, because something that stays uses it, is treated as a person is: B takes its copy of the same original, or a new one made from the original. A file that stays and has no original does not go along; the link stays with the person who moves the item as a pointer. sp-c3dd6585-716f-478e-a47c-313d4b248808 has the same two cases on the way out. `````
- ````` - A socket that opens the page of the moved task at its old document in A ````` became ````` - A file copied into A is used by the task that moves and by one that stays: the staying task has it in A as before, and the moved one has B's copy of the same original, once with a copy already in B and once without. A file uploaded in A and used by both stays in A, no row of B names it, and the owner sees the link.⏎- A socket that opens the page of the moved task at its old document in A `````
- ````` - backend/packages/data/src/semp/ (`sempSpaceHandoffsStore.ts`, re-keyed from A to B) ````` became ````` - backend/packages/data/src/semp/ (`sempSpaceHandoffsStore.ts`, re-keyed from A to B)⏎- backend/packages/data/src/mail/sharedMail/sharedMailStore.ts (the records of the kept mail of a moved project, taken in A and written in B)⏎- backend/packages/data/src/testSupport/ (fixtures of the move tests) `````

In `issues/items/sp-c3dd6585-716f-478e-a47c-313d4b248808.md`:

- ````` **People and companies.** One that has no original does not go along, and its link stays with the person who moves the item as a pointer. ````` became ````` **People and companies.** One that has no original does not go along, and its link stays with the person who moves the item as a pointer. A file that stays in the space, because something that stays uses it, is treated in the same way: the item is linked to its original, or, when it has none, a pointer stays. `````

In `issues/items/sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b.md`:

- ````` to which such issues add lines of their own, and for the documents of `docs/architecture/` ````` became ````` to which such issues add lines of their own, for `backend/packages/data/src/testSupport/`, where sp-de1fcaa0-ba73-474f-9c17-0a2ffb23a92e (14/14) adds fixtures of its own, and for the documents of `docs/architecture/` `````

## The numbers of the dry run, the helpers and the pages (2026-12-28)

Question: three sentences do not fit the way between as #2674 builds it. Agreed by the controller.

- **The dry run says 0 for `lockedEvents` and `connectedCalendarEvents` on this way too** (chosen), for the move locks and connects no event anew. *Counting the events that are locked already* is rejected: the sentence a client shows would announce a change that does not happen.
- **The composer may use the helpers of the return** (chosen), not those of the share alone. *Only those of the share* is rejected: the return has helpers that write into a tenant that is not empty, as B is, and they would be written a second time.
- **The documents of pages are written by the move** (chosen), as on the way out; only what a document left in B lacks is prepared. *Preparing every page* is rejected: it would be a second way to do what the way out does already.

Exact changes in the record:

- ````` with which the parts of the share write a space (`parts/`: items, series, views, personal values, edges, places of tasks, value links, files, pages, events, meetings by mail, recordings, habits, agent), and exports ````` became ````` with which the return and the parts of the share write a tenant, and exports `````
- ````` **Files and pages** are prepared before the transaction, read in A and written for B. ````` became ````` **Files** are prepared before the transaction, read in A and written for B, and so is what a document left in B lacks of its page; the documents of the other pages are written by the move, as on the way out. `````

In `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-client-contract.md`, section 6:

- ````` For a move out of a shared project into the personal tenant `lockedEvents` ````` became ````` For a move out of a shared project, into the personal tenant or into another shared project, `lockedEvents` `````

## A new copy has no offer (2026-12-28)

Question: does the way between write `offer` for a new copy in B? Agreed by the controller.

- **It stays empty, as for a share** (chosen): `offer` holds a write that is not finished yet, and this copy is written whole in one transaction.
- *Writing it* is rejected: it would announce a write that nobody finishes.

Exact change:

- ````` Here the new copies for B get their ids, are read from the originals, and their `base` and `offer` are written. ````` became ````` Here the new copies for B get their ids, are read from the originals, and their `base` is written; `offer` stays empty, as for a share. `````

## How the tables of the take are compared (2026-12-28)

Question: how does a test prove that B's step writes every table that is taken? Agreed by the controller.

- **A list of the tables, and a move of a full project that compares those it fills** (chosen). The list has each table with whether B's step writes it and why not, so a new one is noticed; the move names the tables it does not fill, whose inserts are the ones of the return with its own tests.
- *A comparison worked out from the classes alone* is rejected: a class says what happens to a table, not which statement writes it.
- *A project that fills every table* is rejected: it would test the inserts of the return a second time.

Exact changes:

- ````` A test compares the tables the take of a set reads or deletes with those B's step writes, on the classes of the parts (`transferTables.ts`). A table that is taken and not written fails it, unless it is listed there with a reason. ````` became ````` A test lists every table a take of a set can touch by the classes of the parts (`transferTables.ts`) with whether B's step writes it and why not; a move of a full project compares the rows and statements of the tables it fills, and names those it does not fill, whose inserts are the ones of the return with its own tests. A new table of the take fails the test until it is listed. `````
- ````` - A table added to the take and not to B's step fails the comparison of the tables, and so does a table of the personal tenant that names a space and is not in the list of P's step. ````` became ````` - A table added to the take fails the test of the tables until it is listed with whether B's step writes it and why not, and a table of the personal tenant that names a space fails the second test until it is in the list of P's step. The move of a full project compares the rows and statements of the tables it fills and names the others. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.

Actor of *The numbers of the dry run, the helpers and the pages*: the same, 2026-12-28.

Actor of *A new copy has no offer*: the same, 2026-12-28.

Actor of *How the tables of the take are compared*: the same, 2026-12-28.
