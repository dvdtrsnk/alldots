# Corrections to sp-4c9ca67a-5566-4825-a3ce-fb0a4e8dd28d (Inbox, mail, Semp, diary and recordings on the iPhone and iPad)

## What the code showed while it was written (2026-12-28)

Question: the implementer found five places where the record does not fit the code. Which change? Asked by the controller.

- **The value that hides the people is `listsPeople`** (chosen). CoreKit's `MeetingState` has had a stored `showsPeople` since sp-82e201e5-b328-4b06-bf68-fca4ec89c5d3, `!inSpace || attendance != null || people.isNotEmpty()`. *`showsPeople` in the extension too* is rejected: the use is ambiguous and does not compile. *The stored value at once* is rejected: it shows the people of a shared event, which is work of sp-01b69e94-1796-4eed-8b73-12f6a153c2ce. That record says now that `listsPeople` goes.
- **The criterion on the notes** names what a test can see: `MeetingStateShowingTests` that only the people are hidden, the navigation tests that the notes open. *A test that the notes show* is rejected: their section has no condition any more, so there is no value to ask. `SpaceControlsShowingTests` never tested the notes; it stays under *Touches*, because `opensEventPage` goes.
- **Two of the three texts for taking a conversation out** come with this issue. The links of a personal thread are the person's own (`docs/architecture/domain-mail-and-inbox.md`), so "somebody else added it" is never true there. *All three keys* is rejected: one would be in the catalog and used by nothing. sp-01b69e94-1796-4eed-8b73-12f6a153c2ce has the third in its table and says now which two are there; sp-390f5223-6fda-4579-8d45-54a7fdacbdbe asked for all three on the Mac in the same place and changes too. sp-84bd84f8-1812-40cb-a373-a219e9327689 brings the third there with the page of the project's mail and stays as it is.
- **The mail router has no route to a project of the person's own**, so the criterion asks for a project only in a space, for a task and a file in both. *A new route for the test* is rejected: no screen would use it.
- **Three more files under *Touches***: `JournalState+Showing.swift`, which builds the state of a neighbouring day without its `unavailableProjects`, so that step 5 says it too; `JournalUnavailableEvents.swift` for the line itself; `SempProjectAgentViewModel.swift`, where the tests of the proposal can ask whether an answer is sent.

Exact changes in `issues/items/sp-4c9ca67a-5566-4825-a3ce-fb0a4e8dd28d.md`:

- ````` with the texts `projectMail.takeOut.*` of sp-01b69e94-1796-4eed-8b73-12f6a153c2ce, whose keys this issue adds to the catalog of Mail. ````` became ````` with the texts `projectMail.takeOut.title %@` and `projectMail.takeOut.message` of sp-01b69e94-1796-4eed-8b73-12f6a153c2ce, whose keys this issue adds to the catalog of Mail. The third text, `.message.others`, is for a conversation somebody else added; a link of the person's own thread is always one they made. `````
- ````` identifier `JournalIdentifiers.eventsUnavailable = "journal.events.unavailable"`; one element for VoiceOver. ````` became ````` identifier `JournalIdentifiers.eventsUnavailable = "journal.events.unavailable"`; one element for VoiceOver. `JournalState.showing(_:)` hands over the `unavailableProjects` of the period it shows; today it drops them, and a neighbouring day would have no line. `````
- ````` `showsPeopleAndNotes` becomes `showsPeople` (`!inSpace` until sp-01b69e94-1796-4eed-8b73-12f6a153c2ce, which shows them in a shared project), ````` became ````` `showsPeopleAndNotes` becomes `listsPeople` (`!inSpace` until sp-01b69e94-1796-4eed-8b73-12f6a153c2ce, which shows them in a shared project; the name `showsPeople` is taken by a stored value of CoreKit's `MeetingState`, which is already `true` for an event of a shared project with people), `````
- ````` `SempProjectAgentScreen.swift`, `SempProposalSection.swift` (new), ````` became ````` `SempProjectAgentScreen.swift`, `SempProjectAgentViewModel.swift`, `SempProposalSection.swift` (new), `````
- ````` `JournalViewModel.swift`, `JournalPageView.swift`, ````` became ````` `JournalViewModel.swift`, `JournalPageView.swift`, `JournalUnavailableEvents.swift` (new), `Extensions/JournalState+Showing.swift`, `````
- ````` the people of an event of a shared project (`showsPeople`) ````` became ````` the people of an event of a shared project (`listsPeople`) `````
- ````` `SpaceControlsShowingTests`, `MeetingStateShowingTests`: the notes show in a shared project. ````` became ````` `MeetingStateShowingTests`: a shared project hides only the people; the section of the notes has no condition. `````
- ````` - `InboxRoutingTests`, `MailNavigationTests`: an item, a project, a task and a file with a space open in it, without one personally. ````` became ````` - `InboxRoutingTests`: an item, a project, a task and a file with a space open in it, without one personally. `MailNavigationTests`: a project, a task and a file that a thread has in a space open in that space, a task and a file of the person's own personally (as today). `````

