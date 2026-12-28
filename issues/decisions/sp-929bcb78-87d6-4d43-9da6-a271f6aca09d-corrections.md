# Corrections to sp-929bcb78-87d6-4d43-9da6-a271f6aca09d (moving one item between two tenants of a person)

## One transaction, each tenant entered once (2026-12-28)

Question: how does the move of a single item go through `moveBetweenOwnTenants`, which knows the personal tenant and the space of one owner, when the person may be an editor of the space, or the item goes from one space to another and what the person keeps about it lies in a third tenant? Worked out by the planner (thr_nam7n4fs9r), agreed by the controller, compared with the code here.

- **One transaction that enters the source, then between two spaces the personal tenant, then the target, each once** (chosen). *Two transactions, out of the first space and into the second* is rejected: when a sharing ends between them, the parked rows are deleted or a person comes back twice, and the item is in the personal tenant for a moment. *The personal rows in a transaction of their own afterwards* is rejected for the same reason. *Entering a tenant again* is rejected: work left for the end of a half would run in the scope of another.
- **All tenants come from the locked row of the transfer**, in columns of their own for this direction (chosen). *The caller names them* is rejected: the helper would then move rows between any two tenants.
- **The right of the person is read under lock before the first tenant is entered**, in the order transfer, account, tenant rows, memberships, as the helper does today. The record said "in the half that writes there", which would be a second order of the same locks; it is corrected.
- **The review rule names the direction `item`** in its one exception for a transaction over several tenants and says that any other use is critical. *No change of the rule* is rejected: it says that both tenants belong to the owner of the transfer, which an editor who moves an item in is not. `docs/architecture/tenancy-and-security.md` allowed only the move of a project, so a reviewer would have had two answers; it permits the direction `item` now, and so does *One write path* of `docs/architecture/data-model-and-writes.md` for the choke point. *Leave the documents to this issue* is rejected for that reason. *Say in them that the code does not have it yet* is rejected: `docs/architecture/README.md` wants rules there and no state of the work, so both say what is permitted, and this record says that nothing uses it before this issue. What the function does for an item is written there by this issue, whose Task and *Touches* name the passages.
- `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-project-transfer.md`, section 2, says that the helper takes one function per half and switches once. That stays true of a project; for a single item between two spaces the three steps of the record replace it.
- `locateMovedItem.ts` joins *Touches*: it finds where a person's items went by the space of their transfers alone.

Exact changes in `issues/items/sp-929bcb78-87d6-4d43-9da6-a271f6aca09d.md`:

- After the item that begins with ````` - The move is a transfer (`project_transfers` with the direction `item`, ````` these were added:
  - `````   - The transaction enters each tenant once: the source, then, between two spaces, the personal tenant of the person, then the target. The step in between writes only what the person's tenant keeps about the item (map of copies, parked rows, pointers), never the item itself. It is in the same transaction, because the end of either sharing between two commits would delete the parked rows or bring a person back twice. `````
  - `````   - All tenants come from the row of the transfer. `project_transfers` gets `source_tenant_id` and `target_tenant_id`, set for the direction `item` alone and different from each other, and `target_project_id`; `space_tenant_id` is the space, between two spaces the target. Locks: the transfer, the person's account, the tenant rows of the spaces in the order of their ids, then the memberships. `````
  - `````   - Out of a space the move takes the tenant row and every membership as the return does, so nobody writes while the set is read and taken. It takes the rows of the set alone. Copies of people and companies stay in the space and are not folded; the item is linked to the originals. `````
  - `````   - A share or return that is under way for the source or the target refuses the request with `409 project_transfer_running`. Several items may be on their way at once, one transfer each. `````
  - `````   - What asks for the transfer of a project or of a space (its state, its last transfer, whether it is the space of a project) leaves the direction `item` out. What looks for every tenant a person's items went to, and what cancels transfers for a space that is deleted, counts source and target, whoever moves. `````
