# Corrections to sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d

## The hand trial and what could not be tried (2026-12-28)

The question, the options and the reasons are in `issues/decisions/sp-390f5223-6fda-4579-8d45-54a7fdacbdbe-corrections.md`, section *The hand trial and what could not be tried*. This issue has two people and a real server, so it tries the rows that the handover of sp-3e23e46f-de27-4f4e-936f-069c4a51487a passes on.

Exact changes:

- ````` 4. **What the preview cannot show** ````` became ````` 12. Every row of a trial that the handover of sp-3e23e46f-de27-4f4e-936f-069c4a51487a passes on to this issue.⏎4. **What the preview cannot show** `````

## The repeating task that leaves the offline lists (2026-12-30, request 189)

**Question.** A trial by hand found that a repeating task of a shared project leaves the offline lists after another item was moved out (sp-71dc7fe4-e709-445b-aac2-ad81466263f5). What waits for the repair?

**Rejected.** That sp-3e23e46f-de27-4f4e-936f-069c4a51487a waits for it: nothing is lost on the server, the next read online brings the task back, and that check names it as open.

**Decision.** This issue waits for it, so the two people try the repaired app.

Exact changes: `Blocked by` gains sp-71dc7fe4-e709-445b-aac2-ad81466263f5.

## The task an editor makes from their own conversation (2026-12-30, request 194)

**Question.** A trial by hand found that an editor is refused a task, and the copy of an attachment, from a conversation they added to a shared project themselves (sp-cd398c7d-29fe-435b-98d8-64af445434a1). What waits for the repair?

**Rejected.** That sp-3e23e46f-de27-4f4e-936f-069c4a51487a waits for it: nothing is lost, and that check names it as open.

**Decision.** This issue waits for it, so the two people try the repaired server.

Exact changes: `Blocked by` gains sp-cd398c7d-29fe-435b-98d8-64af445434a1.

## The order that is taken back in the task list (2026-12-30, request 195)

**Question.** A trial by hand found that the task list keeps showing the dragged order of a task of a shared project after the drag was taken back, until the app is started again (sp-095561a8-d166-45f0-9e7a-efaaaf0d4ebd). What waits for the repair?

**Rejected.** That sp-3e23e46f-de27-4f4e-936f-069c4a51487a waits for it: nothing is lost, and that check names it as open.

**Decision.** This issue waits for it, so the two people try the repaired app.

Exact changes: `Blocked by` gains sp-095561a8-d166-45f0-9e7a-efaaaf0d4ebd.

## The findings of the first trial (2026-12-30, request 198)

**Question.** The trial of this issue found that a project made in the running app lists no tasks, that an event made from a project fails, that a second file of a project is not linked, that a raw id stands under a repeating task (sp-cb270702-5e12-4c3a-a68b-ae245c01c00e), and that the owner of a shown health record sees its files twice (sp-986b39e4-a8ca-4b8d-b87b-bcac3caca502). What waits for the repairs?

**Rejected.** That only the second waits, because the first four exist in an ordinary project too: the scenario of this issue starts with exactly those steps.

**Decision.** This issue waits for both, so the two people try the repaired apps and server.

Exact changes: `Blocked by` gains sp-cb270702-5e12-4c3a-a68b-ae245c01c00e and sp-986b39e4-a8ca-4b8d-b87b-bcac3caca502.

## The numbers of the sheet before sharing (2026-12-30, request 199)

**Question.** The trial found that the sheet before sharing counts an automation of the system that no screen lists. Does this issue wait for the repair (sp-8b503ceb-c8c6-4339-94db-d88fb3c5b2c8)?

**Rejected.** To go on without it: the scenario compares the numbers of the sheet with the page of the project.

**Decision.** It waits.

Exact changes: `Blocked by` gains sp-8b503ceb-c8c6-4339-94db-d88fb3c5b2c8.

## Typing through the end of a sharing (2026-12-30, request 200)

**Question.** The trial saw a paragraph doubled and a space lost while a person typed over the end of a sharing. A test proved the cause on the device: an older copy of the page, kept under the other address, is merged as if it were newer. What waits, and where is it repaired?

