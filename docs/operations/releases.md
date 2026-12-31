# Releases

Issue #189. The monorepo has one version, a `vMAJOR.MINOR.PATCH` git tag on `main`
([rules](../architecture/delivery-and-operations.md#releases)). No package carries a
version of its own; every `package.json` keeps the `0.0.0` placeholder.

## Tagging a release

Production is released only on the owner's explicit instruction; trials belong on dev or a preview.

From a checkout whose `origin` is the GitHub repository, with `gh` authenticated and allowed to
push tags:

```sh
cd backend
pnpm install --frozen-lockfile
pnpm --filter @alldots/release run release-tag v1.2.3 <full-sha-of-main-head>
```

The command tags the commit only when all of these hold, and otherwise exits with code 2 and
the reason, having created nothing:

| Rule                                                          | Refused example                                   |
| ------------------------------------------------------------- | ------------------------------------------------- |
| The tag is `vMAJOR.MINOR.PATCH`, no leading zeros, no suffix  | `1.2.3`, `v1.2`, `v01.2.3`, `v1.2.3-rc.1`         |
| The target is a full 40-character commit SHA                  | `main`, an abbreviated SHA                        |
| `main` is protected and its current head is exactly that SHA  | an older `main` commit, a `develop` commit        |
| The tag does not exist on the remote                          | re-running `v1.2.3` after it was pushed           |
| No other release tag already points at that SHA               | tagging an already released commit as `v1.2.4`    |
| Every push-triggered `ci.yml` job succeeded on that exact SHA | a failed, cancelled, still running or missing job |

The jobs checked are `promotion-source`, `ci`, `unit`, `integration`, `dependency-check`,
`e2e` and `pi-agent-contract` — the jobs of [`ci.yml`](required-checks.md) that run on a push to
`main`. Only check runs created by GitHub Actions count, and when a job was re-run only its
newest run does. `review` and `code-review` run on pull requests only; they gated the promotion
pull request whose merge produced the commit.

`main`'s head is read again just before the tag is created, and the tag is pushed without
force, so a commit that stopped being the head or a tag that appeared meanwhile is still
refused. Exit code 1 means the command could not finish (git, `gh` or the network failed) —
read its error; nothing is released unless the push itself succeeded.

Pushing a tag publishes its GitHub Release with generated notes
([`release.yml`](../../.github/workflows/release.yml)) and deploys it to production
([`deploy-production.yml`](../../.github/workflows/deploy-production.yml)). Rolling back to the
previous release is a re-run of that workflow on the previous tag
(`gh workflow run deploy-production.yml --ref <tag>`); when it is safe is in
[migrations.md](migrations.md#rollback).

## Deployment workflows

| Workflow                                                                   | Runs on                                                   | Environment   | Deploys to                    |
| -------------------------------------------------------------------------- | --------------------------------------------------------- | ------------- | ----------------------------- |
| [`deploy-development.yml`](../../.github/workflows/deploy-development.yml) | every push to `develop`, or a manual dispatch on it       | `development` | `https://api-dev.alldots.app` |
| [`deploy-production.yml`](../../.github/workflows/deploy-production.yml)   | a pushed `v*.*.*` tag, or a manual dispatch on such a tag | `production`  | `https://api.alldots.app`     |
| [`release-mobile.yml`](../../.github/workflows/release-mobile.yml)         | a manual dispatch for `android` or `apple`                | none          | nothing yet (placeholder)     |

Both deploy workflows run `deploy/docker/ship.sh` with their environment's
`DEPLOY_SSH_PRIVATE_KEY` and fail unless the host reports the deployed label and `/healthz`
answers 200 ([deploy/docker/README.md](../../deploy/docker/README.md)). The `development`
environment's secrets are available only to `develop`, the `production` environment's only to
`v*.*.*` tags, and the production workflow also refuses a tag that is not annotated or not on
`main`. Mobile builds carry their own identifiers
(`mobile/gradle/project.properties`). The production builds of the iOS app and of the Mac app (both `app.alldots`) go to TestFlight; the
dev builds (`app.alldots.dev`) are installed over RoamRun on the iPhone and from a zip on the Mac, all through the `ship-app` skill
(`.claude/skills/ship-app/SKILL.md`), by hand and not from a workflow. RoamRun carries only the dev variant.
