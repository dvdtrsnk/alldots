---
status: superseded
date: 2026-12-28
area: [mobile]
supersedes: []
superseded-by: 2026-12-28-mobile-the-iphone-and-mac-apps-have-a-production-and-a-dev-variant
---

# The Apple app has a production and a dev variant, chosen when the project is generated

## Context

The owner installs the app from two sources: TestFlight, as the production build, and RoamRun, as the build of the
work in progress. Both used one bundle id, so one replaced the other on the phone, both signed in to the production
backend, and the debug menu of the profile sheet was always there.

## Decision

The Apple app is generated in one of two variants. `TUIST_ALLDOTS_VARIANT=dev tuist generate` makes the dev variant;
anything else makes production, which is the default.

| | production | dev |
|---|---|---|
| bundle id | `app.alldots` | `app.alldots.dev` |
| name and icon | Alldots, `AppIcon.icon` | Alldots Dev, `AppIconDev` |
| backend of a fresh install | `ServerEnvironment.PRODUCTION` | `ServerEnvironment.DEVELOPMENT` |
| debug menu | after seven taps on the version label of the profile sheet, then kept | always |

- The variant reaches the app as `AlldotsVariant` and `AlldotsDefaultServerEnvironment` in the Info.plist. A choice
  made in the debug menu always wins over the build's default, and a preview build keeps its own backend and its
  debug menu.
- The variant changes only identity, presentation and the starting point above. It adds no code path to a feature.
- The bundle id is `app.alldots`, the reverse of the owned domain `alldots.app`. Identifiers that Apple derives from
  it (App Intent identifiers in the bundled shortcuts, Sign in with Apple, the association file, the push topic) follow
  it; opaque strings (defaults keys, task and drag type identifiers) are not renamed. Android and the Kotlin packages
  are unchanged.
- The Mac app is not a variant: it stays the production bundle id.

## Consequences

- Both builds live on one device, each with its own container and keychain.
- Universal links, Sign in with Apple and push work fully only for the production bundle id until the server is given
  the dev one (`APNS_TOPIC`, the association file's app id).
- The bundled shortcuts name `app.alldots`, so in the dev build they act on the production app.
- The `ship-app` skill is the one way to ship the production build and the dev build on the shared backend; no
  workflow does it. A build made for a thread's preview is made by the `preview` skill instead, against the thread's own
  backend. Until that build script sets `TUIST_ALLDOTS_VARIANT=dev` it is a production-variant build with the
  production bundle id, so installing it replaces the TestFlight install on the phone.
