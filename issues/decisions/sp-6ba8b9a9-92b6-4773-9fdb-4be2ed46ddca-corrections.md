# Decision: what the build of the move into a space corrects in its record

Question: thr_crg7pvhgqy built sp-6ba8b9a9-92b6-4773-9fdb-4be2ed46ddca (branch
`bb/shared-spaces-11-02-09-move-a-project-into-its-s-thr_crg7pvhgqy`, `131c414d7`) and collected eight points in which the record is
silent, too narrow or says something else than the code has to do. Are they true, do they lose anything of a person, and what do they
change in the way back (sp-b76a935d-a98e-49ac-8805-76eccab2315e) and in sp-80e30530-0b02-4807-9faf-954a102c7921? The points were read against
the code of that branch.

## 1. The lock order

The written order (purge lock, items, databases, task tree exclusive, project tree shared) deadlocks with every confirm of an Inbox card, which
locks its card before the items, and makes every completion and trash of a task of the person wait, because they take the task-tree lock in
shared mode. Options considered:

- *Keep it.* Rejected for these two reasons; the acceptance criterion on other work that does not wait would fail.
- *Take the tree locks and the edges before the items.* Rejected. `relation.set` holds the caller's item before it asks for the tree lock, and the
  trash of a task locks the items before the edges it removes. The cycle would only move to more frequent writers.
- ***Cards, columns, items, databases, trees (shared), edges, then read again.*** Chosen.

It has no cycle with a confirm, with a change of a definition or with a tree lock held in shared mode (a completion, a trash). A cycle remains
possible where a writer holds something later in the order and asks for an item: a new parent task or subproject (tree lock exclusive, then
the tasks), a cascade that locks a parent before a subtask with a smaller id, the removal of an edge a value link follows (edge, then items). PostgreSQL ends one
of the two; nothing of it is stored; `retryingTransientConflicts` repeats an API write and the job repeats the move. The project announcements
have the same rest today. The record says so instead of promising an order without cycles.

## 2. What stays and what is parked

Every `DELETE` and every changed value of the read half was followed to where it goes. The point's list lacks two
things the code already parks: an edge of a moved column between two items that stay, as a trashed row and a person, and a rollup that reads a
moved database over a relation that stays. With them nothing of a person is without a place. Not parked are values the server computes, search rows and `trashed_active_item_id`: it names the current task of a series
that is in the trash, and such a series does not move. A column of a person's own on a system database, which a space would not
have, cannot exist: their schema is locked (tried: `SchemaLockedError`). `task_habits` stays and finds its series again by `series_id`, which the
move does not change.

Options for the trashed rows of an inline database: *delete them* (rejected, they are the person's), *take them along* (rejected, the trash
is not shared), *leave the original database and copy the live one* (rejected, ids of the live one would change), **a hidden database for
them** (chosen).

## 3. The way back

The record of the return said one sentence about parked rows. It holds for a row that is only put back, and not for the kinds the move really
parks. Options considered:

- *Leave the rules to the implementer.* Rejected. Several of them can overwrite or lose what somebody did in the shared time.
- *Always restore the parked value.* Rejected: a view a member changed, a value typed over a link and reminders the owner changed would be undone
  without a word.
- **One rule per kind, which restores what was not touched and keeps what was.** Chosen; a table without a rule fails the round-trip test.

What needed a rule of its own: a parked link that comes back `on` would write over a value typed in the space; the parked reminders of a
series are older than what the owner set in the space, where a template holds none; a confirmed Inbox card says that its result is in a space that is
gone; a column whose pair stayed finds that pair with an empty
relation of its own; and nobody brought the rows of the hidden database back.

## 4. The live message of a reset

Options: *a frame `reset`* (rejected; the client contract, section 5, says there is none, and a client of today does not know it), *leave the
warning* (rejected, a connected device of the owner would learn of the move only at its next catch-up, and each move would log a warning as if
something was wrong), **the frame `spaces` in its place, written by sp-80e30530-0b02-4807-9faf-954a102c7921** (chosen; after `spaces` a client reads everything
again).

## Not changed

sp-934e82ab-8cce-41ce-bf16-b8a050c7ed08, sp-ed8198a2-9de2-4d91-a787-9ee3930f842a and sp-cf3964fa-aba2-405c-9e58-85e55a9a4423: no sentence of theirs contradicts the points. What is
copied of people and companies, pointers to mail and events that stay with the owner are decided elsewhere (thr_nam7n4fs9r) and left as they are.

## Exact changes

