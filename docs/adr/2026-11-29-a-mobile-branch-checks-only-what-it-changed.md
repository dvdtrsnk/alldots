---
status: accepted
date: 2026-11-29
area: [mobile, cross-cutting]
supersedes: [2026-11-29-mobile-pipeline-runs-on-the-mac-mini-only]
superseded-by: null
---

# A mobile branch checks only what it changed

## Context

[[2026-11-29-mobile-pipeline-runs-on-the-mac-mini-only]] moved the mobile pipeline out of CI and
had a branch run `mobile/scripts/verify` for the areas it touches. An area is an app: any Swift
change ran every Apple build (Debug and Release for the iOS Simulator, an iOS device and macOS),
every Apple test bundle on macOS and the iOS simulator, and the UI tests. A change to one screen
waited over half an hour, and a macOS test host that never connects held one branch for 88
minutes.

## Decision

- A branch that touches `mobile/` runs `mobile/scripts/check-changed.mjs` once, on the Mac mini,
  with reserved devices, before its pull request opens. It runs the architecture rules, the tests
  of the changed modules, the builds those modules can break (the iOS Simulator build, the
  Android lint, a macOS build only for a changed platform conditional), SwiftLint on the changed
  Swift files and the UI tests when a feature's or the app's sources changed.
- A change to the build itself (Gradle, Tuist manifests, `mobile/scripts/`, the lint
  configuration) cannot be narrowed and runs `scripts/verify` with every step.
- Every command of the check stops after a time limit and fails, so a hung runner never holds it.
- No CI job runs the mobile pipeline; the pull request states each command as PASS, FAIL or NOT
  RUN.

## Consequences

A screen change costs minutes. A defect only a Release build, an iOS device build or another
module's tests would find is found when a branch next changes the build or that module, or when
someone runs `scripts/verify` on purpose. The macOS tests run only through `scripts/verify`.
