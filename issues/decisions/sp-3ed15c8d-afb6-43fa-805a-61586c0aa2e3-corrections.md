# Corrections to sp-3ed15c8d-afb6-43fa-805a-61586c0aa2e3

## Reverting with data in production

**Question.** The program summary was to say that a revert makes every database anew. Production holds real data since 2026-12-28. What does the summary say?

**Options.**

1. Keep the sentence. Rejected: it tells the reader to throw away real data.
2. Leave the database out. Rejected: the reader who reverts must know what becomes of it.
3. Say what a revert means for the database of production, which is not made anew. Chosen.

**Decision and reason.** The summary says how to revert the code and what that means for the database of production. Stored data must survive later versions.

**Exact changes.**

- ````` and how to revert: one merge, and every database is made anew from the baseline. ````` became ````` and how to revert: one merge, and what that means for the database of production, which holds data and is not made anew. `````

## An open finding outside the epics

**Question.** sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a records a leak that waits for a decision of the owner of the product and belongs to
no epic. The rule for findings of step 3 would make it an issue that blocks this one, and the summary had no place for it.

**Rejected.** Listing it among the known limits: nobody has accepted it.

**Decision and reason.** The last pass does not take it up again, and the summary, which becomes the description of the
final pull request, names it as open, so that the owner sees it before the merge. This is the controller's decision
(request 177, 2026-12-29), not a consent of the owner.

**Exact changes**

- Task, step 1: `````every exit criterion of epics 11 to 13 has its evidence in a handover.````` became
  `````every exit criterion of epics 11 to 13 has its evidence in a handover. sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a, which exit criterion 2 of epic 13 excepts, does not stop this issue.`````
- Task, step 3: `````A finding the rule makes an issue is written,````` became
  `````What sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a describes is recorded already and is open; it is no new finding and does not stop this issue. A finding the rule makes an issue is written,`````
- Task, step 4: `````defects of `develop` that were found and not changed;````` became
  `````apart from the limits, sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a as open, in plain words: what can leak, and, as long as it is so, that the owner of the product has been asked and has not decided; defects of `develop` that were found and not changed;`````
- Acceptance criteria: `````and the sentence that the final isolation review has passed.````` became
  `````and the sentence that the final isolation review has passed, which names sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a as open beside it while it is.`````
- Acceptance criteria: `````and each known limit in it is true of the code at that commit.````` became
  `````and each known limit in it is true of the code at that commit. It names sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a as open while it is, not as a limit.`````

## Blocked by the two findings of the last pass (2026-12-30, request 207)

**Question.** The last pass found three defects a person can reach: a recording that can never be uploaded, mail that stays
readable on a device after it left, and a sharing that cannot be ended. Which issues repair them, and what waits for them?

**Rejected.** Listing them among the known limits: each loses or keeps something against what the epic promises, and each
has a small repair. Blocking sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d too: its trial meets none of the three.

**Decision.** sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b (28/29, both repairs on the device) and
sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb (29/29, the server) are new issues of the epic, and this one waits for both, as step 3
of its Task says of a finding that becomes an issue.

**Exact changes**

- *Blocked by*: `````sp-67069851-d27d-47bf-bc7d-8823a0b392a8````` became
  `````sp-67069851-d27d-47bf-bc7d-8823a0b392a8, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb`````

## Blocked by the leak the trial found (2026-12-31, request 212)

**Question.** The trial of sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d found a health record that stays readable on a member's device after it was taken out of the project. What waits for its repair?

**Rejected.** Listing it among the known limits: the epic promises that what is taken out is not readable for the others.

**Decision.** sp-187a0565-650a-40b2-8609-6a6476b14883 (30/30) repairs it, and this issue waits for it.

Exact changes:

