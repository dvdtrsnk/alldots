# Handover: a project moves into its space in one transaction

Repository-Issue: sp-6ba8b9a9-92b6-4773-9fdb-4be2ed46ddca

## Delivered behavior

- **The move** `projectTransfer/shareMove.ts`, registered as the `move` step of a share: a project with its subprojects,
  tasks, series, inline databases and copies of its people and companies goes into its hidden space in one transaction,
  with ids, versions, times and create keys. The space becomes `active`, the transfer `settling` with `attempts` 0, and the
  first settle step (`queueSearchAfterShare`) queues the search work of both sides.
- **`moveBetweenOwnTenants(pool, transferId, { readHalf, writeHalf })`**: the one place beside `db/pool.ts` that sets
  `app.tenant_id`, once. System scope only; checks transfer, owner, account and tenants under its lock; `lock_timeout` 5 s.
- **Classification** `transferTables.ts`, gathered from `parts/*.ts` and compared with the catalog and `CORE_TASK_NAMES` by
  `projectTransferTables.test.ts` and again by the move before it writes.
- **People and companies** are copied with every value, the companies of a copied person too, with the edges between the
  copies; of the owner's own person only the name. `project_transfer_copies.base` is `items.properties` as the copy got it.
  People and Companies are schema-locked, so there are no columns of a person's own to copy, only options.
- **Tables** (all in the owner's tenant): `personal_space_links` (pointers), `project_transfer_copies`,
  `project_transfer_parked_rows`, `moved_create_keys`.
- **Holds**: a writer that stores an item's id without a foreign key takes the item with `itemsStore.holdItems` (views, a
  task's trail, a new day of a series, an Inbox card's `referencedItemIds`).
- **Series**: the advance, the skip and the nightly close pass over `skipped_dates`, so a day whose task is in the other
  tenant is not stored twice. A series started again begins without the skipped dates of its predecessor.
- **System check** `projectTransfers`: `process_stale` while a transfer settles with ten or more attempts.
- Measured on 5,000 items on a loaded machine: 0.9 to 1.6 s with the locks held, about 210 statements.

## Notes for dependants

- **A part** implements `TransferPart` (`parts/part.ts`): `related` adds to the set, `take` reads and deletes in the source
  and returns the insert for the target, `classes` holds tables, columns, keys and queue tasks. A stub is `refusingPart`;
  replace it in the part's own file and turn `refused` and `part` into a real class.
- `lockProject` locks in this order: purge lock, Inbox cards, columns of inline databases, items, `databases`, both tree
  locks (shared), edges; then it reads the set and the cards again. A part that locks more rows does it in `take`, after these.
- No hook runs and no choke point write is made. What a hook would derive has to be queued or copied by the part.
- **03 (the way back)** has to undo: the hidden database that keeps trashed rows of an inline database (copy kind
  `database`); copied ids in view configurations; parked rows of `task_recurrence` (`{series_id, skipped_dates}` to take out
  again, and the reminders of a template), `items` (`tags`, the trail in `sinceTime`), `view_items`, `views` (creator,
  full configuration), rollup dependencies, columns, relations, edges and grants; the substitute relation of a column whose
  pair moved; the root edge a task got because it had no other place (`parts/edges.ts#placeTasks`); pointers of other shares
  that name an item of this space.
- **04**: the notes page of a copied person or company is not copied yet, and does not refuse the project.
- **05**: `parts/items.ts` drops every `computed`; keys that may cross belong into `computed` of the part's classes and have to be
  kept there. The records of a bound event
  (`bound_event_sync_records`, new with 10/36) are classified as refused with the other binding tables. Create keys such as `transcript-action-item:<id>:<n>` cross as they are.
- **06**: guidance, heartbeats, MCP grants and drift findings do not hold their project yet; `parts/agent.ts` names the writers.
- **07**: the reset is in `sync_changes` and the catch-up answers `reset`; its live NOTIFY is dropped by the sync server with a
  warning until the frame exists. `moved_create_keys` is written and read by nobody.
- **08**: `readProjectSet` is what the preview reads; `project_not_shareable` carries `details.part`. `deleteSpace` has no check
  for a project space.
- Test helpers: `testSupport/projectMoveFixtures.ts` (a full project with foreign twins and planted strings),
  `testSupport/tenantSnapshot.ts`, `testSupport/lostConnection.ts` (a connection that stops at a statement).

## Known limits

- Edge writes of subtasks and subprojects, and the start of another share by the same person, wait for the length of the move.
  A cycle with such a writer ends as a deadlock and is retried.
- A write whose item left during its transaction is refused at its commit with 409.
- An archived inline database stays with the owner; restored later, its parent is in the space.
- The `count` of a floating series counts the stored days of its own side only, so a split series runs longer.
- A one-sided column of a database that stays, onto an inline database that moved, stays and is empty.
- `lastContact` of a copy can be set to an earlier day by the recompute of the space until 11/10 (sp-0c5ac93c).
- Copies of people are not in the index that matches mail addresses.
- A pending conversion of a column makes the attempts fail instead of refusing the project with a reason.
- A connected device learns of the move at its next catch-up. A catch-up reads 30 s before its cursor again, so a move that
  held its transaction open for longer could be missed by a device that caught up meanwhile.
