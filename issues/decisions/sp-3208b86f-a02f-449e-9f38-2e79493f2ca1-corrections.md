# Corrections to sp-3208b86f-a02f-449e-9f38-2e79493f2ca1

## 1. One leak is accepted as a known limit (request 172)

**Question.** Step 5 makes every leak an issue of the epic; only a finding that leaves every point met may be a known
limit. The handover of sp-0185e2fb-1a5e-446d-8d65-51c9fe73361a names ways in which mail a member took out of a shared
project stays readable. Do they block the check?

**Rejected.**

- An issue of its own for the three accepted ways. They are rare, and they show the mail to nobody who could not read it
  before.
- Accepting every move into another shared project as well. There the mail becomes that of the person who moves the project
  (`insertSources` and `insertContributions` in `projectTransfer/insertBetween.ts`): members of the target who could not
  read it before can, and the member who took it out can no longer erase it.
- A general rule that lets a leak be a limit. Every other leak still becomes an issue.

**Decision.** The controller accepts the leak as a known limit in three ways only: the second thread was never copied,
the first thread or a message of it was deleted for good before, or somebody else ended the sharing before the job ran.
Whoever can read the mail then could read it before. In the first two ways an owner or editor of the project erases it by
taking the whole conversation out of every project that shows it; a member who became a viewer cannot do it themselves. In the third only the owner of
the project keeps it.

A move into another shared project shows such mail to new people today, in the first way too. sp-4a827bdb-0128-4912-9a6d-36704e1059cc
(section 2) finishes every take-out before the move or holds it. One limit stays open after that: messages deleted for good in the
member's own mailbox before the take-out was finished carry no mark, so a later move into another shared project takes
them along. Erasing every message whose source is gone would close it, but would also erase mail that is still shared:
that of the thread the member did not take out, once it was deleted at the provider or their mailbox was disconnected.

These are the controller's decisions, not approvals by the owner of the product, whom the controller tells.

**Exact changes** (Task, step 5)

- `````Only a finding that leaves every point met may be written into the handover as a known limit with its reason.````` became
  `````Only a finding that leaves every point met may be written into the handover as a known limit with its reason. One leak is accepted as such a limit: mail a member took out stays readable in three ways: a second thread of their own in the same conversation was never copied; the first thread or a message of it was deleted for good in the mailbox before; somebody else ended the sharing before the job ran. Whoever can read it then could read it before. In the first two ways, taking the whole conversation out of every project that shows it erases it, which each owner and editor of the shared project can do; in the third, only the owner of the project keeps it. The controller tells the owner of the product. A move into another shared project is no such limit, with one exception, which the handover names apart from the three ways as an open limit, in plain words: when the first thread or a message of it was deleted for good in the mailbox before the take-out was finished, nothing marks its messages, so they go along when the project later moves into another shared project, and new people can read them there.`````

## 2. The move into another shared project is an issue of its own (request 174)

**Question.** Section 1 says that a move into another shared project is no accepted limit. Which issue repairs it, and
what is left open?

**Decision.** sp-4a827bdb-0128-4912-9a6d-36704e1059cc (13/21) finishes the take-outs before such a move, and this issue waits for it. The
open limit of section 1 stays: 13/21 cannot close it without erasing mail that is still shared. Its text names every way
in which the source of a message goes.

**Exact changes**

- Blocked by: `````, sp-4a827bdb-0128-4912-9a6d-36704e1059cc````` was added at the end.
- Task, step 5: `````when the first thread or a message of it was deleted for good in the mailbox before the take-out was finished, nothing marks its messages,````` became
  `````when the first thread or a message of it was deleted for good in the member's own tenant before the take-out was finished (by them, at the provider, or because Mail of the account was switched off), nothing marks its messages,`````
- Task, step 5: `````A move into another shared project is no such limit, with one exception, which the handover names apart from the three ways as an open limit, in plain words:````` became
  `````A move into another shared project is no such limit: sp-4a827bdb-0128-4912-9a6d-36704e1059cc finishes every take-out before such a move or holds the move, also when the second thread was never copied. One case stays open after it, which the handover names apart from the three ways as an open limit, in plain words:`````

## 3. One finding waits for the owner of the product (request 177)

**Question.** Text of another member in a shared project can bring a person's Semp to write what it can read of that
person's own tenant into the project, or to change the person's own items, without an approval. Step 5 makes every leak
an issue of this epic that blocks this one. What the product does about this one is a choice of its owner, who has been
asked and has not decided. Does this issue wait for the answer?

**Rejected.**

- A known limit in the handover. Nobody has accepted the leak.
- An issue of this epic. Its Task cannot be written before the owner decides, so the check would wait for an answer whose
  time nobody knows.

**Decision.** The controller decided that the finding is recorded as sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a, outside the
epics and without approval, and does not block this issue. It is open. This decision is about the order of the work
alone: it accepts nothing, and it is no consent of the owner.

**Exact changes**

- Task, step 5: `````so they go along when the project later moves into another shared project, and new people can read them there.````` became
  `````so they go along when the project later moves into another shared project, and new people can read them there. One more finding does not become an issue of this epic: text of another member in a shared project can bring a person's Semp to write what it can read of that person's own tenant into the project, or to change the person's own items, without an approval. It is recorded as sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a, outside the epics, without approval and without an `## Execution` section, because its start waits for a decision of the owner of the product, who has been asked and has not decided. It does not block this issue, may land in the pull request that completes it, and the handover names it as open, not as accepted.`````
- Task, step 6: `````When no issue of step 5 is open,````` became
  `````When no issue of step 5 that blocks this one is open,`````
- Acceptance criteria: `````or a limit with its reason in the handover.````` became
  `````or a limit with its reason in the handover, or sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a, which step 5 names.`````

The exit criterion of the epic sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b asks that every leak is repaired. The controller
excepts this one finding from it, for the same reason and with the same limit: no consent of the owner.

- Epic 13, exit criterion 2: `````found no leak, loss or broken role that a person can reach, or each is repaired.````` became
  `````found no leak, loss or broken role that a person can reach, or each is repaired. The controller excepts one finding from this criterion: sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a, outside this epic. It is open, not accepted: it waits for a decision of the owner of the product, who has been asked and has not decided. It does not stop sp-3ed15c8d-afb6-43fa-805a-61586c0aa2e3, and the final pull request names it.`````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-29.