- ````` with the role above, read under lock in the half that writes there. ````` became ````` with the role above, read under lock before the first of them is entered. `````
- ````` `moveBetweenOwnTenants.ts`, `projectSet.ts`, ````` became ````` `moveBetweenOwnTenants.ts`, `locateMovedItem.ts`, `projectSet.ts`, `````
- ````` - The tests that stop the move and those for the foreign tenant run for this direction too. ````` became ````` - The tests that stop the move and those for the foreign tenant run for this direction too. Between two spaces they stop after each of the three steps too: nothing has changed in any of the three tenants. A log of statements shows each tenant entered once. `````
- After it these were added:
  - ````` - The owner moves a task with a person, a private note and a link to their diary from A to B, then ends B, and in another run ends A first and then B: the owner has the task, the note and the link once and the person once. `````
  - ````` - A member of A writes to a task while the owner moves it out, both orders: the text is in the moved task, or the write is refused as for a moved item. `````

In `backend/review-rules/rules.md`:

- ````` `projectTransfer/moveBetweenOwnTenants.ts`, whose tenants both belong to the owner of⏎  the transfer it locks. ````` became the text that begins with ````` `projectTransfer/moveBetweenOwnTenants.ts`. It takes every tenant from the transfer it ````` and ends with ````` Any other use of it is critical. `````

The passages of the document, named after the review of the pull request. Exact changes in `issues/items/sp-929bcb78-87d6-4d43-9da6-a271f6aca09d.md`:

- ````` - `docs/architecture/tenancy-and-security.md`: the third direction of the one exception. ````` became ````` - `docs/architecture/tenancy-and-security.md`: the third direction of the one exception, which the document permits; in *Scope API* and in the paragraph on the transaction of `moveBetweenOwnTenants` what the function does for it: where the tenants come from, its checks, the three steps between two spaces and that no tenant is entered twice. `````
- ````` - docs/architecture/tenancy-and-security.md (the exception) ````` became ````` - docs/architecture/tenancy-and-security.md (the exception, *Scope API*, the paragraph on the transaction) `````
- As the last item of the Task was added ````` - `docs/architecture/data-model-and-writes.md`, *One write path*, which permits the writer that moves a project to move a single item too: how it does. `.bb/skills/state-writes/SKILL.md` §1 names that move beside the one of a project. `````, and in *Touches* ````` *Scope API*, the paragraph on the transaction) ````` became ````` *Scope API*, the paragraph on the transaction), docs/architecture/data-model-and-writes.md (*One write path*), .bb/skills/state-writes/SKILL.md (§1) `````

Two sentences of the review rule, agreed by the controller after the review of the pull request:

- **A return run again.** `lockMovableTransfer` accepts a return in `settling` or `done` while its space is `deleting` and checks no membership, for every membership has ended. The rule says so, and what still holds: the space comes from the locked row, whose tenants nothing changes, and the personal tenant is compared with the one of the locked account before that branch. *No word of it* is rejected: the rule would call the code of today critical.
- **The choke point.** Its exception for the move of a project names the move of a single item, through the same module and the same function. *No word of it* is rejected: one rule would allow the move and the other report it.

Exact changes in `backend/review-rules/rules.md`:

- `````   (`packages/data/src/projectTransfer/`), which takes whole rows from one tenant to the⏎  other. In ````` became `````   (`packages/data/src/projectTransfer/`), which takes whole rows from one tenant to the⏎  other, and the move of a single item through the same module and `moveBetweenOwnTenants`. In `````
- `````   personal tenant and two spaces they both own. Any other use of it is critical. Outside tests and `testSupport/`, it and `db/pool.ts` are the⏎  only code ````` became `````   personal tenant and two spaces they both own. A return that has moved already, run again⏎  for rows that came late while the space is `deleting`, has no membership left to hold⏎  there; the space is still the one its locked transfer names and the personal tenant its⏎  owner's. Any other use of it is critical. Outside tests and `testSupport/`, it and⏎  `db/pool.ts` are the only code `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
