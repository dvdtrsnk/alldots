---
schemaVersion: 1
id: "sp-fbd2323e-2ba7-4f8b-af8c-ab6149d909bf"
title: "[app-modules-gaps 05/05] Leave a disabled app module out of system health and the project-id routes"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-4db92567-573a-40be-b522-41df8fce620e"
assignees: []
milestone: null
createdAt: "2026-12-11T17:28:08.929Z"
updatedAt: "2026-12-11T19:41:56.407Z"
closedAt: "2026-12-11T19:41:56.407Z"
source: null
approval: {"specSha256":"aab06a0f3ac57e125cde71f19a91dedf1d7fe95f2eb5358ad18e1e1a18fbbc45","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-11T17:28:14.549Z"}
resolution: {"pullRequests":[],"commit":"66c24194027f11ed6921f502d100b9af682a7c6e","at":"2026-12-11T19:41:56.407Z"}
---
**Blocked by:** none

## Context

The shared mobile layer loads the app modules with the session and refreshes them on the `appModules` realtime frame
(`mobile/shared`, `SyncFrame.AppModulesChanged`, `HttpAppModulesRepository`). The handover of the shared-layer issue
records a known limit: a switch made while the socket was away is not seen, so the offline cache (`OfflineLayer.kt`)
is not dropped until the next `AppModulesChanged` frame or a relaunch, and an app module disabled in that time stays
visible on the device. There is no re-fetch of the module list when the socket reconnects.

## Task

1. When the realtime connection is established again after having been lost (and when the app returns to the
   foreground, if the shared layer already has such a signal), the shared layer re-fetches the app module list. If a
   module's enabled state differs from the loaded one, it applies the change exactly as it does for an
   `AppModulesChanged` frame, including dropping the offline cache entries of that module's databases.
2. A re-fetch that fails keeps the loaded state and does not drop any cache.

## Touches

- mobile/shared/data and mobile/shared/domain (the app modules repository and its reconnect trigger)
- mobile/shared/presentation if the reconnect signal is exposed there
- tests next to each changed class (`commonTest`)

## Scope

### In scope

- The reconnect re-fetch in the shared Kotlin layer.

### Out of scope

- Any change in the Apple, Android or web UI; the backend; Transcripts.

## Acceptance criteria

- A test that disables an app module on the fake server while the socket is down shows, after the reconnect, the
  module as disabled and its cache entries dropped, without any frame.
- A failing re-fetch leaves the loaded state and the cache unchanged.
- `mobile/scripts/check-changed.mjs` passes on a reserved iOS simulator for the changed modules.