Exact changes in `issues/items/sp-01b69e94-1796-4eed-8b73-12f6a153c2ce.md`:

- ````` - `F/Recordings/.../MeetingScreen`: people and attendees of the event are shown in a shared project. ````` became ````` - `F/Recordings/.../MeetingScreen`: people and attendees of the event are shown in a shared project. `showsPeople` of CoreKit's `MeetingState` decides; `listsPeople` in `MeetingState+Showing.swift`, which hides them there, goes. `````
- ````` The keys are in the catalogs of the features that show them and in `mobile/scripts/architecture-policy.json`; ````` became ````` The keys are in the catalogs of the features that show them and in `mobile/scripts/architecture-policy.json` (`projectMail.takeOut.title %@` and `projectMail.takeOut.message` are in the catalog of Mail since sp-4c9ca67a-5566-4825-a3ce-fb0a4e8dd28d, `projectMail.takeOut.message.others` is not); `````

Exact changes in `issues/items/sp-390f5223-6fda-4579-8d45-54a7fdacbdbe.md`:

- ````` with the texts `projectMail.takeOut.*` of sp-01b69e94-1796-4eed-8b73-12f6a153c2ce and then sends ````` became ````` with the texts `projectMail.takeOut.title %@` and `projectMail.takeOut.message` of sp-01b69e94-1796-4eed-8b73-12f6a153c2ce, whose keys this issue adds to the catalog of MacMail, and then sends `````

## The accessibility tree in the place of VoiceOver (2026-12-28)

Question: the trials by hand ask for VoiceOver. It does not run in a simulator, and on the Mac mini it would take over the screen of the owner. What does a trial check?

- **The accessibility tree of the named things, read on the running app** (chosen): label, value, traits and order are what VoiceOver speaks from. It is asked for in every open issue of epic 12 whose trial or criterion named VoiceOver. Sentences that say how a view behaves for VoiceOver stay.
- *VoiceOver on a real device.* Rejected for the trials: the devices are the owner's. It stays one step of the owner, named in sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d step 6, where the owner gets the last build anyway.
- *Leaving it out.* Rejected: a mark without words would go unseen.

Exact changes in `issues/items/sp-4c9ca67a-5566-4825-a3ce-fb0a4e8dd28d.md`:

- ````` ; VoiceOver over a marked row, the proposal and the transcript's sheet. ````` became ````` ; the accessibility tree (label, value, traits, order) of a marked row, the proposal and the transcript's sheet, read on the running app. `````
- ````` VoiceOver reads the name, then "Shared project", as one element in the card's field, ````` became ````` The accessibility tree has the name, then "Shared project", as one element in the card's field, `````

Exact changes in `issues/items/sp-5623a37c-a019-42a6-b15f-11c343fdcb29.md`:

- ````` with VoiceOver over "Only for you" and a marked row. ````` became ````` with the accessibility tree (label, value, traits, order) of "Only for you" and a marked row, read on the running app. `````

Exact changes in `issues/items/sp-8e3d9f01-bebd-4378-b350-c6974980f5b7.md`:

