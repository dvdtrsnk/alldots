---
status: superseded
date: 2026-11-29
area: [mobile, cross-cutting]
supersedes: [2026-11-28-pipelines-run-in-ci-only-and-mobile-devices-stay-local]
superseded-by: 2026-11-29-a-mobile-branch-checks-only-what-it-changed
---

# The mobile pipeline runs on the Mac mini only

## Context

[[2026-11-28-pipelines-run-in-ci-only-and-mobile-devices-stay-local]] made CI the one place the
full pipelines run, with `mobile-android` and `mobile-apple` reported but not required, and left
the device steps to a local run. A branch that touches `mobile/` therefore paid for the mobile
pipeline twice: once on the Mac mini with devices, which only it can run, and again on GitHub's
runners without them. The Apple job occupies a macOS runner for close to an hour and does not
gate the merge, so its result arrives after the decision it could inform.

## Decision

- No CI job runs `mobile/scripts/verify`. `.github/scripts/changed-areas.mjs` still reports the
  `android` and `apple` areas.
- A branch that touches `mobile/` runs `mobile/scripts/verify` once on the Mac mini, with a
  reserved iOS simulator and Android emulator, before its pull request opens, and the pull request
  states each step as PASS, FAIL or NOT RUN with a reason.
- The backend and web pipelines are unchanged: they run in CI only, for the areas a change touches.

## Consequences

A mobile change costs one full pipeline run, the one that includes the devices. Nothing in CI
catches a mobile defect a branch was pushed with, so the local run is the only gate; a step that
cannot run on the Mac mini is stated as NOT RUN in the pull request rather than left to CI.
