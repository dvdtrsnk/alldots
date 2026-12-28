---
schemaVersion: 1
id: "sp-9ba7dfeb-b0ed-4b71-8eef-f5ce7ce21904"
title: "[shared-spaces-8 11/15] Keep a member's notes and privacy choice when their event enters a space"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-0ab21926-948a-400e-a70d-c16a7554ead6"
assignees: []
milestone: null
createdAt: "2026-12-22T11:42:23.559Z"
updatedAt: "2026-12-22T13:08:56.876Z"
closedAt: "2026-12-22T13:08:56.876Z"
source: null
approval: {"specSha256":"083b56b98c8e4a238bb7fdff0b26b747474db886e8fd230ca61cdfb5f3301ce1","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-22T11:49:34.007Z"}
resolution: {"pullRequests":[],"commit":"52b6bcf6e1c4e1b8a8bac3b966d69ffdf0f934b9","at":"2026-12-22T13:08:56.876Z"}
---
**Blocked by:** none

## Context

Part of the shared spaces program (sp-8f57fc03-6223-440a-a6b1-525a9f722da6), epic sp-0ab21926-948a-400e-a70d-c16a7554ead6. An independent review of
the program's merged code found two defects in how a member's event enters a space. Both were proven with an
integration test on the runtime-role pool. Paths are under `backend/packages/data/src/`.

**Notes are erased.** When a member's personal calendar copy of a meeting is bound to a space Event, the personal Event
is deleted and purged in one transaction (`removePersonalItems`, `calendar/calendarBinding.ts`), so nothing reaches the
trash. The page of an Event (`docs`, with its updates, snapshots and history) goes with the item through the key's
`ON DELETE CASCADE`. The only guard, `hasLinkedContent`, looks at the relations `transcript`, `actionItems`,
`hostedTasks`, `completedTasks` and `files` and never at the page. So the notes a member wrote on their own event's page
are gone for good on every path that ends in `removePersonalItems`:

- another member attaches the same meeting, and the job `calendarSpaceEventPairing` pairs this member's copy
  (`pairCopies`, `calendar/sync/spaceEventPairingJob.ts`): the author of the notes does nothing and is told nothing;
- the member joins a space that holds the meeting (the same job, with `{ userId }`);
- the member accepts a merge proposal (`acceptMergeProposal`, through `readCopy` and `pairCopies`);
- the member attaches the event themselves (`readAttachPlan`, `moveToSpace`).

The recorded rule is the opposite: content that cannot follow is a refusal with a reason instead of a silent loss, and a
copy that holds a transcript, action items, tasks or files stays personal
(`issues/decisions/sp-9aeab274-0999-48d3-81ae-5dc8f91a896f.md` section 2, `issues/decisions/sp-0b0d3493-4777-4609-95c4-58d68e62d518.md` section 3).

**The privacy choice of a repeated attach is lost.** `attachEventToSpace` runs three transactions: the plan in the
personal tenant, `writeSpaceEvents` in the space, `moveToSpace` in the personal tenant. When the last one refuses (409,
the event changed meanwhile) or dies, the space Event and an active `sourceOfTruth` binding with
`private_details = false` are already committed. When the member repeats the attach with `privateDetails: true`,
`ensureSpaceEvent` clears `description` and `url` of the space Event, but `insertActiveSpaceEventBinding` meets its
`ON CONFLICT DO NOTHING` and answers the old row, and `writeSpaceEvents` ignores the difference. The binding stays public:
the next provider change of the description or link is published to every member of the space, and the next push erases
both from the member's own calendar. An observer the pairing job bound between the two attempts inherited `false` too.

## Task

1. **Page content keeps an event personal.** An Event whose page has content counts as linked content, everywhere
   `hasLinkedContent` decides: the pairing job leaves the copy, and the whole series when an exception has the content,
   personal as it does for a transcript; the attach answers 409 `event_not_attachable` with the reason `linkedContent`;
   accepting a merge proposal answers 409 `event_not_mergeable` with the reason `linkedContent`. A page has content when it
   holds any block other than an empty text placeholder, or an inline database (`databases.parent_item_id`) or a subpage
   hangs under the Event. The mere existence of a `docs` row is not content: opening an event's page creates an empty one.
   Read the page through the readers of `docs/`; add one there when none fits.
2. **No window between the check and the purge.** The check that decides is the one in the transaction that purges, under
   locks that keep a concurrent write of the page out: a first `docs` row of the Event, an appended update and a new
   inline database either commit before the check, which then sees them, or wait for the transaction and find the Event
   gone. `moveToSpace` makes the check too and answers its 409 conflict; `pairCopies` leaves the copy personal.
   - The deciding page check runs after each Event is soft-deleted and held `FOR UPDATE` by `lockTrashedItemBefore`, before
     its purge; content found there rolls the transaction back. `lockItemById` alone (`FOR NO KEY UPDATE`) does not keep a
     first `docs` row out. The relation checks of `hasLinkedContent` stay before the soft delete.
   - Read the page through `loadDocWithClient`, whose `doc_snapshots` lock every append takes first; never lock `docs` first.
   - `databases.parent_item_id` has no foreign key, so `createDatabase` (`chokePoint/databasesStore.ts`) reads its parent item
     `FOR KEY SHARE` and refuses one that is gone.
