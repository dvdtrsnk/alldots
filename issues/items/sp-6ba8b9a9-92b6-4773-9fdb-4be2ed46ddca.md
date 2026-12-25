---
schemaVersion: 1
id: "sp-6ba8b9a9-92b6-4773-9fdb-4be2ed46ddca"
title: "[shared-spaces-11 02/09] Move a project into its space in one transaction"
kind: "implementation"
state: "open"
stateReason: null
labels: ["spec:approved"]
parent: "sp-5c245428-a287-4510-a69a-8b09b356ad28"
assignees: []
milestone: null
createdAt: "2026-12-25T08:59:48.114Z"
updatedAt: "2026-12-25T12:13:41.596Z"
closedAt: null
source: null
approval: {"specSha256":"7a7343d805e919c528c37a94681ed2cf95a7c8ebbc9c78e881e375fb4eab4da0","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-25T12:13:41.596Z"}
resolution: null
---
**Blocked by:** sp-5d51c99c-ced5-4ecb-b910-0a318cf3c165, sp-79abbc6b-da28-4115-9b39-5650078a8969

## Context

Second issue of epic sp-5c245428-a287-4510-a69a-8b09b356ad28 and its core. sp-5d51c99c-ced5-4ecb-b910-0a318cf3c165 makes a hidden space and a job with steps. This issue moves the project into that space in one transaction: the items with their relations, series, schemas and personal values. The way back is issue 03; files and pages, events and recordings, and the agent are parts of their own (04, 05, 06) that plug into what this issue builds. Until they are there, a project with such content is refused.

Decision with its reasons and measurements: `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-project-transfer.md`, sections 1 to 3. In short: `items.id` is the primary key of the whole installation, so an item is in one tenant or in the other. Row-level security refuses a change of `tenant_id`. The move therefore deletes the rows in the source and inserts them, with their ids, in the target, in one transaction of the ordinary role `alldots_data` with the tenant switched once in between.

Paths are under `backend/packages/data/src/` unless they start with `backend/` or `docs/`.

## Task

### 1. One transaction, two halves

`projectTransfer/moveBetweenOwnTenants.ts` exports one function: `moveBetweenOwnTenants(pool, transferId, { readHalf, writeHalf })`.

- It runs in a system scope only, never inside a tenant, a managed transaction or a savepoint, and refuses otherwise.
- It opens one transaction, locks the transfer's row, and takes source and target from it. It checks that the direction and state fit, that the transfer's owner is the active owner of the space, that their account is `active` (read again here, under the lock), and that the personal tenant is that user's. An account that is not active moves nothing and leaves the transfer `preparing`; the job then cancels a share and lets a return wait.
- `readHalf` runs in the source's scope, `writeHalf` in the target's. Each half has its own `AsyncLocalStorage` scope and its own transaction owner, so jobs, search work, pre-commit work and callbacks belong to the tenant of the half that registered them. All of the first half is flushed before `app.tenant_id` changes. The setting changes once.
- A `lock_timeout` of 5 seconds holds for the transaction. A lock timeout, a deadlock, or a set that changed rolls back, and the job tries again.
- It is the only place beside `db/pool.ts` that sets `app.tenant_id`; a test over the sources holds that.

### 2. The classification

`projectTransfer/transferTables.ts` gives every tenant table one class: *moves*, *mapped* (target rows are found by key), *copied*, *rebuilt*, *parked*, *stays*, or *refused until part X exists*. It also names every column that holds the id of an item, blob, database, property, option or tenant, with or without a foreign key and also in JSON (`items.computed` by allowed key, `views.config`, `properties.config`), every unique key that does not begin with `tenant_id`, and every queue task whose payload names an item. A test compares each list with the catalog and with `CORE_TASK_NAMES`; a new table, column, key or task without a class fails.

