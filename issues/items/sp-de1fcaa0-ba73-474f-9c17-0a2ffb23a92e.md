---
schemaVersion: 1
id: "sp-de1fcaa0-ba73-474f-9c17-0a2ffb23a92e"
title: "[shared-spaces-13 14/14] Move a single item between two shared projects"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b"
assignees: []
milestone: null
createdAt: "2026-12-28T00:40:36.118Z"
updatedAt: "2026-12-28T13:43:03.481Z"
closedAt: "2026-12-28T12:22:12.273Z"
source: null
approval: {"specSha256":"146ff634a7e24eb3d8c754003bb855f059788086ada6fce4f52735f86409afe1","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-28T13:43:03.481Z"}
resolution: {"pullRequests":[],"commit":"7598232efa032c8c52a487e318a38c2a7d5cbe53","at":"2026-12-28T12:22:12.273Z"}
---
**Blocked by:** sp-c3dd6585-716f-478e-a47c-313d4b248808

## Context

Fourteenth issue of epic sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b, split off sp-c3dd6585-716f-478e-a47c-313d4b248808 on 2026-12-28. sp-929bcb78-87d6-4d43-9da6-a271f6aca09d moves an item from the personal tenant into a shared project, sp-c3dd6585-716f-478e-a47c-313d4b248808 out of one. Between two shared projects both answer their owner `409 item_not_shareable` with `{ "reason": null, "events": [] }`. This issue does that way and takes the answer away.

It is neither of the two in a row. What the person keeps about the item lies in a third tenant, their personal one, and nothing writes the content of one space into another: the return writes into a personal tenant only, and the parts of the share expect their source to be the person's own.

What is there already:

- from sp-929bcb78-87d6-4d43-9da6-a271f6aca09d: the route with every refusal, the direction `item` with `source_tenant_id`, `target_tenant_id` and `target_project_id`, the dry run, the preparation of files and pages, `item_move_failed`, and how content comes into a space that has items, options and copies already;
- from sp-c3dd6585-716f-478e-a47c-313d4b248808: `takeSpaceContent` for the items of a set, with the locks of a source that is a space, the health copies that go with a project, and the name and link of the notification for an item that stayed in a shared project.

Paths are under `backend/packages/data/src/` unless they start with `backend/` or `docs/`.

## Task

- Requests, answers and refusals are those of section 6 of `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-client-contract.md`, all of them; the sentence there that begins with "Until" is taken out. The dry run answers with `changesAudience` `true`. Only a person who owns both projects moves between them; the other refusals stay.
- **One transaction, three steps** (`moveBetweenOwnTenants`, direction `item`): the source A, the personal tenant P of the person, the target B, each entered once and never again. `space_tenant_id` of the transfer is B. The tenant rows of A and B are locked in the order of their ids, then the memberships, and the person's ownership of each is read under those locks. The checks and the end of each step are those the function has for a half. It is one transaction, because the end of either sharing between two commits would delete the parked rows or bring a person back twice.
- **A: takes.** `takeSpaceContent` with the set, as sp-c3dd6585-716f-478e-a47c-313d4b248808 made it. The parts' `take` does not run with A as its source: it writes what the person keeps into the tenant it takes from.
  - Of values and habits that are each member's own, those of the person who moves the item go along, the private note among them. Those of other members go as at the return.
  - An edge to something that stays in A becomes a pointer of the person. A's copies of people and companies stay, and so do the rows about them.
- **P: keeps the books.** Only what the person's tenant keeps about the item is written: the map of copies, parked rows, pointers, the document rows of `moved_ids` (below), the create keys of items that left (`moved_create_keys`), proposals to merge events, hand-offs of Semp to a moved project, the state and companions of events, and the mail kept for a shared event. No row of the item, no page and no bytes, not for a moment.
  - What names an item of the set is re-keyed from A to B. Parked rows that name no item stay with A.
  - The map of copies gets the rows of B; those of A's people and companies, and of its files that stay, stay as they are. The row of a health record goes as sp-c3dd6585-716f-478e-a47c-313d4b248808 takes it. A file or page of the set that is itself a copy takes its row along to B; when B has a copy of the same original, it arrives as an item of its own, without a row, so nothing written on it is lost.
  - Here the new copies for B get their ids, are read from the originals, and their `base` is written; `offer` stays empty, as for a share. Which copies B has is read before the transaction and compared in B's step. When it differs, the whole transaction rolls back and is tried again.
