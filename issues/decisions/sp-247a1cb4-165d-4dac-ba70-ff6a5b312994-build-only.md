# How the texts of the Apple app are checked

Issue `sp-247a1cb4-165d-4dac-ba70-ff6a5b312994` ([shared-spaces-10 40/40]).

## Question

Its last criterion asked for `mobile/scripts/check-changed.mjs` on reserved devices. That runs Apple tests and UI flows, which the owner's decision "Apple verification is build-only" of 2026-12-21 (`issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md`) leaves out for the rest of the program. Which of them holds?

## Options considered

- *Keep the criterion.* Rejected: a planning issue must not write Apple test criteria, and a missing result must not hold an issue open.
- *Drop the check.* Rejected: a broken catalog breaks the build of both apps, and the owner's decision asks for the builds.
- *The build-only checks, by their commands.* Chosen.

## Decision

The criterion names the checks of the owner's decision, read as decided after #2355: `Alldots` for the iOS Simulator and `AlldotsMac` for macOS. SwiftLint has no changed file, and no Gradle task is asked for, since no Kotlin changes.

## Reason

The owner's decision comes first. `node mobile/scripts/architecture.mjs` is also the check that every key of a catalog has an English and a Czech value, so what the criterion says about a new test stays true.

## Exact changes

In `issues/items/sp-247a1cb4-165d-4dac-ba70-ff6a5b312994.md` the last of the Acceptance criteria:

> `mobile/scripts/check-changed.mjs` passes on devices reserved through `bb device-lab`, its commands recorded in the pull request. No new test: a text is no behavior, and the check of the catalogs already asks for a Czech value of every key.

becomes:

> The pull request records the build-only checks of the owner's decision with every command PASS: `node mobile/scripts/architecture.mjs`, `tuist install`, `tuist generate --no-open`, and `xcodebuild build` with `CODE_SIGNING_ALLOWED=NO` of the scheme `Alldots` for the iOS Simulator and of the scheme `AlldotsMac` for macOS. SwiftLint has nothing to check, as no Swift file changes. Apple tests and UI flows are listed as "NOT RUN (owner decision: Apple build-only)". No new test: a text is no behavior, and the check of the catalogs already asks for a Czech value of every key.

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-25
