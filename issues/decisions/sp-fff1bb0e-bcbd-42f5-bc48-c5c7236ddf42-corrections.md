# Decision: who a task of a Semp chat belongs to, and what 11/16 can prove today

Question: the implementer of `sp-fff1bb0e-bcbd-42f5-bc48-c5c7236ddf42` (11/16, thr_x9ni6yphqr) found criteria that the code of today cannot meet, and the controller agreed. What does 11/16 prove, and who
makes a chat's task belong to the person? Read at `a2743ef4a` (11/16) and `24d55095a` (`feature/shared-spaces`).

1. **The timeline after a leave.** `applyMemberDay` shows a task of nobody only from sp-43490af8-c2c2-4099-aa81-b1aa860332c8 on. Options: *change the rule in 11/16* (rejected: one owner of the rule), **the
   criterion ends with the assignees** (chosen). The table of sp-43490af8-c2c2-4099-aa81-b1aa860332c8 asserts that a task of nobody is in the timeline and agenda of each member, so nothing is lost there.
2. **Ways that only an owner has.** An Inbox card and a task of a mail conversation reach a space only for its owner today, and no tool of a chat writes into a space. **The criterion says so** (chosen); *leave
   the ways out* (rejected: the default would be unproven for them).
3. **A chat's task.** 11/16 gives nobody to a writer with `agentProjectItemId`, and the writer of every run has one, a chat's as well, so sp-e041f496-0481-4f23-9964-e2b9ced3bb7f (13/04) would make tasks
   of nobody although its own criterion says they belong to who asked. Options: *leave `agentProjectItemId` out of a chat's writer* (rejected: the limits of reading, the approval and the authorization of an
   agent hang on it), *use `onBehalfOfUserId`* (rejected: a heartbeat's writer has it too), *let the tool fill in `assignees`* (rejected: each tool would do it again, and an
   approval would show a choice nobody made), **a field of its own, `requestedByUserId`, set by the server from the stored run** (chosen). A chat is told by the kind of the run's thread and
   not by `triggered_by`, which is `user` for a run handed to a project's agent too.
4. **The two ways, for an editor.** 11/16 proves them for the owner only. sp-929bcb78-87d6-4d43-9da6-a271f6aca09d (13/03) proves the mail conversation for an editor, whose route the space has from
   sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200 on (13/03 waits for it through its other blockers). An Inbox card stays the owner's by design (`requireActiveSpaceOwner`;
   sp-41f3c6c4-a290-4515-abc1-f8bf775523ed offers owned projects only and leaves the Inbox of an invited person out), so the criterion asserts the refusal, and the way an editor has: the card's personal
   task, moved in.

## Exact changes

Line breaks inside a quote are written as `⏎`.

`issues/items/sp-fff1bb0e-bcbd-42f5-bc48-c5c7236ddf42.md`:

- ````` who confirms an Inbox card, who asked Semp, and the user of an external client on `/mcp`. ````` became ````` who confirms an Inbox card, who asked Semp (no tool of a chat writes into a space yet; the writer of a chat names the person from sp-e041f496-0481-4f23-9964-e2b9ced3bb7f on), and the user of an external client on `/mcp`. `````
- ````` each as an editor who is not the owner: ````` became ````` each as an editor who is not the owner, but a confirmed Inbox card and a task of a mail conversation as the owner, the only one who can make them in a space today: `````
- ````` a call of Semp's tool on behalf of the person: ````` became ````` a writer on the person's behalf (`onBehalfOfUserId` without a run, for no Semp chat tool writes into a space yet): `````
- ````` the third is unchanged; the timeline of the others holds the first. ````` became ````` the third is unchanged. `````

`issues/items/sp-e041f496-0481-4f23-9964-e2b9ced3bb7f.md`:

- ````` - What only the owner may do (grants, MCP tools, sharing, members) no tool does. ````` became ````` - What only the owner may do (grants, MCP tools, sharing, members) no tool does.⏎- **Who asked.** A write that a run on a chat makes in a project's tenant names the person as the one who asked: `requestedByUserId` (new, optional) of `WriterIdentity` (`chokePoint/writerKind.ts`) and of `AuthenticatedActor`. The server sets it from the stored run, for a run whose thread has the kind `chat`, as `findSpaceHandoffCaller` tells a chat today, so a run that the chat delegated to on the same thread has it too. The run is a row of the personal tenant, so it is read there, before the scope of the space is entered. It never comes from a tool's arguments. **Trap:** `onBehalfOfUserId` does not serve, for every write of an agent has it, a heartbeat's as well.⏎  - Every place that builds the writer of a run sets it: `writerIdentityOf`, the executor of an approval in `genericOperationGateway.ts`, which builds its own and reads the run again, and the calendar and mail tools.⏎  - The writer keeps `agentRunId` and `agentProjectItemId`; what may be read and what needs an approval depends on them as before.⏎  - `tasks/defaultAssignees.ts` gives a new task without the key `assignees` to `requestedByUserId` first; only then does a writer with `agentProjectItemId` mean nobody.⏎  - A heartbeat, a job, a run handed to the project's agent (it has no thread) and a run of that agent on its own name nobody. `````
- `````  A task Semp made in a shared project is assigned to who asked. ````` became ````` - A task made in a shared project by a chat is assigned to the member who asked alone, by the owner's chat and by an invited editor's, directly, by a run the chat delegated to, and after an approval; with people named it has those. One made there by a heartbeat, by a job and by the project's agent, on its own and in a run handed to it by a chat, has nobody. A chat's write is still held for approval, and refused a sensitive database, as it is without the name of who asked. ````` as its own line
- ````` backend/packages/data/src/chokePoint/{schemaCoreModuleManifest.ts,i18n/} (the names of the three tools), ````` became ````` backend/packages/data/src/chokePoint/{schemaCoreModuleManifest.ts,i18n/} (the names of the three tools), backend/packages/data/src/chokePoint/writerKind.ts, backend/packages/data/src/tasks/defaultAssignees.ts, backend/packages/data/src/{calendar/calendarAgentTools,mail/mailAgentTools}.ts, backend/packages/data/src/__tests__/, `````
- ````` - backend/packages/agent-runtime/src/, backend/services/alldots-agents/src/ ````` became ````` - backend/packages/application/src/{genericApplicationService,genericOperationGateway}.ts, backend/packages/shared/src/genericOperations/actor.ts, tests of them⏎- backend/packages/agent-runtime/src/, backend/services/alldots-agents/src/ `````
- ````` (*Trusted tenant sources*, *Scope API*) ````` became ````` (*Trusted tenant sources*, *Scope API*), docs/architecture/domain-calendar-tasks-and-media.md (who a new task belongs to: a task a chat makes belongs to who asked) `````

`issues/items/sp-929bcb78-87d6-4d43-9da6-a271f6aca09d.md`:

- ````` - The owner moves it out into a personal project, and another one out with `projectId: null`; ````` became ````` - An editor who is not the owner makes a task from a mail conversation of the shared project (`POST /api/mail/threads/:threadId/tasks` in its space): it is assigned to them alone. From an Inbox card they cannot make one there by design, for a card goes only into a shared project its person owns: the confirmation is refused with `403 space_owner_required` and nothing is written. The task their card makes in their personal tenant, moved into the shared project, is theirs alone there.⏎- The owner moves it out into a personal project, and another one out with `projectId: null`; `````
- ````` backend/packages/data/src/__tests__/notificationKindPolicy.unit.test.ts ````` became ````` backend/packages/data/src/__tests__/{notificationKindPolicy.unit,spaceTaskAssignment}.test.ts, backend/packages/data/src/inbox/__tests__/spaceConfirm.test.ts `````

## How a deleted account leaves its open tasks

Question: section 3 takes a person off their open tasks "in the transaction of the end". A leave and a removal are one space's transaction, but the deletion of an account and the replay of the deletion ledger end the memberships of every space in one transaction of the personal tenant. Where do these write the tasks? Decided by the controller; read at `96cc5630c` and `717b3e9b7` (11/16).

- *Write the tasks of every space in the one transaction* is rejected: it would be a second exception to "one transaction, one tenant", which only the move of a project has, and for a reason: a project must be in exactly one tenant at every moment. Nothing like it holds here.
- *End each membership in a transaction of its own before the deletion begins* (the branch at `717b3e9b7`) is rejected: a deletion refused afterwards, or one that dies between two spaces, has already put the person out of some of them while the account lives on.
- **The transaction stays as it is and queues one idempotent job for each space** (chosen). Memberships and jobs commit together or not at all, and each job writes in the scope of its own space. The price is a short time in which a task names somebody who left. It is in nobody's day then, so nobody sees more than before.
- **The job is queued on the transaction's client, but in the space's scope** (chosen). *Queueing it in the scope of the transaction* is rejected: it would give the job the personal tenant, which is being deleted, and the job would do nothing without a word. *The space's id in the payload* is rejected: a job's tenant never comes from its payload.
- *Leave it to the purge of the account* (`eraseUserFromItems`), which takes the id out of every task, is rejected: the purge may wait for days for Apple's answer or for a space that is being deleted, and the task is in nobody's day all that time. It does cover a space that is suspended when the job runs, whose jobs end without effect.

