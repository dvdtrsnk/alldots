---
schemaVersion: 1
id: "sp-8907ffd7-27f2-487c-b8fd-1b7c8abebf4e"
title: "[shared-spaces-13 01/09] Keep the place of a shared project and a person's own links to it"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b"
assignees: []
milestone: null
createdAt: "2026-12-25T09:07:21.653Z"
updatedAt: "2026-12-28T04:22:31.403Z"
closedAt: "2026-12-28T01:29:24.168Z"
source: null
approval: {"specSha256":"04818333da79ad2160b86c43de9d689e11209e433a31366403d3b78d18762b30","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-28T04:22:31.403Z"}
resolution: {"pullRequests":[],"commit":"113a7cac67234fd7d74065a40261176cad52de03","at":"2026-12-28T01:29:24.168Z"}
---
**Blocked by:** sp-5ba81059-535d-4c56-b30e-f5b11f5880d3, sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200

## Context

First issue of epic sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b. sp-6ba8b9a9-92b6-4773-9fdb-4be2ed46ddca keeps the links between a shared project and its owner's personal items as rows of `personal_space_links`, and parks the areas (`tags`) of its projects. Nothing reads them yet. The answers are those of section 4 of `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-client-contract.md`. This issue serves both: the place of a shared project in a person's own list, and their personal links to it. The screens of epic 12 read what it builds.

Paths are under `backend/packages/data/src/` unless they start with `backend/` or `docs/`.

## Task

### 1. The place

Tenant table `shared_project_places` of a personal tenant: `space_tenant_id`, `project_item_id` (primary key with the tenant), `areas` (option keys of the tenant's own `Projects.tags`, a multi-select), `parent_project_id` (a live project of the same tenant, no foreign key; for the root of a shared project only), `updated_at`. `project_item_id` is any project of the space, the root or one below it.

- The move of sp-6ba8b9a9-92b6-4773-9fdb-4be2ed46ddca writes the owner's rows instead of parking: one for every moved project with its areas, an empty list included, and the parent in the root's. The return gives them back and deletes the rows; a project without a row gets the areas of the nearest one above it that has one, as the client showed it.
- `GET /api/shared-projects/places` lists the rows of the person's active memberships; `PUT /api/shared-projects/:projectId/place` with `{ areas?, parentProjectId? }` writes them after the membership was read. An area that is no option, a parent for a project that is not the root, and a parent that is trashed, foreign or itself below the shared project is refused. The pin and its order stay the member values they are. Known limit until sp-93e1a6d3-1a38-4b60-9c6d-164ced19b7c4: a member who set the parent with `PUT .../place` and then links the project to another one and unlinks it by the relation routes sees the earlier parent of the place row again, and the return can restore it when they have become the owner.
- The option of an area that is removed is taken out of the rows, as out of the projects. The rows go with the membership, and a row with its project.

### 2. Personal links

- `GET /api/projects/:projectId/personal-links`, with `?subprojects=true`, answers the person's own links to the project and to its content, grouped by database and item as `GET /api/items/:id/related` does, from their personal tenant only. `threadId` of the contract is `null`. A health record that is shown to everybody at this project (`shown_project_ids` of its row in `project_transfer_copies`, sp-09838d58-02a7-4449-ae5b-3ebc3f79698d) is left out there, and only there: the project lists it for everybody.
- A relation read of a personal item (`include=relations`, the page of a diary entry, a mail thread, a health record) lists the target in a shared project with `spaceId` beside its id. A title is not read across tenants; the client has it. These are all the reads that list shared targets: `include=relations` and the item pages; `GET /api/items/:id/relations` is not one of them.
- `PUT` and `DELETE` of such a relation accept a target in a project the person is an active member of, and write or delete the row. The rules of the relation (one or many) hold over edges and rows together. A relation read lists the rows from here on, so where the edge of a personal item and the row that replaces it, or the other way round, both lie in the personal tenant, one transaction writes both; the two writes of sp-80e30530-0b02-4807-9faf-954a102c7921 stay for an edge in a space.
- `journal/journalEventLinks.ts` keeps links of a diary page to events of shared projects as rows.
- A link between a mail thread and a shared project is no personal link: sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200 makes the thread the project's, for every member. The answers of this section leave threads and mail out, and `PUT` or `DELETE` of `Threads.project` with a target in a space is refused with `409 item_link_elsewhere`; the thread's own route is the way.

### 3. Copies

People, companies, files used elsewhere too and health records exist twice while a project is shared: the owner's original and the copy in the project (`project_transfer_copies`). `GET /api/shared-projects/copies` answers the pairs of the person's own personal tenant, for active memberships and originals that are not in the trash: `{ "copies": [{ "spaceId", "kind": "person | company | file | healthRecord", "originalId", "copyId" }] }` (contract, section 4). A client leaves the copy out where it shows the original, and finds what hangs on the copy from the original. An invited person gets the pairs of what they brought into the project themselves (none otherwise), and the former owner keeps theirs after a handover while they are a member.

### 4. Documents

`docs/architecture/tenancy-and-security.md` (the two tables, the routes), `docs/architecture/data-model-and-writes.md` (where the areas and the parent of a shared project are kept, the ids without a key).

## Touches

- backend/packages/data/src/db/migrations/0001_baseline.sql (`shared_project_places`)
- backend/packages/data/src/projects/{sharedProjectPlacesStore,sharedProjectPlacesHooks,sharedProjectViews}.ts (new), backend/packages/data/src/projectTransfer/{personalSpaceLinksStore,pointerEdges,restorePlaces,restoreParked,returnMove,parts/items,parts/itemsClasses,parts/edges}.ts (`restorePlaces.ts` is new)
- backend/packages/data/src/chokePoint/{relationOps,relationExpansion,relationPointerValues,propertyOptionRemoval}.ts (`relationPointerValues.ts` is new), backend/packages/data/src/journal/journalEventLinks.ts
- backend/packages/data/src/{domainWriteHooks,index}.ts, backend/packages/data/package.json (exports), backend/packages/data/src/__tests__/
- backend/packages/data/src/tenancy/{spaceExportTables,tenantPurgeJob}.ts, backend/packages/shared/src/genericOperations/rows.ts (the target with a `spaceId`)
- backend/services/alldots-api/src/ (`sharedProjectsHandler.ts`, `adapter/movedItems.ts`, `routeMatrix/`, `__tests__/`)
- docs/architecture/{tenancy-and-security,data-model-and-writes}.md

## Scope

### In scope

- What the Task lists.

### Out of scope

- Screens (epic 12). Filters of saved views over links to shared projects.

## Acceptance criteria

- After a share of a project with two areas and a parent, and with one subproject in another area and one in none, the owner's rows say exactly that; after the return each project has the values its row had then, and a subproject made meanwhile has those of the project above it.
- `GET /api/shared-projects/copies` lists a person, a company and a file used elsewhere for the owner, for an invited person only what they brought in themselves and before that nothing, none for a stranger, none whose original is in the trash, and nothing after the return.
- A parent for a subproject of the shared project is refused.
- An invited person sets areas and a parent of their own; neither the owner nor the space's rows show it.
- The owner lists the diary entries of a shared project and of its subprojects, and a health record linked to a task only, with the counts from before the sharing, and no mail; an invited person gets an empty list, then adds a diary entry of their own and sees only that.
- A new link of a diary entry to a shared project is an edge after the return.
- A relation of a personal item that holds one item is set from a personal target to one in a shared project and back: every read answers exactly one target, also when a write fails half way.
- A person who is no member can neither link nor learn whether the project exists.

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