- ````` and VoiceOver reads "name, Shared project". ````` became ````` and the accessibility tree (label, value, traits, order) of a marked row, read on the running app, says "name, Shared project". `````

Exact changes in `issues/items/sp-390f5223-6fda-4579-8d45-54a7fdacbdbe.md`:

- ````` and VoiceOver over a marked row, the picker and the proposal. ````` became ````` and the accessibility tree (label, value, traits, order) of a marked row, the picker and the proposal, read on the running app. `````

Exact changes in `issues/items/sp-01b69e94-1796-4eed-8b73-12f6a153c2ce.md`:

- ````` with VoiceOver over the conversation, the line of the lock and the question; ````` became ````` with the accessibility tree (label, value, traits, order) of the conversation, the line of the lock and the question, read on the running app; `````

Exact changes in `issues/items/sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d.md`:

- ````` The controller tells the owner; do not write to the owner yourself. ````` became ````` **VoiceOver by ear** is the owner's own step on the phone and the Mac: name it in the record of step 7 and to the controller, with what to listen to: a marked row, "Only for you", the assignees of a task, a conversation of the project, the line of a lock, the question before a move and before something is shown to everybody. The controller tells the owner; do not write to the owner yourself. `````

## The pictures of a trial stay on the Mac mini (2026-12-28)

Question: records of epic 12 ask for pictures of a trial in the pull request. An agent reaches GitHub only through its API, which takes no picture for a pull request, and a picture in the repository would stay in its history. Where do they go? Decided by the controller.

- **Into a folder of the thread's storage on the Mac mini, which the pull request names** (chosen), where sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d (13/08) already keeps its own. A folder in the worktree goes with it.
- *Committed to the branch.* Rejected: files that serve one review would stay in the repository for good.
- *Uploaded elsewhere and linked.* Rejected: that publishes screens of the app outside the approved services.
- *No pictures.* Rejected: they are the evidence of the trial.

The records of 12/15, 12/18, 12/19 and 12/20 ask for a table and for no picture, so nothing changes there.

Exact changes:

- `issues/items/sp-4c9ca67a-5566-4825-a3ce-fb0a4e8dd28d.md`: ````` - The table of step 10 is in the pull request, with a picture of the proposal, the transcript's question and the mail header, light and dark, and in the largest text size without a cut sentence. ````` became ````` - The table of step 10 is in the pull request and names the folder in the thread's storage on the Mac mini, outside the worktree, that holds a picture of the proposal, the transcript's question and the mail header, light and dark, and in the largest text size without a cut sentence; the pictures are not attached to the pull request. `````
- `issues/items/sp-01b69e94-1796-4eed-8b73-12f6a153c2ce.md`: ````` a picture of each in the pull request: the list ````` became ````` the pull request names the folder in the thread's storage on the Mac mini, outside the worktree, that holds a picture of each, and the pictures are not attached to the pull request: the list `````
- `issues/items/sp-84bd84f8-1812-40cb-a373-a219e9327689.md`: ````` in both looks and languages, with pictures: the project's mail ````` became ````` in both looks and languages; the pull request names the folder in the thread's storage on the Mac mini, outside the worktree, that holds a picture of each, and the pictures are not attached to the pull request: the project's mail `````
- `issues/items/sp-095075f8-d646-4718-a275-e72b19a0fec9.md`: ````` - Seen in the simulator and recorded with pictures: the four points of the trial in step 8, in both languages and in dark. ````` became ````` - Seen in the simulator: the four points of the trial in step 8, in both languages and in dark; the pull request names the folder in the thread's storage on the Mac mini, outside the worktree, that holds a picture of each, and the pictures are not attached to the pull request. `````
- `issues/items/sp-3e23e46f-de27-4f4e-936f-069c4a51487a.md`: ````` record what was done and a picture. A point ````` became ````` record what was done and the folder in the thread's storage on the Mac mini, outside the worktree, that holds the picture; the pictures are not attached to the pull request. A point `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28; *The accessibility tree in the place of VoiceOver* 2026-12-28; *The pictures of a trial stay on the Mac mini* 2026-12-28.
