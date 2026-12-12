---
status: superseded
date: 2026-12-11
area: [mobile]
supersedes: []
superseded-by: 2026-12-12-mobile-the-first-load-after-a-launch-compares-with-the-list-the-device-kept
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
  `GET /api/app-modules` from the server itself, past the answer the offline layer keeps for that route, and waits for
  it for 5 seconds at most: a read that is not answered in time is a failed read. A window that comes back to the
  foreground starts its stopped socket again, so that is a connect too; the shared layer has no other foreground
  signal and needs none.
- **A loaded list per process.** The list the windows last learned is kept in memory, per account, in the offline
  store next to the count of the applied switches: the list of the last connect that read it, or the answer of a
  window's own successful `PATCH`. It is the process's and not a window's, because the count it is stamped with is the
  process's: with a list per window, the switch one window applied makes the list of every other window stale, and two
  windows would apply a switch for each other at every connect for as long as the process runs. A window without an
  offline layer keeps its own list and counts for itself. A process that has no list, because it has only just started
  or because no read of the list has succeeded in it yet, has nothing to compare with and only loads the list it reads:
  a switch made while the app was not running, or between a connect whose read failed and the next one, is still not
  noticed.
- **A list that differs is a switch.** It is applied as a frame is applied (`AuthenticatedApi.appModulesSwitched`: every
  kept answer and the pages that hold no local text go, and the switch is counted), before the offline layer is told of
  the connect, so what the windows then read comes from the server.
- **The loaded list is trusted only while no switch was applied since.** It is stamped with the count of the switches
  applied (`AuthenticatedApi.appModuleSwitches`). A list whose stamp is older than the count, because a frame or
  another window applied a switch after it was loaded, no longer says what the kept data reflects (the server may have
  switched back meanwhile), so the next connect applies a switch even when the lists are equal. That costs one more drop
  after a frame, in return for not missing a switch that was undone.
- **A list read is stamped with the count its request went out under.** A switch applied while the request was under
  way, by a frame, the window's own `PATCH` or another window, may be one the list was read before. When the read's own
  switch is the only one applied since the request went out the list takes the count after it; otherwise it keeps the
  older stamp, which nothing trusts. A list is stored only when none stamped higher is loaded, so a read that was
  overtaken by a `PATCH` answer never replaces it.
- **A read that fails changes nothing.** An answer that is an error, no answer or a body that is no list keeps the
  loaded list and drops nothing; the next connect reads again against the same list.

## Alternatives considered

- **A fingerprint of the switches kept on the device per account.** It would also notice a switch made while the app was
  not running, or between a failed first read and the next, but it adds a persisted record, its removal on sign-out and
  its versioning. The in-memory list covers the gap this record exists for, a socket that drops and comes back, and is
  cheaper to change.
- **The answer the offline layer kept for `GET /api/app-modules` as the baseline of a process that has no list.** Only
  the settings screen reads that route through the offline layer (the warm-up does not), so the answer exists only when
  that screen was opened since the last switch was applied, and a read of that screen replaces it without applying a
  switch, so it can hide a switch as well as reveal one. It would close the gap only sometimes and make the rule harder
  to state.
- **A loaded list per window.** Rejected for the reason in the decision: windows that share the count must share the
  list.
- **Reading the list only on a reconnect after a drop.** The first connect would then not load the list, and the
  reconnect would have nothing to compare with. Every connect reads it once: one small `GET` next to the schema read the
  socket already makes.

## Consequences

- Every connect makes one more request, and the offline layer is told of the connect after it, so a slow or failing read
  delays that by its own time, 5 seconds at most.
- A device whose socket connected earlier in this process and whose list was read then shows nothing of an app module
  that was closed meanwhile as soon as its socket connects again, not only once the person opens the screen online. The
  first connect that reads the list in a process only loads it, so a switch made while the app was not running, while
  the device was offline from the start of the process, or between a connect whose read failed and the next one, is not
  noticed by that connect.
- Offline the device cannot know of the switch, and serves what it kept.
