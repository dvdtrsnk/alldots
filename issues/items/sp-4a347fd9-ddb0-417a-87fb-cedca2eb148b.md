---
schemaVersion: 1
id: "sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b"
title: "[shared-spaces-13 28/29] Lose no recording and keep no mail when something leaves a shared project"
kind: "implementation"
state: "open"
stateReason: null
labels: ["spec:proposed"]
parent: "sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b"
assignees: []
milestone: null
createdAt: "2026-12-30T21:25:32.461Z"
updatedAt: "2026-12-30T21:25:32.461Z"
closedAt: null
source: null
approval: null
resolution: null
---
**Blocked by:** none

## Context

Issue 28 of epic sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b of the shared spaces program (sp-8f57fc03-6223-440a-a6b1-525a9f722da6). Both findings are of the last pass of sp-3ed15c8d-afb6-43fa-805a-61586c0aa2e3, which waits for it, on `3f6dc7783`. They are two repairs of what the device does when something leaves a shared project; the controller put them into one issue because both are small and only in shared Kotlin. **Host:** Mac mini or MacBook; no trial by hand.

**1. A recording that can never be uploaded.** A person records at an event. Before they stop, the event's project starts or stops being shared, the event is moved alone, or it is put in the trash. After the stop the recorder shows a failure, every retry fails, and only throwing the recording away is left; leaving the screen on the iPhone deletes it.

- Before its first upload `RecorderViewModel.send` asks `POST /api/events/pages/:ref` for the page. That route is in `STAYING_ROUTES` (`movedItems.ts`): for an event that is not where it was asked for it answers a plain `404`, and so it does for one in the trash. The recorder then never calls the upload.
- Tried against the real API, with the old address after the change:

| What happened | the question for the page | `POST /api/recordings` with `X-Event-Id` of the same event |
|---|---|---|
| nothing | `200` | `201` |
| the sharing started | `404` | `201`, into the space |
| the sharing ended | `404` | `201`, into the person's own tenant |
| the event is in the trash | `404` | `201`, the recording has no event |

- The upload answers `404` too when the person may not read where the event went. `X-Event-Id` takes an item id only; a day of a repeating event is named `<id>@<YYYY-MM-DD>` and has an item only once the page was asked for.
- sp-779840ce-e286-48e1-b7ad-7ac7945132b0 (its rule is in `docs/adr/2026-12-29-mobile-a-recording-outlives-the-loss-of-its-shared-project.md`) says of a project that came back that the upload follows it. `RecordingSurvivalLiveSDKTest` does not see that it does not: its server answers the question with `200` at the old address whatever happened.
- A second way loses the same recording. On the iPhone the sheet of an event closes when a read of its details says that the event is gone. A recorder on the other page of that sheet closes with it, and `RecorderViewModel.abandoned` drops the running take, because the space is neither lost nor read-only. A person can close that sheet with a running take themselves too, by its ✕ or by pulling it down: only the way back inside a stack is hidden while the recorder is busy. Throwing a take away always sends `Discard` first. On the Mac the recorder belongs to the app (`TakeCenter`), which lets go of it only with `Discard`, so closing a window or a tab ends no take.

**2. Mail that left stays readable on a device.** A member read a conversation of a subproject. Its owner moves the subproject out of the shared project while the member's app is connected. The device gets the frame `spaces` and nothing else. `SyncTenants.followSpaces` then does not drop mail as a connect does (`dropMail`), and `ItemSweep` leaves mail out on purpose. Tried with the real socket and store: after the frame the list, the conversation and the text still answer without a connection; after the next connect none does. The server writes the move into the change log of the space as a reset (`publishSyncReset`), so `GET /api/sync/changes?since=` of that space answers `reset: true` and that of any other space does not.

## Task

1. **A question for the page that is answered "not found" does not stop the upload.** Only `FailureKind.NOT_FOUND` counts; any other failure stays a failure with "retry", as today.
   - When the event the recorder has is an item id, the file is uploaded with that id. The server puts it where the event is, or stores it without one.
   - When that upload is answered "not found" too, or the event is a day of a repeating event and has no item id, the recording becomes the person's own, without an event. In a space it is handed over as after a loss (`KeptTake.handOver`), whatever the role; when the device could not keep the file, it stays with the screen as a failure with "retry". In the person's own tenant it is uploaded without an event, once: whatever answers that upload but the server's success is a failure with "retry".
   - A lost space and a member who can only read stay as they are: their rule is asked first.
   - An event whose page was had before stays with it; when its upload is answered "not found", the same second step follows.
   - The hand-over is not told, as that of a lost project is not: `recorder.ownPlace` says something that is not true here, and no text is added.
2. **A take the person did not throw away is not dropped with its screen, in a space.** When a recorder of a space is closed with the microphone open, the take is stopped, kept and handed over, also when the person may still write there and also when it was they who closed the sheet: a recording can be deleted, a lost one cannot be had back. `Discard` drops it as today. A take that cannot be kept, because the disk is full or the person is signed out by then, is dropped as today.
3. **A `spaces` frame drops the mail a connect would drop.** Once the list of the spaces was read, the device learns for each listed space of which it keeps mail what changed since its cursor, by the read a connect without the one request makes (`SyncPositions.catchUp`), and drops of the mail what that says: all of a space that answers `reset`, the named conversations otherwise. The mail of a space that was not reset stays, and so does every answer that is not mail, but for those of the health records shown in the space, which `OfflineLayer.dropMail` drops by the same rule as on a connect. A space whose mail is kept and which has no cursor yet, because it was joined after the connect or its read failed then, loses all its mail once, as on a connect: nobody can say what left it. It is done before the windows are told to read. A read that fails drops nothing and keeps the cursor, so the next frame or connect asks again. A cursor is kept as today, only after everything its answer names was applied: the mail was dropped, the kept answers were made stale and the sweep was told (`ItemSweep.spacesChanged`).
4. The ADR named above is replaced by a new one that adds points 1 and 2 to its rule (ADRs are not edited after they are accepted; `adr-conventions`). `mobile/docs/architecture.md` says point 3 where it describes the `spaces` frame and where it says that mail is not asked about.

