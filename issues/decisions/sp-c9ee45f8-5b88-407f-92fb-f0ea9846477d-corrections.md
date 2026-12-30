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