Line breaks inside a quote are written as `⏎`.

`issues/items/sp-6ba8b9a9-92b6-4773-9fdb-4be2ed46ddca.md`:

- ````` goes along as a skipped date of the series.⏎⏎### 4. ````` became ````` goes along as a skipped date of the series, and so does a stored day that stays because its own project is elsewhere. A stored day that moves while its series stays becomes a skipped date of the owner's series and is parked for the way back. The advance, the skip and the nightly close of a series pass over a skipped date, so none stores such a day a second time. The trashed rows of an inline database that moves stay in a hidden database with a copy of its plain columns (`project_transfer_copies`, kind `database`).⏎⏎A moved task left with neither a project nor a parent gets the project itself as its place.⏎⏎### 4. `````
- ````` purge lock, item rows of the set in id order `FOR UPDATE` (a weaker lock does not stop the writers of section 2), the `databases` rows of its inline databases likewise, task-tree lock, the project-tree lock in shared mode (`lockProjectTreeShared`: it stops a change of the tree, and with the item locks nothing more is needed; exclusive, every new task of the person in any project would wait), then the set again. When it differs from the locked one, everything rolls back and starts anew. ````` became ````` purge lock, the Inbox cards that name an item of the set in id order (a confirm locks its card before the items it writes), the columns of its inline databases (a change of a definition locks its column before the items), item rows of the set in id order `FOR UPDATE` (a weaker lock does not stop the writers of section 2), the `databases` rows of its inline databases likewise, the task-tree lock and the project-tree lock, both in shared mode (`lockTaskTreeShared`, `lockProjectTreeShared`: they stop a change of the trees, and with the item locks nothing more is needed; exclusive, every completion, every trash and every new task of the person in any project would wait), and last every edge that touches the set in id order (an edge is removed without a lock on an item). Then the set and the cards are read again. When they differ from what was locked, everything rolls back and starts anew.⏎⏎No order fits every writer: one that holds a tree lock exclusively, an edge or a parent task and then asks for an item of the set can wait for the move while the move waits for it. PostgreSQL then ends one of the two, which changes nothing; the job repeats the move, and an API write is repeated as after every deadlock. `````
- ````` sources of value links that stay, the `tags` of the projects, columns of inline databases that point to a database that stays, and grants on databases that stay go to ````` became ````` sources of value links that stay and value links left without a source, the `tags` of the projects, columns of inline databases that point to a database that stays with their relations, every edge of a moved column between two items that stay (of a trashed row, for one), rollups over a relation or a database that is on the other side afterwards and the configuration of a moved view that names such a column or an item that stays, the creator of a view on either side when it is on the other one, memberships of moved items in hand-picked views, every grant that has only one of its two ends in the set, the part of a task's trail that names an event that stays, the reminders in the template of a series, and the skipped dates section 3 adds to a series that stays go to `````
- ````` or, when open, are closed as `projectShared`. ````` became ````` or, when open, are closed as `projectShared`. A card closed so can be reopened like every rejected one and is then `invalid`. A confirmed card whose result moved refuses to be undone (409), as after any change of the result. A column of a database that stays whose paired column moves goes on with an empty relation of its own, because a relation definition is deleted with either column. `````
- ````` One reset row in `sync_changes`, jobs for reminders, rollups and the days of tasks in the space. ````` became ````` One reset row in `sync_changes`, jobs for reminders, rollups and the days of tasks in the space. The reset is in the catch-up of both tenants at once: a catch-up that reads the row answers `reset`. Until sp-80e30530-0b02-4807-9faf-954a102c7921 gives the live message its handling, the sync server drops its NOTIFY with a warning, so a connected device learns of the move at its next catch-up. `````
- ````` `docs/architecture/transactions-and-side-effects.md`: the lock order of the move. `backend/ ````` became ````` `docs/architecture/transactions-and-side-effects.md`: the lock order of the move. `docs/architecture/edges-io-and-errors.md` (*Catch-up after a reconnect*): the logged reset. `docs/architecture/domain-calendar-tasks-and-media.md`: skipped dates and the event a trail names. `docs/architecture/agents-approvals-and-ai.md` (*Card locks and invalidation*): the cards the move settles. `backend/ `````
- ````` (`moveBetweenOwnTenants.ts`, `transferTables.ts`, ````` became ````` (`moveBetweenOwnTenants.ts`, `shareMove.ts`, `movedRows.ts`, `systemSchema.ts`, `transferStore.ts`, `transferJob.ts`, `transferTables.ts`, `````
- ````` (`emails` of a space's People), backend/packages/data/src/seed/seedEmailModule.ts⏎- backend/packages/data/src/tenancy/{spaceExportTables,tenantExportJob}.ts, backend/packages/data/src/index.ts⏎- backend/packages/data/src/inbox/proposalReferenceInvalidation.ts ````` became ````` (`emails` of a space's People)⏎- backend/packages/data/src/tenancy/{spaceExportTables,spaceProfilesStore,membershipsStore}.ts, backend/packages/data/src/index.ts⏎- backend/packages/data/src/inbox/{proposalReferenceInvalidation,inboxTickAction,proposalSpaceFit}.ts, backend/packages/data/src/inbox/i18n/{en,cs}.json (the reason `projectShared`), backend/packages/data/src/domainWriteHooks.ts (a card holds the items it names)⏎- backend/packages/data/src/views/filterConditionItem.ts (which item a condition names)⏎- backend/packages/data/src/sync/syncChangeLog.ts, backend/packages/shared/src/{realtimeChannel,index}.ts, backend/packages/realtime/src/pgNotifyPublisher.ts (the reset row and the channel's name) `````
- ````` observabilityCheckSystem.ts and its test⏎- backend/review-rules/rules.md⏎- docs/architecture/{tenancy-and-security,data-model-and-writes,transactions-and-side-effects}.md ````` became ````` observabilityCheckSystem.ts and its test⏎- backend/packages/data/src/testSupport/, backend/services/alldots-api/src/__tests__/tenantIsolationJobs.test.ts, .github/scripts/write-safety-baseline.json (new entries only for a statement of `projectTransfer/` or of a test fixture whose rows are counted elsewhere, as those of `takeRows` against the insert, or for which no row is a right result: search rows, an option the space already has, older pointers, views without such a creator, rollup values and trashed rows; no connection that leaks)⏎- backend/review-rules/rules.md⏎- docs/architecture/{tenancy-and-security,data-model-and-writes,transactions-and-side-effects,edges-io-and-errors,domain-calendar-tasks-and-media,agents-approvals-and-ai}.md `````
- ````` the Inbox cards that name a moved item and the log. ````` became ````` the Inbox cards that name a moved item, the hidden database that keeps trashed rows, a column of a database that stays whose paired column moved, the skipped dates of a series that stays and the log. `````
- ````` each with the final values in the space or a refusal, never a lost confirmed write: ````` became ````` each with the final values in the space or a refusal, never a lost confirmed write (a refusal can be the foreign key's at the writer's commit: `23503`, HTTP 409): `````
- ````` a change of a side row (`task_recurrence`) just before its delete. ````` became ````` a change of a side row (`task_recurrence`) just before its delete, a removal of an edge, a new Inbox card that names the project. `````

