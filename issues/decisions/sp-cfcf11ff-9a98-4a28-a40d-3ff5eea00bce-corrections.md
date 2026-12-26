# Decision: the mail the owner deleted before a shared project comes back

Question: the branch of `sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce` (11/13, thr_pm2sx9xmb3) asks which copy the project gets when the owner deleted their own conversation while the project was shared, and has files
the Touches do not name. The controller agreed to the answer for the trash of the app. Read and tried at `2b6aad36d`.

**What was tried**, in a throwaway test that shares a project with one conversation, deletes it in two ways and ends the sharing:

- The item of the thread in the trash, its message live: the project shows the thread after the return, and no longer after the purge 30 days later.
- The thread moved to the mailbox's Trash, the usual way to delete mail: the message is not in the trash of the app, so the return kept the owner's own thread and erased the copy.
  The project showed nothing right after the return, since its list leaves out what is only in Trash.

1. **The item of the thread in the trash.** Options: *leave it there* (rejected: the conversation leaves the project with the purge), *bring the copy back beside it* (rejected: the
   owner's messages live, so they would have the mail twice), **take the item out of the trash** (chosen). Nothing is written to the mailbox.
2. **All messages deleted.** Options: *only the trash of the app counts* (rejected: mail deleted in the mailbox would be lost for the project, as tried), *move the owner's mail back from the
   mailbox's Trash* (rejected: no return writes to a provider), **a message counts as live by the rule that says what may be shared** (chosen; `listThreadsWithKeptMessages` has it). The copy comes
   back, and the owner's own keeps its place without an edge: with one, a restore from Trash would show the conversation twice.
3. **Touches** follow the branch. `parts/mail.ts` and `transferParts.ts` are not needed, since no mail row moves on a share.

## Exact changes

Line breaks inside a quote are written as `⏎`.

`issues/items/sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce.md`:

- ````` | has a source of the project's owner whose thread lives | the owner's own thread with an ordinary edge `Threads.project`, ````` became ````` | has a source of the project's owner whose thread still has a live message | the owner's own thread with an ordinary edge `Threads.project`, `````
- ````` text and attachments included |⏎⏎- A copied thread that does not move, ````` became ````` text and attachments included |⏎⏎- A live message is one that may be shared by the rule of sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200: not in the trash, and not only in the mailbox's Trash, Junk or Drafts. So a thread the owner deleted, in the app or in their mailbox, falls into the second row; what is left of it stays where it is and gets no edge to the project.⏎- When the item of a thread of the first row is in the trash, the return takes it out: the item only, nothing is written to the mailbox. Without it the thread would be shown at the project and be gone from it when the trash is purged 30 days later. The project shows after the return the conversations it showed before.⏎- A copied thread that does not move, `````
- ````` - The third conversation is in no folder list ````` became ````` - **What the owner deleted before the return**, each checked right after it and again after the purge of the trash 30 days later. The item of a thread is in the trash and its messages live: the project has the owner's own thread, once, out of the trash. Its messages are in the trash, or all of them were moved to the mailbox's Trash, or are gone: the project has the copy, once, as a thread without a mailbox, and what is left of the owner's own has no edge to the project. No message changed its folder because of the return.⏎- The third conversation is in no folder list `````
- ````` - backend/packages/data/src/projectTransfer/{parts/mail,transferParts,transferTables,transferSteps,returnMove,projectSet}.ts, tests⏎- backend/packages/data/src/mail/{mailThreadPredicates,mailThreadListQuery,mailThreadDetail,mailMessageContent,mailThreadActions,mailDraftPrefill,threadValueEdges}.ts, backend/packages/data/src/mail/sharedMail/⏎- docs/architecture/domain-mail-and-inbox.md ````` became ````` - backend/packages/data/src/projectTransfer/{shareMail,returnMail}.ts (new), backend/packages/data/src/projectTransfer/{returnMove,returnTake,returnEdges,prepareBlobs,blobReferences,movedRows,personalSpaceLinksStore,transferSteps,transferTables}.ts, tests⏎- backend/packages/data/src/mail/mailboxlessThreads.ts (new), backend/packages/data/src/mail/{mailThreadPredicates,mailThreadListQuery,mailThreadCandidates,mailThreadActions,mailThreadSpaceProjectRoutes}.ts, backend/packages/data/src/mail/sharedMail/, tests⏎- backend/packages/data/src/domainWriteHooks.ts⏎- docs/architecture/domain-mail-and-inbox.md, docs/architecture/tenancy-and-security.md (one line under *What comes back*) `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
