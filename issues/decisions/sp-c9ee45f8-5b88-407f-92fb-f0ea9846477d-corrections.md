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

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
Actor of *The repeating task that leaves the offline lists*: the same, 2026-12-30.
Actor of *The task an editor makes from their own conversation*: the same, 2026-12-30.
Actor of *The order that is taken back in the task list*: the same, 2026-12-30.
