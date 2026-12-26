# Corrections to sp-82e201e5-b328-4b06-bf68-fca4ec89c5d3

## The answers and routes of a project's mail as the server has them (2026-12-26)

Question: building this issue showed seven places where the record or the contract differs from the server or from the code. What is right in each? Asked by the controller, on proposals of the implementer. Read on the base at `3bc46ba84` (`spaceReads.ts`, `mailThreadListQuery.ts`, `mailMessageAttachments.ts`, `mailDraftRouteHandlers.ts`, `calendarModuleManifest.ts`) and in the branch `bb/shared-spaces-12-24-pr` at `56b351938`.

- **The projects of a conversation are `{ "id", "name" }`** (chosen). sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200 has landed and answers them so (`listThreadProjects`), and the screen shows their names. *Ids alone, as the contract said* are rejected: the server would change for nothing, and the app would look every name up. The model of step 1 follows.
- **`addedByName` waits for the server** (chosen). A list row is that of `listMailThreads` without four fields and has neither `addedBy` nor `mine`. *Reading every thread for its list row* is rejected: a request for each row. *Dropping the field* is rejected: the screens would change twice. No open issue adds it to the row; the controller is told. The conversation itself names who added it.
- **The attendance has three routes** (chosen), one to read, `respond` and `invitees`. There is no `POST` to `.../attendance`.
- **The bytes of an attachment come from `/api/blobs/:id`** (chosen). No route of mail answers them.
- **`canChange` is required** (chosen). *Working it out from the bindings when it is missing*, as the branch does, is rejected: sp-c07c84f7-756b-4e6a-b253-592796a9a1de is a blocker now, so nobody meets such an answer, and the rule would be a second copy of the server's. *The order in words alone* is rejected: `issues.mjs ready` reads only the declared blockers, so the issue could start and land first.
- **Another sender makes the draft again with `replyTo`** (chosen). The body of `PATCH /api/mail/drafts/:id` is strict and has no `replyTo`, and a draft stays in the mailbox it was made in. Without `replyTo` the new draft would no longer be an answer in the project.
- **`ReturnedPage` in core and `ReturnedPagesRepository.kt` in domain** (chosen), as every other model that screens show and every other repository.

The other records of epic 12 were searched for the old wordings. Only sp-01b69e94-1796-4eed-8b73-12f6a153c2ce repeats one, the name in the list; sp-84bd84f8-1812-40cb-a373-a219e9327689 names who added a conversation in its header only.

Exact changes in `issues/items/sp-82e201e5-b328-4b06-bf68-fca4ec89c5d3.md`:

- ````` sp-bd7ccdad-6a8a-406d-8421-d018e4ee8f99, sp-ee0b9151-87b8-4953-a412-f1c069d51c35⏎ ````` became ````` sp-bd7ccdad-6a8a-406d-8421-d018e4ee8f99, sp-ee0b9151-87b8-4953-a412-f1c069d51c35, sp-c07c84f7-756b-4e6a-b253-592796a9a1de⏎ `````
- ````` until sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200, sp-0c5ac93c-91d3-4c5e-9e59-8a625947d97c, sp-c07c84f7-756b-4e6a-b253-592796a9a1de and sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c have landed.⏎ ````` became ````` until sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200, sp-0c5ac93c-91d3-4c5e-9e59-8a625947d97c and sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c have landed. sp-c07c84f7-756b-4e6a-b253-592796a9a1de is a blocker, because every answer of the bindings has to have `canChange` (step 4).⏎ `````
- ````` `subject`, `messages`, `projectIds`, `addedBy: List<MailAdder>` ````` became ````` `subject`, `messages`, `projects` (`id` and `name` of each), `addedBy: List<MailAdder>` `````
- ````` the three reads, a stored attachment, its `save`, the tasks and `project` of a thread, `GET` and `POST /api/calendar/events/:id/attendance`. Everything else of mail stays refused. ````` became ````` the three reads, the `save` of an attachment, the tasks and `project` of a thread, `GET /api/calendar/events/:id/attendance`, `POST /api/calendar/events/:id/attendance/respond` and `POST /api/calendar/events/:id/attendance/invitees`. Everything else of mail stays refused. The bytes of a stored attachment come from `GET /api/blobs/:id`, with the `blobId` the attachment has in the answer; that is no route of mail and is let through already. `````
- ````` `addedByName` (`null` for the person themselves) and the subproject's name ````` became ````` `addedByName` and the subproject's name `````
- ````` when it belongs to one. Actions `Retry`, `Refresh`, `LoadMore`, ````` became ````` when it belongs to one. `addedByName` is the member who added the conversation, `null` for the person themselves, once the server's list row names who added it; until then it is `null`, because only the answer of the thread has `addedBy` and `mine`, and no thread is read for the list. Actions `Retry`, `Refresh`, `LoadMore`, `````
- ````` so a draft opened later from the drafts knows them too.⏎ ````` became ````` so a draft opened later from the drafts knows them too. Changing the sender of an answer from the project's mail makes the draft again with `replyTo` (`D/MoveMailDraft.kt`), because a `PATCH` of a draft takes none.⏎ `````
- ````` For an event without a lock in the answer it is `null`.⏎ ````` became ````` For an event without a lock in the answer it is `null`. `canChange` is in every answer of a space; an answer without it is invalid data, and nothing is concluded from the bindings in its place.⏎ `````
- ````` `D/ReturnedPages.kt`, `X/HttpReturnedPagesRepository.kt` (new); ````` became ````` `C/ReturnedPage.kt` (the model), `D/ReturnedPagesRepository.kt`, `X/HttpReturnedPagesRepository.kt` (all new); `````
- ````` a project added while the editor is open is shown before the message goes. ````` became ````` a project added while the editor is open is shown before the message goes; another sender for an answer from the project makes a new draft with the same `replyTo`. `````

Exact changes in `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-client-contract.md`:

- ````` with `"projects": [uuid]`, ````` became ````` with `"projects": [{ "id", "name" }]`, `````
- ````` or `attachmentTooLarge`; the attachments and their `save`; ````` became ````` or `attachmentTooLarge`; the attachments, whose bytes `GET /api/blobs/:id` answers for their `blobId`, and their `save`; `````
- ````` `"tasks"`; `POST /api/mail/threads/:id/tasks`; ````` became ````` `"tasks"`; a row of the list has neither `addedBy` nor `mine`; `POST /api/mail/threads/:id/tasks`; `````

Exact changes in `issues/items/sp-01b69e94-1796-4eed-8b73-12f6a153c2ce.md`:

- ````` below it the subproject and `projectMail.addedBy %@` when somebody else added it. Empty: ````` became ````` below it the subproject, and `projectMail.addedBy %@` when the row has an `addedByName`, which stays `null` until the server's list row names who added it. Empty: `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-26.