A foreign key makes a writer wait for the move and then fail. A column without one (the `seriesId` of an event, the ids in JSON; the `seriesId` of a task is no item's id: a writer of its series takes the current task, `task_recurrence.item_id`) does not make it wait: the writer would leave a row behind that names an item of another tenant, and no error. So every writer that stores the id of an item there first takes that item `FOR KEY SHARE`, and finds no row when it moved. The list of columns names the writer of each; this issue changes those of the part `items`.

`projectTransfer/transferParts.ts` lists the parts `items`, `files`, `pages`, `events`, `recordings`, `agent`, each a file under `projectTransfer/parts/` with one interface: what it adds to the set, what it reads and deletes, what it inserts, and the classes of its own tables, columns, keys and queue tasks, which `transferTables.ts` gathers. This issue builds `items`; the others get a stub that refuses a project that has their content (`ConflictError` `project_not_shareable`, with the part's name), so each later issue changes its own part's file and not the lists.

### 3. What belongs to the project

`projectTransfer/projectSet.ts` reads the set, used later by the preview of issue 08 too:

- the root and its live subprojects at any depth;
- live tasks whose own project is in the set, and their live subtasks unless a subtask has a project outside; a series by the project of its current task, with its stored tasks, except those whose own project is outside;
- inline databases under a moved item (`databases.parent_item_id`), with their properties, relations, views and rows;
- what the other parts add.

People and companies linked to any of these are *copied*, and so are the companies of a copied person; the people of a copied company are not. Everything else at the other end of an edge stays, linked mail too: its copy for the members is made after the move (sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce).

**Trash stays.** A trashed item is not in the set, and neither is what only it leads to. A task of a series that was cancelled for one day goes along as a skipped date of the series.

### 4. The move

Read half, in the order of `docs/architecture/transactions-and-side-effects.md`: purge lock, item rows of the set in id order `FOR UPDATE` (a weaker lock does not stop the writers of section 2), the `databases` rows of its inline databases likewise, task-tree lock, the project-tree lock in shared mode (`lockProjectTreeShared`: it stops a change of the tree, and with the item locks nothing more is needed; exclusive, every new task of the person in any project would wait), then the set again. When it differs from the locked one, everything rolls back and starts anew.

1. **Pointers.** An edge between a moved item and one that stays becomes a row of the new tenant table `personal_space_links` (`id`, relation key and database key of its side A, two ends of tenant and item id, `metadata`, `created_at`; unique over relation and ends; no foreign key on an end). An edge whose other end is copied gets none.
2. **Copies.** Every person and company to copy gets a new id and a row in `project_transfer_copies` (space, kind, original, copy). The copy has every value of the item (owner's decision of 2026-12-25): name, relationship, phones, contact, birthday with `birthdayYearKnown`, last contact, columns of the person's own with their options, and `emails` (which the seed of a space's People gets as a property), or the name, `ico`, `web` and the like of a company; and the edges between a copied person and a copied company. Its notes page is added by sp-934e82ab-8cce-41ce-bf16-b8a050c7ed08. Links to anything else are not copied and give no trace. `project_transfer_copies` keeps in `base` the values the copy was made with, by which later issues tell a member's change from the owner's (sp-b76a935d-a98e-49ac-8805-76eccab2315e, sp-0c5ac93c-91d3-4c5e-9e59-8a625947d97c). `selfPerson` is copied by name alone.
3. **Parked rows.** `item_origins`, `project_mail_signals`, sources of value links that stay, the `tags` of the projects, columns of inline databases that point to a database that stays, and grants on databases that stay go to `project_transfer_parked_rows` (transfer's space, table, item, row), from a closed list of tables with a typed reader each.
4. **Delete.** Children before parents, table by table, with `DELETE ... RETURNING`; what it returns is what moves. Before the items are deleted, a fresh statement checks that nothing is left that would go with them by a cascade; anything found rolls back.
5. **Create keys.** The rows of `idempotency_keys` of moved items go along, and `moved_create_keys` (personal tenant, key, item, space) keeps them for a device that repeats a create at the old address (issue 07 reads it).
6. In the source: one reset row in `sync_changes` with its NOTIFY, value links and rollups of items that stay, Inbox cards that name a moved item get the space in their `results` or, when open, are closed as `projectShared`.

Write half, for the target:

1. Insert with the ids, versions, times and attribution of the source. `database_id`, property ids and relation definitions of system databases are found by key. Personal properties become the owner's `member_property_values`. Options of a select that a moved item uses and the space lacks are added; an area never is.
2. Compare the number of inserted rows with the number deleted, per table.
3. Set the profile's project, turn the space from `provisioning` to `active` (one row, or roll back) and signal it as `provisionTenant` does.
4. One reset row in `sync_changes`, jobs for reminders, rollups and the days of tasks in the space.
5. The transfer becomes `settling` with `attempts` 0, so what follows the move has attempts of its own, with the `settle` job in the same commit; this issue registers its first step, which queues the search work of both sides in batches: every moved item, and the items that lost an edge. Inside the move it would hold the tenant's search-flush lock, for which every write of an edge waits. With no step left the transfer goes to `done`.

None of this goes through the choke point's create and delete, and no domain hook runs: they would notify people, write to calendars, re-assign mail and start agents. The rows are moved, not changed.

### 5. Somebody learns of a transfer that does not settle

A `settling` transfer never becomes `failed` (sp-5d51c99c-ced5-4ecb-b910-0a318cf3c165): its project is usable, but its search, files or invitations may be behind. `observability/observabilityCheckSystem.ts` gets the system check `projectTransfers`: `alerting` while a transfer is `settling` with ten or more `attempts`, else `ok`, with the operator alert `process_stale` (`process`: `projectTransfer`, `beatAt`: its `progress_at`, no id of a tenant or project).

### 6. Documents

`docs/architecture/tenancy-and-security.md`: the exception from "never one transaction over both" with its conditions (*Tenant kinds and memberships*), the helper in *Scope API* and *Pool paths*, the transfer's row in *Trusted tenant sources*, the new tables. `docs/architecture/data-model-and-writes.md`: the move beside *One write path* and *One owner, one writer*. `docs/architecture/transactions-and-side-effects.md`: the lock order of the move. `backend/review-rules/rules.md`: the rules on tenants and on the choke point name this one exception.

## Touches

- backend/packages/data/src/projectTransfer/ (`moveBetweenOwnTenants.ts`, `transferTables.ts`, `transferParts.ts`, `projectSet.ts`, `parts/`, `personalSpaceLinksStore.ts`, `copiesStore.ts`, `parkedRowsStore.ts`, `movedCreateKeysStore.ts`, `transferSteps.ts`, tests)
- backend/packages/data/src/db/pool.ts (what the helper needs of the transaction owner)
- backend/packages/data/src/db/migrations/0001_baseline.sql (the four new tables)
- backend/packages/data/src/seed/seedTenDatabases.ts (`emails` of a space's People), backend/packages/data/src/seed/seedEmailModule.ts
- backend/packages/data/src/tenancy/{spaceExportTables,tenantExportJob}.ts, backend/packages/data/src/index.ts
- backend/packages/data/src/inbox/proposalReferenceInvalidation.ts
- backend/packages/data/src/tasks/, backend/packages/data/src/chokePoint/ (the lock of the writers that name an item without a foreign key)
- backend/packages/data/src/observability/observabilityCheckSystem.ts and its test
- backend/review-rules/rules.md
- docs/architecture/{tenancy-and-security,data-model-and-writes,transactions-and-side-effects}.md (the sections named above)

## Scope

### In scope

- What the Task lists, for projects without files, pages, events, recordings and agent content.

### Out of scope

- The way back (03), the other parts (04 to 06), late requests (07), routes and the preview (08).
- What the mail, Inbox and journal screens show for a pointer (epics 12 and 13).

## Acceptance criteria

- A project with subprojects, tasks with subtasks and a series, an inline database with views, people and companies is in the space after the move with the same ids, versions, times, order, pins, reminders and `project_kept_dates`; nothing of it is left in the personal tenant; the space is `active` with the owner as its only member.
- **Nothing else moves.** Fixtures fill a second user's tenant with twins of the same keys and names, and the owner's tenant with foreign content. After the move every row of every tenant table of the second user is unchanged, and the owner's tenant differs only by the set, the pointers, the copies, the parked rows, the search rows, the kept create keys, the value links and rollups of items that stay, the Inbox cards that name a moved item and the log.
- **Nothing private crosses.** Planted strings (a trashed task, an area's name, a diary title, a foreign project's name, a subtask's foreign project, and of a copied person the title of a linked diary entry, mail, health record and foreign project, and of a copied company the name of another person of it) are found in no column of the space's rows.
- Each statement of the move sees rows of one tenant only (`current_setting('app.tenant_id')` and a count per half).
- With the connection lost before the commit, at the commit's answer, and in each phase, a repeated job ends with the project once, whole, in exactly one tenant.
- Races with two connections, each with the final values in the space or a refusal, never a lost confirmed write: an item update, a new subtask, a new edge, an option, a view, a task moved out of the project a moment before, a trash of a subproject, a new occurrence of a series, a change of a side row (`task_recurrence`) just before its delete.
- While the move holds its locks, a new task with an edge in another project of the same person and in a second user's tenant does not wait (`waitForBackendBlockedBy`).
- A lock that is not given in 5 seconds rolls back, and the next attempt succeeds.
- An edge to a diary entry, a mail thread, a health record and a foreign project is a pointer with both ends; an edge to a person leads to the copy, and no pointer is made for it. The copy has the relationship, birthday, last contact and own columns of the original and is linked to the copy of the person's company.
- No notification, mail, calendar push, agent run or transcription starts because of the move (their tables and the queue are compared).
- The jobs made in each half carry that half's tenant.
- An owner whose account is suspended while the project is prepared: the move changes nothing, and the share is `cancelled`.
- A transfer with ten failed attempts while `settling` raises one operator alert, which ends when it settles.
- The classification test fails when a test table with an item column is added, and when a queue task is added.
- A project with a page, a file, an event, a recording or agent instructions is refused with the part's name, and is unchanged.

## Execution

- Model: `claude-opus-5-6`.
- The program integrates on the branch `feature/shared-spaces`. Work in a worktree created from
  `origin/feature/shared-spaces`; the pull request targets `feature/shared-spaces`, never `develop`.
- Load `implement-issue` first, then the topic skills the Task touches.
- Independent parts of the Task may be split across subagents or a workflow. This issue's thread
  integrates their work, runs the checks of `implement-issue` §4 and owns the pull request.
- Land with the `finish` skill, reading every `develop` in it as `feature/shared-spaces` (rebase, comparisons,
  pull request base, up-to-date check). That branch has no branch protection, so merge only when every
  check `docs/operations/required-checks.md` requires on `develop` is green on the head commit and the
  review bot's verdict has no blocking finding. The owner authorized finishing and merging program
  issues on these terms (program epic sp-8f57fc03-6223-440a-a6b1-525a9f722da6, Delivery process).
- When the Task cannot be delivered as written, stop as `implement-issue` §6 says and report BLOCKED
  with the reason and the smallest specification correction; the controller decides it under the
  Autonomy section of `issues/README.md` and retries. Never ask the owner.
