---
schemaVersion: 1
id: "sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce"
title: "[shared-spaces-11 13/13] Take a project’s mail along and bring it back"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-5c245428-a287-4510-a69a-8b09b356ad28"
assignees: []
milestone: null
createdAt: "2026-12-25T12:10:07.592Z"
updatedAt: "2026-12-26T10:27:07.073Z"
closedAt: "2026-12-26T10:27:07.073Z"
source: null
approval: {"specSha256":"4ef4f6f07aec5e9039a4a5d2b372e3a1c7fd0c8befc5d3123aa009fece582a3b","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-26T10:03:00.668Z"}
resolution: {"pullRequests":[],"commit":"2b20c85d2218d2ba01a25f332a734022ddd8c669","at":"2026-12-26T10:27:07.073Z"}
---
**Blocked by:** sp-80e30530-0b02-4807-9faf-954a102c7921, sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200, sp-b76a935d-a98e-49ac-8805-76eccab2315e, sp-934e82ab-8cce-41ce-bf16-b8a050c7ed08
## Context

Thirteenth issue of epic sp-5c245428-a287-4510-a69a-8b09b356ad28. sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200 keeps mail of a shared project as a copy in its space. This issue does the two ends: the conversations a project has when it is shared, and what becomes of all of them when the sharing ends. Decision: `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-project-transfer.md`, sections 3 and 5.

Paths are under `backend/packages/data/src/` unless they start with `backend/` or `docs/`.

## Task

### 1. Into the space

- The set: every live thread with an edge `Threads.project` to a project of the set. The move makes the pointer it makes for any personal item (sp-6ba8b9a9-92b6-4773-9fdb-4be2ed46ddca); no row of mail crosses in the move itself.
- The settle step `shareProjectMail`, after the invitations, adds each of these threads as the owner, in the way of the add of sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200 (section 2): it marks the pointer pending, and `shareMailThread` opens the source and copies. 50 threads per run, repeatable; a pointer whose source is there or was taken out is not marked again. A thread with nothing to copy is not marked. Its pointer stays in every case, also when the job withdraws the add, so the return finds it. An edge between the thread and a task, or a file, that moved becomes an edge of the copy.
- This issue gives the query that counts them, `listProjectMailThreadIds` (`projectTransfer/shareMail.ts`): the threads of the set that have something to copy. The preview itself is sp-5ba81059-535d-4c56-b30e-f5b11f5880d3's, which counts `shared.mailThreads` with it. A project moved in later by sp-929bcb78-87d6-4d43-9da6-a271f6aca09d takes its mail along in the same way.
- A thread assigned to the project between the move and the settle step is found by its pointer; mail triage gives none any more (sp-41f3c6c4-a290-4515-abc1-f8bf775523ed).

### 2. Back

In the move back (sp-b76a935d-a98e-49ac-8805-76eccab2315e), before the space becomes `deleting`. This removes the refusal of a return for a space that holds kept mail (`project_not_shareable`), which sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200 adds (section 4) and which stands until this issue, and its test becomes one of the return:

| The space's thread | Becomes |
|---|---|
| has a source of the project's owner whose thread still has a live message | the owner's own thread with an ordinary edge `Threads.project`, and its edges to tasks and files; the copy does not move. Messages of the copy that the owner's thread lacks move into it, looked up under `lockMailThreadMutation` of the personal tenant |
| only other people added it, or the owner's own is gone | moves to the owner with its ids as a thread without a mailbox, text and attachments included |