**Rejected.** To change `NoteMerge` so that a block without a place goes to the end: two texts typed into a blank page have an order that is decided and tested, and a wrong base would still drop the blocks between. To send the version of the page from the server as a number: the device can tell the order of its own copies. To remove every other copy when a page is kept: a copy may hold a text the server does not have. To go on without the repair: a typed page can lose its other blocks.

**Decision.** This issue waits for sp-25a76bc4-79d3-4c9a-9e40-8b10a3ec013a, which repairs the rule in shared Kotlin for iPhone, iPad, Mac and Android. What only the native editor can show, this trial walks by hand on the Mac and on the iPhone, with a device whose app data is new.

Exact changes: `Blocked by` gains sp-25a76bc4-79d3-4c9a-9e40-8b10a3ec013a.

## The page of an item made without a connection (2026-12-30, request 201)

**Question.** Can a page kept under an id the device made overwrite an unsent text of the copy under the server's id? A test proved that it can, and that a second one doubles a paragraph. Does this issue wait for the repair (sp-c4739e60-2185-49f5-a138-62c07ffea022)?

**Rejected.** To add it to sp-25a76bc4-79d3-4c9a-9e40-8b10a3ec013a: that issue may be under way, and this one needs no move. To go on without it: this issue has a person work without a connection and come back.

**Decision.** It waits. The repair comes after sp-25a76bc4-79d3-4c9a-9e40-8b10a3ec013a, whose rule it uses.

Exact changes: `Blocked by` gains sp-c4739e60-2185-49f5-a138-62c07ffea022.

## A new task of a shared project the device could not read (2026-12-30, request 203)

**Question.** A task added while the catalog lacks its shared project is sent to the personal tenant. Is it lost to the members, and does this issue wait for the repair (sp-e7b28fbe-0940-4fad-a0ec-2a09b6efbc57)?

**Rejected.** To call it a personal task nobody else sees: measured against the API, the server follows the project, so the task of an owner and of an editor is made in the shared project, and a viewer's is refused and listed. To go on without the repair: the people chosen for the task are dropped without a word, and point 3.5 has a person work without a connection. To lengthen a wait in the test that fails now and then: its fake server answers `404` for the shared project itself, so the device rightly forgets it.

**Decision.** It waits. The repair comes after sp-cb270702-5e12-4c3a-a68b-ae245c01c00e, whose files it changes.

Exact changes: `Blocked by` gains sp-e7b28fbe-0940-4fad-a0ec-2a09b6efbc57.

## What no preview can show, and the last repeat (2026-12-30, request 208)

**Question.** The check was done, and its pull request (2776) stayed red on criteria no preview can meet by the letter: a request prepared what no screen offers, the screens of the owner show two approved additions the record did not name, the web shows no project, some cells need an agent process or a model, a simulator takes no silent push, and the program's desk wrote the records of the findings. Two more repairs, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b and sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb, came after the last build. What does the record ask for?

**Rejected.** To let a request prepare anything: only four things have no screen in a preview, and they are named. To let any cell rest on a test: only the named cells may, each on a test that was read and asserts it. To record a take by hand for sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b: the simulator and the Mac would record the room through the real microphone. To keep the last repeat on the old build, as the corrections of sp-3ed15c8d-afb6-43fa-805a-61586c0aa2e3 decided when they said that this trial meets none of the three findings: the end of a sharing, which sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb changes, is point 7 of this trial.

**Decision.** The controller corrects the record as follows. The issue waits for both repairs. There is no cycle: both wait for nothing, and sp-3ed15c8d-afb6-43fa-805a-61586c0aa2e3 waits for this issue and for them. The test titles of the recording are those of pull request 2777 at `53d33f2b3`.

Exact changes:

- *Blocked by* gains sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b and sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb.
- *Step 3*: ````` Not one step is replaced by a request to the server; a request may only compare what the database holds. ````` became ````` Not one step is replaced by a request to the server. A request may compare what the database holds, and it may prepare the four things no screen of a preview offers: the link of a file to a health record, the collection of the project, the row of a transcript, and received mail. The record names each place where one of them was prepared so; what a step does with it is done on the screens. `````
- *Step 3.8*: ````` only the mark, the initials, "Only for you" and "Share" differ. The same on the Mac. ````` became ````` only the mark, the initials, "Only for you" and "Share" differ, and during the sharing also "Mail" (`issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-approved-screens.md`) and "Created by" and "Last changed by" in the details (sp-47ac4f5c-c008-4c15-aa71-0fcd53bb4fb0, Task 3). Nothing else does. The same on the Mac. `````
- *Step 3.9*: ````` is walked by hand by both people while the project is shared, on the iPhone, on the Mac and on the web: one object of each row, ````` became ````` is walked by hand by both people while the project is shared, on the iPhone and on the Mac. The web shows no content of any project (the same section, *The screens*); there C looks at what it does show of a sharing, the invitation and the account page, and the record names this as a limit. One object of each row, `````
- *Step 4, after its last sentence*: ````` For mail and for each of the three locks of an event that is a test of the server **and** one of the app over HTTP. ````` became ````` For mail and for each of the three locks of an event that is a test of the server **and** one of the app over HTTP. Beside these, only the following rests on a test. The record names each test by its file and title, and a cell whose named test does not assert it is not met.
   - The notification of a habit on a task: `sharedHabitReminders.test.ts`, "reminds the owner of a habit's task after the share as before it, and a member by their own choice alone".
   - The notification of a recording: `spaceTranscription.test.ts`, "tells a permanent failure to the member who created the recording" and "tells a permanent failure to the owner when the creator left the space".
   - A run of the project's agent: on the server, in the list and in the details `spaceAgentOwnerRoutes.test.ts`, "shows every member a run and its result, the requests to the owner alone and no cost or thread", and on the device `SpaceContentLiveSDKTest`, "the agent of a project and its run are read in the space by what the member's role allows"; its notification `spaceAgentRun.test.ts`, "notifies the owner of a failed run with its error and its problem".
   - Approvals: `spaceAgentOwnerRoutes.test.ts`, "lets the owner alone list, count, read and approve a request of a space agent, which runs in the space"; their notification there, "hands the new owner the pending and the approved requests, the notifications and the problems"; one a chat asked for `sempSharedProjects.test.ts`, "is a row of the person's own tenant that runs in the project". Problems, which a space lists nowhere and tells its owner: `spaceAgentRun.test.ts`, "notifies the owner of a failed run with its error and its problem", and `spaceAgentOwnerRoutes.test.ts`, "hands the new owner the pending and the approved requests, the notifications and the problems".
   - A push that wakes the iPhone after a loss, because a simulator takes no silent push: `DeviceNotificationsTest`, "a silent push asks for the reminders or the sleep alarms by its kind" and "only what names a lost space belongs to it". The record names as a limit that it was not seen on a device.
   - A recording whose event moved while it ran (sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b): NOT RUN by hand, because a take in the simulator or on the Mac would record the room through the real microphone. It rests on tests that issue brings; this issue waits for it, so they are in the repository when this step is done, and a title that was changed until then is named as it is there: `RecorderViewModelTest`, "what is sent depends on the page the event and the answer to the upload"; `SpaceRecordingsScreensTest`, "a recording whose event is gone is handed over once and one that can still go is not" and "a screen closed with a take keeps and hands it over unless it was thrown away"; `RecordingSurvivalLiveSDKTest`, "a shared project that came back gets the recording at its event once" and "an event moved where the person cannot write it leaves one recording of their own". `````
- *Step 5, who writes*: ````` This thread writes the records and has them audited by two independent agents; ````` became ````` This thread or the specification desk of the program writes the records and has them audited by two independent agents; `````
- *Step 5, the last repeat*: ````` the points they touch and points 6 and 7 are done again on a new build. ````` became ````` the points they touch and points 6 and 7 are done again on a new build. The last repeat runs on a build that has sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b and sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb. `````
- *The third acceptance criterion*: ````` - No point rests on a test alone, except those step 4 names. ````` became ````` - No point and no cell rests on a test alone, except those step 4 names, each with the file and title of its test. `````
- *Order of the issues in sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b*: ````` which waits for both; sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d waits for neither. They wait for nothing ````` became ````` which waits for both; sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d waits for both too, because its last repeat runs on a build that has them. They wait for nothing `````