- *Blocked by*: ````` **Blocked by:** sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d, sp-67069851-d27d-47bf-bc7d-8823a0b392a8, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb ````` became ````` **Blocked by:** sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d, sp-67069851-d27d-47bf-bc7d-8823a0b392a8, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb, sp-187a0565-650a-40b2-8609-6a6476b14883 `````

## Two leaks of v0.2.0 that are a gate of the release (2026-12-31, request 216)

**Question.** The last pass found two leaks in mail rows that v0.2.0 may have left on production. G1-3: a conversation v0.2.0 linked because somebody answered in it goes on being shared, and private mail that arrives later is shown to the members. G1-4: mail of a member's second conversation, taken out on v0.2.0, can still be in the project, and a later move shows it to new people. The rule for findings of step 3 would make each an issue that blocks this one. What becomes of them?

**Rejected.** An issue for each: the code of this program makes no such rows, so only a change of stored data could repair them, and stored data of production is frozen without the owner's word. Naming them among the known limits alone: a leak of private mail would then be released with nobody having looked whether it is there.

**Decision and reason.** They are a gate of the release. The summary and the final pull request name both with their count queries, which only read. Whoever carries out the release on the owner's word counts both before the deploy of production, and a count above 0 stops the release until the owner has decided what happens to these rows. Until both counts are 0 or the owner has decided, nobody else is invited on production. Nobody has looked at production yet, so whether it has such rows is not known. This is the controller's decision, not a consent of the owner. The proofs come with the record of the last pass, `issues/decisions/sp-3ed15c8d-afb6-43fa-805a-61586c0aa2e3.md`, which this issue's thread lands.

**The counts.** They need a role that bypasses row-level security; an ordinary role answers 0 without a warning. Neither was run on production or on a copy of it. On a new database of the baseline both ran and answered 0, and with prepared rows each counted the row it is for and not its counterpart (an earlier or removed source; a conversation that is still added).

G1-3, the conversations that go on being shared and the people who answered. It counts too many: a conversation added on purpose after an answer looks the same. It misses those of a project that was moved into another shared project since.

```sql
SELECT count(DISTINCT (s.tenant_id, s.thread_id, s.user_id, s.source_thread_id, s.project_item_id)) AS sources, count(DISTINCT s.user_id) AS senders
FROM mail_drafts d
JOIN mail_message_meta m ON m.tenant_id = d.tenant_id AND m.item_id = d.email_item_id
JOIN mail_threads pt ON pt.tenant_id = m.tenant_id AND pt.id = m.thread_id
JOIN personal_space_links l ON l.tenant_id = d.tenant_id AND l.item_a = pt.item_id AND l.database_key = 'threads'
  AND l.relation_key = 'project' AND l.item_b_tenant_id = d.reply_to_space_id
JOIN shared_mail_sources s ON s.tenant_id = l.item_b_tenant_id AND s.project_item_id = l.item_b AND s.removed_at IS NULL
  AND s.source_thread_id <> s.thread_id AND s.added_at >= d.sent_at
LEFT JOIN mail_thread_aliases a ON a.tenant_id = d.tenant_id AND a.from_thread_id = s.source_thread_id
WHERE d.sent_at IS NOT NULL AND d.mode <> 'forward' AND COALESCE(a.to_thread_id, s.source_thread_id) = m.thread_id;
```

G1-4, the messages that were taken out and are still in a project. It misses a message whose original was deleted for good in the member's own mailbox.

