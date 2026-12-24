# Decision: sp-ae90ef97-aab2-4e3d-b95e-da83b04001ff (the last pass of the isolation review)

## Question

Can a person, an agent or a job reach data of another tenant, member or role, lose a user's data, or do what their role does
not allow, in what the program merged after the final isolation review (sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68)? What becomes
of each finding? And does the program's promise about an erased account cover the name in a notification that another person got?

## Commits

- From: `a0f2af8fc4323cc996728d3f1d7f65af0f4525ff`, the commit sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68 reviewed.
- To: `433e736245f57e425b3e97942f76d45591365b0d`, `origin/feature/shared-spaces` on 2026-12-24, the commit read last. `develop` at
  `2a53d4479b055ce6b057d65f0b7859ea92e3f6b6` is merged into it.

## Method

- **Scope.** The difference is 1,588 files, most of them `develop`'s: the native Mac app came in with six merges. 559 of them also
  differ from `develop`, and those are the scope: 513 outside `issues/`. A file equal to `develop`'s was read only where a
  space reaches it. `0001_baseline.sql` did not change between the two commits.
- **Reviewers.** 14 on `claude-opus-5-6`, two for each area, each alone with the area and one lens. They had the scope table and the
  finding rule of sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68, its record, the issues' handovers and the decisions.

  | Area | Lenses | Candidates |
  | --- | --- | --- |
  | Export of a space: routes, classes of tables, transfer | adversary; concurrency and specification | none |
  | Erasure of a purged member, stable listings, the feed secret in logs | adversary; line by line | none |
  | A day of a shared series written into a member's calendar; waiting pushes | line by line; concurrency and failure | DAY-1, DAY-2 |
  | Attach, pairing, what is unsent | line by line; concurrency and failure | SP-1 (by both), SP-2 |
  | Move between a member's own calendars, hidden details | line by line; concurrency and failure | MV-1, A-1, A-2 |
  | The named target of a copy, the bytes kept after a lost commit, the Inbox card | adversary; failure | none |
  | Clients: shared Kotlin and web; Apple app and the Mac app's code a space reaches | line by line, both | none |

- **Refuting.** Other agents, which had raised none of the candidates, got them with the task to refute them from the code, the
  recorded decisions and `develop`, and to prove what was left. None was refuted; A-2 is decided already.
- **Proof.** Each confirmed candidate was run as a temporary integration test through production entry points on the runtime-role
  pool, with a fake provider or the fake CalDAV server. The tests are in
  `issues/decisions/sp-ae90ef97-aab2-4e3d-b95e-da83b04001ff-proofs.md` and in no test suite.
- **New limits** that the reviewers filed as low were traced in the code again by another agent, which also tried to make each an
  issue.

**The full tenant isolation suite** ran on `433e73624`, the commit read last.

It is the 14 files of sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68: `tenantIsolationSpaceRoutes1` to `3`, `tenantIsolationRoutes`, `tenantIsolationJobs` (three
packages), `tenantIsolationMcpOperations`, `tenantIsolationRealtime`, `tenantIsolationGateway`, `tenantIsolationGrantAndBlob`,
`rowLevelSecurity`, `tenancyCatalog` and `publicSurface`, now 1,205 cases.

| Run on 2026-12-24 | Result |
| --- | --- |
| 09:39 to 09:42, in one process on a clean worktree | **1,205 of 1,205 passed** |
| 09:27 to 09:30 | 1,204 of 1,205. In `tenantIsolationJobs` of `alldots-api` the case on `sempSpaceHandoffReport` counted 43 instead of 42 rows of `sync_changes` between two fingerprints of the other tenant. The row is most likely one of the test's own setup: `notifyInvalidation` writes it after the commit and nobody waits for it (read, not reproduced). The file alone passed 6 of 6 |
| 09:24 to 09:26 | 1,204 of 1,205. `tenantIsolationJobs` of `alldots-api` starts a built fixture of `alldots-transcribe` and `backend/` was not built yet |

## Result

