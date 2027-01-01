# Corrections to sp-3e23e46f-de27-4f4e-936f-069c4a51487a

## The rows of a trial that was not made whole (2026-12-26)

Step 3 takes over the rows of the trial of sp-4fc7a070-7f0a-4c51-bcd0-fdabb6043b7b that its pull request marks NOT TRIED, and names three cases that are tried whatever that table says. The question, the options, the reasons and the exact changes in both records are in `issues/decisions/sp-4fc7a070-7f0a-4c51-bcd0-fdabb6043b7b-corrections.md`, section *The trial is made as far as it goes, the rest at the end of the epic*. The rows stand in step 3 and not in a step of their own, because other sentences of the record name its steps by number.

## The hand trial and what could not be tried (2026-12-28)

The question, the options and the reasons are in `issues/decisions/sp-390f5223-6fda-4579-8d45-54a7fdacbdbe-corrections.md`, section *The hand trial and what could not be tried*. Step 3 takes over the rows marked NOT TRIED in the three trial tables, and the handover names each.

Exact changes:

- ````` then the page is left and no alert is shown. ````` became ````` then the page is left and no alert is shown.⏎   Take over in the same way every row that the trial tables of sp-390f5223-6fda-4579-8d45-54a7fdacbdbe, sp-01b69e94-1796-4eed-8b73-12f6a153c2ce and sp-84bd84f8-1812-40cb-a373-a219e9327689 mark NOT TRIED, on the Mac or in the simulator as the row asks. The tables are in the bodies of their pull requests and in the files `trials/<issue>/table.md` on the Mac mini, whose folders the pull requests name. A row that needs a second person or a real server goes to sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d, by name in the handover. A row that can be tried neither here nor there, such as a recording by the microphone of the owner's Mac, is a known limit in the handover, with its reason and the test that covers the code behind it; it is no finding and blocks nothing. `````
- ````` with its device, result and evidence. ````` became ````` with its device, result and evidence. It does the same for every row marked NOT TRIED in the trial tables of sp-390f5223-6fda-4579-8d45-54a7fdacbdbe, sp-01b69e94-1796-4eed-8b73-12f6a153c2ce and sp-84bd84f8-1812-40cb-a373-a219e9327689, or names it as passed on to sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d or as a known limit with its reason. `````

## Limits the controller decided, and rows proved by a test (2026-12-29, request 180)

**Question.** The check found small differences that leave a point unmet for a short time or in one place, and rows that
cannot be walked by hand on the Mac mini. As written, step 5 makes each of the first an issue, and step 3 leaves the
second without a result. Step 5 also asks for two auditing agents, while the records of 12/28 to 12/35 were audited by
the desk that approves them.

**Rejected.** An issue for each difference: they lose nothing and show nothing to anybody without access, and two of them
would cost every list a further request or a change of the server.

**Decision.** The controller may decide such a finding as a limit, never one that loses a person's data or shows it to
somebody without access; three are decided and listed. A row that needs what the Mac mini does not have may be proved by
a named test. The desk that approves records, the thread to which the controller delegated approvals, may audit those it
did not write, as an exception to Phase 5 of the skill `define-behavior`: it did not take part in the finding, checks the
record against the code and answers for it by its approval, which stands in the place of the consensus gate.

The reasons of the three limits: the item that stands twice loses nothing and goes by itself; the color would cost each
list of events, tasks and transcripts a further request; the search and the narrowed list would need a change of the
server, which names or filters nothing there.

**Exact changes**

- Task, step 3: `````it is no finding and blocks nothing.````` became
  `````it is no finding and blocks nothing. A cell or a row that needs a model answering as Semp, a Google account, a full storage or a system notification on the Mac may be proved by a named test; the handover names the test and says that the row was not walked by hand. A case that cannot occur is recorded as such with its reason.`````
- Task, step 5: `````has them audited by two independent agents;````` became
  `````has them audited by two independent agents, or, as an exception to Phase 5, by the desk that approves records and did not write them: the thread to which the controller delegated approvals. It checks every statement of a record against the code, corrects what is wrong, and answers for the result by approving it, so there is no second auditor and no consensus gate;`````
- Task, step 5: `````the controller then approves both under the Autonomy section````` became
  `````the controller, or that desk on its behalf, then approves both under the Autonomy section`````