- **B: inserts**, with one set of insert code. The new composer turns what was taken into the input of the helpers with which the return and the parts of the share write a tenant, and exports them where needed. Where the input of a helper does not fit, the helper changes; no statement is written a second time.
  - B is not empty. An option key that B has with another meaning gets a new key, as at the return (`addReturnedOptions`).
  - Every task, open or finished, is assigned to the person who moves it (`assignMovedTasks`).
  - The private note is written as the member's value in B, not parked.
  - An event keeps the calendar binding of the person who moves it; one of another member ends as at the return. An event that the person who moves it reaches by mail stays reached by mail: their row of `shared_event_mail` is re-keyed to B with its guests, `adopted` and revision, and B gets its facts with the lock, that revision and B's copies of the guests, so a later end of B gives the invitations back. The move waits for messages and jobs of such an event as the return does. One reached by the mail of another member is a local event in B, without facts or lock; that member's rows are not touched, and what they answer later goes as sp-c3dd6585-716f-478e-a47c-313d4b248808 says. Mail of the item is taken along.
  - The agent of a moved subproject goes as the agent part of the share does it. A's own agent, views and grants stay.
- **Nothing taken stays unwritten.** A test lists every table a take of a set can touch by the classes of the parts (`transferTables.ts`) with whether B's step writes it and why not; a move of a full project compares the rows and statements of the tables it fills, and names those it does not fill, whose inserts are the ones of the return with its own tests. A new table of the take fails the test until it is listed. A second one lists every table of the personal tenant that names a space (`space_tenant_id`, read from the catalog) with what P's step does with it; a table that is not in the list fails it.
- **People and companies.** The item takes B's copy of the same original, or a new one made from the original with what sp-77fa143c-90d1-4e73-83ee-31b64361ebe4 withholds, never from the copy of A. A copy that B has keeps its `base`. A person or company of A that has no original does not go along; the link stays with the person who moves the item as a pointer.
- **Files** are prepared before the transaction, read in A and written for B, and so is what a document left in B lacks of its page; the documents of the other pages are written by the move, as on the way out. For a new copy that B gets from an original, the bytes of the file's original, and the page of the person's or company's original, are read in P; nothing is written there. The request is answered with 202, and the item stays in A for everybody while it waits. A copy of a file in A that stays there, because something that stays uses it, is treated as a person is: B takes its copy of the same original, or a new one made from the original. A file that stays and has no original does not go along; the link stays with the person who moves the item as a pointer. sp-c3dd6585-716f-478e-a47c-313d4b248808 has the same two cases on the way out.
- **An event that stands in the way** refuses the move and the dry run as sp-929bcb78-87d6-4d43-9da6-a271f6aca09d does, by the calendars of the person who moves.
- **Health records** (functions of sp-09838d58-02a7-4449-ae5b-3ebc3f79698d). A project that is moved leaves none in A, as sp-c3dd6585-716f-478e-a47c-313d4b248808 does it. The live records of the person that were shown at it are shown in B, as sp-929bcb78-87d6-4d43-9da6-a271f6aca09d does for a project that is moved in; a link of anybody else goes. A moved task or file leaves no record behind, and its link to one of the person's own becomes the person's own.
- **Late requests.** `readRequestTranslation` already goes from one living space through the words of the personal tenant into another; this issue proves it for B. The way between writes no row of `moved_ids` that translates an id or a key: its key holds one new id for each old one, so a later return of A would keep the one that B has. The pages of the set are the exception, as on the way out: a row of the kind `document` names the item, which keeps its id, and the later return of A does not know the page.
- `docs/architecture/tenancy-and-security.md`: the third tenant, in *Scope API* and in the paragraph on the transaction of `moveBetweenOwnTenants`; and what the step in between may write.

## Touches