`issues/items/sp-b76a935d-a98e-49ac-8805-76eccab2315e.md`:

- ````` 3. **Parked rows** return when what they name still exists; a newer row with the same key wins. ````` became ````` 3. **Parked rows** return when what they name still exists; a newer row with the same key wins, and what does not return is counted (point 9). Every table of `parkedRowsStore.ts` has its rule here:⏎   - *Values.* A project gets its areas that still exist. An entry of a task's trail, found by its time and kind, gets its event again; entries added in the space stay.⏎   - *Columns.* A parked column of an inline database returns with its relation. A rollup returns with the relation or the database it reads, also one in a database that stayed. A parked edge returns once its relation, parked or moved, and both its ends are there, so after the trashed rows below. The column it was paired with gives up the empty relation it got and is paired again. When only that column is gone, the parked one returns unpaired; when the database it points to is gone, it does not return.⏎   - *Views.* Ids in a configuration are mapped back like every id. When the result is what the move had made of the parked configuration, the parked one returns; an item it names counts as moved when it came back with the project, or when it is gone and the present configuration still names it. A configuration changed in the space stays as it is. The creator and the memberships in hand-picked views return in both cases.⏎   - *Series.* A parked skipped date leaves its series when the task of that day comes back live; otherwise it stays skipped. Dates skipped in the space because their stored task stayed remain skipped; that task stands for its day. The template of every series, also of one made in the space, takes the owner's present reminders of its current task, as a change of the current task does in a personal tenant; the parked ones return only to a series whose current task is not live.⏎   - *Value links.* A parked link returns with its sources. It is `on` only when the item's value is still what the sources give, and otherwise `broken` by the user, so it overwrites nothing that was typed meanwhile.⏎   - *Trashed rows of an inline database.* Every row in the hidden database (`project_transfer_copies`, kind `database`), also one restored meanwhile, goes back to the original one with its create key, and the hidden one is deleted. When the original was deleted for good in the space, the hidden one stays as a database of its own, on no page, with `overview_hidden` false, so the overview of databases lists it under its name.⏎   - *Origins, mail signals, grants* return as they were.⏎   - *Inbox cards* are not parked but changed by the move: a result that names this space loses its `spaceId`, so the card opens the item again. A card closed as `projectShared` stays closed and can be reopened.⏎⏎   Rollups, and the day of a task whose event is linked again, are computed anew by jobs of the same commit. `````
- ````` `transferSteps.ts`, `parts/items.ts`, tests) ````` became ````` `transferSteps.ts`, `parkedRowsStore.ts`, `copiesStore.ts`, `personalSpaceLinksStore.ts`, `parts/`, tests) `````
- ````` with no row doubled. ````` became ````` with no row doubled.⏎- **Every kind of parked row returns.** The full fixture of sp-6ba8b9a9-92b6-4773-9fdb-4be2ed46ddca with a row for every table of `parkedRowsStore.ts` (that fixture has none for a parked edge and a membership in a hand-picked view), is shared and ended with nothing changed between. Every table of the owner's tenant is then what it was, but for versions and times, the log, jobs and search rows, the cards closed as `projectShared`, the dates point 3 leaves skipped and the project given to a task that had no place. A table that can be parked and is not in the comparison fails the test.⏎- A confirmed Inbox card whose result moved opens it after the return.⏎- With changes between: a value typed in the space over one whose link was parked stays, a view changed in the space keeps the change, a series has the owner's present reminders, and a trashed row of an inline database that was restored meanwhile is in its database again, like one that stayed in the trash.⏎- When a member deleted the inline database for good in the space, the owner's overview of databases lists the kept one after the return, with a row restored meanwhile in it and the others in the trash, from where each can be restored. `````

