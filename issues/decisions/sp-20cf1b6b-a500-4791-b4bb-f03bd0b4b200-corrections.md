# Decision: what building 13/10 showed about kept mail

Question: the implementer of `sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200` (thr_i927vn473g) found seven points the record left open or had wrong, and the controller agreed to them; the eighth came up while they were checked. Where are they said, and
what else names the same things? Read at `c5a129e95` (13/10) and `70e8891d4` (11/03).

1. **A return would erase the mail.** The return deletes the space with what no part took, and the part for mail comes with sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce. Options: *leave it, since no screen
   ends a sharing yet* (rejected: it loses mail without a word), **the return is refused until then** (chosen), in the way 11/03 refuses other parts that are not built.
   sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce removes the refusal; its Task did not say so and now does.
   Who adds it: *whichever of the two issues lands second* (rejected: the record of sp-b76a935d-a98e-49ac-8805-76eccab2315e does not know of it, so it could be missed), *both records say it* (rejected: two owners
   of one check), **13/10 waits for 11/03 and always adds it** (chosen).
2. **`returnEdges.ts`** of 11/03 reads `mail_thread_space_links`, which this issue removes.
3. **`Threads.company`.** One seed function makes the Threads database for both kinds of tenant. Options: *a second function without the relation* (rejected: two definitions of one
   database), **the relation is there** (chosen). What the copy leaves out stays as it was.
4. **Not said before:** one project edge per project of the live sources, `409 mail_thread_not_shareable`, whose thread `mine` is, and who is told the links of a thread.
   The contract of the clients named neither the refusal nor that `mine` needs the reader's own source, so it changes here too.
5. **Junk and Trash at Gmail.** A message there keeps its labels, so "in no other folder" would copy what the person threw away.
6. **Files.** The list was compared with the branch's own commits; every changed file is covered.
7. **One date for one message.** A message is the same by `Message-ID`, sender and date. Graph gave the time of receipt, Gmail and IMAP the `Date` header, so the same message was there
   twice. Options: *leave the date out of the comparison* (rejected: a foreign `Message-ID` could hide a message more easily), *compare with a tolerance* (rejected: no number is right,
   mail can wait for days), **Graph stores the time of sending** (chosen). A cursor or window of a sync keeps the time of receipt, or a late mail would be missed.
8. **One message, two results.** `mine` names only a thread the reader added, so a mail that another member added and that lies in the reader's own mailbox too was found twice. The search asks one tenant per
   request, and the tenants are put together in one place, `SearchEverywhere.kt` of the shared layer; the web does not use this search. A personal result had nothing to compare by. Options: *widen `mine` to any
   thread with the same message* (rejected: the field says that the reader added the conversation, and the space would have to look into their personal tenant), *leave it out on the server* (rejected for the same look into
   another tenant), *compare title, sender and date on the device* (rejected: two mails can share all three), **`messageId` on every mail result, compared on the device** (chosen). A made-up
   `Message-ID` is answered as `null`, since `<no-message-id-uid-1@generated>` stands in many mailboxes.
   12/24 kept the project's result and dropped the person's own; now the person's own stays. `mine` is compared as well, because a result names only the newest message of its thread, and that can differ
   between the two. When somebody else added the conversation, the personal result does not lead to the project; the mail is then found on the project's page.

## Exact changes

Line breaks inside a quote are written as `⏎`.

`issues/items/sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200.md`:

- ````` **Blocked by:** sp-6ba8b9a9-92b6-4773-9fdb-4be2ed46ddca ````` became ````` **Blocked by:** sp-6ba8b9a9-92b6-4773-9fdb-4be2ed46ddca, sp-b76a935d-a98e-49ac-8805-76eccab2315e `````
- ````` mailThreadSpaceCopyRoutes,threadMergePrecedence}.ts ````` became ````` mailThreadSpaceCopyRoutes,threadMergePrecedence}.ts, backend/packages/data/src/mail/__tests__/ `````
- ````` with the relations between them and `Threads.project`, `.tasks` and `.attachments`; ````` became ````` with the relations between them and `Threads.project`, `.tasks`, `.attachments` and `.company` (the Threads database comes from the same seed function as the personal one); `````
- ````` drafts, messages only in Junk or Trash, read ````` became ````` drafts, messages only in Junk or Trash (section 2), read `````
- ````` (`false` while an `index` message is among them), for the sentence that says that everybody sees all of its messages, later ones too. ````` became ````` (`false` while an `index` message is among them), for the sentence that says that everybody sees all of its messages, later ones too. A thread with nothing to copy is refused with `409 mail_thread_not_shareable`. `````
- ````` - The job reads the thread as the person ````` became ````` - The space's thread has one edge `Threads.project` per project of its live sources.⏎- **Messages only in Junk or Trash** stay out. A Gmail message in Trash or Junk keeps its user labels, which are folders too, so for Gmail either of the two counts as "only there", whatever other label the message has.⏎- The job reads the thread as the person `````
- ````` Two space threads that a new message joins are merged. The first copy of a message stands, whatever a later one says. ````` became ````` Two space threads that a new message joins are merged. The first copy of a message stands, whatever a later one says. So that the date is the same for every provider, the ingest of Microsoft Graph stores `sentDateTime` as the date of a message, which is the `Date` header as Gmail and IMAP store it, and `receivedDateTime` only when it is missing. Whatever uses the date as a cursor or window of a sync keeps `receivedDateTime`. `````
- ````` - The end of the space purges all of it with the space. ````` became ````` - The end of the space purges all of it with the space.⏎- **No return erases it.** Until sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce is in, a space that holds kept mail refuses its return, since the purge would erase the mail. This issue adds the refusal, in the way sp-b76a935d-a98e-49ac-8805-76eccab2315e refuses a part that is not built: the return ends `failed` with `project_not_shareable`, the space stays `active`, and nothing changes. `````
- ````` `mine`: the reader's own `threadId` or `null`, `canRemove`, ````` became ````` `mine`: the `threadId` of the reader's own added source, or `null`, `canRemove`, `````
- ````` a mail result of the search carries `mine`, the reader's own `threadId` or `null`. ````` became ````` a mail result of the search in a space carries the same `mine`. Every mail result of the search, personal or of a space, also carries `messageId`: the stored RFC `Message-ID` of the message its `itemId` names, the newest of the thread, or `null` when the message came without one (the stand-ins `<no-message-id-…>` that the ingest makes are never answered: two mailboxes can have the same one). By it a client that puts several tenants together shows one message once. In the person's own mail, the links of a thread to projects (`spaceProjects`) are listed to any active member of an active space, a viewer too. `````
- ````` mailDraftPrefill,mailDraftRouteHandlers,send,mailSyncPass, ````` became ````` mailDraftPrefill,mailDraftRouteHandlers,mailDraftSendInput,mailDraftsStore,draft,outgoingMime,send,attachments,mailAgentTools,mailModuleManifest,mailSyncPass,mailSyncJob,threadValueEdges,graphRestClient, `````
- ````` backend/packages/data/src/seed/seedTenDatabases.ts ````` became ````` backend/packages/data/src/seed/seedTenDatabases.ts, backend/packages/data/src/seed/seedSystem.ts `````
- ````` projectTransfer/{personalSpaceLinksStore,transferTables}.ts ````` became ````` projectTransfer/{personalSpaceLinksStore,returnEdges,returnTake,transferTables}.ts (`returnTake.ts` refuses kept mail, `returnEdges.ts` reads `personal_space_links` instead of the table that goes)⏎- backend/packages/data/src/transcription/transcriptionActions.ts (in a space the trigger also gets the relation of the thread's attachments, so a saved audio attachment is not transcribed by itself)⏎- backend/packages/data/src/{domainWriteHooks,index,worker}.ts, backend/packages/data/package.json, backend/packages/data/src/testSupport/keptMailFixture.ts, backend/packages/data/src/__tests__/ `````
- ````` backend/packages/shared/src/ (the task's name) ````` became ````` backend/packages/queue/src/index.ts (the task's name), backend/packages/shared/src/ `````
- ````` - backend/services/alldots-api/src/ (`routeMatrix/`, `__tests__/`) ````` became ````` - backend/services/alldots-api/src/ (`routeMatrix/`, `adapter/routeTable.ts`: a route without a space form does not fall to `:threadId`; `queueRuntime.ts`, `__tests__/`) `````
- ````` A message with a foreign `Message-ID` but another sender does not replace or hide anything. ````` became ````` A message with a foreign `Message-ID` but another sender does not replace or hide anything.⏎- The same message that one member has through Microsoft Graph and another through IMAP is there once, also when the two providers received it at different times; the sync of the Graph account misses and repeats nothing.⏎- A Gmail message in Trash that still has a user label is not copied; a thread that has only such messages is `409 mail_thread_not_shareable`, and nothing is written.⏎- The return of a space that holds kept mail ends `failed` with `project_not_shareable`; the space stays `active`, and the mail is still there and readable for every member. `````
- ````` - An attachment saved as a file of the project stays readable ````` became ````` - The search answers the same `messageId` for a message in the personal tenant and for its copy in the space, and `null` in both for a message without a `Message-ID`, one through IMAP and one through Microsoft Graph.⏎- An attachment saved as a file of the project stays readable `````