```sql
WITH c AS (
  SELECT x.tenant_id, x.email_id,
         x.source_email_id <> x.email_id AND pm.thread_id IS NOT NULL
         AND EXISTS (SELECT 1 FROM shared_mail_sources o WHERE o.tenant_id = x.tenant_id AND o.thread_id = k.thread_id
               AND o.user_id = x.user_id AND o.removed_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM shared_mail_sources s
               LEFT JOIN mail_thread_aliases a ON a.tenant_id = pm.tenant_id AND a.from_thread_id = s.source_thread_id
               WHERE s.tenant_id = x.tenant_id AND s.thread_id = k.thread_id AND s.user_id = x.user_id
                 AND COALESCE(a.to_thread_id, s.source_thread_id) = pm.thread_id) AS orphan
  FROM shared_mail_messages x
  JOIN mail_message_meta k ON k.tenant_id = x.tenant_id AND k.item_id = x.email_id
  LEFT JOIN mail_message_meta pm ON pm.item_id = x.source_email_id AND pm.tenant_id <> x.tenant_id)
SELECT count(*) AS messages
FROM (SELECT tenant_id, email_id FROM c GROUP BY tenant_id, email_id HAVING bool_and(orphan)) q;
```

**Exact changes**

- Task, step 3: ````` it is no new finding and does not stop this issue. A finding the rule makes an issue is written, ````` became ````` it is no new finding and does not stop this issue. Two findings about mail rows that v0.2.0 may have left on production do not become issues either, though they are leaks: G1-3, a conversation v0.2.0 linked to a shared project because somebody answered in it goes on being shared, so private mail that arrives later is shown to the members; and G1-4, mail of a member's second conversation that was taken out on v0.2.0 can still be in the project, and a later move shows it to new people. The code of this program makes no such rows, and stored data of production is changed only on the owner's word. They are a gate of the release and not only a limit: the summary and the final pull request name both, each with its count query from `issues/decisions/sp-3ed15c8d-afb6-43fa-805a-61586c0aa2e3-corrections.md`, which only reads. This thread does not look at production; it writes the gate into the summary as a condition of the deploy. Whoever carries out the release on the owner's word counts both before the deploy of production. A count above 0 stops the release until the owner has decided what happens to these rows. Until both counts are 0 or the owner has decided, nobody else is invited on production; the summary says this to the owner. A finding the rule makes an issue is written, `````
- Acceptance criteria, the second: ````` which names sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a as open beside it while it is. ````` became ````` which names sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a as open beside it while it is, and G1-3 and G1-4 as a gate of the release. `````
- Acceptance criteria, the third: ````` It names sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a as open while it is, not as a limit. ````` became ````` It names sp-e4b20d31-d523-422d-b04e-c90e5bc8f05a as open while it is, not as a limit, and G1-3 and G1-4 as a gate of the release, each with its count query. `````

## Blocked by two more findings of the last pass (2026-12-31, request 217)

**Question.** The second reading of the last pass found that the export of a shared project holds the pages that moved to another one, and that a restored backup can erase a project whose sharing ended after it. What waits for their repair?

**Rejected.** Listing them among the known limits: the first shows a person what they may not open, the second loses a project without telling anybody.

**Decision.** sp-d4cf0194-a2c9-4dbf-8855-082856a7db95 (31/32) and sp-0123fb6c-29a0-4f48-85df-d7ca8e6d451c (32/32) repair them, and this issue waits for both. Neither waits for the other.

Exact changes:

- *Blocked by*: ````` **Blocked by:** sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d, sp-67069851-d27d-47bf-bc7d-8823a0b392a8, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb, sp-187a0565-650a-40b2-8609-6a6476b14883 ````` became ````` **Blocked by:** sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d, sp-67069851-d27d-47bf-bc7d-8823a0b392a8, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb, sp-187a0565-650a-40b2-8609-6a6476b14883, sp-d4cf0194-a2c9-4dbf-8855-082856a7db95, sp-0123fb6c-29a0-4f48-85df-d7ca8e6d451c `````

## Blocked by the last two findings of the last pass (2026-12-31, requests 218 and 219)

**Question.** The last pass also found a sharing its owner can never end, because a copied recording was imported again, and a recording that is lost when its screen is closed before it is saved. What waits for their repair?

**Rejected.** Listing them among the known limits: the first keeps an owner from what only they may do and does not say why, the second loses the only copy of a recording without a question.