- Task, step 5: `````may be written into the handover as a known limit with its reason.````` became
  `````may be written into the handover as a known limit with its reason, or one that the controller decided as a limit, also where the first sentence of this step would make it an issue; the handover names it with the reason of the decision. A finding that loses a person's data or shows it to somebody without access is never such a limit. A further decision of this kind is written into this issue's corrections file with its reason before the handover names it; without that the finding is an issue. The controller decided these: a person, company, file or health record stands twice, as original and copy, on a second device of the same person for up to about 5 minutes, until the answer on copies is read again; a shared project has no color in a list until an answer on copies was read; a person linked only for oneself is not named with the project in the search and is not in the list narrowed by it (out of scope of sp-bcb24252-8141-4861-a535-bda99f5fc586).`````
- Acceptance criteria: `````each of the three cases that step 3 names, with its device, result and evidence.````` became
  `````each of the three cases that step 3 names, with its device, result and evidence, or with the reason why it cannot occur.`````

## Fifteen more limits (2026-12-29, request 182)

**Question.** The check left sixteen small points and one answer of the server that leave a row or a criterion unmet.
Which are issues, and which are limits?

**Rejected.** A limit for the two that lose what a person made: a recording at a shared project that is lost, and the
title of a task that the server refuses on the iPhone. They are sp-779840ce-e286-48e1-b7ad-7ac7945132b0. An issue for
each of the others: none loses data, shows anything to somebody without access or makes a screen unusable.

**Decision.** The controller decided these as limits, each with its reason:

1. An iPhone app that was force-quit, and a person with the Mac app only, get no silent push; a changed reminder is
   planned when the app is opened next. iOS does not wake such an app. Not tried by hand: the simulator refuses the push.
2. A conversation that cannot be shared is refused with the general sentence, not one for `mail_thread_not_shareable`.
   The refusal is told, only its reason is missing.
3. "Assigned to me" leaves out personal tasks assigned to nobody. It is the same before and after the sharing and fixed
   by its test; the tasks are in All, Today and Planned.
4. On the Mac the pinned row of a closed shared project offers a viewer actions that the server refuses. The refusal is
   told, and the state is rare.
5. After a blocking event was deleted the sharing sheet closes and "Share" is pressed again; on the Mac the arrow keys
   work in that list only after the first Tab. It is one more step, and nothing is missing.
6. The empty page of somebody else's file or record reads "Write anything you want to remember…", and the file list of
   somebody else's health record shows "Upload a file". These are words only; nothing can be written there.
7. On the Mac the group of the person's own people is called "Other", and a person brought in as a speaker is not offered
   in that menu. They can be chosen on the iPhone and brought in at the event.
8. "Mail" among the related collections of a person opens nothing, and a search hit opens nothing until its project was
   loaded. Looked at again: the server sends the row of a person's conversations without a filter
   (`personMailThreadsRelatedRow`) and the app opens no collection without one (`ItemViewModel.openCollection`), so a
   person outside every shared project behaves the same. The hit opens on the second tap.
9. The largest text size on the iPhone cuts "Flat renovation > Kitchen" in the picker and the title "Before you share the
   project". The rest of the row and the sheet tell it.
10. The filter of a list narrowed by a project may count a value with an empty label, for a link of one's own. It is a
    count only, and the trial did not show it.
11. Taking a person out offline counts as two waiting changes. Both arrive.
12. The event editor in the calendar of the Mac has no picker of people. It is the same for an ordinary project, and the
    page of the event has it.
13. `PUT /api/events/:id/people` and the invitation of a person are served and used by no client. Nobody sees it.
14. A live recording with a real microphone is not walked by hand: neither the Mac mini nor a simulator can. The code
    behind it is covered by `RecorderViewModelTest`, by `SpaceRecordingsScreensTest` (the recording at an event of a space
    goes to the page the space names) and by `SpaceRecordingsTest` (it is uploaded in the space).
15. `POST /api/databases/:id/items` in the personal tenant with a link into a shared project that already has a company
    answers `409`, but the new company stays without the link, and a retry can make a second one; for an ordinary project
    nothing is made. No screen sends it in an ordinary flow, it was seen through the API only, and nothing is lost.