Touches also gets `writerKind.ts` and `data-model-and-writes.md`, which the work changes already.

Exact changes in `issues/items/sp-fff1bb0e-bcbd-42f5-bc48-c5c7236ddf42.md`:

- ````` is taken out of `assignees` of the open tasks (`notDone`) of the space, in the transaction of the end. A task that was theirs alone is then assigned to nobody and in everybody's day; else it would be in nobody's. Finished tasks keep the name. ````` became ````` is taken out of `assignees` of the open tasks (`notDone`) of the space (`tasks/unassignFormerMember.ts`, new). A task that was theirs alone is then assigned to nobody and in everybody's day; else it would be in nobody's. Finished tasks keep the name.⏎⏎- **A leave and a removal** do it in the transaction that ends the membership, which runs in the space's scope.⏎- **The deletion of an account and the replay of the deletion ledger** end the memberships in their one transaction in the scope of the personal tenant, as today (`removeUserFromSpaces`), and touch no item of a space there. For each space whose membership it ended, that transaction queues the job `formerMemberUnassign` (`CORE_TASK_NAMES.FORMER_MEMBER_UNASSIGN`, in the same file; affinity `api`, a `tenant` task of the space, payload `{ userId }`, job key `former-member-unassign:<space id>:<user id>`), so a deletion that is refused queues none. The job does the same as a leave, in a transaction of its own in the space's scope. No transaction covers two tenants.⏎- **Trap:** `enqueueJob` takes the job's tenant from the scope, and the scope of this transaction is the personal tenant. That one is `deleting` when the job runs, and a job of a tenant that is not active ends without doing anything. So `enqueueJob` is called on the transaction's client in the space's scope, entered through `runDetachedAsSystem`. Nothing else runs in that scope there: adding a job touches no tenant's rows.⏎- The job reads the tasks anew under their locks and takes out this one person only. It has nothing to do when it is repeated, when the task was given to somebody else meanwhile, and when the purge of the account was faster, which takes the id out of every task, the finished ones too. In a space that is being deleted it ends without an error.⏎- Until the job ran, such a task still names the person and is in nobody's day: nobody sees more than before. `````
- ````` *Assignment* and the end of a membership. ````` became ````` *Assignment*, the end of a membership, *Scope API* (what else `runDetachedAsSystem` is used for), and *Account deletion and purge* (the job, also in the list of queued jobs that name a member); `docs/architecture/data-model-and-writes.md`: when a `member` value goes with its member. `````
- ````` - backend/packages/data/src/tasks/{defaultAssignees,taskAssignedHook,carriedAssignees}.ts, backend/packages/data/src/domainWriteHooks.ts ````` became ````` - backend/packages/data/src/tasks/{defaultAssignees,taskAssignedHook,carriedAssignees,unassignFormerMember}.ts, backend/packages/data/src/domainWriteHooks.ts⏎- the job: backend/packages/queue/src/index.ts (name, affinity, tenancy), backend/packages/data/src/worker.ts, its class `none` in `itemsClasses.ts` below, its case in backend/services/alldots-api/src/__tests__/tenantIsolationJobs.test.ts `````
- ````` chokePoint/{itemWrites,itemsStore,hooks}.ts ````` became ````` chokePoint/{itemWrites,itemsStore,hooks,writerKind}.ts `````
- ````` tenancy/{membershipsStore,spaceMembers,spaceMemberErasure}.ts ````` became ````` tenancy/{membershipsStore,spaceMembers,spaceMemberErasure,deleteAccount,tenantPurgeJob}.ts `````
- ````` - docs/architecture/{domain-calendar-tasks-and-media,tenancy-and-security}.md ````` became ````` - docs/architecture/{domain-calendar-tasks-and-media,tenancy-and-security,data-model-and-writes}.md `````
- ````` the first has nobody, the second the other member, the third is unchanged. ````` became ````` the first has nobody, the second the other member, the third is unchanged.⏎- A member with these three tasks in each of two spaces deletes their account, and the same by a replay of the deletion ledger: the memberships have ended and the deletion of the account has begun, one job waits for each space with that space as its tenant, and until it ran the tasks still name the person and no other member's timeline has gained one. After it the tasks are as after a leave, in both spaces. A second run of the job changes nothing, no `version` either. A task given to somebody else before it ran keeps them. A space deleted meanwhile lets the job end without an error. A refused deletion (the owner of a space with another member, the last admin) has ended no membership and queued no job. `````

