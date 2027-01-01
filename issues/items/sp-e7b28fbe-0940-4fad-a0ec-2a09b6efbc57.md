---
schemaVersion: 1
id: "sp-e7b28fbe-0940-4fad-a0ec-2a09b6efbc57"
title: "[shared-spaces-13 27/27] A task made in a shared project goes there, also offline"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b"
assignees: []
milestone: null
createdAt: "2026-12-30T11:58:02.008Z"
updatedAt: "2026-12-30T19:12:37.805Z"
closedAt: "2026-12-30T19:12:37.805Z"
source: null
approval: {"specSha256":"034b94f7f18f667b17d2a2a46f3e54ec1cf91bac2b07ffa2f2f3d5d6084d0934","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-30T18:49:57.447Z"}
resolution: {"pullRequests":[2772],"commit":"47a17bfb98e4f7cf726c5993c94b5ecf4da6b4bb","at":"2026-12-30T19:12:37.805Z"}
---
**Blocked by:** sp-cb270702-5e12-4c3a-a68b-ae245c01c00e

## Context

Issue 27 of epic sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b of the shared spaces program (sp-8f57fc03-6223-440a-a6b1-525a9f722da6). Found on 2026-12-30 by the thread of sp-cb270702-5e12-4c3a-a68b-ae245c01c00e behind a test that fails now and then. sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d waits for it. **Host:** Mac mini or MacBook; no trial by hand. Read on `1fd818896`.

**What a person sees.** They add a task in a shared project while the device could not read the projects of that shared project, or before the list of projects has arrived. The task shows as one of their own: without the initials, and it opens as a personal task until the server has answered. The people they chose for it are dropped without a word.

**The cause.** `TasksViewModel.add` looks the project up in the catalog read last and takes the personal tenant when it is not there (`project?.tenant ?: Tenant.Personal`). It is not there in two cases:

- `MergedCatalogRepository` leaves out every project of a shared tenant whose read failed. It says so in `ProjectTree.unread`, which the task list does not look at. The list then puts this answer in the place of a fuller one. A kept answer hides most failed reads; none is there when that project was never read on this device, or after an app module was switched, which clears the kept answers.
- No catalog was read yet: the quick entry of the Mac takes a title as soon as it is open.

**What becomes of such a task.** Measured against the API with the request the app sends, a creation at the personal address that names the shared project:

| Who sends it | Answer | Where the task is |
|---|---|---|
| the owner | `201` | in the shared project, assigned to the owner |
| a member who may edit | `201` | in the shared project, assigned to the member |
| the same with `assignees` in the body | `201` | in the shared project, assigned to those |
| a viewer | `403 space_read_only` | nowhere; it is among the refused changes |

So it is never a personal task the members do not see, for the server follows the project (`movedItems.ts`). Lost are the chosen people, because the app leaves `assignees` out for a personal task (`takeIf { tenant != Tenant.Personal }`), and until the server answers the device shows the wrong thing.

**The test that fails now and then** is another matter. `SharedTasksLiveSDKTest` failed 7 of 10 runs alone. In the failing runs the catalog had lost the shared project before the server was stopped, with an empty `unread`. The fake server of the test answers `404` to `GET /api/items/:id` of the project itself, which the offline warm-up reads. A `404` of an item's own read means that the item is gone, so the device removes the project from every answer it keeps, as it should. With a fake server that answers that read the test passed 20 of 20 runs, without another change. Neither the tick made offline nor the reload after it has a part in it.

## Task

1. **What was read of a shared project stays known when a later read fails.** `MergedCatalogRepository` remembers the projects it last read of each shared tenant in `TenantStates`, which drops them with the session and with a lost space. The state of the tenant is taken before its read is sent, so an answer that comes after a change of the session is not remembered for the next one. When a read of the tenant fails, for whatever reason, the remembered ones take their place, with the role, the place and the area colors of now.
   - The root of a listed shared project is always the space's, read, remembered or never read, also when a personal answer still holds a project of that id. The registry (`ItemTenants`) learns it after the ids of the personal answer.
   - A subproject that was just read in any tenant counts before a remembered one of the same id, so one that has moved is where it was read. The registry learns nothing from remembered subprojects. The order of the projects stays that of today.
   - A tenant that was never read gives its root alone, with the id and the name from the list of the shared projects, the role and the place. Only such a tenant is in `ProjectTree.unread`, so `projectsOf` offers nothing for it, as today.
   - `ProjectTree` names one more set, `unanswered`: every shared tenant whose last read failed, remembered or never read.
   - A project that is missing from the tree is not known to be gone while its tenant is in `unanswered`. `MailSpaceSharing.names`, which tells this today by a tree without any project of the space, answers `UNAVAILABLE` for such a project too, so the link of a conversation is not shown as gone.
   - A shared project that is no longer listed is left out, as today. A read that succeeds replaces what is remembered, also with fewer projects or none. A failed personal read, and a failed list of the shared projects, fail the answer as today; the task list then keeps the catalog it has.