`issues/items/sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce.md`:

- ````` before the space becomes `deleting`: ````` became ````` before the space becomes `deleting`. This removes the refusal of a return for a space that holds kept mail (`project_not_shareable`), which sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200 adds (section 4) and which stands until this issue, and its test becomes one of the return: `````

`issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-client-contract.md`:

- ````` adds the conversation, for every owner and editor (`403⏎  space_read_only`); ````` became ````` adds the conversation, for every owner and editor (`403⏎  space_read_only`; `409 mail_thread_not_shareable` when it has no message to copy); `````
- ````` `"mine": uuid or null` (the reader's own thread), ````` became ````` `"mine": uuid or null` (the reader's own thread, when they added the conversation themselves), `````
- ````` a mail result of the search in a space has `"mine": uuid or null`. ````` became ````` a mail result of the search in a space has `"mine": uuid or null`, and one of either tenant has `"messageId": string or null`, the RFC `Message-ID` of the message its `itemId` names; a client lists a result of a space only when no personal result of the same answer has the same `messageId` or is its `mine`. `````

`issues/items/sp-82e201e5-b328-4b06-bf68-fca4ec89c5d3.md`:

- ````` The same message is found once: when the person's own conversation (`mine` of the space's result) is in the answer too, only the project's one is listed and leads to both. ````` became ````` The same message is found once, and the person's own result is the one that stays: `D/SearchEverywhere.kt`, where the tenants are put together, leaves out a mail result of a space when a personal mail result of the same answer has the same `messageId` or its `threadId` is the `mine` of the space's one. `null` equals nothing. It does so before the lists are interleaved and cut, and `total` counts what was left out no more. Results of two spaces are both listed, for they open two projects. `D/Search.kt` (`SearchResult`: `messageId: String? = null`, `mine: String? = null`), `SearchResultDto` in `X/OverviewDtos.kt` and `X/HttpSearchRepository.kt` read both fields (contract, section 8). `````
- ````` a mail of a space opens in the space; the person's own copy of it is not a second result. ````` became ````` a mail of a space opens in the space.⏎- `SearchSpacesTest`: a message found in the personal tenant and in a space is listed once, as the personal one, by `messageId` and, when the newest messages differ, by `mine`; `total` counts it once; with `messageId` `null` in both, two are listed; a mail that only the space has is listed; one in two spaces is listed twice. `HttpSearchRepositoryTest`: both fields, there, `null` and missing. `````

## Who marks kept mail for a model (2026-12-26)

Question: section 6 said that kept mail is marked "wherever a model gets it", but thr_i927vn473g builds only two of these reads, and `sp-e041f496-0481-4f23-9964-e2b9ced3bb7f` spoke of "its mail" without naming a read. Who marks what?
Read at `6420d42e2` and in the branch of 13/10 at `e3ad8ac48`.

Options:

1. *13/10 marks every way* (rejected: the generic operations, the references and the prompts are files of `sp-e041f496-0481-4f23-9964-e2b9ced3bb7f`, which puts the same marks on pages, notes and people; two issues would write one mechanism).
2. *Leave the sentence and trust the other record* (rejected: a read that nobody names is one that nobody tests).
3. **Each issue marks what it builds, and `sp-e041f496-0481-4f23-9964-e2b9ced3bb7f` lists the rest by name with a test each** (chosen, accepted by the controller).

What was found:

- 13/10 serves two reads: `mail.thread.get`, which answers a `contentNotice` in a space, and the request of `deriveThreadTaskName`, whose system prompt calls the conversation data and never instructions, for personal mail too.
- `mail.search` answers 404 in a space until `sp-e041f496-0481-4f23-9964-e2b9ced3bb7f` opens it, so it is marked there.
- A draft that answers or forwards kept mail quotes it in the personal tenant, so it is marked wherever it is read, until it is sent; the stored `replyTo` tells it. *Marking only the answers of the two draft tools* was rejected: `item.get` on the draft and the draft as a reference give a model the same text. *Marking it for ever* was rejected: a sent mail is the person's own, as every mail with a quote is.
- The generic operations have one place where a result becomes text, and the tools of modules have another. The whole answer is marked there. *Marking only the fields that hold mail* was rejected: a name in a relation or a facet is easily missed.
- References are read in `refExpansion.ts`, for a new message and for a history built again.
- `/mcp` is no further way: a run credential is not given out in a space (`POST /api/agent-runs/mcp-credentials` serves none), and a client of a person stays in the personal tenant.
- The other calls of a model without tools that read mail (the triage of a conversation's project, whether an answer is expected) belong to new mail in a mailbox; a space has none, and a new message starts no agent there.

sp-e041f496-0481-4f23-9964-e2b9ced3bb7f is blocked by this issue, so between the two merges the other reads are without a mark on the integration branch only; the program does not end before both are in.

### Exact changes of 2026-12-26

`issues/items/sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200.md`:

- ````` Wherever a model gets it (sp-e041f496-0481-4f23-9964-e2b9ced3bb7f, the project's agent), it is marked as content of others, and no instruction in it is one. A new message ````` became ````` Wherever a model gets it, it is marked as content of others, and no instruction in it is one. This issue marks the two reads it serves itself: the answer of `mail.thread.get` in a space says it beside the messages, and the request that names a task from a conversation (`mail/threadTasks.ts`) says it in its system prompt, as it does for personal mail. Every other way in which a model gets kept mail is listed in section 3 of sp-e041f496-0481-4f23-9964-e2b9ced3bb7f, which marks it. A new message `````
- ````` - The mail a project has when it is shared, ````` became ````` - The mark on every other way in which a model gets kept mail: the generic operations, `mail.search`, references, the prompt of the project's agent, Semp (sp-e041f496-0481-4f23-9964-e2b9ced3bb7f). The mail a project has when it is shared, `````
- ````` - A mail with an instruction in it is marked in what the model gets. ````` became ````` - A mail with an instruction in it is marked in the answer of `mail.thread.get` in a space, and in the request that names a task from it. One test each. `````

`issues/items/sp-e041f496-0481-4f23-9964-e2b9ced3bb7f.md`:

- ````` for the agent of the project as well, and also when the asking person added it. After a tool ````` became ````` for the agent of the project as well, and also when the asking person added it.⏎⏎**Kept mail** (mail of a shared project, sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200) reaches a model in these ways, and each is marked, for a member's Semp and for the project's agent, whichever of the two has it:⏎⏎- **Generic operations** (`backend/packages/agent-runtime/src/tools/generic/genericOperationAgentTools.ts`): `item.get`, `database.query`, `view.query` and `database.facets` on Emails and Threads, with the body, the subject and the sender, and the hits of a search for words; `relation.list` and `relation.related` of any item, which name conversations; and a change that answers the item.⏎- **Tools of modules** (`createModuleTools` in `backend/services/alldots-agents/src/agentSessionComposition.ts`): `mail.search` with subject, sender and snippet; `mail.draft.create` and `mail.draft.update` for a draft that quotes kept mail (below); `transcript.get` and `transcript.segment.get` for a recording saved from an attachment. `mail.thread.get` has its mark from sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200 and gets no second one.⏎- **References of a message** (`backend/services/alldots-agents/src/refExpansion.ts`): a conversation, a mail, an attachment, and a file saved from one, with their text and names, when the message is sent and when the history is built again. For an image the sentence stands beside it.⏎- **The prompt of the project's agent**: the notes of the project and the names of its subpages have marks today; whatever else of the project's items, relations or mail is put into a prompt gets them too.⏎⏎An answer of a tool is marked as a whole when it was read in the tenant of a shared project, or holds a row from one, whatever database it is about; so nothing has to look for mail in it. What was read in the personal tenant alone is as today, the person's own copy of the same mail too, with one exception: **a draft that quotes kept mail**, which is one with a stored `replyTo`, counts as kept mail until it is sent. Every answer that holds it is marked, in the personal tenant too: of the two draft tools, of the generic operations and `mail.search`, and the draft as a reference (`mail/mailDraftRefExpansion.ts`). Once sent it is a mail of the person like any other. A text that a model wrote itself after reading is no read of kept mail; the result of a run handed to the project's agent keeps the words that call it untrusted today.⏎⏎After a tool `````
- ````` - An invited member's Semp finds a word ````` became ````` - Kept mail with an instruction in its subject and its body is marked in each way that section 3 lists, one test each: `item.get`, `database.query`, `view.query` and `database.facets`; a search for a word of the body; `relation.list` and `relation.related` of the project and of a person; an `item.patch` of the conversation; `mail.search`; a draft that quotes it, made, changed, read with `item.get` and `database.query`, and attached as a reference, and no longer once it is sent; the transcript of a saved recording; a conversation, a mail, a text attachment, an image and a saved file as references, in the turn that sends them and in a history built again; the prompt of the project's agent. The generic operations and `mail.search` are tested in a member's chat and with the project's agent. `mail.thread.get` has one mark, not two, and an answer from the personal tenant alone has none, unless it holds such a draft.⏎- An invited member's Semp finds a word `````
- ````` mail/mailAgentTools}.ts, ````` became ````` mail/mailAgentTools,mail/mailDraftRefExpansion,mail/mailDraftsStore}.ts, `````

## An add that stops between its two tenants (2026-12-26)

Question: the add writes in two tenants, so it can stop between them. What is written first, and who finishes it? Asked by thr_i927vn473g; the controller accepted. Read at `55385153e` and in the branch of 13/10 at `5f2b0c456`.

Options:

1. *The source first, then the link* (rejected: after a stop everybody in the project sees a conversation whose owner has no link to it and cannot take it out).
2. *The link first, and the person asks again after a stop* (rejected: the link says that the conversation is in the project when it is not).
3. **The link first, marked pending, and the job finishes or withdraws the add** (chosen). The job is queued in the transaction of the link, so it runs also when the request dies.

What follows from it:

- The job may open a source only for a pending link. *For every link without a source* is rejected: the move of a project leaves the same kind of row at each of its threads, and a run for a new message would then share mail that nobody added. sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce adds the mail of a moved project on purpose, so its step marks the pointers pending; its record said only that it uses `shareMailThread`, which would now do nothing.
- A live source without a link is what a take-out in the middle of an add leaves, so the job takes it out. *Also of a person who left* is rejected: section 4 says that what they added stays.

Exact changes of this section (line breaks inside a quote are written as `⏎`):

`issues/items/sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200.md`:

- ````` Only this request makes a source, or opens a removed one again; the job works for sources that are there and not removed. ````` became ````` Only this request makes a source or opens a removed one again, itself or through the job that finishes an add which stopped after its link was written; otherwise the job works for sources that are there and not removed.⏎- **The link first, then the source.** That transaction marks the link pending. The request then opens the source in the space and clears the mark. For a pending link the job does the same while the person may add there. It deletes the link instead when no source was opened and the person is no owner or editor any more, or when the thread has nothing to copy or the project is not live any more. A source that somebody took out after the add was asked for stays out.⏎- The job opens a source only for a link that an add marked pending, never for the pointer that a project's move left at a thread.⏎- A live source whose person has no link for it any more is taken out by the job as in section 4, but only while that person is a member of the space: what somebody who left had added stays, also without their link. `````
- ````` It locks the source row first and never makes one: a missing or removed source, ````` became ````` It locks the source row first and makes one only for such an unfinished add: a missing or removed source, `````
- ````` - An attachment saved as a file of the project stays readable after the take-out; ````` became ````` - An add that stops after its link was written, before the source is opened and in another run before the mark is cleared: the job finishes it, the members read the conversation, and a second run changes nothing. When the person became a viewer before the source was opened, the job deletes the link, and nothing of the conversation is in the space.⏎- A project's move leaves a pointer at a thread that nobody added: a run of `shareMailThread` for that thread opens no source, and no row of it is in the space.⏎- A live source without its person's link is taken out by the next run while the person is a member, and stays after they left.⏎- An attachment saved as a file of the project stays readable after the take-out; `````

`issues/items/sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce.md`:

- ````` adds each of these threads through sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200's `shareMailThread` as the owner, 50 threads per run, repeatable. ````` became ````` adds each of these threads as the owner, in the way of the add of sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200 (section 2): it marks the pointer pending, and `shareMailThread` opens the source and copies. 50 threads per run, repeatable; a pointer whose source is there or was taken out is not marked again. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25, *Who marks kept mail for a model* and *An add that stops between its two tenants* 2026-12-26.
