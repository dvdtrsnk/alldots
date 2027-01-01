# Corrections of sp-bd846911-231d-4694-80c9-e8e3f1e55aee

## What a late sign-out clears, SwiftLint, and the ADR (2027-01-01, request 244)

**Question.** The thread that carries out the issue found that a window which learns late of a sign-out would also clear the reminders, the alarms and the unsent settings of the person who signed in since, and that the files which hold them are not in *Touches*. It also found that SwiftLint cannot pass on `AppScene.swift`, and it wrote an ADR the record does not name.

**Rejected.** *Leaving the notifications out*: the repair would then take from the next person what it is there to keep. *Shortening `mailView` in this issue*: it has nothing to do with a session.

**Decision.** By the controller for the two files and SwiftLint, both on 2027-01-01; the owner was not asked. Task 3 says whose things are cleared, with a criterion for it. SwiftLint 0.65.1 was run on `18f53356d`: it reports `mailView`, 53 lines where 50 are allowed, and nothing else in that file.

The ADR is right to be there: `2026-11-15-mobile-http-client-is-ktor-and-the-session-lives-in-the-keychain.md` says that a `401` signs the device out. `SharedScreenModelFactory.swift` and the comment of `SyncSocket.kt` were added as well: the factory makes the SDK of a window and has to say that it ends sessions, which the app-blocking pauses do not, and the comment describes the refusal. The branch of the implementer changes all of them.

Exact changes:

- Task 3: ````` and clears what it clears at a sign-out (`AppScene`, `signedOut`). ````` became ````` and clears what it clears at a sign-out (`AppScene`, `signedOut`). What is cleared is that of the refused session: the reminders, the alarms and the unsent settings of a person who signed in since stay. `````
- Task 5: ````` says in the part on the session that a `401` ends only the session it was given for. ````` became ````` says in the part on the session that a `401` ends only the session it was given for. A short ADR records it, since an accepted one says that a `401` signs the device out. `````
- Touches: ````` (`SessionScreenModel.swift`, `SharedSessionScreenModel.swift`, `AppBlockingPauses.swift` and their tests) ````` became ````` (`SessionScreenModel.swift`, `SharedSessionScreenModel.swift`, `SharedScreenModelFactory.swift`, `AppBlockingPauses.swift` and their tests) `````
- Touches: ````` `HttpAuthRepository.kt`, and a new file ````` became ````` `HttpAuthRepository.kt`, the comment of `SyncSocket.kt`, and a new file `````
- Touches: ````` `LiveUpdates.swift`, `mobile/apple/Projects/App/Tests/` ````` became ````` `LiveUpdates.swift`, `NotificationUpkeep.swift`, `Notifications/AppNotifications.swift`, `mobile/apple/Projects/App/Tests/` `````
- Touches: ````` - `mobile/docs/architecture.md`

## Scope ````` became ````` - `mobile/docs/architecture.md`, `docs/adr/`

## Scope `````
- Acceptance criteria: ````` the socket starts again and what a sign-out clears is cleared. ````` became ````` the socket starts again and what a sign-out clears is cleared. Another: a window that learns late of the end of one sign-in removes nothing of the notifications, alarms and unsent settings of a later one. `````
- Acceptance criteria: ````` SwiftLint passes on the changed files. ````` became ````` SwiftLint reports nothing on the changed files that it does not report on the base; `mailView` in `AppScene.swift` is too long there already. `````

## Actor and model

Actor: `claude-delegated-by-david`, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: `claude-opus-5-6`. Date: 2027-01-01.
