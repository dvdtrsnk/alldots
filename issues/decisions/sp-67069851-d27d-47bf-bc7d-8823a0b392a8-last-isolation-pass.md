# Decision: sp-67069851-d27d-47bf-bc7d-8823a0b392a8 (the last reading of the final isolation review)

## Question

Can a person, an agent or a job reach data of another tenant, member or role, lose a user's data, or do what their role does not allow, in what the program merged after the last pass (sp-ae90ef97-aab2-4e3d-b95e-da83b04001ff), and above all in how those changes work together? Each of the
calendar issues had a pass over its own change; nobody had read them as one.

## Commits

- From: `433e73624`, the commit the last pass read last.
- `44cf5754b`: the first part, with issues 16 to 25 and 27 to 31.
- `b27d43af1`: the head of issue 26, whose production code is that of its merge `5b697c5dc`.
- `d60a94e48` (issue 32), `967f7d4c7` (issue 33), `ee367feeb` (issue 34).
- To: `ee367feeb`, `origin/feature/shared-spaces` on 2026-12-25, the commit read last and tested. Nothing but `issues/` changed after it.
- `develop` came in with #2432 and #2458, up to `afcaefade`. An independent reader (#2432) and three (#2458) compared each result with both sides; their pull requests say what they looked at. #2463 changes tests only and was not read.

## Method

- **Readers.** Fourteen on `claude-opus-5-6`, each alone with one area and one lens, none of which wrote the code. They had the scope table and the finding rule of sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68, the architecture, and the records, decisions and handovers of the issues they read.
- **A finding counts** when the code read last has it, a person, an agent or a job reaches it through production entry points, no record covers it, and every step is named by file and line.
- **Refuting.** M-1, A2-1 and A3-D1 went to an agent that had raised none of them, with the task to refute them and to prove what is left. SC-1 was raised by two readers who did not know of each other, and tried with a test. The others were judged by reading, as the table says.

| Part | Area | Lens | Candidates |
| --- | --- | --- | --- |
| first | Pairing and merges | line by line | M-1 |
| first | Bindings, moves and handovers | adversary | A2-1 |
| first | Sync and pushes | line by line | none; a remark, A3-D1 |
| first | Sync and pushes, the order of events | adversary | none |
| first | Tasks and each member's own values | both | none |
| first | Notifications, erasure, search, proxy, schema, tests | both | none |
| first | Clients: shared Kotlin, Apple app, web | both | none |
| 26 | A day held back | line by line | SC-1 |
| 26 | The same | adversary | SC-1 |
| 32 | The lines of a schedule | both | RULE2-1 |
| 33 | The move of a merged source | line by line, tenant isolation | none; eleven tried and refuted |
| 33 | The same | adversary | RACE-2 |
| 34 | A second copy's day | line by line | NEWID-BASE |
| 34 | The same | adversary | S-1; a remark, MS-DAY |

Before issue 34 was written, one more agent listed from the code every way in which a binding becomes the source of truth, and what protects a member's changed day in each (`sp-67069851-d27d-47bf-bc7d-8823a0b392a8-second-copy-day.md`).

## Candidates

