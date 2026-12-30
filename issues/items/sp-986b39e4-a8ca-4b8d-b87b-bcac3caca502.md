---
schemaVersion: 1
id: "sp-986b39e4-a8ca-4b8d-b87b-bcac3caca502"
title: "[shared-spaces-13 23/23] The owner of a shown health record sees its files once"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b"
assignees: []
milestone: null
createdAt: "2026-12-30T09:14:49.135Z"
updatedAt: "2026-12-30T10:05:59.278Z"
closedAt: "2026-12-30T10:05:59.278Z"
source: null
approval: {"specSha256":"f88cf335d7b964b54e6f205a23878d8817404a18130ee90299e47d2af72369ff","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-30T09:22:01.660Z"}
resolution: {"pullRequests":[],"commit":"01ce366026965098df15b9590cae04f4c298255d","at":"2026-12-30T10:05:59.278Z"}
---
**Blocked by:** none

## Context

Issue 23 of epic sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b of the shared spaces program (sp-8f57fc03-6223-440a-a6b1-525a9f722da6). Found by hand on 2026-12-30 on 456c764f7 by the trial of sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d, which waits for it. **Host:** Mac mini or MacBook; no trial by hand.

**What a person sees.** A person shows a health record with a photo in a shared project. From then on the photo stands twice in their Files, in their search and in the list of files on the page of their own record ("Files, 2"). The record itself stands once.

**Why.** Files, search and related lists of a person are merged from their personal tenant and the spaces of their shared projects. A copy whose original is in the list is left out by the pairs `GET /api/shared-projects/copies` names. `listOwnSharedCopies` reads them from `project_transfer_copies` in the personal tenant, where a shown record has its row. The files of that record have none: they stand only in the space, in `shared_health_record_items`, whose record in `shared_health_records` names the person. So the client gets no pair for them and shows both.

**What the client does with a pair already.** It compares ids and not kinds: `Shown.holds` leaves out the copy in a list, `BatchedSpaceSearches.originals` in the search, and `recount` corrects the number of related items, for every database in `COPIED_DATABASES`, which has Files. Only the way from a copy to the original page asks for the kind `healthRecord`. An app from before this issue therefore shows the files once as soon as the server names them.

## Task

1. **The answer names the files of the person's shown records.** For every `healthRecord` pair that `listOwnSharedCopies` answers, it also answers a pair for each file of that record in that space, in the shape of the others: `spaceId`, `kind: "file"`, `originalId` the file in the person's tenant, `copyId` the item in the space, and `projects`, which is empty, because such a copy is linked to the record alone.
   - The rows come from `shared_health_record_items` in the scope of the space with the person's membership (`inSharedSpace`), joined to `shared_health_records` with the person's own `user_id` and to the live item in the space's Files. The statement is in `sharedHealthRecords/store.ts`, beside the other statements over these tables. A space in which the person shows no record is not asked for them.
   - An original counts as for the other pairs: it lives in the person's tenant, not in the trash, and in no closed app module.
   - A file of two records is named once for each space. A file the project has on its own is linked to the copy of the record and has no row there; its pair is the `file` row of `project_transfer_copies`, as today. A file that got a copy of the project's own only after its record was shown (a task that uses it was moved into the project) has both copies in the space, and both pairs are named. The pair from `project_transfer_copies` then comes after the other one, because the client asks the last one of a space for what is related to the original (`CopyList.of`).
   - The subpages of a record stand in the same table and are not named.
2. **Nobody else is told.** The answer goes to the person whose record it is and to nobody else, as today. No route, frame or tool answers the pairs besides `GET /api/shared-projects/copies`, no agent gets them, and `sharedRecord` of an item stays as it is.
3. **`docs/architecture/tenancy-and-security.md`** says it in the two places that describe the answer on copies and the tables of the shown records.

No production code of the apps changes. If a test of the criteria below shows that a client does not leave a copy out with the pair, the repair belongs here, in `SharedCopies.kt`, `TenantSelections.kt` or `BatchedSpaceSearches.kt`; one that is needed anywhere else is reported as BLOCKED.

## Touches

