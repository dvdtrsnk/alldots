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

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