| Id | Claim | Verdict | Decision |
| --- | --- | --- | --- |
| M-1 | A member moves a merged copy that is the source to another of their calendars, and the event is cancelled for the whole space | Confirmed by a test | Issue 33, sp-7fb7905b-f3ba-476a-89ff-0415b06e835c. `…-merged-source-moved.md` |
| SC-1 | A day a member changed in their second copy is written over once that copy is the source without the comparison of a move | Confirmed by a test | Issue 34, sp-15a28746-493c-4d6d-87fc-88379eeab74f. `…-second-copy-day.md` |
| A2-1 | A day trashed in the space just after its member moved the series, before a sync read the move, comes back | Confirmed by a test, low | Known limit: nothing is lost, and the day can be trashed again |
| A3-D1 | On a CalDAV server without a sync token an event whose file gets another name counts as deleted when the server does not answer the new file in the same pass; for a source this cancels the event | Confirmed by a test, very rare | Known limit, and a defect of `develop`'s adapter |
| RULE2-1 | In a series with two rules, a cancelled day of the second rule is back at the provider after somebody sets another rule here | Seen in a run of the adapters by the reader, low | Known limit. Before issue 32, and on `develop`, that write took the whole second rule away |
| RACE-2 | A moved merged source takes the place of a deleted copy in the member's second account, and the syncs of both accounts meet between two statements: what was changed with the move is taken as known, and the next change in the space writes over it | By reading; the lines were read again by the thread of this issue. Low | Known limit: a race of milliseconds. The repair, a lock on the kept binding, is follow-up work |
| S-1 | A member sets a changed day of their second copy back at the provider before the first sync that finds this copy to be the source. That sync gives the day back to the series, also where the space had chosen the same old value for the day itself | By reading, low | Known limit: the act and the space's own choice must meet in this window. The repair, to give back only what the stored day had changed, is follow-up work |
| NEWID-BASE | A second copy on CalDAV has a changed day, its member moves that whole series there, the space moves the series again, and the copy then becomes the source without a comparison: the day goes back to the time of the member's move | By reading, low | Known limit: four steps in this order, and the day can be set again. The repair, to move the kept values on with the series as an exception with the same id has it, is follow-up work |
| MS-DAY | At Microsoft a write of a series deletes each day its `exceptionDates` name, also one that exists. A day trashed and restored in a space stays on that list, so it could go again when a Microsoft copy becomes the source later | By reading, not traced to its end; a day trashed at Microsoft itself cannot be restored there, so the source must have changed its provider in between | Known limit. The adapter has the same function on `develop` |

## Run

The full tenant isolation suite, the 14 files the record of sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68 lists, on `ee367feeb`, after a build of `backend/`, with two files at a time on the Mac mini:

**14 of 14 files, 1,205 of 1,205 cases passed.** The 64 integration files of what issues 16 to 34 touch passed on the same commit, 3,457 of 3,457, and their 17 unit files, 488 of 488.

## Result

No path to a space that is not the person's own, or to another member's personal values. No defect in row-level security, a policy, a grant or the source of a tenant, and nobody can do what their role does not allow. The two defects that lost a member's work or cancelled a meeting by ordinary acts are repaired and merged, each with a
pass over its own change. What is left are the known limits above.

**The final isolation review has passed.**

## Added on 2026-12-26: what came after `ee367feeb`

Read on `5afdc4375`, `origin/feature/shared-spaces` on that day, from `ee367feeb`: issues 35 to 41 of epic 10, four corrections of the apps, and the parts of epics 11 to 13 merged by then.

- **Readers.** Two on `claude-opus-5-6` that wrote none of the code, by the same finding rule: one read the seven issues of epic 10 as one change (`calendar/sync` and the nine changed calendar files beside it), one the rest of `backend/` for tenant isolation and roles. By reading only.
- **Findings: none** that production can reach. No new space route is without its case in the isolation suite. Every new tenant table has row-level security and keys led by `tenant_id`.
- **Two defects of the move of a project** (epic 11), which only tests start: T1, a day that was trashed and restored goes along as excluded; T2, a returned project forgets a version of the owner's that waits for its merge. Read again and confirmed by the thread of this issue. They go into sp-5ba81059-535d-4c56-b30e-f5b11f5880d3, which serves the routes. Lines and corrections: the handover of this issue.
- **Of the table above** issues 35 to 38 repaired A3-D1 (for the events of a space), RULE2-1, RACE-2, S-1, NEWID-BASE and MS-DAY. A2-1 stays a known limit.
- **Not read:** most of the move of a project (`projectTransfer/`), which has a review of its own in sp-74f39d4c-d2c0-45d2-b09e-6233d35aacfd; the shared Kotlin, Swift and web code merged since; the adapters but for their differences.
- **Run on the merge of `5afdc4375` into the branch of this issue, whose product code is the same:** 16 of 16 files (the 14, `projectTreeIsolation` and `guidanceDriftIsolation`), all 1,239 cases passed, 15 of them in a second run. `rowLevelSecurity` first stopped at its count of tenant tables, 97 for 98, which two pull requests had each raised by themselves; with 98 set by hand its 14 cases pass, and #2596 corrected the number. One case of `tenantIsolationJobs` compared a digest before the message of its own seed was logged (`runAfterCommit` does not wait); the whole file then passed twice, 165 of 165

## Not run, not covered

- Real Google, Microsoft and CalDAV accounts, a running Caddy, load.
- Swift tests, UI flows and device tests, by the owner's decision that Apple work is verified by builds.
- Races were judged by reading, but for those the issues' own tests force.

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-25
