---
status: superseded
date: 2026-11-28
area: [mobile, cross-cutting]
supersedes: [2026-11-24-mobile-verification-follows-the-android-and-apple-areas]
superseded-by: 2026-11-29-mobile-pipeline-runs-on-the-mac-mini-only
---

# Full pipelines run in CI only; mobile device tests stay local

## Context

[[2026-11-24-mobile-verification-follows-the-android-and-apple-areas]] let CI and Relay's
`verify-mobile` step run the mobile pipelines for the areas a change touches. Relay, the issue
worker that ran the backend, web and mobile pipelines again after its own implementation, review
and rebase rounds, is no longer used. Every pull request then paid for the same pipeline up to
three times: in the author's checkout, in Relay and in CI.

## Decision

- CI is the one place the full `verify` pipelines run, for the areas a change touches, decided by
  `.github/scripts/changed-areas.mjs`. The area rules of the previous decision are unchanged:
  `android` and `apple` changes select `mobile-android` and `mobile-apple`, any other change under
  `mobile/` selects both, a `review-rules/` directory selects neither, and a comparison git cannot
  make counts as a change to both.
- An author runs only the checks that cover what the change touched (lint and format for the
  workspace, the test files that cover the change) before pushing. The full backend, web and
  mobile `verify` are not repeated locally.
- Devices stay local. CI reserves none, so its device steps report NOT RUN. A change that touches
  mobile runs `mobile/scripts/verify` with a reserved iOS simulator and Android emulator before
  the pull request is merged, and the pull request states each step as PASS, FAIL or NOT RUN.
- `mobile-android` and `mobile-apple` remain reported, not required.

## Consequences

A pull request costs one full pipeline run per head instead of three. A defect that only the full
pipeline finds is found in CI, one round trip later than a local `verify` would find it. Device
steps remain the author's responsibility, because no CI job can run them.