3. **The repeated attach applies the choice of the repeat.** In the space transaction of an attach, when the binding that
   exists holds another `private_details` than the request, every active binding of that Event gets the request's value,
   the observers' included. Do this first in that transaction: find the existing Event by its idempotency key, lock its
   active bindings `FOR UPDATE` in id order, set the value, and only then refresh the Events' content, because a sync takes
   its binding before the item. Do not change `insertActiveSpaceEventBinding` to update on conflict: the pairing uses it.
4. **A running sync uses the current choice.** `writeInSpace` (`calendar/sync/boundEventSync.ts`) takes `privateDetails`
   from the binding row it re-reads under its lock when it builds the patch or the exception, not from the binding the
   pass read earlier.
5. **Documents.** `docs/architecture/domain-calendar-tasks-and-media.md`, section *Calendar bindings*: the page among what
   keeps a copy personal and refuses an attach or a merge, and what a repeated attach does with the privacy choice (the
   text calls the binding insert a no-op on a repeat).
6. **Tests.** Integration tests for every acceptance criterion, with notes written through the production document write
   path. Also cover that the pairing job and an accepted merge proposal inherit `private_details` from the Event's
   `sourceOfTruth` binding; no test fails today when `pairCopies` stops doing so.

## Touches

- backend/packages/data/src/calendar/calendarBinding.ts
- backend/packages/data/src/calendar/calendarBindingStore.ts (one new function)
- backend/packages/data/src/calendar/sync/spaceEventPairingJob.ts
- backend/packages/data/src/calendar/sync/boundEventSync.ts (`writeInSpace`)
- backend/packages/data/src/docs/ (a reader of an item's page content)
- backend/packages/data/src/chokePoint/databasesStore.ts (`createDatabase`: the parent's lock)
- backend/packages/data/src/__tests__/calendarBinding.test.ts, calendarSpaceEventPairing.test.ts, eventMergeProposals.test.ts
- docs/architecture/domain-calendar-tasks-and-media.md (*Calendar bindings*: the paragraphs on the attach, on pairing and
  on merge proposals)

## Scope

### In scope

- The page as linked content on every path that removes a personal Event, the lock that makes the check decisive, and the
  privacy choice of a repeated attach.

### Out of scope

- Moving or copying a page into the space: it would publish a member's notes.
- The refusal texts of the Apple app, which name recordings, files and tasks but not notes.
- Pushes, handovers and what trashing a bound Event does (sp-a695ce89-0f74-4d63-9e69-ac2fa237bcbf).
- Cleaning up a space Event whose attach never finished.

## Acceptance criteria

- Member B has text on the page of their personal copy of a meeting. A attaches the same meeting and the pairing job runs:
  B's copy stays a personal Event with its `event_remote_state` row, B has no binding, and the page reads back unchanged
  (integration test).
- The same holds when B joins a space that already holds the Event, and when the text is on one exception of a series: the
  whole series stays personal (integration tests).
- Attaching an Event, or a series with an exception, whose page has content answers 409 `event_not_attachable` with the
  reason `linkedContent` and changes nothing in either tenant (integration test).
- Accepting a merge proposal for an Event whose page has content answers 409 `event_not_mergeable` with the reason
  `linkedContent`, and the proposal stays open (integration test).
- An Event whose page holds only an inline database counts as having content; one whose page was opened and left empty is
  attached and paired as today (integration tests).
- A note committed after the plan was read and before the purge is not lost, both for the first write to a page and for a
  later one: the attach answers a conflict and the job leaves the copy personal (integration tests with a held lock).
- After an attach with `privateDetails: false` that fails between the space and the personal transaction, a repeat with
  `true` leaves one active `sourceOfTruth` binding with `private_details = true`. A later provider change of description and
  link followed by a sync leaves both empty on the space Event as another member reads it, and a rename pushed to the
  provider leaves its description and link as they were (integration test).
- An observer bound between the two attempts has `private_details = true` after the repeat, and its member's sync writes
  neither value into the space Event; a repeat with the same choice changes nothing; a repeat from `true` to `false` leaves
  the binding public like the content it wrote (integration tests).
- A test fails when `pairCopies` no longer passes on `private_details`.

## Execution

- Model: `claude-opus-5-6`.
- The program integrates on the branch `feature/shared-spaces`. Work in a worktree created from
  `origin/feature/shared-spaces`; the pull request targets `feature/shared-spaces`, never `develop`.
- Load `implement-issue` first, then the topic skills the Task touches.
- Write the failing test of a defect first and see it fail for the reason the Context gives, then fix the code.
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