2. **The tenant of a new task comes from its project, and an unknown project is not taken for a personal one.** `TasksViewModel.add` takes the first of these that knows the project:
   1. the projects read last;
   2. the projects read once more, which also covers a list that is still loading. The new task counts as being saved meanwhile (`saving`);
   3. the registry, asked by a new function that answers `null` for an item nobody told of. `ItemTenants.of` stays as it is.

   A project the person only reads is refused as today, also when 2 finds it, and also when 3 names a space that the projects read by then show as read-only; a space none of them shows is taken as editable, and the server refuses a viewer, whose title stays in the refused changes. The registry keeps no role. When none knows the project, nothing is sent: `AddRefused` gives the draft back with its title, as for any refused task, and the notice is `UNAVAILABLE` when the second read failed or its tree has a tenant in `unanswered`, else `NOT_FOUND`. A task without a project is personal, as today. The people a person chose go with a task of a shared project in every one of these ways.

   Without a connection a task of a shared project waits in the queue as today. That needs the databases of the space, which the device keeps from any read of them. Where it knows none, the repository refuses the task with `UNAVAILABLE`, and the person gets the draft back with that notice. Leave that: today the task would wait as a personal one without the chosen people.
3. **A task moved to a project the list does not know says so.** Today `TasksAction.MoveToProject` with a project that is neither among the projects of the list nor in its tree does nothing and says nothing. The notice tells it: `UNAVAILABLE` when no catalog was read or its tree has a tenant in `unanswered`, else `NOT_FOUND`, without a second read. The task stays where it is, and the other changes of a `Batch` are made. The project the task is in already, a task the person only reads, and a closed or a system project, which the tree knows and no picker offers, stay as today.
4. **A new subtask is made in the tenant of its parent.** `ItemSubtasksFlow.add` names no tenant. It names the one the registry has for the parent, else the tenant of the sheet (`ProjectChoices.own`), else the parent's own. The sheet of a space has an empty registry, and its items do not name their space.
5. **The other places that write** were read for the same fallback and are right. Leave them:

| Place | What it falls back to | Why it is right |
|---|---|---|
| `NewItemChoice.place`: a new event or task of the calendar, also the quick entry of the Mac | nothing: a project that is not offered gives no placement | nothing is sent, the form stays filled and says that it failed |
| `ItemMoveFlow.request`, `ProjectTree.movesToAnotherTenant` | personal without a project | leaving a shared project for none is what the person chose; a chosen project carries its tenant |
| `ItemDetailsViewModel.selectProject`: the project of a task or an event in its sheet | an edit where the project is not among the choices | the picker shows only the choices it looks in |
| `CollectionWriteFlow`, `MergedCollectionWrites.create`: "New item" and the upload of a file in a collection | the tenant of the screen | the screen of a shared project is made with its space |
| `MergedCollectionWrites` (update, delete, links, `moveProject`), `TenantItemRepository`, `ItemViewModel` (links, parent) | the tenant of the screen | an existing item: only the address of the request, and the server follows an item that is elsewhere (`FOLLOWING_ROUTES`) |
| `MergedCalendars` (move, tick, duplicate, paste, a task into an event), `MergedHabitsRepository`, `MergedTrashRepository.restore`, `MergedJournalRepository` | the tenant the entry was read in, else personal | the same |
| pages: `NoteEditorViewModel`, `NoteSubpageFlow`, `KeptPages` | the tenant of the editor, then `KeptMoves` | the same; what the pages keep is the matter of sp-25a76bc4-79d3-4c9a-9e40-8b10a3ec013a and sp-c4739e60-2185-49f5-a138-62c07ffea022 |
| recordings: `RecordingOutbox`, `MergedRecordingsRepository.upload` | the space the recorder was made for; the person's own without one | a take keeps its space in its note |
| a task made in the page of an event: `HttpMeetingRepository.addTask` | the tenant of the screen | the task is made there and then put into the event; the server links the two when the event has moved |
| a task made of a transcript: `HttpTranscriptRepository.addTask`; a task of Semp in a project: `HttpSempProjectTaskRepository` | the tenant of the screen | the request names the transcript or the project, and the server follows it |
| a task made of a conversation: `/tasks` and `/space-tasks` of the mail | personal, or the space the person chose | the mail is the person's own, and the space is named |
| a person invited to an event: `HttpPeopleDirectory.create` | the tenant of its api | a person has no project |
| the project of a transcript: `TranscriptProjectFlow` | none | each choice carries its tenant |
| the Inbox: capture, `InboxDecisionFlow` | personal | a capture is the person's own; a shared project is chosen by hand |
| the copy of a person, a company or a file: `HttpSharedCopiesRepository` | personal | the original is the person's own |
| `SempSession`, `HttpSempRepository`: an item handed to a chat | personal without a space | the page that opens the chat gives its space; it writes no item, and the registry only says where the id of a database is read |

   The apps have no comments on items, so there is nothing to look at there.
