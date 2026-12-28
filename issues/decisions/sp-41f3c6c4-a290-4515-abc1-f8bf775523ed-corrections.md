# Corrections of the issue sp-41f3c6c4-a290-4515-abc1-f8bf775523ed

## A thread that is in a shared project, cards that name one, and the files (2026-12-28)

Questions of the implementer (thr_fat2vjbe4j), compared with the code, with section 8 of the client contract and with his branch at 452963a4f274ef1e3ef625d7a4dc22088f889d5d.

**1. Does the thread's own link into a shared project keep a rule from giving it a personal project?** The record names the people, companies, addresses and domains that `personal_space_links` tells of, and a test of sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200 (`mailThreadSpaceProject.test.ts`) expects a project for a linked thread too.

- **Yes** (chosen). The person said where the conversation belongs, so another project given without them is a wrong one. It would also be lost at the end of the sharing: a thread gets one project, the one it has already before the returned one, so the conversation would be missing from the project that comes back. When a project is shared, its threads lose their edge and get such a link; every one of them would be open to this. The test changes.
- *No, the link and the personal project stand side by side* (the implementer's reading). Rejected for the reason above. By hand it stays possible: then it is the person's own choice.
- An invited member's thread counts likewise, and so do the people and signals of a project they are invited to. A project a thread already has is not taken away.

**2. A card that the sharing closed.** A card may now name an owned shared project, so one that was closed with `projectShared` is valid when it is reopened, and its confirmation goes into the project.

- **It becomes `proposed`** (chosen). *Keep it `invalid`* is rejected: a new card with the same content would be valid, and the person asked for this one. A card that also names a task or another item that moved stays invalid, for only a project may be named across tenants.

**3. A confirmation without `space`.**

- **It goes into the only shared project the card names, and is `409 proposal_not_for_space` beside a second project or for a card that may not go into a space** (chosen). The card would be created in two tenants otherwise, or lose one of its projects unasked.
- *`409` for every confirmation without `space`.* Rejected: a client that has not read the options yet sends the plain one, and the card says where it goes.
- *Drop the second project.* Rejected: the person sees both on the card.
- Does the client know the code? Only for a confirmation with `space` (`HttpInboxSpaceRepository.kt`). For a plain one it shows its general notice and the card stays, where the person picks one project, which takes the place of both. That is enough: the filter of the model's answer makes no such card, so only an edit does.

**4. The files.** The rules of mail and cards are read and written in more places than the record named: the validation and the hold of the items a card names, which refused the id of a shared project, the route of the confirmation, the answers of the list of threads, the prompt of the card and the step that matches a recording. `recordingCardCandidates.ts` needs no change.

Exact changes in `issues/items/sp-41f3c6c4-a290-4515-abc1-f8bf775523ed.md`:

- ````` is left without one when one of these also points to a shared project of the owner. ````` became ````` is left without one when one of these also points to a shared project of the person, their own or one they are invited to. So is a thread that is in a shared project itself, by a link of its own in `personal_space_links`. A project the thread already has stays, and by hand the person gives it any. `````
- ````` confirming it goes the way a card into a space goes today (`inbox/spaceConfirm.ts`). It never proposes ````` became ````` confirming it goes the way a card into a space goes today (`inbox/spaceConfirm.ts`), also without `space` in the request when the shared project is the only one its steps name. Without `space` it is `409 proposal_not_for_space` when a second project stands beside the shared one, or when the card may not go into a space; the filter of the model's answer drops the shared project from an answer that would make such a card. A card that a move closed with the reason `projectShared` can be reopened as a valid one when the shared project is the only thing it names there, and then goes into it. It never proposes `````
- ````` - backend/packages/data/src/mail/{threadLinkRules,threadProjectTriage,projectMailSignals}.ts⏎- backend/packages/data/src/inbox/{proposalWorkspaceContext,proposalOptions,spaceConfirm,journalInboxCompute}.ts⏎ ````` became ````` - backend/packages/data/src/mail/{threadLinkRules,threadProjectTriage,projectMailSignals,mailThreadRoutes,mailThreadSpaceLinksStore}.ts, new mail/{sharedProjectEvidence,suggestedProject}.ts, mail/i18n/{en,cs}.json⏎- backend/packages/data/src/projects/ownSharedProjects.ts (new)⏎- backend/packages/data/src/inbox/{proposalWorkspaceContext,proposalOptions,proposalEnvelopeValidation,proposalReferenceInvalidation,spaceConfirm,inboxRouteHandlers,inboxTickSnapshot,journalInboxCompute,journalInboxClosedTargets}.ts⏎- backend/services/alldots-api/src/{proposalComputation,proposalContext,journalEntryProposal}.ts, backend/services/alldots-transcribe/src/eventRecommendationStep.ts⏎ `````
- ````` backend/packages/data/src/transcription/{transcriptEventMatch,recordingCardCandidates}.ts ````` became ````` backend/packages/data/src/transcription/transcriptEventMatch.ts `````
- ````` - docs/architecture/domain-mail-and-inbox.md⏎⏎ ````` became ````` - docs/architecture/domain-mail-and-inbox.md, one paragraph each in data-model-and-writes.md (the last contact, the diary's entry) and domain-calendar-tasks-and-media.md (the recording)⏎- tests of them, among them `mailThreadSpaceProject.test.ts` and `projectMove.test.ts`, whose expectations change⏎⏎ `````
- ````` - `docs/architecture/domain-mail-and-inbox.md`: the rules above. ````` became ````` - `docs/architecture/domain-mail-and-inbox.md`: the rules above; the last contact in `data-model-and-writes.md` and the recording in `domain-calendar-tasks-and-media.md`. `````
- ````` - After the sharing ended, mail is assigned as before it. ````` became ````` - A thread that was added to a shared project gets no personal project from the company, the signals or the triage, one test each, and is at the project after the sharing ended.⏎- After the sharing ended, mail is assigned as before it. `````
- ````` gives a card with it; its confirmation creates the task there, and undo removes it. ````` became ````` gives a card with it; its confirmation creates the task there, with and without `space` in the request, and undo removes it. With a second project on the card a confirmation without `space` is `409 proposal_not_for_space`, and nothing is created. A card closed by the sharing, reopened and confirmed, creates its task in the shared project. `````

Exact change in `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-client-contract.md`, section 8:

- ````` and a card proposed for a shared project holds that project's id as its `project` (sp-41f3c6c4-a290-4515-abc1-f8bf775523ed). ````` became ````` and a card proposed for a shared project holds that project's id as its `project` (sp-41f3c6c4-a290-4515-abc1-f8bf775523ed). Confirmed without `space` such a card goes into that project, with the refusals of a confirmation with `space`; `409 proposal_not_for_space` when it names a second project too. `````

Exact change in `issues/items/sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b.md`, for the paragraphs of the documents:

- ````` takes the base in and runs the tests of the file again.⏎⏎## Exit criteria ````` became ````` takes the base in and runs the tests of the file again. The same holds for the documents of `docs/architecture/`, of which issues that run beside each other, also those of epic 11, change paragraphs of their own.⏎⏎## Exit criteria `````

## Who writes the suggestion, and when the last contact goes back (2026-12-28)

Two questions of the implementer (thr_fat2vjbe4j) after the review of its pull request, agreed by the controller. Compared with the branch `bb/shared-spaces-13-05-thr_fat2vjbe4j`, commit baa526fbd.

- **The triage alone writes `Threads.suggestedProject`** (chosen). It runs for every new thread and suggests the shared project a thread points at, without a model call when that is exactly one of the person's own active ones. "The same for `threadProjectFromCompany`" could be read as a second writer. *The link rule writes a suggestion too* is rejected: it would be a second writer of the field, and it runs for old threads as well when a company gets a project or a thread a company, so many old conversations would offer a project at once.
- **The recompute of the app-module switch may take the date back** (chosen). It is there so that nobody reads the date of a recording whose module is off. *Keeping the date there too* is rejected: it would show just that. A date that came from a shared event can go with it; the next contact writes a new one.

Exact changes in `issues/items/sp-41f3c6c4-a290-4515-abc1-f8bf775523ed.md`:

- ````` The same for `threadProjectFromCompany`. ````` became ````` `threadProjectFromCompany` assigns nothing either; the suggestion of a new thread is written by the triage, a company or project linked later writes none. `````
- ````` the value from the moment of the move stays until a newer contact. ````` became ````` the value from the moment of the move stays until a newer contact, except in the recompute of the app-module switch, which takes a hidden recording's date away. That recompute, queued for the people of a transcript when the transcripts module is switched off or on, computes from the sources it can see, so it may move the date back also when the date came from a shared event. `````
- ````` a new mail from its domain gets no project and a suggestion of the shared one, and nobody else sees it; with none shared it behaves as today. ````` became ````` a new mail from its domain gets no project and, from the triage, a suggestion of the shared one, and nobody else sees it; with none shared it behaves as today. A thread that gets the company later gets neither a project nor a suggestion. `````
- ````` - The last contact of a person does not go back when their only event is shared. ````` became ````` - The last contact of a person does not go back when their only event is shared, nor in a recompute that a write or the daily sweep queues later. The recompute of the switch of the transcripts module takes the date a hidden recording gave away, as today, and need not keep one that came from a shared event. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
Actor of *Who writes the suggestion, and when the last contact goes back*: the same, 2026-12-28.