## The locked event, the chats and a run given to a chat (2026-12-31, request 209)

**Question.** After request 208 three groups of cells had no test that asserts them: "event whose calendar decides" in Overview, Search, Pickers and Notifications; a run of the project's agent in a chat; who sees the chats. How are they met?

**Rejected.** To let the first rest on tests: the lock can be prepared, so its cells can be seen. To reword the other two: they are about isolation and must be shown. To take the tests of the routes of Semp for proof alone: those of the personal form ask as two people who share nothing, and none gives a run of a shared project to a chat.

**Decision.** The controller allows a fifth preparation, the calendar lock of an event, and the row is walked by hand. The other two cells are shown by requests as both people. The request that gives a run to a chat needs a run, which a preview has no process to make, so its row may be prepared for that request alone. What they must answer was tried on `77a230561` with a test that was not kept, as the owner, an editor and a viewer of one space: a run of the space was refused exactly as a random id, and only its writer saw a chat.

Exact changes:

- *Step 3, its second sentence*: ````` Not one step is replaced by a request to the server. A request may compare ````` became ````` Not one step is replaced by a request to the server, but for the two cells of the table of step 3.9 that step 4 shows by requests. A request may compare `````
- *Step 3*: ````` it may prepare the four things no screen of a preview offers: the link of a file to a health record, the collection of the project, the row of a transcript, and received mail. ````` became ````` it may prepare the five things no screen of a preview offers: the link of a file to a health record, the collection of the project, the row of a transcript, received mail, and the calendar lock of an event, because a preview has no connected calendar. The lock is put on an event of the project while it is shared, for the start of a sharing refuses a lock without a calendar behind it. A sixth, the row of a run of the project's agent, may be prepared for the request of step 4 that gives it to a chat, and for nothing else. `````
- *Step 4, after its second sentence*: ````` a test of the server **and** one of the app over HTTP. Beside these, ````` became ````` a test of the server **and** one of the app over HTTP. Every cell of the row "event whose calendar decides" but Semp is walked by hand on an event with a prepared lock, and `calendarBindingRoutes.test.ts`, "answers the reader's calendarLock beside an Event on every read of it", is named beside them. Its Semp cell needs the answer of a model, as the Semp cell of every other kind of object does, and rests on `sempSharedProjects.test.ts`, "shows an event whose calendar decides before the share, to the owner after it and to an invited member"; the same test runs once for each kind. Beside these, `````
- *Step 4, after its list*: ````` and "an event moved where the person cannot write it leaves one recording of their own". ````` became ````` and "an event moved where the person cannot write it leaves one recording of their own".⏎⏎   Two cells are shown by requests over HTTP against the preview, as A and as B, because no test asserts them for two members of one project. This holds for these two alone. The record names each request with its answer; an answer that shows more than is said here is a leak and a finding of step 5.⏎   - **Who sees the chats of Semp.** A writes a chat (`POST /api/semp/threads`). B's `GET /api/semp/threads?kind=chat,item,tick`, and the same with `q` and a word of the chat, do not list it; `GET /api/semp/threads/<id>`, its `/messages` and a `POST` to its `/messages` answer B `404 not_found`, as for an unknown id. The three reads under `/api/spaces/<the project's space>` answer both `404`. The same with a chat of B and A as the reader. Named beside it: `tenantIsolationRoutes.test.ts`, "semp thread list", "semp thread detail", "semp thread messages" and "semp thread send message" (two people who share nothing), and `tenantIsolationSpaceRoutes1.test.ts` to `3`, the same names under "personal only" (the members of one space, in the space form).⏎   - **A run of the shared project given to a chat.** A chat knows only the person's own runs (sp-bd7ccdad-6a8a-406d-8421-d018e4ee8f99), and the apps offer no run of a shared project to it. The run is the row step 3 lets a request prepare for this, because a preview has no agent process. `POST /api/semp/threads` with `context` `[{ "kind": "agentRun", "agentRunId": "<id>" }]` answers A and B `400 validation_failed` for `context[0]`, exactly as for a random id, and no chat is made. The way a run does reach a chat, work the owner's chat handed to the project's agent, rests on `sempSpaceHandoff.test.ts`, "starts the project's agent there, gets its result as one message and reads it with the tool", and `sempSpaceHandoffTools.test.ts`, "gives a project of a space not owned, a personal one and an unknown or trashed one the same refusal that starts nothing", "refuses the hand-off of another thread as an unknown one and lists none of it" and "reads nothing of it through the tools, and the report finds no hand-off of the new owner". `````
- *The third acceptance criterion*: ````` each with the file and title of its test. ````` became ````` each with the file and title of its test, and the two cells it shows by requests, each with its requests and answers. `````

## The health record that stays on a device after a take-out (2026-12-31, request 212)

**Question.** The trial on `981c6a355` found that a health record taken out of a shared project stays readable without a connection on another member's iPhone. Two causes were read and tried: after a `spaces` frame only spaces with kept mail are read for changes, and the sweep takes an item off its questions when a list that showed it was read again meanwhile. Who repairs them, and what waits?

**Rejected.** Repairing it inside the trial: the trial builds nothing. Repairing only the first cause: the second leaves any item, not only a health record, in a kept list.

**Decision.** sp-187a0565-650a-40b2-8609-6a6476b14883 (30/30) repairs both. This issue waits for it, and the last repeat runs on a build that has it.

Exact changes:

- *Blocked by*: ````` **Blocked by:** sp-09838d58-02a7-4449-ae5b-3ebc3f79698d, sp-3e23e46f-de27-4f4e-936f-069c4a51487a, sp-3208b86f-a02f-449e-9f38-2e79493f2ca1, sp-929bcb78-87d6-4d43-9da6-a271f6aca09d, sp-c3dd6585-716f-478e-a47c-313d4b248808, sp-de1fcaa0-ba73-474f-9c17-0a2ffb23a92e, sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200, sp-0c5ac93c-91d3-4c5e-9e59-8a625947d97c, sp-c07c84f7-756b-4e6a-b253-592796a9a1de, sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c, sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce, sp-74f39d4c-d2c0-45d2-b09e-6233d35aacfd, sp-2bf707f8-b56e-4a29-81f9-1daffb18fcc5, sp-e50666c3-75d3-44f6-8b5a-47f74f4973a4, sp-e75ef44a-c5ce-499e-8407-5fe166500e63, sp-4346d033-f32e-4766-b870-87e9c07a2d20, sp-71dc7fe4-e709-445b-aac2-ad81466263f5, sp-cd398c7d-29fe-435b-98d8-64af445434a1, sp-095561a8-d166-45f0-9e7a-efaaaf0d4ebd, sp-cb270702-5e12-4c3a-a68b-ae245c01c00e, sp-986b39e4-a8ca-4b8d-b87b-bcac3caca502, sp-8b503ceb-c8c6-4339-94db-d88fb3c5b2c8, sp-25a76bc4-79d3-4c9a-9e40-8b10a3ec013a, sp-c4739e60-2185-49f5-a138-62c07ffea022, sp-e7b28fbe-0940-4fad-a0ec-2a09b6efbc57, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb ````` became ````` **Blocked by:** sp-09838d58-02a7-4449-ae5b-3ebc3f79698d, sp-3e23e46f-de27-4f4e-936f-069c4a51487a, sp-3208b86f-a02f-449e-9f38-2e79493f2ca1, sp-929bcb78-87d6-4d43-9da6-a271f6aca09d, sp-c3dd6585-716f-478e-a47c-313d4b248808, sp-de1fcaa0-ba73-474f-9c17-0a2ffb23a92e, sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200, sp-0c5ac93c-91d3-4c5e-9e59-8a625947d97c, sp-c07c84f7-756b-4e6a-b253-592796a9a1de, sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c, sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce, sp-74f39d4c-d2c0-45d2-b09e-6233d35aacfd, sp-2bf707f8-b56e-4a29-81f9-1daffb18fcc5, sp-e50666c3-75d3-44f6-8b5a-47f74f4973a4, sp-e75ef44a-c5ce-499e-8407-5fe166500e63, sp-4346d033-f32e-4766-b870-87e9c07a2d20, sp-71dc7fe4-e709-445b-aac2-ad81466263f5, sp-cd398c7d-29fe-435b-98d8-64af445434a1, sp-095561a8-d166-45f0-9e7a-efaaaf0d4ebd, sp-cb270702-5e12-4c3a-a68b-ae245c01c00e, sp-986b39e4-a8ca-4b8d-b87b-bcac3caca502, sp-8b503ceb-c8c6-4339-94db-d88fb3c5b2c8, sp-25a76bc4-79d3-4c9a-9e40-8b10a3ec013a, sp-c4739e60-2185-49f5-a138-62c07ffea022, sp-e7b28fbe-0940-4fad-a0ec-2a09b6efbc57, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb, sp-187a0565-650a-40b2-8609-6a6476b14883 `````
- *Step 5, its last sentence*: ````` The last repeat runs on a build that has sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b and sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb. ````` became ````` The last repeat runs on a build that has sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb and sp-187a0565-650a-40b2-8609-6a6476b14883. `````

## The ordinary content of a repeat (2026-12-31, request 213)

**Question.** Must the ordinary content of a project be made by hand on the screens again for each repeat of a point?

**Rejected.** Preparing it for the first walk too: making it on the screens is part of what the trial shows.

**Decision.** No, when the point was already walked once with content made by hand. What the repeat tests, from the sharing to its end, is done on the screens, and the record says so. Ordinary content is all that A can make on the
screens before the sharing, the health record and what is linked to the project included.

Exact changes:

- *Step 3, its last sentence before the list*: ````` The record names each place where one of them was prepared so; what a step does with it is done on the screens. ````` became ````` The record names each place where one of them was prepared so; what a step does with it is done on the screens. For a repeat of a point that was already walked once with content made by hand on the screens, a request may also prepare the ordinary content the project has before that repeat's first step; the sharing, the invitation, every change, removal and end of the repeat are done on the screens, and the record says so. Ordinary content is what A can make on the screens and has before the project is shared: all that point 1 lists, the health record, the area, the pin, the diary entry and the habit among it, and A's own objects for the rows of point 9. `````
- *The first acceptance criterion*: ````` with the commit, the build and the names of the pictures of both sides. ````` became ````` with the commit, the build and the names of the pictures of both sides, and for a repeat whose ordinary content was prepared by requests, that it was and that the rest was done on the screens. `````

## Things of B's own, and wording that differs from what was walked (2026-12-31, request 214)

**Question.** For a repeat on a new database four private things of B were prepared by a request. May they be? And where does the text say something else than what a preview and the product can show?

**Rejected.** Making them again on the screens: they stay out of the project, and no result of the repeat rests on them. Leaving the other places to be read by their sense: the criteria are checked by the letter.

**Decision.** They may; whatever B puts into the project is made on the screens. The other changes are of wording and ask for nothing less:
a page has no content that holds a picture, so the picture of point 1 is a file; the collection, the transcript and the event with a prepared lock exist once, as step 3 already says of them; health records are found in the search of their list alone, shared or not; what step 4 shows by requests are two things that stand in four cells; the refusal of a health record to Semp needs a model, and its test is now named; a step without a screen has no picture.

Exact changes:

- *Step 3, its last sentence before the list*: ````` and A's own objects for the rows of point 9. ````` became ````` and A's own objects for the rows of point 9. For such a repeat a request may also prepare things of B's own that stay out of the project during the repeat; whatever B puts into the project is made on the screens. `````
- *Step 3, its second sentence*: ````` but for the two cells of the table of step 3.9 that step 4 shows by requests. ````` became ````` but for the two things in the table of step 3.9 that step 4 shows by requests. `````
- *Step 3.1*: ````` a page with a subpage and a picture, a file and an event, ````` became ````` a page with a subpage, a picture and another file, an event, `````
- *Step 3.9*: ````` One object of each row, made once by A and once by B, is looked for in every column. ````` became ````` One object of each row, made once by A and once by B, is looked for in every column; of the collection, the transcript and the event whose calendar decides it is the one a request prepared. `````
- *Step 3.10*: ````` finds it in the search, and can change nothing of it; ````` became ````` finds it in the search of the list of health records, for the search of everything finds nobody's, and can change nothing of it; `````
- *Step 4, before "Beside these"*: ````` the same test runs once for each kind. Beside these, ````` became ````` the same test runs once for each kind. That Semp reads nothing of a health record of the project (step 3.10 and that row of the table) needs a model too and rests on the same file, "refuses a health record of the project: %s". Beside these, `````
- *Step 4, the paragraph after its list*: ````` Two cells are shown by requests over HTTP against the preview, as A and as B, because no test asserts them for two members of one project. ````` became ````` Two things are shown by requests over HTTP against the preview, as A and as B, because no test asserts them for two members of one project: the chats, in the cells Server, Search and Semp of their row, and a run given to a chat, in the cell Semp of the row of the runs. `````
- *The first acceptance criterion*: ````` with the commit, the build and the names of the pictures of both sides, and for a repeat whose ordinary content was prepared by requests, that it was and that the rest was done on the screens. ````` became ````` with the commit and the build it was walked on, in the line or in the record's list of builds, and with the names of the pictures of both sides where the step has a screen. For a repeat whose content was prepared by requests, it says what was prepared and that the rest was done on the screens. `````
- *The third acceptance criterion*: ````` and the two cells it shows by requests, ````` became ````` and the two things it shows by requests, `````