- backend/packages/data/src/projectTransfer/ (a new file for B's step, `moveItemToProject.ts`, `itemSet.ts`, `moveBetweenOwnTenants.ts`, `returnTake.ts`, `returnContent.ts`, `parkedRowsStore.ts`, `copiesStore.ts`, `movedCreateKeysStore.ts`, `movedIdsStore.ts`, `personalSpaceLinksStore.ts`, `prepareBlobs.ts`, `preparePages.ts`, `transferSteps.ts`, `transferJob.ts`, `transferTables.ts`, `translateRequest.ts`, `sharedHealthRecords/`, `parts/`, tests)
- backend/packages/data/src/calendar/ (the stores of the state, the companions and the merge proposals of events, re-keyed from A to B)
- backend/packages/data/src/semp/ (`sempSpaceHandoffsStore.ts`, re-keyed from A to B)
- backend/packages/data/src/mail/sharedMail/sharedMailStore.ts (the records of the kept mail of a moved project, taken in A and written in B)
- backend/packages/data/src/testSupport/ (fixtures of the move tests)
- backend/services/alldots-api/src/ (`moveItemHandler.ts`, tests)
- docs/architecture/tenancy-and-security.md, issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-client-contract.md (section 6, the one sentence)

## Scope

### In scope

- What the Task lists.

### Out of scope

- The ways into and out of a shared project. Between projects of different owners. Picker and sentence in the clients (epic 12). Moving several items in one request.

## Acceptance criteria

- The owner of two shared projects moves a task with subtasks, a repetition, a page and a file, and a subproject with everything below it, from one into the other: the members of the first lose them, those of the second read all of it, its tasks are assigned to the owner alone. What stays in the first is unchanged, row by row, copies of people among it. The dry run counts as the preview does and changes nothing.
- The owner's private note, pins, reminder and habit on the task are there once and for the owner alone; those another member of the first project had on it are in no row of the second.
- With the planted strings of `returnedContentIsolation.test.ts` (sp-77fa143c-90d1-4e73-83ee-31b64361ebe4) at the copy of a person in A that is still shared, and at a person whose sharing in a third project has ended: a task with the person is moved from A into project B. No row of B's space holds a planted string, and the owner's own sentence and phone of the person are there. A person of A without an original is in no row of B, and the owner sees the link.
- B has a copy of the person already: it is used and its `base` is unchanged. One that B gets between the reading and the move leads to one copy, after the transaction was tried again.
- B has an option with the key of one the task uses and another label: the task has its own option in B, and B's items keep theirs.
- A subproject at which a record of the owner and one of an editor are shown is moved into the other shared project: no item, document, blob or search row of either copy is left in the first, the owner's record is read in the second and the editor's is not. Stopped at each commit and repeated, the same.
- A task's project, an event and a subproject with an event whose push ended in `failed`, and with one that waits for a sign-in, are refused by the dry run and by the move with the reason and the event's name, unchanged; after the event was changed or trashed they move, and a change of the event in B reaches the owner's calendar once.
- The owner's meeting with guests invited by mail, and one that came to them by mail, are moved from A to B: no message is sent, a guest's answer and an update of the organizer reach the event in B, and after the end of B the owner has the guests with their answers. A meeting of an editor of A that came by mail is a local event in B.
- A subproject with an instruction and a heartbeat of its agent has both in B; the agent of A is unchanged.
- A task with a file whose move uses up its attempts, and one whose target stopped being shared meanwhile: the item is unchanged in A, and the owner has exactly one notification with its name and the link into A.
- The tests that stop the move stop after each of the three steps: nothing has changed in any of the three tenants. Those for the foreign tenant run for this way too, with a person who has stopped to own A or B before the locks. A log of statements shows each tenant entered once, and in P no statement that writes an item, a page or a blob.
- Two moves at once, one from A to B and one from B to A: both end, and neither waits for the other for good.
- A table added to the take fails the test of the tables until it is listed with whether B's step writes it and why not, and a table of the personal tenant that names a space fails the second test until it is in the list of P's step. The move of a full project compares the rows and statements of the tables it fills and names the others.
- A task the owner made personally and moved into A is moved to B; a device that repeats its create at the old address is answered with the task in B, not with a second one.
- A file copied into A, whose original the owner still has, goes with its task to B, once without and once with a copy of the same original there: B shows it, and after the end of B the owner has it once in the first case, and in the second nothing written on it is lost.
- A file copied into A is used by the task that moves and by one that stays: the staying task has it in A as before, and the moved one has B's copy of the same original, once with a copy already in B and once without. A file uploaded in A and used by both stays in A, no row of B names it, and the owner sees the link.
- A socket that opens the page of the moved task at its old document in A is told the item and B, also after A has ended.
- The owner moves a task with a person, a private note and a link to their diary from A to B, then ends B, and in another run ends A first and then B: the owner has the task, the note and the link once and the person once.
- A task changed offline in A before the move, its person and an option among the change, is changed in B after it (as sp-80e30530-0b02-4807-9faf-954a102c7921), also when A has ended meanwhile.
- No way answers `item_not_shareable` with `reason: null` for a task, event, file, transcript or subproject any more.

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