6. **The test.** The fake server of `SharedTasksLiveSDKTest` answers `GET /api/items/:id` of both projects, each in its own tenant. No wait in the test grows and none is added.
7. **Write it down** in `mobile/docs/architecture.md`, *Projects of several tenants*: what the merged catalog does when a shared tenant cannot be read, what `ItemTenants` learns from it, and that a new task of an unknown project is not sent. `docs/adr/2026-12-29-mobile-the-read-of-a-created-task-follows-it.md` stays valid: a project can be shared after the device last read it.
8. **The live test of the project mail.** `ProjectMailLiveSDKTest`, "a conversation taken out while the app is open leaves the device", fails about one run in three because its fake server sends less than the real one. The real one names the conversation and also the deletion of each of its messages and of its Threads item (`eraseItem`; `sharedMail.test.ts`, "leaves nothing when it is taken out"). The fake server sends the first frame alone, so the device finds the text of a message only through the kept detail of the conversation, and that one is missing when its answer was on its way while the server answered `404` for the project.
   - After the `mailThread` frame the test sends an `item` frame with `op: "delete"` for the message (database `emails`) and one for the Threads item (database `threads`), as the real server does. `frame` puts the socket back for the next one, and the fake schema of the space gets the database `emails`.
   - No wait changes, and no code of the app changes for this point.

## Touches

- `mobile/shared/domain/src/commonMain/kotlin/cz/alldots/app/domain/`: `ItemTenants.kt`, `ProjectTree.kt` (`unread`, `unanswered`), `MailSpaces.kt`
- `mobile/shared/data/src/commonMain/kotlin/cz/alldots/app/data/`: `HttpCatalogRepository.kt`, `TenantStates.kt`, `SharedContent.kt`
- `mobile/shared/presentation/src/commonMain/kotlin/cz/alldots/app/presentation/`: `TasksViewModel.kt`, `TasksCatalog.kt`, `TaskWrite.kt`, `ItemSubtasksFlow.kt`, `ItemDetailsViewModel.kt`, `WorkViewModelFactory.kt`; a new file beside them where one is at its limit of lines
- `mobile/shared/domain/src/commonTest/kotlin/cz/alldots/app/domain/`: `ItemTenantsTest.kt`, `ProjectTreeTest.kt`; `mobile/shared/data/src/commonTest/kotlin/cz/alldots/app/data/MergedCatalogRepositoryTest.kt`, `mobile/shared/presentation/src/commonTest/kotlin/cz/alldots/app/presentation/`: `TasksSharedProjectsTest.kt`, `TasksMoveTest.kt`, `TasksSubtasksTest.kt`, `MailThreadLinksTest.kt`, the test of the subtasks of the sheet and `FakeWork.kt`
- `mobile/shared/umbrella/src/jvmTest/kotlin/cz/alldots/app/sdk/`: `SharedTasksLiveSDKTest.kt`, `ProjectMailLiveSDKTest.kt`
- `mobile/docs/architecture.md`

## Scope

### In scope

- What the Task lists, in the shared Kotlin that the iPhone, the Mac and Android use.

### Out of scope

