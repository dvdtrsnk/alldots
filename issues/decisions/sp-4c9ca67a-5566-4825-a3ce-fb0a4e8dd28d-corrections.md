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

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