**Decision.** sp-5cb90e4c-37b1-4ac9-830b-e91900aa43f0 (33/33) and sp-46db8f9c-c0ae-4647-bd0c-0ce149c89407 (34/34) repair them, and this issue waits for both. Neither waits for the other, nor for 31/32 or 32/32.

Exact changes:

- *Blocked by*: ````` **Blocked by:** sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d, sp-67069851-d27d-47bf-bc7d-8823a0b392a8, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb, sp-187a0565-650a-40b2-8609-6a6476b14883, sp-d4cf0194-a2c9-4dbf-8855-082856a7db95, sp-0123fb6c-29a0-4f48-85df-d7ca8e6d451c ````` became ````` **Blocked by:** sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d, sp-67069851-d27d-47bf-bc7d-8823a0b392a8, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb, sp-187a0565-650a-40b2-8609-6a6476b14883, sp-d4cf0194-a2c9-4dbf-8855-082856a7db95, sp-0123fb6c-29a0-4f48-85df-d7ca8e6d451c, sp-5cb90e4c-37b1-4ac9-830b-e91900aa43f0, sp-46db8f9c-c0ae-4647-bd0c-0ce149c89407 `````

## What is walked again, and what the last pass reads (2026-12-31, request 230)

**Question.** #2799 brought #2783 of `develop`, the files, mentions and changes in the chat with Semp, into the program after the trial with two people was done. Who repeats its steps, and what of them can a preview not show? And does the last pass read the tests that changed?

**Rejected.** *Leaving the whole merge to tests and the reading*: most of what it touches can be seen on a preview. *Walking everything*: the cards, the review and the undo of what Semp changed need an answer of a model, and a preview has none. *Reading every changed test*: a test shows no leak by itself; what counts is that a test the summary leans on proves what the summary says. *Leaving out deleted code*: a check that was taken away is seen only there.

**Decision.** By the controller. The thread of the trial walks the touched steps again on its renewed preview. What needs a model rests on named tests and the reading, and the summary says so. The last pass reads all changed code but the bodies of tests, deleted code included, and those tests a row of the summary rests on. Repairs merged after the last pass are read by two readers and refuted once. That was the practice of this pass and is not changed; step 3 now says it, because no text did. The rest was read already, so it is not read again for a repair.

Exact changes:

- Task, step 2: ````` When it changed code the program reaches, run the tests of those places, and repeat the steps of sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d it touches, on the host that record names. ````` became ````` When it changed code the program reaches, run the tests of those places. The steps of the trial with two people (sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d) that the merge touches are walked again by the thread of that trial, thr_d2g7c4q5r5, on its preview, renewed from the merged state, on the host that record names. Only what needs an answer of a model, which is the cards, the review and the undo of what Semp changed, is not walked: a preview has no model. It rests on named tests and on the reading of step 3, and the summary says so. `````
- Task, step 3: ````` two independent reviewers per area and one that refutes. The areas are ````` became ````` two independent reviewers per area and one that refutes. The bodies of tests are not part of this pass; a test is read where a row of the summary rests on it. All other changed code is read, deleted code included. A repair that is merged after the pass is read by two independent reviewers and refuted once; the rest of the difference is not read again for it. The areas are `````
- Acceptance criteria, the second: ````` every candidate with its verdict and proof, and the sentence that ````` became ````` every candidate with its verdict and proof, the steps of the trial that were walked again after a merge of `develop`, each with its build and what was seen, that all changed code but the bodies of tests was read, deleted code included, and the sentence that `````
- Acceptance criteria, the third, at its end: ````` and G1-3 and G1-4 as a gate of the release, each with its count query. ````` became ````` and G1-3 and G1-4 as a gate of the release, each with its count query. It says what of a merge of `develop` was walked again by hand, and that the cards, the review and the undo of what Semp changed rest on the tests it names and on the reading, because a preview has no model. Each test a row rests on was read. `````

## Blocked by the finding of the repeated trial (2026-12-31, request 232)

