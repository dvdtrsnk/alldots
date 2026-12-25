---
schemaVersion: 1
id: "sp-8907ffd7-27f2-487c-b8fd-1b7c8abebf4e"
title: "[shared-spaces-13 01/09] Keep the place of a shared project and a person's own links to it"
kind: "implementation"
state: "open"
stateReason: null
labels: ["spec:approved"]
parent: "sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b"
assignees: []
milestone: null
createdAt: "2026-12-25T09:07:21.653Z"
updatedAt: "2026-12-25T11:45:17.037Z"
closedAt: null
source: null
approval: {"specSha256":"77b0a830a8d6751d74ba4ecb486d141e0538dbb2eb48e9e2d2c821c8f9d7aa25","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-25T11:45:17.037Z"}
resolution: null
---
**Blocked by:** sp-5ba81059-535d-4c56-b30e-f5b11f5880d3

## Context

First issue of epic sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b. sp-6ba8b9a9-92b6-4773-9fdb-4be2ed46ddca keeps the links between a shared project and its owner's personal items as rows of `personal_space_links`, and parks the areas (`tags`) of its projects. Nothing reads them yet. The answers are those of section 4 of `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-client-contract.md`. This issue serves both: the place of a shared project in a person's own list, and their personal links to it. The screens of epic 12 read what it builds.

Paths are under `backend/packages/data/src/` unless they start with `backend/` or `docs/`.

## Task

### 1. The place

Tenant table `shared_project_places` of a personal tenant: `space_tenant_id`, `project_item_id` (primary key with the tenant), `areas` (option keys of the tenant's own `Projects.tags`, a multi-select), `parent_project_id` (a live project of the same tenant, no foreign key; for the root of a shared project only), `updated_at`. `project_item_id` is any project of the space, the root or one below it.

- The move of sp-6ba8b9a9-92b6-4773-9fdb-4be2ed46ddca writes the owner's rows instead of parking: one for every moved project with its areas, an empty list included, and the parent in the root's. The return gives them back and deletes the rows; a project without a row gets the areas of the nearest one above it that has one, as the client showed it.
- `GET /api/shared-projects/places` lists the rows of the person's active memberships; `PUT /api/shared-projects/:projectId/place` with `{ areas?, parentProjectId? }` writes them after the membership was read. An area that is no option, a parent for a project that is not the root, and a parent that is trashed, foreign or itself below the shared project is refused. The pin and its order stay the member values they are.
- The option of an area that is removed is taken out of the rows, as out of the projects. The rows go with the membership, and a row with its project.

### 2. Personal links

- `GET /api/projects/:projectId/personal-links`, with `?subprojects=true`, answers the person's own links to the project and to its content, grouped by database and item as `GET /api/items/:id/related` does, from their personal tenant only. An item of Threads or Emails has the id of its mail thread beside its own (`threadId`: `mail_threads.id`, `mail_message_meta.thread_id`; `null` for every other item), because no route finds a thread by its item.
- A relation read of a personal item (`include=relations`, the page of a diary entry, a mail thread, a health record) lists the target in a shared project with `spaceId` beside its id. A title is not read across tenants; the client has it.
- `PUT` and `DELETE` of such a relation accept a target in a project the person is an active member of, and write or delete the row. The rules of the relation (one or many) hold over edges and rows together.
- `journal/journalEventLinks.ts` keeps links of a diary page to events of shared projects as rows.
- `mail_thread_space_links` is folded into `personal_space_links`: the table goes, the routes `PUT` and `DELETE /api/mail/threads/:threadId/space-project` and their readers use the rows, and a thread may have several projects as in the personal tenant: the thread answers `spaceProjects`, `PUT` adds one and `DELETE` with `?spaceId=&projectId=` removes that one (contract, section 8). Mail stays with the owner of the project (`ownerOnly`).

### 3. Copies

People, companies and files used elsewhere too exist twice while a project is shared: the owner's original and the copy in the project (`project_transfer_copies`). `GET /api/shared-projects/copies` answers the pairs of the person's own personal tenant, for active memberships and originals that are not in the trash: `{ "copies": [{ "spaceId", "kind": "person | company | file", "originalId", "copyId" }] }` (contract, section 4). A client leaves the copy out where it shows the original, and finds what hangs on the copy from the original. An invited person gets an empty list, and the former owner keeps theirs after a handover while they are a member.

### 4. Documents

`docs/architecture/tenancy-and-security.md` (the two tables, the routes), `docs/architecture/domain-mail-and-inbox.md` (*Links to a space project*).

## Touches

- backend/packages/data/src/db/migrations/0001_baseline.sql (`shared_project_places`, `mail_thread_space_links`)
- backend/packages/data/src/projects/sharedProjectPlacesStore.ts (new), backend/packages/data/src/projectTransfer/{personalSpaceLinksStore,returnMove,parts/items}.ts
- backend/packages/data/src/chokePoint/{relationOps,relationExpansion,relatedOps}.ts, backend/packages/data/src/journal/journalEventLinks.ts
- backend/packages/data/src/mail/{mailThreadSpaceLinksStore,mailThreadSpaceProjectRoutes,mailThreadSpaceCopyRoutes}.ts
- backend/packages/data/src/tenancy/spaceExportTables.ts, backend/services/alldots-api/src/ (`sharedProjectsHandler.ts`, `routeMatrix/`, `__tests__/`)
- docs/architecture/{tenancy-and-security,domain-mail-and-inbox}.md

## Scope

### In scope

- What the Task lists.

### Out of scope

- Screens (epic 12). Filters of saved views over links to shared projects.

## Acceptance criteria

- After a share of a project with two areas and a parent, and with one subproject in another area and one in none, the owner's rows say exactly that; after the return each project has the values its row had then, and a subproject made meanwhile has those of the project above it.
- `GET /api/shared-projects/copies` lists a person, a company and a file used elsewhere for the owner, none for an invited person or a stranger, none whose original is in the trash, and nothing after the return.
- A parent for a subproject of the shared project is refused.
- An invited person sets areas and a parent of their own; neither the owner nor the space's rows show it.
- The owner lists the diary entries, threads and health records of a shared project and of its subprojects, with the counts from before the sharing, and the `threadId` of each thread and mail opens it; an invited person gets an empty list, then adds a diary entry of their own and sees only that.
- A new link of a diary entry to a shared project is an edge after the return.
- A person who is no member can neither link nor learn whether the project exists.
- A thread linked before this change's routes and one linked by the move behave the same: listed at the project, found from the thread, gone for a former owner. A thread with two shared projects answers both, and removing one leaves the other.

## Execution

- Model: `claude-sonnet-5-6`.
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
