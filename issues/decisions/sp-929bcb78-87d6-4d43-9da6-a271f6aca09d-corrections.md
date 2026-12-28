# Corrections to sp-929bcb78-87d6-4d43-9da6-a271f6aca09d (moving one item between two tenants of a person)

## One transaction, each tenant entered once (2026-12-28)

Question: how does the move of a single item go through `moveBetweenOwnTenants`, which knows the personal tenant and the space of one owner, when the person may be an editor of the space, or the item goes from one space to another and what the person keeps about it lies in a third tenant? Worked out by the planner (thr_nam7n4fs9r), agreed by the controller, compared with the code here.

- **One transaction that enters the source, then between two spaces the personal tenant, then the target, each once** (chosen). *Two transactions, out of the first space and into the second* is rejected: when a sharing ends between them, the parked rows are deleted or a person comes back twice, and the item is in the personal tenant for a moment. *The personal rows in a transaction of their own afterwards* is rejected for the same reason. *Entering a tenant again* is rejected: work left for the end of a half would run in the scope of another.
- **All tenants come from the locked row of the transfer**, in columns of their own for this direction (chosen). *The caller names them* is rejected: the helper would then move rows between any two tenants.
- **The right of the person is read under lock before the first tenant is entered**, in the order transfer, account, tenant rows, memberships, as the helper does today. The record said "in the half that writes there", which would be a second order of the same locks; it is corrected.
- **The review rule names the direction `item`** in its one exception for a transaction over several tenants and says that any other use is critical. *No change of the rule* is rejected: it says that both tenants belong to the owner of the transfer, which an editor who moves an item in is not. `docs/architecture/tenancy-and-security.md` allowed only the move of a project, so a reviewer would have had two answers; it permits the direction `item` now, and so does *One write path* of `docs/architecture/data-model-and-writes.md` for the choke point. *Leave the documents to this issue* is rejected for that reason. *Say in them that the code does not have it yet* is rejected: `docs/architecture/README.md` wants rules there and no state of the work, so both say what is permitted, and this record says that nothing uses it before this issue. `.bb/skills/state-writes/SKILL.md` §1 lists the same exceptions and permits the move with them. What the function does for an item is written there by this issue, whose Task and *Touches* name the passages.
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
- As the last item of the Task was added ````` - `docs/architecture/data-model-and-writes.md`, *One write path*, which permits the writer that moves a project to move a single item too: how it does. `````, and in *Touches* ````` *Scope API*, the paragraph on the transaction) ````` became ````` *Scope API*, the paragraph on the transaction), docs/architecture/data-model-and-writes.md (*One write path*) `````

Two sentences of the review rule, agreed by the controller after the review of the pull request:

- **A return run again.** `lockMovableTransfer` accepts a return in `settling` or `done` while its space is `deleting` and checks no membership, for every membership has ended. The rule says so, and what still holds: the space comes from the locked row, whose tenants nothing changes, and the personal tenant is compared with the one of the locked account before that branch. *No word of it* is rejected: the rule would call the code of today critical.
- **The choke point.** Its exception for the move of a project names the move of a single item, through the same module and the same function. *No word of it* is rejected: one rule would allow the move and the other report it.

Exact changes in `backend/review-rules/rules.md`:

- `````   (`packages/data/src/projectTransfer/`), which takes whole rows from one tenant to the⏎  other. In ````` became `````   (`packages/data/src/projectTransfer/`), which takes whole rows from one tenant to the⏎  other, and the move of a single item through the same module and `moveBetweenOwnTenants`. In `````
- `````   personal tenant and two spaces they both own. Any other use of it is critical. Outside tests and `testSupport/`, it and `db/pool.ts` are the⏎  only code ````` became `````   personal tenant and two spaces they both own. A return that has moved already, run again⏎  for rows that came late while the space is `deleting`, has no membership left to hold⏎  there; the space is still the one its locked transfer names and the personal tenant its⏎  owner's. Any other use of it is critical. Outside tests and `testSupport/`, it and⏎  `db/pool.ts` are the only code `````

## Split into the way in and the ways out and between (2026-12-28)

The way between was split off sp-c3dd6585-716f-478e-a47c-313d4b248808 later that day: `issues/decisions/sp-c3dd6585-716f-478e-a47c-313d4b248808-corrections.md`. What this section says of it there holds for sp-de1fcaa0-ba73-474f-9c17-0a2ffb23a92e now.

Question: the issue has two machineries, one like the sharing of a project and one like its return, but for a few items out of a space that lives on. Does one pull request do both? Worked out by the planner (thr_nam7n4fs9r), ordered by the controller, compared with the text above here.