No defect in row-level security, policies, grants or the source of a tenant, no query that reads a tenant it should not, and no
way for a person to reach a space they are not a member of or have lost. The export and the erasure, the areas this pass
was made for, hold. What was found lies where a member's own calendar meets a space: something the member or a guest relies on is
lost by an ordinary act, in three cases by the act of another member. The defects are of medium severity or lower.

**The final isolation review has not passed yet.** The approved issues that stand against it are

- sp-7b803ed9-35d0-42cf-a6eb-51600b16d028 (16): SP-1, SP-2, MV-1 and A-1;
- sp-365b935d-d77d-4987-a797-f7148b433a72 (17): DAY-1 and DAY-2;
- sp-fa92731a-de55-40f7-8182-12ac093a0189 (18): the name in a notification after a purge.

Each contains the pass over its own change, as this issue's Task says. When the records of all of them say that nothing stands,
the final isolation review has passed.

### Candidates

| Id | Claim | Verdict of the second agent | Proof | Decision |
| --- | --- | --- | --- | --- |
| SP-1 | Attaching, pairing or merging a personal Event mails a `CANCEL` to every guest who was invited by e-mail before the Event was moved into an account calendar, though the meeting goes on; a waiting invitation is never sent, and the guest hears of no later change | Confirmed for all three ways. With the pairing the mail goes out from the mailbox of a member who did nothing. Attach and pairing do not exist in `develop` | 10 of 10, with SP-2 | Issue 16, medium |
| SP-2 | An answer to an invitation that waits to be sent by e-mail is lost when its Event is merged into a space Event | Confirmed for the merge. An attach is refused. For a pairing by UID only a declined invitation can be in that state (read, not run). The window is the 25 attempts of the queue, about four days, while the mail server is down | with SP-1 | Issue 16, low |
| MV-1 | A member who belongs to two spaces that hold an Event with the same UID moves their event between own calendars, and the Event they are the source of is cancelled for its whole space | Confirmed, in one pass and in two, and nothing repairs it. It needs the space of the other Event to be the older membership. Older than the first review | 11 of 11 | Issue 16, low to medium |
| A-1 | After a move between own calendars, the trash of a day deletes a meeting that the provider had moved, unseen and untold | Confirmed. On CalDAV without any failure, until the next pass; elsewhere while a push waits, for example for a sign-in. It needs an earlier move, an unread change of a day and the trash of that day | 11 of 11 | Issue 16, low |
| A-2 | A cancelled exception of a series whose rule is hidden now and was seen before is set back to its series instead of cancelled | The mechanism is there and decided: the table of sp-3120eedf-cf3f-4b66-8093-482ad268fe21 keeps the stored rule there, and the architecture names the result. That the day's own title goes was not written down | read | Known limit |
| DAY-1 | The first change of one day of a CalDAV series, also by another member, writes that day without its guests, organizer, second alarm and unknown properties | Confirmed, for a space and for a personal calendar. `develop` has the same defect for the person's own change. That a server then tells the guests they are removed was not tried | 6 of 6 | Issue 17, medium |
| DAY-2 | On CalDAV a day pushed from the space replaces the member's own change of that day which no pass has read, and nobody is told | Confirmed and wider than claimed. The cause is a push of the series that merges and stores the ETag of the whole resource. On a server without a sync token no pass reads the member's change at all, also when nobody touches the day. `develop` has the same loss for a personal calendar | 10 of 10 | Issue 17, medium |

### The two questions from the handover of sp-834a0337-dc61-419c-af42-313f9a49e05f

Both limits were judged against the program's behavior specification.

- "The removal of a personal Event by an attach or a pairing still queues a `CANCEL`" is a violation: sharing is no cancellation, and
  "a cancellation in a calendar marks the space event cancelled" speaks of a real one. The limit did not say that the meeting
  goes on, that another member's act sends the mail, or that the guest hears nothing afterwards. It is SP-1.
- "An answer or an invitation that goes by e-mail and still waits … ends unsent" is the loss that sp-834a0337-dc61-419c-af42-313f9a49e05f
  closed for the calendar provider. An answer is SP-2, a guest's invitation part of SP-1.

### The controller's question: the name in a notification after a purge