## Which issue adds `requestedByUserId` (2026-12-26)

Question: point 3 above lets `sp-e041f496-0481-4f23-9964-e2b9ced3bb7f` (13/04) add the field and change the default. 11/16 writes the default now. Which of them adds the field? Decided by the controller; read at `ad40f1efe` (11/16).

- **11/16 adds the field and reads it, 13/04 sets it** (chosen). The rule of whose a new task is then stands whole in one file, with its test, and 13/04 changes neither `writerKind.ts` nor `defaultAssignees.ts`. 13/04 comes after 11/16.
- *13/04 adds and reads it* is rejected: the default would be written so that every chat's task has nobody, and opened again for it.
- Nothing reads differently until 13/04: no writer names anybody before it.

This replaces the word "new" for `WriterIdentity` in the changes of 13/04 above.

Exact changes in `issues/items/sp-fff1bb0e-bcbd-42f5-bc48-c5c7236ddf42.md`:

- ````` when its approval was given by a person. Its tasks concern everybody until somebody takes them. ````` became ````` when its approval was given by a person. Its tasks concern everybody until somebody takes them.⏎- **Who asked.** The writer takes an optional `requestedByUserId` (new, `WriterIdentity` in `chokePoint/writerKind.ts`), which the default reads before the acting user and before `agentProjectItemId`: the task belongs to that person. Nothing sets it here; sp-e041f496-0481-4f23-9964-e2b9ced3bb7f does. `````
- ````` - backend/packages/data/src/chokePoint/{itemWrites,itemsStore,hooks,writerKind}.ts (the default is registered, for the choke point knows no domain) ````` became ````` - backend/packages/data/src/chokePoint/{itemWrites,itemsStore,hooks,writerKind}.ts (the default is registered, for the choke point knows no domain; `WriterIdentity.requestedByUserId`) `````
- ````` - A task made by the project's agent, with and without an approval, by a heartbeat and by a job has nobody. ````` became ````` - A task made by the project's agent, with and without an approval, by a heartbeat and by a job has nobody. One whose agent writer has a `requestedByUserId` belongs to that person. `````

Exact changes in `issues/items/sp-e041f496-0481-4f23-9964-e2b9ced3bb7f.md`:

- ````` `requestedByUserId` (new, optional) of `WriterIdentity` (`chokePoint/writerKind.ts`) and of `AuthenticatedActor`. ````` became ````` `requestedByUserId` of `WriterIdentity` (there since sp-fff1bb0e-bcbd-42f5-bc48-c5c7236ddf42, set by nobody yet) and of `AuthenticatedActor` (new, optional). `````
- `````   - `tasks/defaultAssignees.ts` gives a new task without the key `assignees` to `requestedByUserId` first; only then does a writer with `agentProjectItemId` mean nobody. ````` became `````   - `tasks/defaultAssignees.ts` already gives a new task without the key `assignees` to `requestedByUserId` first; only then does a writer with `agentProjectItemId` mean nobody. `````
- ````` backend/packages/data/src/chokePoint/writerKind.ts, backend/packages/data/src/tasks/defaultAssignees.ts, backend/packages/data/src/{calendar ````` became ````` backend/packages/data/src/{calendar `````

## Whom the end of a membership takes off a task (2026-12-26)

Question: section 3 takes "this one person only" out of `assignees`. What about a second former member on the same task, whose own job still waits? Decided by the controller; the code of 11/16 does it (`tasks/carriedAssignees.ts`).

- **They go with the first one, and every active member stays** (chosen). A write of `assignees` may name active members only, so one that kept the second former member would be refused, and the first job could never finish while it waits for the other.
- *Take out one person only* is rejected for that reason. *Let this write name a former member* is rejected: it would open the rule of the choke point for a name that the next job takes out anyway.

Exact changes in `issues/items/sp-fff1bb0e-bcbd-42f5-bc48-c5c7236ddf42.md`:

- ````` takes out this one person only. ````` became ````` takes out this person, and with them anyone else on that task who is no longer an active member, whom a write may not name; every active member stays. A leave and a removal do the same. `````
- ````` A task given to somebody else before it ran keeps them. ````` became ````` A task given to somebody else before it ran keeps them. A task that two members with deleted accounts and an active one share keeps the active one alone after the first of the two jobs, and the second changes nothing. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25, the sections after the first *Exact changes* 2026-12-26.