There is no further round of limits. Something new that loses data, shows something to somebody without access or makes a
screen unusable is told to the controller and becomes an issue. For anything else the controller delegated the decision to
the thread of this issue: it is a line in the handover with its reason.

**Exact changes**

- Task, step 5: `````(out of scope of sp-bcb24252-8141-4861-a535-bda99f5fc586).````` became
  `````(out of scope of sp-bcb24252-8141-4861-a535-bda99f5fc586). It decided fifteen more on 2026-12-29; they stand with their reasons in this issue's corrections file, section *Fifteen more limits*.`````
- Task, step 1: `````A point that is not met becomes an issue as step 5 says, whatever its kind.````` became
  `````A point that is not met is a finding for step 5, whatever its kind.`````
- Task, step 5: `````A loss, a doubling, content that stays, a missing or wrong place, a word a person can read, and every point that is not met, becomes an issue of this epic:````` became
  `````A loss, a doubling, content that stays, a missing or wrong place, a word a person can read, and every point that is not met, is a finding. One that loses a person's data, shows something to somebody without access or makes a screen unusable is told to the controller and becomes an issue of this epic:`````
- Task, step 5: `````Only a finding that leaves every point met may be written into the handover as a known limit with its reason, or one that the controller decided as a limit, also where the first sentence of this step would make it an issue; the handover names it with the reason of the decision. A finding that loses a person's data or shows it to somebody without access is never such a limit. A further decision of this kind is written into this issue's corrections file with its reason before the handover names it; without that the finding is an issue.````` became
  `````Every other finding, also a point that is not met, is written into the handover as a known limit with its reason; the controller delegated that to this thread on 2026-12-29 and asks for no further round of decisions.`````
- Task, step 5: `````The controller decided these: a person,````` became
  `````The controller decided these limits itself: a person,`````

## An issue this one does not wait for (2026-12-30, request 189)

**Question.** The trial by hand found that a repeating task of a shared project leaves the offline lists after another item was moved out. It became sp-71dc7fe4-e709-445b-aac2-ad81466263f5, an issue of this epic. Does this issue wait for it?

**Rejected.** Waiting: nothing is lost on the server, nobody sees what they may not, and the next read online brings the task back.

**Decision.** The controller decided that it does not wait and names the issue as open. sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d waits for it. The places of this record that ask for every issue of the epic or every finding to be closed name the exception.

**Exact changes**

- Context: `````**Start:** when every other issue of the epic is closed.````` became
  `````**Start:** when every issue it is blocked by is closed. sp-71dc7fe4-e709-445b-aac2-ad81466263f5 is not one of them: it may still be open, and the handover names it.`````
- Task, step 6: `````When no issue of step 5 is open, write the handover: the result per point with its evidence, the reviews, the limits.````` became
  `````When no issue of step 5 is open but sp-71dc7fe4-e709-445b-aac2-ad81466263f5, which this issue does not wait for, write the handover: the result per point with its evidence, the reviews, the limits, and sp-71dc7fe4-e709-445b-aac2-ad81466263f5 by name with its state.`````
- Acceptance criteria: `````- Every finding is an approved issue that blocks this one, or a limit with its reason in the handover.````` became
  `````- Every finding is an approved issue that blocks this one, or a limit with its reason in the handover. The one exception is sp-71dc7fe4-e709-445b-aac2-ad81466263f5, which blocks sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d instead.`````
- Acceptance criteria: `````- With this issue closed, no issue of the epic is open and````` became
  `````- With this issue closed, no issue of the epic is open but sp-71dc7fe4-e709-445b-aac2-ad81466263f5, if it is not closed by then, and`````

## Cells that no test proves (2026-12-30, request 190)

