# Corrections to sp-3208b86f-a02f-449e-9f38-2e79493f2ca1

## 1. One leak is accepted as a known limit (request 172)

**Question.** Step 5 makes every leak an issue of the epic; only a finding that leaves every point met may be a known
limit. The handover of sp-0185e2fb-1a5e-446d-8d65-51c9fe73361a names three ways in which mail a member took out of a
shared project stays readable there. Does this block the check?

**Rejected.**

- An issue of its own. The three ways are rare, they show the mail to nobody who could not read it before, and the
  member has a way to erase it.
- A general rule that lets a leak be a limit. Every other leak still becomes an issue.

**Decision.** The controller accepts this one leak as a known limit, by name and in these three ways only. The people
who can read the mail could read it before, taking the other thread out as well erases the conversation, and the owner
is told. This is the controller's decision, not an approval by the owner.

**Exact changes** (Task, step 5)

- `````Only a finding that leaves every point met may be written into the handover as a known limit with its reason.````` became
  `````Only a finding that leaves every point met may be written into the handover as a known limit with its reason. One leak is accepted as such a limit: mail a member took out stays readable in the three ways the handover of sp-0185e2fb-1a5e-446d-8d65-51c9fe73361a names (a second thread of their own in the same conversation that was never copied; the first thread or a message of it deleted for good in the mailbox before; somebody else moves the project or ends the sharing before the job ran). The people who can read it could read it before, taking the other thread out as well erases the conversation, and the owner is told.`````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-29.