`issues/items/sp-80e30530-0b02-4807-9faf-954a102c7921.md`:

- ````` and with it that everything is to be read again (the reset row of the log has no frame of its own), on a sharing, ````` became ````` and with it that everything is to be read again, on a sharing, `````
- ````` a change of role and an end. ````` became ````` a change of role and an end.⏎⏎The reset row of the log has no frame of its own. Its live message is `{ "type": "reset" }` on the channel of the ordinary invalidations (`publishSyncReset`, `packages/data/src/sync/syncChangeLog.ts`), which the sync server drops with a warning until this issue. From here on the server knows it and sends every socket that follows the tenant the frame `spaces` in its place, without a warning. A client never sees a frame `reset`. `````
- ````` and its unsent update, sent again to the new address, is stored. ````` became ````` and its unsent update, sent again to the new address, is stored.⏎- A connected device of the owner gets the frame `spaces` when a move commits, in both directions, no socket gets a frame `reset`, and the sync server logs no warning about it. `````

`issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-project-transfer.md`:

- ````` A cancelled day of a series goes along as an exception date. ````` became ````` A cancelled day of a series goes along as an exception date,⏎  and so does a stored day that stays because its own project is elsewhere; a stored day that moves without its series becomes a skipped date⏎  of the owner's series. The trashed rows of an inline database stay in a hidden database with its plain columns, since a row⏎  cannot be without one. `````
- ````` are parked in the owner's tenant, from a closed list of tables with typed readers. ````` became ````` are parked in the owner's tenant, from a closed list of tables with typed readers. So is⏎  the part of a row that names something on the other side: a condition of a view, an event in a task's trail, a relation of an inline⏎  database to one that stays. `````
- ````` parked rows are put back where their other end still exists. ````` became ````` parked rows are put back where their other end still exists⏎  and nothing that was changed in the shared time is overwritten by them. `````
- ````` and the job tries again.⏎⏎## 3. ````` became ````` and the job tries again.⏎- The Inbox cards that name an item and the columns of the inline databases are locked before the items, the tree locks (shared) and the⏎  edges after them. That is the order most writers use; for the others the rule above holds, and the writer is repeated by the API.⏎⏎## 3. `````
- ````` - Another member's name at a change or a task is lost with the return. ````` became ````` - Another member's name at a change or a task is lost with the return.⏎- A view that was changed in the shared time keeps the change and not the conditions it lost on the way into the space. A stored day of a series⏎  that had neither a project nor a parent keeps the project it was given. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