**Question.** The review of the pull request of this issue (#2732) found that in the Semp column of section 10 of the client contract the cells of events, files, people, companies, collections and other kinds were neither walked by hand nor proved by a test. How are they proved?

**Rejected.** Taking the cells for proved because the tasks and the page of a project are: the test read no other kind. A known limit: a test is small and gives the answer.

**Decision.** The controller decided that this issue writes the missing test. It is a table over every kind Semp may read, in the file that has the fixtures of a shared project and Semp's tools. That existing file therefore joins *Touches*, and new test files under backend/ for the cells of other columns; product code stays out. Before the share a health record is the person's own and letter R does not speak of it, so the refusal is asked for in the shared project only.

**Exact changes**

- Task, step 3: `````the handover names the test and says that the row was not walked by hand.````` became
  `````the handover names the test and says that the row was not walked by hand. A cell of the table of section 10 that was not walked by hand and that no test proves gets a test in this issue. For the Semp column that is one table in `backend/services/alldots-agents/src/__tests__/sempSharedProjects.test.ts`, through the tools a chat of Semp uses: every object whose Semp cell names 13/04, read in a project before it is shared, by the owner after it and by an invited member. A health record in the shared project is refused to the owner and to the member (letter R; the one a person attaches to a message is proved there already). An object that fails is a finding, told to the controller whatever its kind, who decides whether it becomes an issue or a known limit. As an issue it blocks this one, and its row passes once that issue is closed. As a limit its row stays in the table, marked as failing (`it.fails`) with the reason, and the handover names it.`````
- Touches: `````- tests under mobile/ and web/src/ (new files only)````` became
  `````- tests under mobile/ and web/src/ (new files only)⏎- tests under backend/ (new files only), for a cell of section 10 outside the Semp column⏎- `backend/services/alldots-agents/src/__tests__/sempSharedProjects.test.ts`: the table of step 3`````
- Scope, In scope: `````- The checks, the tests they need, the reviews, the records and the issues of findings.````` became
  `````- The checks, the tests they need, the reviews, the records and the issues of findings.⏎- A test for a cell of the table of section 10 that no test proves: tests only, no product code.`````
- Acceptance criteria: `````no cell is without an issue or a named exclusion.````` became
  `````no cell is without an issue or a named exclusion. Each cell was walked by hand or names the test that proves it, unless a letter or "–" excludes it, the case cannot occur (with its reason), or a finding covers it; the table test of the Semp column has a row for every object whose Semp cell names 13/04 and one for the refused health record.`````

## Semp cannot read a recording of the person's own (2026-12-30, request 192)

**Question.** The table test of the Semp column found that `transcript.get` and `transcript.segment.get` fail in every run in the tenant of the recording. Does this issue wait for the repair?

**Rejected.** A limit in the handover, or an issue this one does not wait for: Semp cannot read any recording of the person's own, and the test of this issue would have to leave the row out.

**Decision.** The finding is sp-25c0e6fd-5310-4c4a-8d36-abd4fb55f0cd, a small issue of the backend, and this issue waits for it. The row of the recording stays in the table and passes when that issue is closed.

**Exact changes**

- `**Blocked by:**`: sp-25c0e6fd-5310-4c4a-8d36-abd4fb55f0cd was added at the end of the line.

## A second issue this one does not wait for (2026-12-30, request 194)

**Question.** The trial by hand found that an editor who added a conversation of their own to a shared project is refused when they make a task from it, or copy an attachment, though the app offers it. It became sp-cd398c7d-29fe-435b-98d8-64af445434a1, an issue of this epic. Does this issue wait for it?

**Rejected.** Waiting: nothing is lost or doubled, nobody sees what they may not, and the same editor can make the task from the copy of the conversation in the project. A limit: the app offers what the server refuses, with a sentence that is not true.

**Decision.** The controller decided that it does not wait and names the issue as open, like sp-71dc7fe4-e709-445b-aac2-ad81466263f5. sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d waits for it.

**Exact changes**

- Context: `````sp-71dc7fe4-e709-445b-aac2-ad81466263f5 is not one of them: it may still be open, and the handover names it.````` became
  `````sp-71dc7fe4-e709-445b-aac2-ad81466263f5 and sp-cd398c7d-29fe-435b-98d8-64af445434a1 are not among them: they may still be open, and the handover names them.`````
- Task, step 6: `````When no issue of step 5 is open but sp-71dc7fe4-e709-445b-aac2-ad81466263f5, which this issue does not wait for, write the handover: the result per point with its evidence, the reviews, the limits, and sp-71dc7fe4-e709-445b-aac2-ad81466263f5 by name with its state.````` became
  `````When no issue of step 5 is open but sp-71dc7fe4-e709-445b-aac2-ad81466263f5 and sp-cd398c7d-29fe-435b-98d8-64af445434a1, which this issue does not wait for, write the handover: the result per point with its evidence, the reviews, the limits, and these two by name with their state.`````
- Acceptance criteria: `````The one exception is sp-71dc7fe4-e709-445b-aac2-ad81466263f5, which blocks sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d instead.````` became
  `````The two exceptions are sp-71dc7fe4-e709-445b-aac2-ad81466263f5 and sp-cd398c7d-29fe-435b-98d8-64af445434a1, which block sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d instead.`````
- Acceptance criteria: `````no issue of the epic is open but sp-71dc7fe4-e709-445b-aac2-ad81466263f5, if it is not closed by then, and````` became
  `````no issue of the epic is open but sp-71dc7fe4-e709-445b-aac2-ad81466263f5 and sp-cd398c7d-29fe-435b-98d8-64af445434a1, if they are not closed by then, and`````

## A third issue this one does not wait for (2026-12-30, request 195)

**Question.** The trial by hand found that the task list keeps showing the dragged order of a task of a shared project after the drag was taken back, until the app is started again. It became sp-095561a8-d166-45f0-9e7a-efaaaf0d4ebd, an issue of this epic. Does this issue wait for it?

**Rejected.** Waiting: nothing is lost or doubled, the server has the right order, and a restart shows it. A limit: the undo looks as if it had not worked.

**Decision.** The controller decided that it does not wait and names the issue as open, like sp-71dc7fe4-e709-445b-aac2-ad81466263f5 and sp-cd398c7d-29fe-435b-98d8-64af445434a1. sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d waits for it.

**Exact changes**

- Context: `````sp-71dc7fe4-e709-445b-aac2-ad81466263f5 and sp-cd398c7d-29fe-435b-98d8-64af445434a1 are not among them: they may still be open, and the handover names them.````` became
  `````sp-71dc7fe4-e709-445b-aac2-ad81466263f5, sp-cd398c7d-29fe-435b-98d8-64af445434a1 and sp-095561a8-d166-45f0-9e7a-efaaaf0d4ebd are not among them: they may still be open, and the handover names them.`````
- Task, step 6: `````When no issue of step 5 is open but sp-71dc7fe4-e709-445b-aac2-ad81466263f5 and sp-cd398c7d-29fe-435b-98d8-64af445434a1, which this issue does not wait for, write the handover: the result per point with its evidence, the reviews, the limits, and these two by name with their state.````` became
  `````When no issue of step 5 is open but sp-71dc7fe4-e709-445b-aac2-ad81466263f5, sp-cd398c7d-29fe-435b-98d8-64af445434a1 and sp-095561a8-d166-45f0-9e7a-efaaaf0d4ebd, which this issue does not wait for, write the handover: the result per point with its evidence, the reviews, the limits, and these three by name with their state.`````
- Acceptance criteria: `````The two exceptions are sp-71dc7fe4-e709-445b-aac2-ad81466263f5 and sp-cd398c7d-29fe-435b-98d8-64af445434a1, which block sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d instead.````` became
  `````The three exceptions are sp-71dc7fe4-e709-445b-aac2-ad81466263f5, sp-cd398c7d-29fe-435b-98d8-64af445434a1 and sp-095561a8-d166-45f0-9e7a-efaaaf0d4ebd, which block sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d instead.`````
- Acceptance criteria: `````no issue of the epic is open but sp-71dc7fe4-e709-445b-aac2-ad81466263f5 and sp-cd398c7d-29fe-435b-98d8-64af445434a1, if they are not closed by then, and````` became
  `````no issue of the epic is open but sp-71dc7fe4-e709-445b-aac2-ad81466263f5, sp-cd398c7d-29fe-435b-98d8-64af445434a1 and sp-095561a8-d166-45f0-9e7a-efaaaf0d4ebd, if they are not closed by then, and`````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-26.

Actor of *The hand trial and what could not be tried*: the same, 2026-12-28.

Actor of *Limits the controller decided, and rows proved by a test*: the same, 2026-12-29.

Actor of *Fifteen more limits*: the same, 2026-12-29.

Actor of *An issue this one does not wait for*: the same, 2026-12-30.

Actor of *Cells that no test proves*: the same, 2026-12-30.

Actor of *Semp cannot read a recording of the person's own*: the same, 2026-12-30.

Actor of *A second issue this one does not wait for*: the same, 2026-12-30.

Actor of *A third issue this one does not wait for*: the same, 2026-12-30.