**Question.** The trial, walked again after the merge of `develop`, found that "Edit" on the page of an item saves over what another person wrote in it meanwhile. The code is older than this program and is in production. Does this issue wait for the repair?

**Rejected.** Naming it among the defects of `develop` that were found and not changed: sharing a project is what puts two people on one page, so the program makes the loss an everyday one.

**Decision.** By the controller. sp-9b7721ae-22e3-4b5b-b54e-93f254668e65 (35/35) repairs it, and this issue waits for it.

Exact changes:

- *Blocked by*: ````` **Blocked by:** sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d, sp-67069851-d27d-47bf-bc7d-8823a0b392a8, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb, sp-187a0565-650a-40b2-8609-6a6476b14883, sp-d4cf0194-a2c9-4dbf-8855-082856a7db95, sp-0123fb6c-29a0-4f48-85df-d7ca8e6d451c, sp-5cb90e4c-37b1-4ac9-830b-e91900aa43f0, sp-46db8f9c-c0ae-4647-bd0c-0ce149c89407 ````` became ````` **Blocked by:** sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d, sp-67069851-d27d-47bf-bc7d-8823a0b392a8, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb, sp-187a0565-650a-40b2-8609-6a6476b14883, sp-d4cf0194-a2c9-4dbf-8855-082856a7db95, sp-0123fb6c-29a0-4f48-85df-d7ca8e6d451c, sp-5cb90e4c-37b1-4ac9-830b-e91900aa43f0, sp-46db8f9c-c0ae-4647-bd0c-0ce149c89407, sp-9b7721ae-22e3-4b5b-b54e-93f254668e65 `````

## A direct merge of `develop`, and what is read of it (2027-01-01, request 234)

**Question.** `develop` moved once more before this issue ended, by #2803, #2814 and #2821. By the controller's order `caf5ae999` brought it in as one merge commit without a pull request of its own, with two conflicts and one repair in `MacMoves`. Step 2 asked for a pull request, step 3 for a reading of all changed code, and the Mac was in use when its steps were to be walked. What holds?

**Rejected.** *A pull request for the merge*: its difference would be that of `develop`, thousands of lines that were reviewed there, and the few lines the merge decided would be lost in it. *Reading the code of `develop` as the program's own*: it passed its own review; what nobody has looked at is how the two work together. *Waiting for the Mac without an end*: what was not walked can be said.

**Decision.** By the controller; the owner was not asked. Such a merge may be one direct commit, on the controller's order only, when its conflicts and repairs are named in the decision record and in the text of #2798, whose difference holds them. The checks and the review see it there, after it is on the branch and before the final pull request is ready for the owner. What came from `develop` is read for its interplay with the program only. Steps of the Mac app that could not be walked are named in the summary with the reason.

Exact changes:

- Task, step 2: ````` into `feature/shared-spaces` in a pull request of its own, through the same checks. When it changed ````` became ````` into `feature/shared-spaces` in a pull request of its own, through the same checks. When all changes a merge brings in were reviewed in their pull requests into `develop`, the controller, and nobody else, may order it as one direct merge commit into `feature/shared-spaces`, with its conflict resolutions and repairs. That is the one exception to the landing terms of *Execution* and to the pull request the Delivery process of the program epic asks for. The final pull request is not ready for the owner before its checks and its review are green on a state that holds this commit. For such a commit this issue's decision record and the text of the final pull request, #2798, name its commit, each file that conflicted with how it was resolved, and every repair made in it. These are in the difference that pull request shows, so they are reviewed there, and its checks run on the merged state. When it changed `````
- Task, step 2, at its end: ````` on named tests and on the reading of step 3, and the summary says so. ````` became ````` on named tests and on the reading of step 3, and the summary says so. When the Mac is not free for the steps of the Mac app before this issue ends, they do not stop it: the summary says what was not walked there and why. `````
- Task, step 3: ````` All other changed code is read, deleted code included. A repair ````` became ````` All other changed code is read, deleted code included. Code that came from `develop` through its own reviewed pull requests is read only for its interplay with the program: whether the two together leak, lose something or break a role. A repair `````
- Acceptance criteria, the second: ````` each with its build and what was seen, that all changed code but the bodies of tests was read, deleted code included, and the sentence ````` became ````` each with its build and what was seen, each direct merge of `develop` with its commit, its conflicts and its repairs, that all changed code but the bodies of tests was read, deleted code included, and the code that came from `develop` for its interplay with the program, and the sentence `````
- Acceptance criteria, the third: ````` It says what of a merge of `develop` was walked again by hand, and that ````` became ````` It says what of a merge of `develop` was walked again by hand, what was not walked on the Mac and why, and that `````