Two kinds of notification keep the name of another account, or its e-mail address when it has no display name, in their title.

| Notification | Where it lies | The epic's promise ("leaves no row in any space that names it") | Decision |
| --- | --- | --- | --- |
| `task_assigned` | in the space | covers it | Issue 18. The fix is small: the row names the assigner by id, and the erasure deletes it |
| `space_invitation` | in the invited person's own tenant | does not cover it | Known limit |

This replaces, for `task_assigned`, the scope that sp-5c296bba-e8c5-4546-9ec0-e3b8f1cdc469, sp-7ad9873d-16aa-49f8-b5ce-2f2ca152f8b3 and the limit in the record of
sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68 gave it. Ids that stay in recorded documents lead to nobody and stay a limit; the document that lists them
is completed by issue 18.

## Decision

| Issue | Findings | Severity | Smallest correction |
| --- | --- | --- | --- |
| 16 sp-7b803ed9-35d0-42cf-a6eb-51600b16d028 | SP-1, SP-2, MV-1, A-1 | medium | A copy with guests invited by e-mail or a waiting answer by e-mail stays personal, and the deletion a binding makes mails nobody; a UID in several spaces follows the Event the member is the source of; only a copy beside its member's own source counts as a second copy |
| 17 sp-365b935d-d77d-4987-a797-f7148b433a72 | DAY-1, DAY-2 | medium | A new override is a copy of the series; a push that merged the series keeps the ETag of the last pass while the resource holds other days |
| 18 sp-fa92731a-de55-40f7-8182-12ac093a0189 | the name in `task_assigned` | low | The notification stores the assigner's id, and the erasure deletes it |

All three are children of the epic, are blocked by this issue, which delivers their proofs and the summary they correct, and block
sp-67069851-d27d-47bf-bc7d-8823a0b392a8.

- **One issue for SP-1, SP-2, MV-1 and A-1.** All four are about what happens to a member's calendar copy when it joins or follows a
  space Event; they share `spaceEventPairingJob.ts`, `calendarBindingStore.ts` and the paragraphs of *Calendar bindings*.
- **CalDAV apart.** Both findings are about one day of a CalDAV series, and both repairs also hold for personal calendars.
- **No blockers between them.** They share no source file and no test file. 16 and 17 change different paragraphs of
  `domain-calendar-tasks-and-media.md`, which `issues/decisions/sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.md` allows.
- **A copy with guests invited by e-mail stays personal** rather than joining with the mail suppressed. A space has no mailbox to send
  from, so a guest whose Event joined would never hear of a change again. Mailbox invitations are refused in an account
  calendar, so only an Event that was moved there is affected.
- **A UID in two spaces** follows the Event the member already belongs to, not the older membership.

## Options considered

- DAY-2 by refusing in the adapter to write a day whose version there nobody has read: enough with a sync token, but without one the pass
  still skips the resource and the change stays unread. By storing no ETag: the next write of a personal series would be unconditional. By queueing a pass after
  the merge: it shortens the window only. Keeping the ETag of the last pass closes all cases, tried in a copy.
- DAY-2 as a limit, since it needs three changes between two passes: rejected. Without a sync token two are enough and there is no end to the window.
- SP-1 as a limit, since a handover records it: rejected. The record left out what makes it harmful, and no decision weighed it.
- SP-1 by skipping the `CANCEL` alone: rejected. The guest would hear nothing any more, and a waiting invitation would still be lost.
- MV-1 as a limit, since it needs two spaces with the same meeting and an order of memberships: rejected. Rare is no reason under the
  rule; the loss is permanent and hits members who did nothing.
- A-1 as a limit, since the trash of a day the provider already had as an exception deletes its newest version by design: rejected.
  Here the member trashes the meeting as it was, and the rule that keeps a changed one is switched off by a leftover record.
- DAY-1 as a defect of `develop`, to be listed only: rejected. Since sp-641c0741-5afd-4121-aee9-d22844e15528 another member
  causes it in the source member's calendar without seeing that there are guests.
- One issue for everything: rejected. The three share no source and no test, and each brings its own short pass.

