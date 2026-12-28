# What stays of an erased account in a space: views, two more jobs, and written text

Correction of `sp-fa92731a-de55-40f7-8182-12ac093a0189` ([shared-spaces-10 18/18]), Task item 3.

## Question

The implementer found that the list of the places where the id alone stays leaves out a view recorded as the result of a run's
step. Is that so, and does the list leave out anything else? Read against the implementer's branch at `bb6da1e43`.

## Options

1. Recorded views:
   - *Read "items" as including views.* Rejected: a view is no item, and its saved filter can name a member by `assignees`.
   - *Remove the id from recorded results.* Rejected for the reason in
     `sp-7ad9873d-16aa-49f8-b5ce-2f2ca152f8b3.md`: they are the record of what an agent got at the time.
   - *Name views beside items.* Chosen. An agent of a space may call `view.list` and `view.get`, whose result holds
     `View.config`, and the step is stored in `agent_run_events`.
2. Two queued jobs of a space that name a member and are not in the list. The fire job of a heartbeat that a member starts by
   hand holds `triggeredByUserId`. The sync of an MCP server that an owner copies to the space (`mcpServerSync`) holds
   `actingUserId`.
   - *Leave them out, since they are rare.* Rejected: the Task asks for every place. The owner, for example, can hand the space
     over and delete their account while the job waits or, after a failure, before it is pruned.
   - *Cancel or rewrite the jobs in the purge.* Rejected: it would be new behavior in a change that corrects a list, the same
     holds for the other jobs in the list, and the id leads to nobody.
   - *Name both.* Chosen. Neither writes the id when it runs only after the purge. The actor of a heartbeat in a space is the
     owner. The sync finds no connection and no credential: the owner who copied the server can be purged from the space only
     after handing it over, and the handover removes both from every MCP server of the space.
3. Text that a member or an agent wrote:
   - *Leave it unsaid.* Rejected: an agent reads the ids in `assignees` and may repeat one in its result, so a list of "every
     place" would not be true.
   - *Add it to the list.* Rejected: text can hold a name as well, and the list is about the id alone.
   - *Say beside the list that written text is content and stays.* Chosen: the program epic keeps what a member wrote.

## Decision

The proposal is adopted. The two jobs and the sentence on written text are added in the same correction.

## Reason

The tenant tables and the queued jobs that a space can hold were read for a user id outside a column of its own. These hold
none: rollups in `items.computed` (counts, numbers and dates), the search index, the configuration of a property (a `member`
property takes no default), the rule and the task of a heartbeat, the snapshot and the description of an approval request,
`task_recurrence.template`, the payloads of the other notifications in a space, and the jobs of runs, scheduled heartbeats,
approvals and exports. The change log names a user only in rows of that user, which the purge deletes. Semp's stored steps and
changes exist in a personal tenant only; in a space, a heartbeat's thread holds the text of the result and nothing else.

No behavior of the code depends on this correction. The document and the two comments that the Task names change.

## Exact changes

### sp-fa92731a-de55-40f7-8182-12ac093a0189

Old:

```text
   names this step, and lists every place where the id alone stays: the payload of a decided approval request; items recorded as
   the result of a request, of a run's step or of another member's stored response; the arguments of an approval request or of
   a run's step that name the member, for example as an assignee; the saved filters of a view (`views.config`); the values of a
   `member` property that was deleted before the purge, which stay in `items.properties`; and a queued job of the space
   that names the member (calendar pairing and reply, badge refresh, push dismissal), until it has run or, once its attempts are used up, is
   pruned. The paragraph **Assignment.** says that the notification's `payload` holds `assignerUserId` and that the purge of
   that account deletes it. The paragraph on `member` properties in `docs/architecture/data-model-and-writes.md` says that the
   purge does not reach the values of a deleted property. The comments in `spaceMemberErasure.ts` and above "are each
   classified" in `spaceDeletion.test.ts` say the same as the document.
```

New:

```text
   names this step, and lists every place where the id alone stays: the payload of a decided approval request; items and
   views recorded as the result of a request, of a run's step or of another member's stored response; the arguments of an
   approval request or of a run's step that name the member, for example as an assignee; the saved filters of a view
   (`views.config`); the values of a `member` property that was deleted before the purge, which stay in `items.properties`;
   and a queued job of the space that names the member (calendar pairing and reply, badge refresh, push dismissal, the run of
   a heartbeat that a member started, the sync of an MCP server copied to the space), until it has run or, once its attempts
   are used up, is pruned. Beside the list it says that text which a member or an agent wrote, a run's task and result
   included, is content and stays as written. The paragraph **Assignment.** says that the notification's `payload` holds
   `assignerUserId` and that the purge of that account deletes it. The paragraph on `member` properties in
   `docs/architecture/data-model-and-writes.md` says that the purge does not reach the values of a deleted property. The
   comments in `spaceMemberErasure.ts` and above "are each classified" in `spaceDeletion.test.ts` say the same as the
   document.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-24
