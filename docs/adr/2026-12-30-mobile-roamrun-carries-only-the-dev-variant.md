---
status: accepted
date: 2026-12-30
area: [mobile]
supersedes: []
superseded-by: null
---

# RoamRun carries only the dev variant of the app

## Context

The owner keeps the production app from TestFlight on the phone and uses it with real data. A RoamRun build is work in
progress. A build of the production variant has the production bundle id, so installing it replaces the TestFlight
install and continues with its data container.

## Decision

Every build published over RoamRun is the dev variant (`app.alldots.dev`, `TUIST_ALLDOTS_VARIANT=dev`): the preview
build of a thread and the `ship-app dev` build alike. A build script that publishes over RoamRun generates the dev
variant and refuses an archive of any other. The production apps reach devices only through TestFlight. A Mac build
handed over for trying out is the dev variant too.

A preview build whose backend does not answer goes back to the development deployment, not to production.

## Consequences

- A preview build and the `ship-app dev` build share one bundle id, so the one installed last replaces the other, and
  both are numbered in one RoamRun sequence.
- RoamRun keeps five builds per app. The preview build script restores and keeps up to twenty; `ship-app dev` does not,
  so publishing with it can remove older preview builds from the page.
- The production backend stays selectable by hand in the debug menu of a dev build.
