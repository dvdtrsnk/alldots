---
schemaVersion: 1
id: "sp-fff1bb0e-bcbd-42f5-bc48-c5c7236ddf42"
title: "[shared-spaces-11 16/16] Give a new task of a shared project to who makes it"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-5c245428-a287-4510-a69a-8b09b356ad28"
assignees: []
milestone: null
createdAt: "2026-12-25T15:59:04.682Z"
updatedAt: "2026-12-26T00:42:54.502Z"
closedAt: "2026-12-25T21:48:04.310Z"
source: null
approval: {"specSha256":"bbeb99080fa2c8afd7f80e0023cc4d76788bb7931b85321d50c6e4a0e3f3e9d8","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-26T00:42:54.502Z"}
resolution: {"pullRequests":[],"commit":"b98fb8a1935d98542301bb7e1aec5d91c74fccf5","at":"2026-12-25T21:48:04.310Z"}
---
**Blocked by:** sp-6ba8b9a9-92b6-4773-9fdb-4be2ed46ddca

## Context

Sixteenth issue of epic sp-5c245428-a287-4510-a69a-8b09b356ad28. The owner, 2026-12-25, after trying the preview: "Ten mechanismus pro zobrazení v kalendáři apod. podle přiřazení se mi líbí - zachovej ho i při předělání sdílených projektů. Nový úkol ve sdíleném projektu = je přiřazený pouze tvůrci, ale může být přiřazen i více lidem najednou."

A person's calendar, Today, Planned and reminders hold the tasks of a shared project that are assigned to them or to nobody (sp-43490af8-c2c2-4099-aa81-b1aa860332c8). This issue sees to it that a task has the right assignee from its first moment, in the one place every create goes through, and that the tasks a project already has when it is shared stay in its owner's day and do not flood the others'.

Decision: `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-approved-screens.md`, *Whose day a task is in*. Interface: `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-client-contract.md`, section 8.

Paths are under `backend/packages/data/src/` unless they start with `backend/` or `docs/architecture/`.

## Task

### 1. A new task belongs to who makes it

`tasks/defaultAssignees.ts` (new), asked by the create of the choke point where the properties of a new item are settled, before the row is written, so that hooks, value links and the notification see it: a task created in a space **without** the key `assignees` gets the person who acts as its only assignee.

- **An explicit choice wins.** The key with one or more people is taken as it is. The key with `[]` or `null` means nobody and stays so.
- **Who acts** is `currentActingUserId()`: the member at every route (list, quick entry, calendar, subtask, a task of a mail conversation or a transcript, a change that an offline device sends later or that is forwarded after a move), who confirms an Inbox card, who asked Semp (no tool of a chat writes into a space yet; the writer of a chat names the person from sp-e041f496-0481-4f23-9964-e2b9ced3bb7f on), and the user of an external client on `/mcp`.
- **Nobody** for what no person makes: a write of the project's own agent (`agentProjectItemId` of the writer), of a heartbeat or a job, also when its approval was given by a person. Its tasks concern everybody until somebody takes them.
- **Who asked.** The writer takes an optional `requestedByUserId` (new, `WriterIdentity` in `chokePoint/writerKind.ts`), which the default reads before the acting user and before `agentProjectItemId`: the task belongs to that person. Nothing sets it here; sp-e041f496-0481-4f23-9964-e2b9ced3bb7f does.
- **An occurrence of a series is no new task.** It takes the assignees of the current one (`tasks/carriedAssignees.ts`). **Trap:** that function leaves the key out when nobody is carried, and the default would then give the task to whoever ticked the last one; a write of the process `taskSeries` gets no default.
- A duplicate made by hand is a new task and belongs to who makes it.
- A personal tenant has no such property, and nothing changes there. Events have no assignees.
- `taskAssignedCreateHook` tells nobody of a task they gave themselves, as today.

### 2. A project that is shared

`projectTransfer/assignMovedTasks.ts` (new), `assignMovedTasks(client, itemIds, userId)`: in the half of a move that writes into a space, each live task among the moved items, open or finished, gets `assignees: [userId]`, whatever it had. **Trap:** a finished task is in the calendar too, on the day it was done, and one of nobody is in everybody's day; left without an assignee, years of finished tasks would fill the calendar of each invited person. It writes the rows directly, as the move does, so nobody is notified.

- The move of a project into its space calls it with the project's owner: their Calendar and Today stay as they were, an invited person's stay empty of old tasks. This holds for each sharing, since the return clears assignees (sp-b76a935d-a98e-49ac-8805-76eccab2315e); the return itself is not changed.
- The template of a series has none; its next occurrence takes them from the current task.
- sp-929bcb78-87d6-4d43-9da6-a271f6aca09d calls it with the person who moves a single item.

### 3. A person who leaves

When a membership ends and the space goes on (leave, removal, the deletion of an account), the person's id is taken out of `assignees` of the open tasks (`notDone`) of the space (`tasks/unassignFormerMember.ts`, new). A task that was theirs alone is then assigned to nobody and in everybody's day; else it would be in nobody's. Finished tasks keep the name.

