---
schemaVersion: 1
id: "sp-fc1c0692-aaed-4306-a1ae-2b7cadada168"
title: "[shared-spaces-7 06/08] Show a space event's calendar bindings and where the answer goes in the Apple app"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-0b0d3493-4777-4609-95c4-58d68e62d518"
assignees: []
milestone: null
createdAt: "2026-12-21T10:45:03.474Z"
updatedAt: "2026-12-21T13:23:31.280Z"
closedAt: "2026-12-21T13:23:31.280Z"
source: null
approval: {"specSha256":"6dd008f83386afa4e06bd2b45c91ec3581040b248e763a8c21c272d94853e74b","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-21T10:53:29.601Z"}
resolution: {"pullRequests":[],"commit":"e0b4c83c449bc7b5b103e6e54beb53462f6dc958","at":"2026-12-21T13:23:31.280Z"}
---
**Blocked by:** sp-e1c585aa-fa90-41af-887b-e13a8f1b5ac3

## Context

Part of the shared spaces program (sp-8f57fc03-6223-440a-a6b1-525a9f722da6), epic sp-0b0d3493-4777-4609-95c4-58d68e62d518. Issue sp-e1c585aa-fa90-41af-887b-e13a8f1b5ac3 gives a
space event several calendar bindings, each with a role (`sourceOfTruth`, `observer`, `attendee`) and a member, and
replaces `GET /api/events/:id/binding` with `GET /api/events/:id/bindings`, answering
`{ "bindings": [{ "id", "role", "state", "userId" }], "privateDetails", "writeThrough" }` (the last two of the active
`sourceOfTruth` binding, false without one; an empty list for an Event without bindings). A member's own `response` to a
space event is sent through their own calendar when they hold an active `attendee` binding (a later issue of this
epic implements the sending; this issue shows where the answer goes). Read sp-e1c585aa-fa90-41af-887b-e13a8f1b5ac3's handover and that of
sp-d3b3a974-44d9-4a65-9c14-bfa5b9d5466c, which built the single binding's display.

How the app shows the binding today:

- Shared: `EventBindingRepository.binding(eventId)` (`mobile/shared/domain/.../EventBinding.kt`: `EventBinding(state,
  userId, privateDetails, writeThrough)`) over `HttpEventBindingRepository` (`mobile/shared/data/`, `GET
  /api/events/<id>/binding`, 404 as no binding), wired on a space's api in `SpaceContentSDK`. `ItemBindingFlow`
  (`mobile/shared/presentation/`) reads it for the series master and computes `locks(me)` (active, another member,
  `writeThrough` off); `ItemDetailsState` carries `binding: ItemBinding?` (`state`, `member`), `cancelled`,
  `bindingReadOnly`, `bindingRefused`.
- Apple: CoreKit `ItemBinding` and its mapping (`SharedItemBindingValues.swift`, `SharedItemDetailsScreenModel.swift`);
  the Tasks feature's `ItemDetailsScreen+Binding.swift` (`ItemBindingLine`: cancelled, synced, ended, read-only; copy
  `details.binding.*`; identifiers in `TasksIdentifiers.swift`). The person's own `response` is the `responsePicker` of
  `ItemDetailsScreen+OwnValues.swift` (`ItemDetailsAction.SetResponse`, `ItemDetailsState.response`).
- Copy keys are registered `appleOnly` in `mobile/scripts/architecture-policy.json` and live in the feature's String
  Catalog in `en` and `cs`. `mobile/docs/architecture.md` describes the binding's display.

Decision of this epic (delegated): the Apple app lists a space event's bindings with their members and roles and says
when the person's answer goes to their calendar; the web and Android get nothing. Apple verification is build-only by
the owner's decision (`issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md`).

## Task

1. **Shared.** The binding repository reads `/api/events/<id>/bindings` and answers the list with each binding's role,
   state and member, and the event's `privateDetails` and `writeThrough`; an unknown role or state is `INVALID_DATA`.
   `ItemDetailsState.bindings` lists the active bindings with role and member name (from the space's members, former
   members included); `bindingReadOnly` holds while the event has an active `sourceOfTruth` binding of another member
   whose `writeThrough` is off; `bindingEnded` holds when the event has bindings but no active `sourceOfTruth`;
   `responseGoesToCalendar` holds when the person has an active `attendee` binding.