## Repairs without an issue, and the other orders past the text (2027-01-01, request 235)

**Question.** The review of #2788 asked why two findings of the last pass, F-7 (a loss, #2820) and P-2 (a leak between two accounts on one device, #2823), were repaired without the issue step 3 demands. The whole record was then compared with the decision record and the summary on #2788 at `79b2835a5` and with the controller's orders to the thread of this issue. What of it went another way, and what does the record say about it?

**Rejected.** *Writing the issues afterwards*: a record of work that is done and merged would pretend an order of events that was not. *Rewording the steps until they fit*: a reader could not see any more what was asked and what was done.

**Decision.** By the controller, after the fact; the owner was not asked. The two repairs, and every other place where the controller's orders went past the text, are named in a section of its own, as what happened. No step is changed for it. It is an account and no permission for later repairs: a standing one would reach beyond what the owner authorized on 2026-12-17, which is the merging of issues of the program.

Exact changes:

- Task, a new section at its end, before *Touches*: the section *Where the controller's orders went past this text* is new, as it stands in the issue.
- Scope, *Out of scope*: ````` - Any change of code, tests, `docs/` or skills. The merge ````` became ````` - Any change of code, tests, `docs/` or skills, but for the repairs named under *Where the controller's orders went past this text*. The merge `````
- Acceptance criteria, the second: ````` each direct merge of `develop` with its commit, its conflicts and its repairs, that all ````` became ````` each direct merge of `develop` with its commit, its conflicts and its repairs, each of the repairs without an issue named in the Task (#2820, #2823, #2824 and those inside #2799) with its finding, its proof, its pull request and merge commit, and who read it, that all `````

## Blocked by the finding of the refuter of #2823 (2027-01-01, request 236)

**Question.** A change that waits, or the later requests of a longer piece of work, go out with the session of the next person who signs in on the device. The queue, the captures and the undo do this in production too. Does this issue wait for the repair?

**Rejected.** Naming it among the defects of `develop` that were found and not changed: in a shared project the next person may write in the same place, so the server accepts the change in the wrong name.

**Decision.** By the controller; the owner was not asked. sp-51bfb0bf-3729-4d16-8d4d-4a57ba0e1d8a (36/36) repairs it, and this issue waits for it. The account of who wrote, audited and approved the records names it too, for the controller approved this one itself.

Exact changes:

- *Blocked by*: ````` **Blocked by:** sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d, sp-67069851-d27d-47bf-bc7d-8823a0b392a8, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb, sp-187a0565-650a-40b2-8609-6a6476b14883, sp-d4cf0194-a2c9-4dbf-8855-082856a7db95, sp-0123fb6c-29a0-4f48-85df-d7ca8e6d451c, sp-5cb90e4c-37b1-4ac9-830b-e91900aa43f0, sp-46db8f9c-c0ae-4647-bd0c-0ce149c89407, sp-9b7721ae-22e3-4b5b-b54e-93f254668e65 ````` became ````` **Blocked by:** sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d, sp-67069851-d27d-47bf-bc7d-8823a0b392a8, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb, sp-187a0565-650a-40b2-8609-6a6476b14883, sp-d4cf0194-a2c9-4dbf-8855-082856a7db95, sp-0123fb6c-29a0-4f48-85df-d7ca8e6d451c, sp-5cb90e4c-37b1-4ac9-830b-e91900aa43f0, sp-46db8f9c-c0ae-4647-bd0c-0ce149c89407, sp-9b7721ae-22e3-4b5b-b54e-93f254668e65, sp-51bfb0bf-3729-4d16-8d4d-4a57ba0e1d8a `````
- Task, *Where the controller's orders went past this text*, *Who wrote, audited and approved the records*: ````` The controller left the approval of all of them to the spec desk, thr_i2njp3g943. ````` became ````` The controller left the approval of all of them but 13/36 to the spec desk, thr_i2njp3g943. `````
- The same point, at its end: ````` written by the desk and checked by it in the code, without a second auditor. ````` became ````` written by the desk and checked by it in the code, without a second auditor. 13/36, found by the refuter of #2823 and read by this thread: written by the desk, audited by two independent agents, approved by the controller itself. `````

## Blocked by the finding of a reader of #2829 (2027-01-01, request 238)

**Question.** A recording of a person's own can be stored for the next person on the device, which v0.2.0 does too. A recording that runs in a shared project is deleted when the session ends, and one that somebody starts in a window another person left open is never sent. Does this issue wait for the repair?

**Rejected.** A proposed record outside the epics, as the first finding alone would have been: it is older than the program and concerns no shared project.

**Decision.** By the controller; the owner was not asked. The second finding breaks what the program promises for a shared project (`2026-12-30-mobile-a-recording-outlives-an-event-that-moved-or-went`), and the third came with sp-51bfb0bf-3729-4d16-8d4d-4a57ba0e1d8a. sp-deb37239-f104-480d-9467-5d7e39a2c492 (37/37) repairs all three, and this issue waits for it.

Exact changes:

- *Blocked by*: ````` **Blocked by:** sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d, sp-67069851-d27d-47bf-bc7d-8823a0b392a8, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb, sp-187a0565-650a-40b2-8609-6a6476b14883, sp-d4cf0194-a2c9-4dbf-8855-082856a7db95, sp-0123fb6c-29a0-4f48-85df-d7ca8e6d451c, sp-5cb90e4c-37b1-4ac9-830b-e91900aa43f0, sp-46db8f9c-c0ae-4647-bd0c-0ce149c89407, sp-9b7721ae-22e3-4b5b-b54e-93f254668e65, sp-51bfb0bf-3729-4d16-8d4d-4a57ba0e1d8a ````` became ````` **Blocked by:** sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d, sp-67069851-d27d-47bf-bc7d-8823a0b392a8, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb, sp-187a0565-650a-40b2-8609-6a6476b14883, sp-d4cf0194-a2c9-4dbf-8855-082856a7db95, sp-0123fb6c-29a0-4f48-85df-d7ca8e6d451c, sp-5cb90e4c-37b1-4ac9-830b-e91900aa43f0, sp-46db8f9c-c0ae-4647-bd0c-0ce149c89407, sp-9b7721ae-22e3-4b5b-b54e-93f254668e65, sp-51bfb0bf-3729-4d16-8d4d-4a57ba0e1d8a, sp-deb37239-f104-480d-9467-5d7e39a2c492 `````
- Task, *Where the controller's orders went past this text*, *Who wrote, audited and approved the records*: ````` of all of them but 13/36 to the spec desk ````` became ````` of all of them but 13/36 and 13/37 to the spec desk `````
- The same point, at its end: ````` written by the desk, audited by two independent agents, approved by the controller itself. ````` became ````` written by the desk, audited by two independent agents, approved by the controller itself. 13/37, found by a reader of #2829 and read by this thread: the same. `````

## Blocked by the findings of the readers of #2832 (2027-01-01, request 241)

