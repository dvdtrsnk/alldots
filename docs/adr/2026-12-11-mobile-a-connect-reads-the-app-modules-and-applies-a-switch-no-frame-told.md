---
status: accepted
date: 2026-12-11
area: [mobile]
supersedes: []
superseded-by: null
---

# A connect of the sync socket reads the app modules and applies a switch that no frame told

## Context

[[2026-12-10-mobile-a-switch-of-an-app-module-empties-what-the-device-kept]] drops what the device kept of the
databases an app module closes or reopens when the device learns of a switch: from the `appModules` frame of the sync
socket, or from its own successful `PATCH /api/app-modules`. It leaves open the switch that no frame told. The server
does not replay frames, so a switch made on another device while this device's socket was away left the answers of the
databases it closed on the device, served as before when offline, until their requests were read again. That record
names what noticing it takes, a comparison with the server's list on every connect, and does not decide it. This record
decides it and replaces that one paragraph; the rest of that record stands.

## Decision

- **A connect reads the list.** Before the offline layer is told of a connect of the sync socket, the socket reads
  `GET /api/app-modules` from the server itself, past the answer the offline layer keeps for that route. A window that
  comes back to the foreground starts its stopped socket again, so that is a connect too; the shared layer has no other
  foreground signal and needs none.
- **A loaded list per window.** The window's `AuthenticatedApi` holds, in memory, the list it last learned: the list of
  the last connect, or the answer of its own successful `PATCH`. The first connect of a window has nothing to compare
  with and only loads the list: a switch made while the app was not running is still not noticed by it.
- **A list that differs is a switch.** It is applied as a frame is applied (`AuthenticatedApi.appModulesSwitched`: every
  kept answer and the pages that hold no local text go, and the switch is counted), before the offline layer is told of
  the connect, so what the windows then read comes from the server.
- **The loaded list is trusted only while no switch was applied since.** It is stamped with the count of the switches
  applied (`AuthenticatedApi.appModuleSwitches`, which the windows of a process share through the offline layer). A list
  whose stamp is older, because a frame or another window applied a switch after it was loaded, no longer says what the
  kept data reflects (the server may have switched back meanwhile), so the next connect applies a switch even when the
  lists are equal. That costs one more drop after a frame, in return for not missing a switch that was undone.
- **A read that fails changes nothing.** An answer that is an error, no answer or a body that is no list keeps the
  loaded list and drops nothing; the next connect reads again against the same list.

## Alternatives considered

- **A fingerprint of the switches kept on the device per account.** It would also notice a switch made while the app was
  not running, but it adds a persisted record, its removal on sign-out and its versioning. The in-memory list covers the
  gap this record exists for, a socket that drops and comes back, and is cheaper to change.
- **Reading the list only on a reconnect after a drop.** The first connect would then not load the list, and the
  reconnect would have nothing to compare with. Every connect reads it once: one small `GET` next to the schema read the
  socket already makes.

## Consequences

- Every connect makes one more request, and the offline layer is told of the connect after it, so a slow or failing read
  delays that by its own time, the client's request timeout at most.
- A device that was offline, or whose socket was away, shows nothing of an app module that was closed meanwhile as soon
  as its socket connects again, not only once the person opens the screen online.
- Offline the device cannot know of the switch, and serves what it kept.
