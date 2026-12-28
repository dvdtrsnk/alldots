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

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
