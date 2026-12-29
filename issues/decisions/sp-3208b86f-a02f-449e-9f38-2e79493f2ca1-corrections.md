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

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-29.