2. **Apple.** The details of a space event show "Synced with <name>'s calendar" for the active source of truth, "Also
   in <name>'s calendar" for each active observer and "<name>'s invitation" for each active attendee, "No longer syncs
   with a calendar" when `bindingEnded`, and "Cancelled" as today; the read-only notice is unchanged. The response
   picker says "Sent with your calendar" when `responseGoesToCalendar`. Copy in `en` and `cs`.
3. **Documents.** `mobile/docs/architecture.md`; copy keys in `mobile/scripts/architecture-policy.json` (`appleOnly`).
4. **Tests.** Shared Kotlin tests for the repository and the details state.

## Touches

- mobile/shared/domain/ (EventBinding.kt)
- mobile/shared/data/ (HttpEventBindingRepository.kt and its test, SpaceRoutes.kt and SpaceApiTest.kt for the
  `/bindings` route)
- mobile/shared/presentation/ (ItemBindingFlow.kt, ItemDetailsState.kt, ItemDetailsViewModel.kt, ItemDetailsBindingTest.kt,
  FakeWork.kt)
- mobile/shared/umbrella/ (SpaceContentSDK.kt, if the wiring changes)
- mobile/apple/Modules/Core/CoreKit/ (the item details models and mapping)
- mobile/apple/Modules/Features/Tasks/ (ItemDetailsScreen+Binding.swift, ItemDetailsScreen+OwnValues.swift,
  TasksIdentifiers.swift, String Catalog)
- mobile/scripts/architecture-policy.json, mobile/docs/architecture.md

## Scope

### In scope

- Reading and showing a space event's bindings and roles, the ended state, where the person's answer goes, the shared
  layer, the Apple screens, copy, the document and shared tests.

### Out of scope

- Merge proposals (a later issue of this epic); the backend; Android; the web.

## Acceptance criteria

- The repository maps a list with a `sourceOfTruth`, an `observer` and an `attendee` binding, an empty list, and
  answers `INVALID_DATA` for an unknown role (shared test).
- The details state lists each active binding with its member's name and role; it is read-only for content with
  another member's active `sourceOfTruth` and `writeThrough` off, and editable with it on; it is `bindingEnded` with
  only ended or non-source bindings; `responseGoesToCalendar` holds for the person's active `attendee` binding and not
  for an `observer` one (shared tests).
- The pull request records the build-only checks of the owner's decision with every command PASS:
  `node scripts/architecture.mjs`, the Gradle JVM tasks `mobile/scripts/check-changed.mjs` plans without
  `sharedAppleTest` and `connectedDebugAndroidTest`, `swiftlint` on the changed Swift files,
  `tuist install && tuist generate --no-open`, and `xcodebuild build -scheme Alldots` for the iOS Simulator and for
  macOS with `CODE_SIGNING_ALLOWED=NO`; Apple tests, UI flows and Android instrumented tests are listed as "NOT RUN
  (owner decision: Apple build-only)".

## Execution

- Model: `claude-sonnet-5-5`.
- The program integrates on the branch `feature/shared-spaces`. Work in a worktree created from
  `origin/feature/shared-spaces`; the pull request targets `feature/shared-spaces`, never `develop`.
- Load `implement-issue` first, then the topic skills the Task touches.
- Independent parts of the Task may be split across subagents or a workflow. This issue's thread
  integrates their work, runs the checks of `implement-issue` §4 and owns the pull request.
- Land with the `finish` skill, reading every `develop` in it as `feature/shared-spaces` (rebase, comparisons,
  pull request base, up-to-date check). That branch has no branch protection, so merge only when every
  check `docs/operations/required-checks.md` requires on `develop` is green on the head commit and the
  review bot's verdict has no blocking finding. The owner authorized finishing and merging program
  issues on these terms (program epic sp-8f57fc03-6223-440a-a6b1-525a9f722da6, Delivery process).
- When the Task cannot be delivered as written, stop as `implement-issue` §6 says and report BLOCKED
  with the reason and the smallest specification correction; the controller decides it under the
  Autonomy section of `issues/README.md` and retries. Never ask the owner.