- A live message is one that may be shared by the rule of sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200: not in the trash, and not only in the mailbox's Trash, Junk or Drafts. So a thread the owner deleted, in the app or in their mailbox, falls into the second row; what is left of it stays where it is and gets no edge to the project.
- When the item of a thread of the first row is in the trash, the return takes it out: the item only, nothing is written to the mailbox. Without it the thread would be shown at the project and be gone from it when the trash is purged 30 days later. The project shows after the return the conversations it showed before.
- A copied thread that does not move, and each of its messages the owner's thread has, get a row in `moved_ids` (sp-80e30530-0b02-4807-9faf-954a102c7921), so a late request finds the owner's own.
- Mail without a mailbox is shown at its project, in search and in related lists, and in no folder list, count of unread or sync. Nobody can answer it as its account; a reply is a new mail of the owner's own. When it is taken out of its last project it goes to the trash for 30 days, for it has no other home. Sharing again copies it from its stored text.
- Archive, trash, and a mark as read or flagged work on a thread that has mail without a mailbox, and write nothing for that mail to a provider. Archive and trash move only the messages that have a mailbox; a thread with none answers as done with nothing moved, not `404` (`mailThreadRoutes.ts`). A mark is stored in the app and records no write for a provider (`mailMessageFlagSyncStore.ts`).
- A body that was never read is asked for once more before the move, for at most two minutes in all; what is missing comes with its snippet. The reason the space stored for it ends with the space, since personal mail stores none per message: reading the content of such a message answers `409 mail_content_unavailable` with the reason `mailboxUnavailable`.
- The rows of `personal_space_links` of the other members are deleted by a job in their tenants; their own mail is untouched.
- With `trash` only the root goes to the trash (sp-b76a935d-a98e-49ac-8805-76eccab2315e); its threads stay linked to it. A thread without a mailbox is purged when the last project it is linked to is purged.
- The class of each table of mail is in `transferTables.ts`. The purge's check of sp-b76a935d-a98e-49ac-8805-76eccab2315e counts what is left of a copy that did not move as nothing to keep.

### 3. Documents

`docs/architecture/domain-mail-and-inbox.md`: *Mail of a shared project* (both ends), mail without a mailbox in *Threads* and *Mailbox removal, restore and purge*.

## Touches

- backend/packages/data/src/projectTransfer/{shareMail,returnMail}.ts (new), backend/packages/data/src/projectTransfer/{returnMove,returnTake,returnEdges,prepareBlobs,blobReferences,movedRows,personalSpaceLinksStore,transferSteps,transferTables}.ts, tests
- backend/packages/data/src/mail/mailboxlessThreads.ts (new), backend/packages/data/src/mail/{mailThreadPredicates,mailThreadListQuery,mailThreadCandidates,mailThreadActions,mailThreadRoutes,mailMessageFlagSyncStore,mailThreadSpaceProjectRoutes}.ts, backend/packages/data/src/mail/sharedMail/, tests
- backend/packages/data/src/domainWriteHooks.ts
- docs/architecture/domain-mail-and-inbox.md, docs/architecture/tenancy-and-security.md (one line under *What comes back*)

## Scope

### In scope

- What the Task lists.

### Out of scope

- Screens (epic 12).

## Acceptance criteria

- A project with two conversations, a task made from one and a file of the other is shared: an invited person reads both, the task leads to the mail, and the space has as many conversations as `listProjectMailThreadIds` counted before. The owner's mailbox, folders and unread counts are unchanged.
- A thread whose messages are only in Junk or Trash when the project is shared has no copy in the space, and after the return it is at the project again.
- The step stopped after each commit and repeated gives each conversation once. The move itself holds no lock longer because of mail, with 500 conversations.
- **After the return** the owner has their own two threads at the project as before, and a third that a member added, with text and attachment. The member still has theirs. No row, blob or file of the copies is left.
- A message whose body could not be read before the return, and that comes to the owner without a mailbox, shows its snippet, and its content answers `mail_content_unavailable` with the reason `mailboxUnavailable`.
- A conversation both had added is the owner's own with the message only the member had received.
- **What the owner deleted before the return**, each checked right after it and again after the purge of the trash 30 days later. The item of a thread is in the trash and its messages live: the project has the owner's own thread, once, out of the trash. Its messages are in the trash, or all of them were moved to the mailbox's Trash, or are gone: the project has the copy, once, as a thread without a mailbox, and what is left of the owner's own has no edge to the project. No message changed its folder because of the return.
- The third conversation is in no folder list and no unread count; it is found by search; taken out of the project it is in the trash; sharing the project again shows it to the members, once.
- No mail leaves and no flag, move or deletion reaches a provider, in either direction. Archiving, trashing and marking as read succeed for the third conversation, and for one with mail both with and without a mailbox, and record no write to a provider for the mail without one.
- A move back that fails leaves the mail in the space readable.
- The round trip of sp-b76a935d-a98e-49ac-8805-76eccab2315e and the test of twins with planted strings cover mail.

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
