# sp-fc1c0692-aaed-4306-a1ae-2b7cadada168 — [shared-spaces-7 06/08] Show a space event's calendar bindings and where the answer goes in the Apple app

Repository-Issue: sp-fc1c0692-aaed-4306-a1ae-2b7cadada168

## Delivered behavior

- **Shared layer**
  - `EventBindingRepository.bindings(eventId)` answers `EventBindings(bindings, privateDetails, writeThrough)`; each `EventBinding` has a role (`SOURCE_OF_TRUTH`, `OBSERVER`, `ATTENDEE`), a state and the member's `userId`. `HttpEventBindingRepository` reads `GET /api/events/<id>/bindings`; an unknown role or state anywhere in the list is `INVALID_DATA`, a 404 is no bindings. `SpaceRoutes` serves `/bindings` (no longer `/binding`).
  - `ItemDetailsState.binding` is replaced by `bindings` (the active bindings, source of truth first, each with role and member from the space's members including former ones), `bindingEnded` (bindings exist but none is an active source of truth) and `responseGoesToCalendar` (the person has an active `attendee` binding). `bindingReadOnly` holds while the event's active source of truth belongs to another member whose `writeThrough` is off. `ItemBindingState` is gone from `ItemDetailsState`.
- **Apple**
  - CoreKit `ItemBinding` has a `role` (`ItemBindingRole`); `ItemDetailsState` carries `bindings`, `bindingEnded` and `responseGoesToCalendar`.
  - The details of a space event show "Synced with <name>'s calendar", "Also in <name>'s calendar" per observer, "<name>'s invitation" per attendee, "No longer syncs with a calendar" for `bindingEnded`, and "Cancelled" and the read-only notice as before. The answer picker adds "Sent with your calendar" when `responseGoesToCalendar`. Copy in `en` and `cs`, keys in `architecture-policy.json` (`appleOnly`), `mobile/docs/architecture.md` updated.
  - `ItemBindingLine` lines are listed by position, because two members can have the same name.

## Decisions and notes

- The unnamed variants (`details.binding.observerUnnamed`, `details.binding.attendeeUnnamed`) exist for a member the space's members list cannot name, like the existing `syncedUnnamed`.
- The repository does not carry a binding's `id`; nothing reads it.
- The read-only line names the source of truth's member.
- The sending of the answer through the calendar is not implemented (a later issue of the epic); this issue only says where it goes.

## Tests

- Shared: `HttpEventBindingRepositoryTest` (a list with all three roles, an empty list, ended and gone members, 404, unknown role/state/mixed lists as `INVALID_DATA`), `ItemDetailsBindingTest` (listing with names and order, ended/no-source cases, `responseGoesToCalendar` table, read-only with the switch off and on, observer of another member's source), `SpaceApiTest` (`/bindings` served).
- Apple tests were updated but not run: `SharedDetailsBindingMappingTests`, `ItemBindingLineTests`.

## Verification

Apple verification is build-only by the owner's decision: the Apple acceptance criteria that ask for test or UI-flow evidence are satisfied by the code and tests written for them and by green `Alldots` builds for the iOS Simulator and macOS; `xcodebuild test`, `sharedAppleTest`, UI flows and Android instrumented tests were NOT RUN (owner decision: Apple build-only).

Ran and passed: `node scripts/architecture.mjs`; `sharedJvmTest`, `:android:app:assembleDebug`, `:android:app:assembleRelease`, `androidUnitTest`, `:android:app:lintDebug`; `swiftlint lint --strict` on the changed Swift files; `tuist install && tuist generate --no-open`; `xcodebuild build -scheme Alldots` for `generic/platform=iOS Simulator` and `platform=macOS,arch=arm64` with `CODE_SIGNING_ALLOWED=NO`.

`detektAll -PdetektAutoFix=false` fails on code this issue does not touch: `ItemViewModelTest.kt` (LargeClass 608/600, line 599 over 120 characters), unchanged on `origin/develop` as well. No finding is in a file of this change. Proposed follow-up: split that test class.