## Touches

- `mobile/shared/presentation/src/commonMain/kotlin/cz/alldots/app/presentation/`: `RecorderViewModel.kt`, `RecorderTake.kt`
- `mobile/shared/domain/src/commonMain/kotlin/cz/alldots/app/domain/SpaceTakes.kt`, only when its text or port has to change
- `mobile/shared/data/src/commonMain/kotlin/cz/alldots/app/data/`: `SyncTenants.kt`, `SyncPositions.kt`, `ItemSweep.kt` (its comment), `RecordingOutbox.kt`; `KeptMail.kt` and `OfflineLayer.kt` only for the question whether mail of a space is kept
- the tests of these modules and `mobile/shared/umbrella/src/jvmTest/kotlin/cz/alldots/app/sdk/RecordingSurvivalLiveSDKTest.kt`
- `docs/adr/` (one new file, the status line of the one it replaces), `mobile/docs/architecture.md`

No Swift and no Compose code changes; `SharedSDK` exports nothing new.

## Scope

### In scope

- What the Task lists.

### Out of scope

- The server: `POST /api/events/pages/:ref` stays in `STAYING_ROUTES`.
- That the sheet of an event closes while its other page records: only Swift can keep it open. The take is no longer lost by it.
- A take in the person's own tenant whose screen closes with the microphone open: it is dropped as before the program.
- A stopped file whose upload is under way or failed for another reason, when the screen closes: it goes as today.
- A notice that a recording went to the person's own Recordings because its event is gone.
- Mail on a device without a connection, and mail in answers that are not mail and name it only by a relation.

## Acceptance criteria

- In `RecorderViewModelTest`, one table: the question is answered (found, not found, no connection) × the event is (an item id, a day of a repeating event) × the upload is answered (taken, not found, no connection), without `takes`, with what was sent, with which event, the phase after it, and whether the file is still there. "a page that cannot be had keeps the file and retry asks for the page again" (no connection) passes unchanged.
- In `SpaceRecordingsScreensTest`: the same with `takes`, for an editor: the hand-over happens once, the state is idle and `ownPlace` is `false`; with a device that cannot keep the file it stays with the screen; a viewer and a lost space behave as before.
- In `SpaceRecordingsScreensTest`: a screen of an editor who may still write is closed while the take runs and while it is paused: kept and handed over once. After `Discard` nothing is. A take that cannot be kept is cancelled.
- The server of `RecordingSurvivalLiveSDKTest` answers the question for the page as the real one does: `404` once the project came back, was lost or the event is gone, and `200` otherwise. "a shared project that came back gets the recording at its event once" makes the return happen before the stop, with no upload tried before it, and passes: one recording, at the event. A new row: the event moved where the person cannot read it; one recording in their own Recordings and none in the space.
- In `ItemLeftSpaceTest`: a kept list of conversations, a conversation and its text in two spaces; the frame `spaces` comes and one space answers `reset`. Without a connection afterwards nothing of that space's mail answers, all of the other's does, and so do lists that are not mail in both. Further rows: the read of the changes fails and the next connect drops it; no space was reset and nothing goes; a space without a cursor loses its mail at the first frame and keeps what is read after it at the next; the next connect asks from the cursor the frame's read answered, and from the old one when that read failed. "a mail item is not asked about" stays: no conversation is asked about one by one.
- A `spaces` frame for a device that keeps no mail makes no request more than today.
- `mobile/scripts/check-changed.mjs` once before the pull request. Apple tests, `sharedAppleTest` and `connectedDebugAndroidTest` are named "NOT RUN (owner decision: Apple build-only)"; the Apple apps are built.

## Execution

- Model: `claude-opus-5-6`.
- The program integrates on the branch `feature/shared-spaces`. Work in a worktree created from
  `origin/feature/shared-spaces`; the pull request targets `feature/shared-spaces`, never `develop`.
- Load `implement-issue` first, then `kmp-shared`, `shared-viewmodel`, `adr-conventions`, `testing` and `mobile-verify`. Write the failing rows first.
- Land with the `finish` skill, reading every `develop` in it as `feature/shared-spaces` (rebase, comparisons,
  pull request base, up-to-date check). That branch has no branch protection, so merge only when every
  check `docs/operations/required-checks.md` requires on `develop` is green on the head commit and the
  review bot's verdict has no blocking finding. The owner authorized finishing and merging program
  issues on these terms (program epic sp-8f57fc03-6223-440a-a6b1-525a9f722da6, Delivery process).
- When the Task cannot be delivered as written, stop as `implement-issue` §6 says and report BLOCKED
  with the reason and the smallest specification correction; the controller decides it under the
  Autonomy section of `issues/README.md` and retries. Never ask the owner.
