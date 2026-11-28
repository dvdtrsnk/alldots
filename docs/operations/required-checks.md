# Required checks

Issue #249. The status check contexts that branch protection requires are a contract: a
pull request can merge only when every one of them has reported success for its head. A
context that is required but never reported leaves every pull request pending forever, so
**renaming or removing a job below is a contract change** — update the branch protection
and this document in the same change.

## Branch model

`develop` is the integration branch every issue targets; `main` holds released versions and
advances only through a `develop -> main` promotion pull request
([rules](../architecture/delivery-and-operations.md#releases)). Both branches
are protected: a pull request is required, required checks are `strict` (the head must be up
to date with the base), the rules apply to administrators too, and force pushes and
deletions are refused.

The deployment epic (#187) proposed retiring `develop` for a trunk-based `main`. On
2026-09-24 the repository owner kept this model instead; #249 completed the gate for it —
the `ci` triggers on both branches, the `promotion-source` check, and this document.

## Contexts required today

<!-- required-checks:start -->
| Context | Produced by | Required on |
| --- | --- | --- |
| `promotion-source` | `ci.yml` — fails a pull request into `main` whose head is not this repository's `develop` | `main` |
| `ci` | `ci.yml` — repository scans, lint, format, build and the web workspace | `develop`, `main` |
| `unit` | `ci.yml` — the backend unit tier | `develop`, `main` |
| `integration` | `ci.yml` — fan-in over the `integration-shard` matrix: the backend integration tier as three vitest shards, each against its own ephemeral PostgreSQL | `develop`, `main` |
| `dependency-check` | `ci.yml` — the module-boundary rules | `develop`, `main` |
| `e2e` | `ci.yml` — the backend e2e scenarios against an ephemeral PostgreSQL | `develop`, `main` |
| `pi-agent-contract` | `ci.yml` — the pinned pi runtime contract suite and the pi import-path check | `develop`, `main` |
| `review` | `code-review.yml` — code-review-bot job: reviews the pull request | `develop`, `main` |
| `code-review` | `code-review.yml` — the code-review bot's own Check Run, the review verdict | `develop`, `main` |
<!-- required-checks:end -->

This table is generated: the source is the `# required-check <context> <branches> - <description>` marker
comment above each job in `ci.yml` and `code-review.yml`. Edit the markers, then run
`node .github/scripts/required-checks.mjs --write`; `ci` fails when the table or
`backend/packages/release/src/requiredChecks.generated.ts` (the jobs the release command demands) is stale.
Branch protection is a GitHub setting the script cannot read, so a new context must also be added to it
by hand.

Every required job in `ci.yml` reports on every pull-request update and runs on every push to
`develop` and `main`, so every commit on either branch carries its required results. On a pull
request the `changes` job (`.github/scripts/changed-areas.mjs`) decides which areas the change
touches: `unit`, the `integration-shard` matrix, `dependency-check`, `e2e`, `pi-agent-contract`
and the backend steps of `ci` run when it touches `backend`, and the web steps of `ci` when it
touches `web`. A job skipped this way reports success, and `integration` passes when its shards
were skipped for a pull request without a backend change. `ci` always runs its repository scans
and fails first when `changes` did not succeed or reported a value other than `true` or
`false`, so a failed detection cannot turn into green skipped jobs; a comparison git cannot make
counts as a change to every area.

The release command checks those per-commit results before it tags a `main` commit
([releases](releases.md)); its list of jobs is the generated
`backend/packages/release/src/requiredChecks.generated.ts`.

## Mobile checks (reported, not required)

| Context          | Runs when `changes` reports | Runs                                                                               | Required on    |
| ---------------- | --------------------------- | ---------------------------------------------------------------------------------- | -------------- |
| `mobile-android` | `android`                   | `mobile/scripts/verify architecture android` on Ubuntu                             | neither branch |
| `mobile-apple`   | `apple`                     | `mobile/scripts/verify architecture shared apple` on an Apple-silicon macOS runner | neither branch |

A change under `mobile/android/` reports `android`, one under `mobile/apple/` reports `apple`, and
any other change under `mobile/` (shared Kotlin, the Gradle build, scripts, docs) reports both,
except a change to a `review-rules/` directory, which reports neither.

Both jobs omit device flags: the shared iOS simulator tests, Android instrumented tests,
Swift simulator tests and XCUITest execution report NOT RUN. Apple UI tests still compile.
A failure uploads `mobile/build/verify/`. The `changes` job decides both jobs on pull requests
and pushes alike: it compares a pull request with its merge base and a push with its `before`
commit; an initial push, which has no `before` commit to compare with, runs both. Both jobs restore the Gradle User Home with
`gradle/actions/setup-gradle` and its `basic` cache provider. These jobs are not added to branch
protection or the release command's required checks.

## Why there is no separate "is this head up to date" check

Branch protection's `strict` mode already refuses to merge a head that is not up to date with
the base, so two pull requests racing to merge need no extra CI job: the loser updates its branch
(the `finish` skill) and its checks run again.

## Owner-controlled review pause

The owner can pause automated code review in
[`.github/review-policy.json`](../../.github/review-policy.json) (for example when provider quota
is exhausted). `review` and `code-review` stay required. Actions completes `review`
and publishes an explicitly labelled **neutral** `code-review` result; this is a
waiver, not a successful bot verdict. Builds, tests and conversation resolution are
still enforced. While the pause is on, the author's own review of the diff is the review.

To restore: set `enabled` to `true` and update `reason` in the policy, then commit
and merge. Update open PR branches onto the restored base (including its enabled policy), then
refresh review checks with a push or a Code Review dispatch. Actions reads the PR
head policy, so dispatching an old branch that still has enabled=false keeps the
pause. A previous neutral result is not a new review. Missing or malformed policy fails closed. No branch-protection edits or
provider-account changes are needed. See
[decision](../architecture/delivery-and-operations.md#owner-controlled-review-pause).