- `backend/packages/data/src/projects/sharedProjectViews.ts`
- `backend/packages/data/src/projectTransfer/sharedHealthRecords/store.ts`
- `backend/services/alldots-api/src/__tests__/sharedProjectPlaces.test.ts`
- `backend/services/alldots-api/src/__tests__/tenantIsolationHarnessRouteCases.ts`
- `backend/packages/data/src/__tests__/sharedHealthRecords.test.ts`
- `mobile/shared/data/src/commonTest/kotlin/cz/alldots/app/data/RecordFilesOnceTest.kt` (new), `ScriptedTenants.kt` in the same directory
- `mobile/shared/data/src/commonMain/kotlin/cz/alldots/app/data/`: `SharedCopies.kt`, `TenantSelections.kt`, `BatchedSpaceSearches.kt`, only as the end of the Task says
- `docs/architecture/tenancy-and-security.md`

## Scope

### In scope

- What the Task lists.

### Out of scope

- The schema and stored data. No row of `project_transfer_copies` is written for a file of a record.
- What crosses into the space, who reads it there, its guard, its erasure and its export.
- The subpages of a record.
- Issue 22 of this epic and its files, `MergedCollectionReads.kt` and `mobile/docs/architecture.md` among them.

## Acceptance criteria

Over the route, with a shared project of three people: the owner shows a record with two files and a subpage, an editor shows one with a file of their own, and a third person shows none.

- The owner's answer has the pair of the record and one pair for each of the two files, with `kind` `file`, the right ids and no projects, and none for the subpage. The editor's answer has their record and their file and nothing of the owner's; the third person's answer is empty. This fails today.
- A person who is no member gets none of these ids; the case of the isolation harness for this route covers the file of a shown record.
- A file of two shown records is named once. After the first of them is taken out it is still named; after the second it is not. A file added to the original is named once the job ran, one removed from it is not.
- After the record is taken out the answer names none of its files; the pair of the record stays, without a project, as today. After the person left the project and after the sharing ended it names neither. A file or a record in the trash is not named, nor are the files of a record in the trash.
- A file the project had on its own before the record that has it was shown has one pair, the `file` row of `project_transfer_copies`. In the other order it has two, that row last.
- An agent of the owner and one of the editor read nothing of the record and its files, as today: the existing tests of `sharedHealthRecords.test.ts` pass unchanged.
- The client, over fake tenants with such pairs: the global list of files, the same list narrowed by a text, the search and the related files of the owner's record hold the photo once, as the original, and the count of the related files is the number of originals. A member who has no pair sees the copy once. Removing a project from the original file's page sends nothing to the copy. These hold today, for the client compares ids; they stay as a guard.
- An answer with a `kind` the client does not know leaves the copy out in the same way.
- `pnpm run lint`, `pnpm run format:check` and `pnpm run build` pass in `backend/`. `node mobile/scripts/architecture.mjs` and the Gradle JVM tasks that `mobile/scripts/check-changed.mjs` plans pass. If production code of the apps changed, the schemes `Alldots` for the iOS Simulator and `AlldotsMac` for macOS pass `xcodebuild build-for-testing` with `CODE_SIGNING_ALLOWED=NO`. The pull request names Apple tests, `sharedAppleTest` and `connectedDebugAndroidTest` as "NOT RUN (owner decision: Apple build-only)".

## Execution

- Model: `claude-sonnet-5-6`.
- The program integrates on the branch `feature/shared-spaces`. Work in a worktree created from
  `origin/feature/shared-spaces`; the pull request targets `feature/shared-spaces`, never `develop`.
- Load `implement-issue` first, then the topic skills the Task touches.
- Land with the `finish` skill, reading every `develop` in it as `feature/shared-spaces` (rebase, comparisons,
  pull request base, up-to-date check). That branch has no branch protection, so merge only when every
  check `docs/operations/required-checks.md` requires on `develop` is green on the head commit and the
  review bot's verdict has no blocking finding. The owner authorized finishing and merging program
  issues on these terms (program epic sp-8f57fc03-6223-440a-a6b1-525a9f722da6, Delivery process).
- When the Task cannot be delivered as written, stop as `implement-issue` §6 says and report BLOCKED
  with the reason and the smallest specification correction; the controller decides it under the
  Autonomy section of `issues/README.md` and retries. Never ask the owner.
