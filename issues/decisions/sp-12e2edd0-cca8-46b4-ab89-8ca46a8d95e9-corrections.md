# Corrections: sp-12e2edd0-cca8-46b4-ab89-8ca46a8d95e9

## 2026-12-29: which mail an agent's run sends without an approval (request 160)

**Question.** The Task said that no tool of an agent's run sends a mail of the person without their approval, and then that a change of an Event tells its guests without one. The two sentences contradict each other, and the section _Mail send_ of `docs/architecture/agents-approvals-and-ai.md` reads as if no mail leaves without an approval.

**Decision.** The first sentence is about the mail-send tools. The second names what is mailed: a change of the date, times or place of the Event. _Mail send_ points to it.

**Rejected.** Holding such a change for approval: the record leaves it out of scope.

**Exact changes** in `issues/items/sp-12e2edd0-cca8-46b4-ab89-8ca46a8d95e9.md`:

- ````` No tool of an agent's run sends a mail of the person without their approval, and an agent's trash of an Event waits for one as every trash of an agent does. An agent's change of an Event of the person whose guests they invited tells those guests without an approval, ````` became ````` No mail-send tool of an agent's run sends without the person's approval, and an agent's trash of an Event waits for one as every trash of an agent does. An agent's change of the date, times or place of an Event of the person whose guests they invited mails those guests without an approval, `````
- ````` The document names that as a known limit. ````` became ````` The document names that as a known limit. The section _Mail send_ of the same document gets one sentence at its end: "The updated invitation of an Event is no such send (_Text of others_)." `````
- ````` - docs/architecture/agents-approvals-and-ai.md (_Text of others_) ````` became ````` - docs/architecture/agents-approvals-and-ai.md (_Text of others_, _Mail send_) `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-29.