- The server, its schema and stored data. Swift and Compose: `TasksStart` gets no tenant, because the catalog and the registry know it.
- What the offline layer keeps, and what a `404` removes from it.
- The task list itself, which names a shared project whose tasks could not be read in `unavailableProjects`.
- The places of the shared projects when their read fails: the projects then come without areas and parent, as today. Nothing is written by them.
- A shared project that was never read is offered as an open one, for the list of the shared projects does not say that it is closed.
- What is remembered over a start of the app, beyond the kept answers of today.

## Acceptance criteria

- `MergedCatalogRepositoryTest`, table: a shared tenant read before with a root and a subproject, whose next read fails with no answer, `503`, `403` and `404`, at the database id and at the second page: both projects are still there with their tenant, `unread` is empty and the tenant is in `unanswered`; the role changed to viewer meanwhile makes them `readOnly`. A tenant never read: its root alone, with name, role and parent, and the tenant in `unread` and `unanswered`. The root in the personal answer as well while the space fails, never read and read before: it is the space's, in the tree and in the registry. A subproject remembered in the space and read in the personal tenant counts as personal. A successful read without the subproject drops it, also for a failure after that. A space lost, one lost and joined again, and another session, also one that began while the read was out, show nothing of what was remembered. The registry knows the root of a tenant that was never read. The existing test of a tenant that fails is changed to this.
- `TasksSharedProjectsTest`, table over a new task with chosen people: the project in the projects read last; missing there and found by the second read, as shared and as a personal one; added while the first read of the screen is still out; known to the registry alone; known to nobody with a second read that fails, that leaves a tenant unanswered (never read, and read before), and that is complete. Checked: the tenant and the `assignees` of what is sent, or that nothing is sent, `AddRefused` with the draft, and the kind of the notice. A project found by the second read that the person only reads is refused, and so is one the registry has in a space that the projects read by then show as read-only. One the registry has in a space none of them shows is sent there. `saving` is true while the second read is out. A task without a project reads nothing more and is personal.
- The existing test "a task added while its project is not known is added and opens where it was made" is replaced by these rows. What it says of the answer stays tested with a project the list knows as personal and the server has in a space: the task opens there and is the person's.
- `TasksMoveTest`: a move to an unknown project changes and sends nothing and gives the notice; in a `Batch` the other change is made; the project the task is in already gives no notice.
- `MailThreadLinksTest`: a linked subproject that is missing from the tree is an error and not gone while its tenant is in `unanswered`, with the root in the tree and with remembered projects; it is gone when the tenant answered.
- A subtask added in the sheet of a task of a shared project names its tenant, for a sheet that was opened as a personal one too, and for the sheet of a space with an empty registry and a parent that names no space.
- `SharedTasksLiveSDKTest` passes 20 of 20 runs alone (`./gradlew :shared:umbrella:jvmTest --tests '*SharedTasksLiveSDKTest*' --rerun`), and its waits are those of today. The pull request gives the count.
- The same for `ProjectMailLiveSDKTest`.
- `mobile/scripts/check-changed.mjs` once before the pull request. Apple tests, `sharedAppleTest` and `connectedDebugAndroidTest` are named "NOT RUN (owner decision: Apple build-only)"; the Apple apps are built.

## Execution

- Model: `claude-sonnet-5-6`.
- The program integrates on the branch `feature/shared-spaces`. Work in a worktree created from
  `origin/feature/shared-spaces`; the pull request targets `feature/shared-spaces`, never `develop`.
- Start when sp-cb270702-5e12-4c3a-a68b-ae245c01c00e is merged; read its handover first. The id a project is looked up by is the lasting one, as that issue makes it.
- Load `implement-issue` first, then `kmp-shared`, `shared-viewmodel`, `testing` and `mobile-verify`. Write the failing rows of `TasksSharedProjectsTest` first.
- Land with the `finish` skill, reading every `develop` in it as `feature/shared-spaces` (rebase, comparisons,
  pull request base, up-to-date check). That branch has no branch protection, so merge only when every
  check `docs/operations/required-checks.md` requires on `develop` is green on the head commit and the
  review bot's verdict has no blocking finding. The owner authorized finishing and merging program
  issues on these terms (program epic sp-8f57fc03-6223-440a-a6b1-525a9f722da6, Delivery process).
- When the Task cannot be delivered as written, stop as `implement-issue` §6 says and report BLOCKED
  with the reason and the smallest specification correction; the controller decides it under the
  Autonomy section of `issues/README.md` and retries. Never ask the owner.