## Known limits

The limits of the program, with the new ones of this pass, are in the handover under *Program summary*. Records that this pass
found wrong or incomplete are listed in the handover too.

The summary has 236 limits, each with its reason. Four agents looked for the reason in the handovers, the decisions, the specification and
the architecture, and in the code where no record gives one; there the entry names the technical cause and claims no intention. They
corrected eleven entries on the way, among them these:

| Limit | What was wrong |
| --- | --- |
| A request that loses a deadlock | the server repeats it up to three times on every route behind the HTTP adapter, not only on the generic item routes |
| Two copies of one event | the rule is one copy for each event and calendar, not for each member and event |
| A new time kept out of the space | it comes from the provider of another member's calendar, not of the one who turns the switch on |
| Waiting changes after a space is lost | unsent text of a note is deleted, not listed as refused |
| Notifications iOS already shows | they stay until the person clears them or signs out, not until the app reads again |

## Not covered

- What sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68 covered and nothing changed since, and code equal to `develop`'s that no space reaches.
- Real provider accounts, a real mail server, load and query plans, Apple push and web push.
- No Swift, Kotlin or web test was run. The string catalogs were not read, and of most test files only the names.
- The Microsoft adapter was read only as a difference and where a candidate led there.

## Audit of the issues

Each issue was checked against the code by one agent that had written neither it nor its finding. They read the code and ran
no tests. The corrections follow the auditors' wording; no second round was made.

| Issue | Blocking | Advisory | What the blocking ones were |
| --- | --- | --- | --- |
| sp-7b803ed9-35d0-42cf-a6eb-51600b16d028 | 2, both corrected | 8, all taken | A criterion described an invitation nobody can add; the reachable race is a declined guest who accepts again. A member who is the source in both spaces cannot be served by any order of the lookup: out of scope and named as a limit |
| sp-365b935d-d77d-4987-a797-f7148b433a72 | 5, all corrected | 11, all taken | The mark of `getEvent` would have made two strict readers refuse the answer. In a personal calendar the kept ETag could have stayed for good, because the pass had used up the cursor. Two guards told versions apart by the ETag alone. Two criteria could not be met |
| sp-fa92731a-de55-40f7-8182-12ac093a0189 | 2, both corrected | 8, all taken | It named no blocker. It had the document call an incomplete list complete |

The new limits were traced in the code by another agent: 24 of 33 true as written, nine imprecise and corrected, none wrong and none
an issue.

## Spec change

`Blocked by` of sp-67069851-d27d-47bf-bc7d-8823a0b392a8, old:

`sp-9157b2c9-f02f-4fb2-b534-7b514cc26f7f, sp-7ad9873d-16aa-49f8-b5ce-2f2ca152f8b3, sp-42b8b244-9648-446c-aec4-0e90a125d3ec, sp-da947f17-ffba-4161-a46f-5656ba6844d7, sp-7e8a63d9-19d4-4403-83da-302dfb37aacd, sp-641c0741-5afd-4121-aee9-d22844e15528, sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68, sp-ae90ef97-aab2-4e3d-b95e-da83b04001ff, sp-834a0337-dc61-419c-af42-313f9a49e05f, sp-28e26920-0b44-44fa-bd4e-65fa86d8ad5f, sp-a91333e5-a3ca-440f-88ae-434c6c8c617f, sp-d8c4d874-c8de-4f6d-a3ee-6b1547cfe128, sp-3120eedf-cf3f-4b66-8093-482ad268fe21, sp-cc4a834c-2124-484f-b42d-65e9fdf01c7f`

New: the same, followed by `, sp-7b803ed9-35d0-42cf-a6eb-51600b16d028, sp-365b935d-d77d-4987-a797-f7148b433a72, sp-fa92731a-de55-40f7-8182-12ac093a0189`. Nothing else in the record changed. It was approved again, and the three new issues
were approved, by `claude-delegated-by-david`.

## Actor and model

Actor: claude-delegated-by-david, the thread of this issue. Model: claude-opus-5-6, also for every reviewer, second agent and
auditor.

## Date

2026-12-24