## The table on the iPhone and on the Mac (2026-12-31, request 215)

**Question.** Must every cell of the table be walked on both devices, and does the text fit what the walk found of a subpage and of a project's own collection?

**Rejected.** Another walk of the cells seen on the iPhones only: the Mac draws them through the same shared layer.

**Decision.** Every row is walked on the iPhones as A and as B, and on the Mac, as A and then as B, the screens that show the project's objects to both people. A cell seen on the iPhone only or on the Mac only is met and is a limit the record names. The search has no group for pages, so a subpage is found for nobody, and no screen of the apps opens a project's own collection, shared or not; the cells say so.

Exact changes:

- *Step 3.9, its first sentence*: ````` is walked by hand by both people while the project is shared, on the iPhone and on the Mac. ````` became ````` is walked by hand by both people while the project is shared: every row on the iPhones, as A and as B, and on the Mac, signed in as A and then as B, the screens that show the project's objects to both people. A cell seen on one of the two only is named as such in the record. It is met so, without another walk on the other device. `````
- *Step 3.9, after the sentence on where an object is*: ````` It is where one of the person's own is, or the cell names why not. ````` became ````` It is where one of the person's own is, or the cell names why not. Two reasons hold for unshared objects too: the search finds a subpage for nobody, and no screen of the apps opens a project's own collection. `````
- *The second acceptance criterion*: ````` with the result of A and of B in every cell. ````` became ````` with the result of A and of B in every cell, and names each cell that was seen on the iPhone only or on the Mac only. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
Actor of *The repeating task that leaves the offline lists*: the same, 2026-12-30.
Actor of *The task an editor makes from their own conversation*: the same, 2026-12-30.
Actor of *The order that is taken back in the task list*: the same, 2026-12-30.
Actor of *The findings of the first trial*: the same, 2026-12-30.
Actor of *The numbers of the sheet before sharing*: the same, 2026-12-30.
Actor of *Typing through the end of a sharing*: the same, 2026-12-30.
Actor of *The page of an item made without a connection*: the same, 2026-12-30.
Actor of *A new task of a shared project the device could not read*: the same, 2026-12-30.
Actor of *What no preview can show, and the last repeat*: the same, 2026-12-30.
Actor of *The locked event, the chats and a run given to a chat*: the same, 2026-12-31.
Actor of *The health record that stays on a device after a take-out*: the same, 2026-12-31.
Actor of *The ordinary content of a repeat*: the same, 2026-12-31.
Actor of *Things of B's own, and wording that differs from what was walked*: the same, 2026-12-31.
Actor of *The table on the iPhone and on the Mac*: the same, 2026-12-31.
