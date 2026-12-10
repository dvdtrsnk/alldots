---
status: accepted
date: 2026-12-10
area: [mobile]
supersedes: []
superseded-by: null
---

# A switch of an app module empties what the mobile apps kept on the device

## Context

[[2026-12-10-a-disabled-app-module-closes-its-databases-to-every-reader]] hides the databases of a disabled app module
on the server and says that the Apple app drops its offline answer cache when it learns of a switch. What a window
holds of those databases is not only that cache: the offline layer of
[[2026-12-07-mobile-a-sync-frame-ends-the-offline-state]] also keeps the text of note pages, and every window keeps
the schema it read in memory. Left as they are, the answers and pages of a just-closed app module show again once the
device is offline, and a screen opened after a switch is built from a schema that still describes the databases as
they were: a database the switch opened is missing, one it closed is still there.

The Settings screen needs the switches themselves, and a person who sees them change on one device expects the other
devices to follow.

## Decision

- **Offline set.** `GET /api/app-modules` joins the offline set listed in
  [[2026-12-07-mobile-a-sync-frame-ends-the-offline-state]], so the Modules page of Settings opens at once from the
  device and reads the server again behind. The rest of that record stands.
- **What a switch is.** The `appModules` frame of the sync socket, which the server publishes to every device of the
  tenant after a change, and a successful `PATCH /api/app-modules` of this window, which does not depend on the socket
  being connected.
- **What a switch drops.** Every answer the offline layer kept, for every account, and every kept note page that holds
  no local text, which is a copy of what the server has. Pages with a local text, the queue of writes waiting for the
  server and the person stay, so nothing the person wrote is lost. A read that went out before the drop is answered to
  its caller and not kept, since it may hold what the drop removed.
- **The schema in memory.** Each switch is counted on the window's `AuthenticatedApi`, and a part that keeps the schema
  stamps its copy with the count before its request goes out and reads again once the count moved, so a read that was
  under way during a switch is not kept either.
- **Order.** The drop comes first: before the offline layer is told that a frame arrived and before any topic is
  raised, and for the `PATCH` before the open screens are told of the write. What a screen reads next comes from the
  server.
- **A switch that no frame told.** The server does not replay frames, so a switch made on another device while this
  device's socket was away drops nothing: the answers of what it closed stay until their requests are read again, when
  the server's `404` or changed answer replaces them, and are served offline until then. Noticing it needs a record of
  the switches kept on the device and a comparison with the server's on every connect; that is not decided here.

## Consequences

- The reads after a switch wait for the server, and the offline set is filled again by the screens and the warm-up.
  The kept text of a note page that was not written on this device is read again too.
- A device that learned of a switch shows nothing of the closed app module offline. A device that did not still shows
  what it kept until the person opens it online.
- A new part that keeps something read from the databases of an app module, on disk or in memory, must follow a switch
  (`AuthenticatedApi.appModulesSwitched` and `AuthenticatedApi.appModuleSwitches`), or it shows a closed app module.