**Question.** On the iPhone and iPad a second recording deletes the first, and a screen can stop, send or delete the recording of another one. A recording begun while the session cannot be read belongs to nobody and is lost. Does this issue wait for the repair?

**Rejected.** A proposed record outside the epics, for most of the first finding is in v0.2.0 too.

**Decision.** By the controller; the owner was not asked. A private recording can land in a shared project this way. That a recording of the next person is kept under the name of the one before, and the loss of one without an owner, came with sp-deb37239-f104-480d-9467-5d7e39a2c492. sp-c37a726b-d5ef-4493-a52a-6b55e7d4844c (38/38) repairs all of it, and this issue waits for it.

Exact changes:

- *Blocked by*: ````` **Blocked by:** sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d, sp-67069851-d27d-47bf-bc7d-8823a0b392a8, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb, sp-187a0565-650a-40b2-8609-6a6476b14883, sp-d4cf0194-a2c9-4dbf-8855-082856a7db95, sp-0123fb6c-29a0-4f48-85df-d7ca8e6d451c, sp-5cb90e4c-37b1-4ac9-830b-e91900aa43f0, sp-46db8f9c-c0ae-4647-bd0c-0ce149c89407, sp-9b7721ae-22e3-4b5b-b54e-93f254668e65, sp-51bfb0bf-3729-4d16-8d4d-4a57ba0e1d8a, sp-deb37239-f104-480d-9467-5d7e39a2c492 ````` became ````` **Blocked by:** sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d, sp-67069851-d27d-47bf-bc7d-8823a0b392a8, sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b, sp-b154e0b2-cc0b-4bd6-9c8a-43e098fe02fb, sp-187a0565-650a-40b2-8609-6a6476b14883, sp-d4cf0194-a2c9-4dbf-8855-082856a7db95, sp-0123fb6c-29a0-4f48-85df-d7ca8e6d451c, sp-5cb90e4c-37b1-4ac9-830b-e91900aa43f0, sp-46db8f9c-c0ae-4647-bd0c-0ce149c89407, sp-9b7721ae-22e3-4b5b-b54e-93f254668e65, sp-51bfb0bf-3729-4d16-8d4d-4a57ba0e1d8a, sp-deb37239-f104-480d-9467-5d7e39a2c492, sp-c37a726b-d5ef-4493-a52a-6b55e7d4844c `````
- Task, *Where the controller's orders went past this text*, *Who wrote, audited and approved the records*: ````` of all of them but 13/36 and 13/37 to the spec desk ````` became ````` of all of them but 13/36, 13/37 and 13/38 to the spec desk `````
- The same point, at its end: ````` 13/37, found by a reader of #2829 and read by this thread: the same. ````` became ````` 13/37, found by a reader of #2829 and read by this thread: the same. 13/38, found by the readers of #2832 and read by this thread: the same. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
Actor of *Blocked by the two findings of the last pass*: the same, 2026-12-30.
Actor of *Blocked by the leak the trial found*: the same, 2026-12-31.
Actor of *Two leaks of v0.2.0 that are a gate of the release*: the same, 2026-12-31.
Actor of *Blocked by two more findings of the last pass*: the same, 2026-12-31.
Actor of *Blocked by the last two findings of the last pass*: the same, 2026-12-31.
Actor of *What is walked again, and what the last pass reads*: the same, 2026-12-31.
Actor of *Blocked by the finding of the repeated trial*: the same, 2026-12-31.
Actor of *A direct merge of `develop`, and what is read of it*: the same, 2027-01-01.
Actor of *Repairs without an issue, and the other orders past the text*: the same, 2027-01-01.
Actor of *Blocked by the finding of the refuter of #2823*: the same, 2027-01-01.
Actor of *Blocked by the finding of a reader of #2829*: the same, 2027-01-01.
Actor of *Blocked by the findings of the readers of #2832*: the same, 2027-01-01.