- **A leave and a removal** do it in the transaction that ends the membership, which runs in the space's scope.
- **The deletion of an account and the replay of the deletion ledger** end the memberships in their one transaction in the scope of the personal tenant, as today (`removeUserFromSpaces`), and touch no item of a space there. For each space whose membership it ended, that transaction queues the job `formerMemberUnassign` (`CORE_TASK_NAMES.FORMER_MEMBER_UNASSIGN`, in the same file; affinity `api`, a `tenant` task of the space, payload `{ userId }`, job key `former-member-unassign:<space id>:<user id>`), so a deletion that is refused queues none. The job does the same as a leave, in a transaction of its own in the space's scope. No transaction covers two tenants.
- **Trap:** `enqueueJob` takes the job's tenant from the scope, and the scope of this transaction is the personal tenant. That one is `deleting` when the job runs, and a job of a tenant that is not active ends without doing anything. So `enqueueJob` is called on the transaction's client in the space's scope, entered through `runDetachedAsSystem`. Nothing else runs in that scope there: adding a job touches no tenant's rows.
- The job reads the tasks anew under their locks and takes out this person, and with them anyone else on that task who is no longer an active member, whom a write may not name; every active member stays. A leave and a removal do the same. It has nothing to do when it is repeated, when the task was given to somebody else meanwhile, and when the purge of the account was faster, which takes the id out of every task, the finished ones too. In a space that is being deleted it ends without an error.
- Until the job ran, such a task still names the person and is in nobody's day: nobody sees more than before.

### 4. Documents

`docs/architecture/domain-calendar-tasks-and-media.md`: who a new task belongs to, and the sentence that a duplicate starts without assignees; `docs/architecture/tenancy-and-security.md`, *Assignment*, the end of a membership, *Scope API* (what else `runDetachedAsSystem` is used for), and *Account deletion and purge* (the job, also in the list of queued jobs that name a member); `docs/architecture/data-model-and-writes.md`: when a `member` value goes with its member.

## Touches

- backend/packages/data/src/tasks/{defaultAssignees,taskAssignedHook,carriedAssignees,unassignFormerMember}.ts, backend/packages/data/src/domainWriteHooks.ts
- the job: backend/packages/queue/src/index.ts (name, affinity, tenancy), backend/packages/data/src/worker.ts, its class `none` in `itemsClasses.ts` below, its case in backend/services/alldots-api/src/__tests__/tenantIsolationJobs.test.ts
- backend/packages/data/src/chokePoint/{itemWrites,itemsStore,hooks,writerKind}.ts (the default is registered, for the choke point knows no domain; `WriterIdentity.requestedByUserId`)
- backend/packages/data/src/projectTransfer/{assignMovedTasks,shareMove}.ts, backend/packages/data/src/projectTransfer/parts/itemsClasses.ts (`tasks.assignees`)
- backend/packages/data/src/tenancy/{membershipsStore,spaceMembers,spaceMemberErasure,deleteAccount,tenantPurgeJob}.ts
- backend/packages/data/src/calendar/duplicateCalendarItem.ts, tests of all of these
- docs/architecture/{domain-calendar-tasks-and-media,tenancy-and-security,data-model-and-writes}.md

## Scope

### In scope

- What the Task lists.

### Out of scope

- Which tasks a member's timeline and agenda hold: sp-43490af8-c2c2-4099-aa81-b1aa860332c8. What the devices show and offer: sp-1870f753-d8e7-4272-a5c0-0581564535a7, sp-ab4fa429-ca62-4a42-88a2-80eccc08f0f3, sp-cd07c67e-bf38-4b68-b629-f4f673cf8248, sp-8e3d9f01-bebd-4378-b350-c6974980f5b7.

## Acceptance criteria

- A table over the ways to make a task in a space, each as an editor who is not the owner, but a confirmed Inbox card and a task of a mail conversation as the owner, the only one who can make them in a space today: `POST` of an item, of a subtask, with a series, from the calendar, a duplicate, from a mail conversation, from a transcript, a confirmed Inbox card, a writer on the person's behalf (`onBehalfOfUserId` without a run, for no Semp chat tool writes into a space yet): `assignees` is that person alone. The same with two people named, with `[]` and with `null`: it is what was sent.
- A task made by the project's agent, with and without an approval, by a heartbeat and by a job has nobody. One whose agent writer has a `requestedByUserId` belongs to that person.
- A repeated request with the same create key by another member answers the first task with its first assignee.
- The next occurrence of a series keeps two assignees, whoever completes it, and stays with nobody when it had nobody; the nightly rollover the same.
- In a personal tenant no task gets the key, by the same table.
- A project with open, finished and repeating tasks, a subtask and a subproject is shared: every one is assigned to the owner alone, the finished ones too, and no notification is written. The timeline of the owner is what it was, past days included, and that of an invited member holds none of them. Ended and shared again by the same owner it is the same; after the end no task has the key.
- A member with a task of their own, one together with another member and a finished one leaves, and another is removed: the first has nobody, the second the other member, the third is unchanged.
- A member with these three tasks in each of two spaces deletes their account, and the same by a replay of the deletion ledger: the memberships have ended and the deletion of the account has begun, one job waits for each space with that space as its tenant, and until it ran the tasks still name the person and no other member's timeline has gained one. After it the tasks are as after a leave, in both spaces. A second run of the job changes nothing, no `version` either. A task given to somebody else before it ran keeps them. A task that two members with deleted accounts and an active one share keeps the active one alone after the first of the two jobs, and the second changes nothing. A space deleted meanwhile lets the job end without an error. A refused deletion (the owner of a space with another member, the last admin) has ended no membership and queued no job.
- A person who is no member cannot be named, as today.

## Execution

- Model: `claude-sonnet-5-6`, reasoning medium.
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
  Autonomy section of `issues/README.md` and retries. A correction that changes what a person sees compared with the
  approved screens is the owner's: the controller takes it to him. This thread never asks the owner itself.
