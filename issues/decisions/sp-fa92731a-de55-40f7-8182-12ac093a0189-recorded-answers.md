# What stays of an erased account in a space: page summaries, former values and a late sync

Correction of `sp-fa92731a-de55-40f7-8182-12ac093a0189` ([shared-spaces-10 18/18]), Task item 3, after
`sp-fa92731a-de55-40f7-8182-12ac093a0189-places-of-the-id.md`.

## Question

The implementer found that `page.get` in its summary form returns `lastEditedByUserId`, which is neither an item nor a view. A
run of an agent in a space stores that answer in `agent_run_events`, and the purge clears only `docs.last_edited_by_user`. Does
the list have to name it, and does any other recorded answer hold an id that the list does not name?

They also found that the sentence of the earlier correction on a late sync of an MCP server, which "writes the id into
`credential_access_log.actor_id` once more", is not true of the code. Is that so?

## Options

1. Page summaries:
   - *Read them as a kind of item.* Rejected: a summary describes a document and has a type of its own.
   - *Leave the field out of what an agent gets.* Rejected: it changes an operation in a correction of a list, and the id leads
     to nobody once the account is gone.
   - *Name them.* Chosen.
2. Former values of a changed item. The answer of `item.patch` holds the item and, in `previous`, the values the write replaced;
   the step also stores them as `before`. A member whom an agent took off a task is in these values and no longer in the item.
   - *Count them as part of "items".* Rejected: the item recorded there does not name the member, so the list could be read as
     leaving this place out.
   - *Name them.* Chosen.
3. The sentence on a late sync:
   - *Keep it.* Rejected: no sync that starts after the purge can write the id, as the reason below shows.
   - *Take the job out of the list as well.* Rejected: its payload holds `actingUserId` until it has run or is pruned.
   - *Take the sentence out and keep the job.* Chosen, here and in
     `sp-fa92731a-de55-40f7-8182-12ac093a0189-places-of-the-id.md`.

## Decision

Both proposals are adopted, and the former values of a changed item are named beside the page summaries.

## Reason

The answers of all generic operations were compared with their types in `packages/shared/src/genericOperations/port.ts`. A user
id is in `Item` (`createdBy`, `lastEditedBy` and the values of a `member` property), in the `previous` of `item.patch`, in the
filter of a `View` and in `PageSummary`. Databases, properties, relations, facets, search results, page changes and the Markdown
form of a page have no field for one.

Only the active owner copies an MCP server into a space (`mcpServerSpaceCopy.ts`), so the job names the owner of that time. An
account cannot be deleted while its user owns a space with another active member, and a space the user owns alone is deleted
with the account. So in a space that remains, this person has handed it over before. `transferSpaceOwnership` deletes the
credential and empties `connectionConfig` of every MCP server of the space in the same transaction, those in the trash included.
A sync that starts later fails at the empty connection, before the only step that writes the access log, and that step writes
nothing where no credential is stored.

No behavior of the code depends on this correction.

## Exact changes

### sp-fa92731a-de55-40f7-8182-12ac093a0189

Old:

```text
   names this step, and lists every place where the id alone stays: the payload of a decided approval request; items and
   views recorded as the result of a request, of a run's step or of another member's stored response; the arguments of an
   approval request or of a run's step that name the member, for example as an assignee; the saved filters of a view
   (`views.config`); the values of a `member` property that was deleted before the purge, which stay in `items.properties`;
   and a queued job of the space that names the member (calendar pairing and reply, badge refresh, push dismissal, the run of
   a heartbeat that a member started, the sync of an MCP server copied to the space), until it has run or, once its attempts
   are used up, is pruned; such a sync that runs only after the purge writes the id into `credential_access_log.actor_id`
   once more. Beside the list it says that text which a member or an agent wrote, a run's task and result included, is
   content and stays as written. The paragraph **Assignment.** says that the notification's `payload` holds `assignerUserId`
   and that the purge of that account deletes it. The paragraph on `member` properties in
   `docs/architecture/data-model-and-writes.md` says that the purge does not reach the values of a deleted property. The
   comments in `spaceMemberErasure.ts` and above "are each classified" in `spaceDeletion.test.ts` say the same as the
   document.
```

New:

```text
   names this step, and lists every place where the id alone stays: the payload of a decided approval request; items (a
   changed one with its former values), views and page summaries recorded as the result of a request, of a run's step or of
   another member's stored response; the arguments of an approval request or of a run's step that name the member, for
   example as an assignee; the saved filters of a view (`views.config`); the values of a `member` property that was deleted
   before the purge, which stay in `items.properties`; and a queued job of the space that names the member (calendar pairing
   and reply, badge refresh, push dismissal, the run of a heartbeat that a member started, the sync of an MCP server copied
   to the space), until it has run or, once its attempts are used up, is pruned. Beside the list it says that text which a
   member or an agent wrote, a run's task and result included, is content and stays as written. The paragraph **Assignment.**
   says that the notification's `payload` holds `assignerUserId` and that the purge of that account deletes it. The paragraph
   on `member` properties in `docs/architecture/data-model-and-writes.md` says that the purge does not reach the values of a
   deleted property. The comments in `spaceMemberErasure.ts` and above "are each classified" in `spaceDeletion.test.ts` say
   the same as the document.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-24