- **Two issues, one after the other** (chosen). This one keeps the way into a shared project, the route, the dry run, the direction `item` with its columns, `item_move_failed` and every refusal. sp-c3dd6585-716f-478e-a47c-313d4b248808 (13/13) does the ways out and between two shared projects of one owner. Between the two merges the owner is answered `409 item_not_shareable` with `reason: null`, which the clients already say as a move that is not possible. *One issue* is rejected: too large for one review, and the way in waits for the harder half. *A way out and a way between of their own* is rejected: both take a set out of a space with the same functions.
- **The review rule stays as it is** with both ways, for it says what the transaction may do, not which issue builds it.
- Where the section above adds the step in between, the locks of two spaces, the way out of a space and the criteria on them to this issue, they stand in sp-c3dd6585-716f-478e-a47c-313d4b248808 now. This one enters two tenants, the personal one first.

Where the criteria went. In both, each for its own way: the subproject moved out and the project moved in; the planted strings; the health records; the event that stands in the way; the move that failed; the tests that stop the move, the foreign tenant and the log of statements; the task changed offline. Here alone: the editor's task with everything, the task from a mail conversation and from an Inbox card, the two meetings of an editor, the refusals by right. In sp-c3dd6585-716f-478e-a47c-313d4b248808 alone: the owner's items moved out, also with `null`; A to B with either end first; a member who writes while the item moves out. New here: the refusal until the other lands. New there: what stays in the project is unchanged; the way between two projects with its dry run; that no way answers with that refusal any more.

`Blocked by`: sp-3208b86f-a02f-449e-9f38-2e79493f2ca1 (13/07) and sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d (13/08) wait for both. sp-e041f496-0481-4f23-9964-e2b9ced3bb7f (13/04) waits for this one alone, for no tool of Semp moves an item between tenants. The epic and sections 3 and 6 of `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-client-contract.md` name both. Closed records that name this issue for a move out (sp-09838d58-02a7-4449-ae5b-3ebc3f79698d, step 6) mean sp-c3dd6585-716f-478e-a47c-313d4b248808.

## The feed of an editor's event, and the suggestion of a thread (2026-12-28)

Question: the issue lets an editor move an event in, and two files this needs are not in *Touches*. Does the issue change them? Agreed by the controller, compared with the base and with the branch of #2662.

- **The refresh runs for the owner or editor whose row it is** (chosen). On the base `readOwner` in `calendar/sharedCompanionJob.ts` finds the owner of the space alone, for only a shared project brought such events until now. An event of a subscribed calendar that an editor moves in has its `shared_companion_events` row in the editor's personal tenant, so its refresh would be dropped and the event would stop following its feed. *Leaving it to an issue of its own* is rejected: between the two merges such an event is wrong without a word. *Refusing the event of a subscribed calendar to an editor* is rejected: the move takes every event of the person. A member who may only read writes nothing: their event rests as it is until they may write again. Leaving the space and handing it over end the refresh as before.
- **`suggestedProject` never crosses** (chosen). sp-41f3c6c4-a290-4515-abc1-f8bf775523ed seeds it as JSON with the id of a project and a tenant, and `projectTransferTables.test.ts` asks for a class of each such property. It is a hint to one person, and the copy of a thread in a space is made without it. *Carrying it into the space* is rejected: it would show the members the id of another project and tenant of that person. *Leaving the class out* is rejected: the test fails.
- *Subscribed events* in `docs/architecture/domain-calendar-tasks-and-media.md` names the owner's rows alone and is corrected with the code.

Exact changes:

- ````` that member's Invitations item stays theirs. Mail of the item follows as ````` became ````` that member's Invitations item stays theirs. The refresh of the page of a subscribed calendar's event (`calendar/sharedCompanionJob.ts`) runs for the owner or editor whose `shared_companion_events` row it is, so an event that an editor moved in keeps following its feed. Mail of the item follows as `````
- ````` A mail thread itself is added and taken out by its own routes (sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200). ````` became ````` A mail thread itself is added and taken out by its own routes (sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200). `suggestedProject` of a thread (sp-41f3c6c4-a290-4515-abc1-f8bf775523ed) is a hint to one person about their own thread and never crosses; `TRANSFER_PROPERTIES` says so. `````
- ````` `transferSteps.ts`, `transferJob.ts`, `parts/eventMail.ts` ````` became ````` `transferSteps.ts`, `transferJob.ts`, `transferTables.ts`, `parts/eventMail.ts` `````
- ````` `parts/eventsReturn.ts`, tests) ````` became ````` `parts/eventsReturn.ts`, tests)⏎- backend/packages/data/src/calendar/sharedCompanionJob.ts `````
- ````` data-model-and-writes.md (*One write path*)⏎⏎## Scope ````` became ````` data-model-and-writes.md (*One write path*), docs/architecture/domain-calendar-tasks-and-media.md (*Subscribed events*)⏎⏎## Scope `````
- ````` and the editor's Invitations item is unchanged. ````` became ````` and the editor's Invitations item is unchanged.⏎- An editor moves an event of a calendar they subscribe to in: after its feed changes the event, every member reads the change in the shared project. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.

Actor of *The feed of an editor's event, and the suggestion of a thread*: the same, 2026-12-28.
