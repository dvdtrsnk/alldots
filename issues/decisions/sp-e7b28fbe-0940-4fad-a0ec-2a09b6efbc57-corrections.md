# Corrections to sp-e7b28fbe-0940-4fad-a0ec-2a09b6efbc57

## The live test of the project mail (2026-12-30, request 204)

**Question.** `ProjectMailLiveSDKTest` finds the text of a message on the device after its conversation was taken out, in about one run of three. Is it late, is it a leak, or is it the test?

**Rejected.** Only late: in the failing runs nothing removes the text before the next start of the app with a connection, or a catch-up that answers `reset`. A leak, with a rule of its own in a new issue: the text stays only when the server names the conversation and nothing else, and when the detail of the conversation is not kept. The real server names every message too (`sharedMail.test.ts`, "leaves nothing when it is taken out"), in its frames and in the change log, and never withholds that, as mail is no app module. With that frame the text went in every order tried, in scratch tests over the offline layer: before and after the frame of the conversation, from a catch-up, and with the read of the text under way. An answer asked before a removal is not stored after it today (`OfflineStore.clearedOf`): shown for a message, a health record and a lost project. A longer wait: the text does not go.

**Decision.** It is the test. Its fake server sends what the real one sends. With the frames added the test passed 44 of 45 runs alone; the other one ended without the result of a test and its log was not kept. Before, it failed 2 of 6.

Exact changes: point 8 of the *Task*, `ProjectMailLiveSDKTest.kt` in *Touches*, one acceptance criterion.

## The role in a space that only the registry names (2026-12-30, request 206)

**Question.** The registry names the space of a project that no read shows. How does the app know whether the person may write there?

**Rejected.** A role kept in the registry: reads write it in any order, so an older one can replace a newer one. It was the source of two review rounds.

**Decision.** The projects read by then say it. A space none of them shows is taken as editable. The server refuses a viewer; a new task always goes through the queue of the device, so its title stays in the refused changes.

Exact changes:

- *Task*, point 2, the paragraph after the list: ````` and also when 3 names a space the person only reads. ````` became ````` and also when 3 names a space that the projects read by then show as read-only; a space none of them shows is taken as editable, and the server refuses a viewer, whose title stays in the refused changes. The registry keeps no role. `````
- *Acceptance criteria*, `TasksSharedProjectsTest`: ````` and so is one the registry has in a space the person only reads. ````` became ````` and so is one the registry has in a space that the projects read by then show as read-only. One the registry has in a space none of them shows is sent there. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-30.
Actor of *The role in a space that only the registry names*: the same, 2026-12-30.
