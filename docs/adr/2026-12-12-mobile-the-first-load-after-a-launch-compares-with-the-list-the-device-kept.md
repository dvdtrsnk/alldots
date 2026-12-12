---
status: accepted
date: 2026-12-12
area: [mobile]
supersedes: [2026-12-11-mobile-a-connect-reads-the-app-modules-and-applies-a-switch-no-frame-told]
superseded-by: null
---

# The first list of the app modules after a launch is compared with the list the device kept

## Context

[[2026-12-11-mobile-a-connect-reads-the-app-modules-and-applies-a-switch-no-frame-told]] compares the list a connect reads
with the list the windows of the process loaded, and decides that a process with no loaded list only loads the one it
reads: a switch made while the app was not running is not noticed. It rejects a record of the switches kept on the device
as too heavy for the gap it closes. After a relaunch that follows a switch made on another device the gap is the one the
person sees: the answers the device kept of the app module that was switched off are answered at once, from disk, until
their requests are read again, and the offline layer starts answering them before the first connect has read the list at
all. This record reverses that decision and the rejection, and so supersedes the earlier record; what of it still stands
is restated here.

## Decision

- **A connect reads the list.** Before the offline layer is told of a connect of the sync socket, the socket reads
  `GET /api/app-modules` from the server itself, past the answer the offline layer keeps for that route, and waits for
  it for 5 seconds at most: a read that is not answered in time is a failed read. A window that comes back to the
  foreground starts its stopped socket again, so that is a connect too.
- **A loaded list per process.** The list the windows last learned is kept in memory, per account, in the offline store
  next to the count of the applied switches: the list of the last connect that read it, or the answer of a window's own
  successful `PATCH`. It is the process's and not a window's, because the count it is stamped with is the process's. A
  window without an offline layer keeps its own list and counts for itself.
- **A list that differs is a switch.** It is applied as a frame is applied (`AuthenticatedApi.appModulesSwitched`: every
  kept answer and the pages that hold no local text go, and the switch is counted), before the offline layer is told of
  the connect, so what the windows then read comes from the server.
- **The loaded list is trusted only while no switch was applied since.** It is stamped with the count of the switches
  applied (`AuthenticatedApi.appModuleSwitches`). A list whose stamp is older than the count, because a frame or another
  window applied a switch after it was loaded, is not trusted, so the next connect applies a switch even when the lists
  are equal. A list read is stamped with the count its request went out under, or with the count after its own apply when
  that apply is the only switch since. A list is stored only when none stamped higher is loaded.
- **A read that fails changes nothing.** An answer that is an error, no answer or a body that is no list keeps the loaded
  list and drops nothing; the next connect reads again.
- **The device keeps the list.** With an offline layer, every list that becomes the loaded one (the list a connect
  read, or the answer of the window's own successful `PATCH /api/app-modules`) is also written to the offline
  directory, per account, next to the answers it describes (`<account>/app-modules.json`, `KeptAppModules`). It goes
  with the answers when the session ends, and it is written even when the window that read it ends meanwhile.
- **The first list is compared with it.** When a process loads the first list of an account, the list kept on the
  device is read, and when an app module it has on is off in the list read, the switch is applied as for a frame, before
  the list becomes the loaded one. An app module that was off and is on drops nothing, and neither does an account that
  has no list kept, such as a first launch. A read that fails changes nothing: the list kept, the answers and the next
  comparison stay as they were, and the first list that is read successfully later is the one compared.
- **A switch no list told leaves the list untrusted until one is read.** Applying a switch clears the answers
  (`OfflineStore.clearAnswers`). A frame brings no list, so the answers read after it are under a list nobody read. In the
  same step every list kept is rewritten to say that every app module is on, so the next launch drops the answers of
  every app module the server then holds off, and the list kept is the truth again once a list is read or the window's
  own `PATCH` answers with one. This is done where the answers are cleared, and not by the frame alone, so that the
  own `PATCH` and a connect, which write the list a moment later, never leave the old list beside answers read in
  between. A list is kept as it is only while its stamp is the count of the switches applied; a list that a switch
  overtook is kept as every app module being on.
- **A frame is followed by a read of the list.** The server sends the frame of a switch to every socket of the tenant,
  the socket of the window that made the switch included, and nothing tells the window which frame is its own echo.
  The socket applies the switch of a frame and then reads the list (`LoadedAppModules.switchedByFrame`, the read of a
  connect, with the same bound), before it tells the windows. The read applies the switch once more, because the
  answers read between the frame and the read are under a list nobody read, and keeps the list it read. Without it every
  switch would leave the list kept as every app module being on, as the echo of the window's own `PATCH` comes after the
  list that `PATCH` answered with, and the next launch, with nothing changed while the app was closed, would drop every
  kept answer of the account. A read that fails leaves the list untrusted, as above.
- **A first list that could not be read is read again.** The connect reads the list once, and a read that fails or
  stalls would otherwise leave the databases of every app module closed to the offline layer for the life of the
  socket, although the device is online and the app modules are on. While the socket is up and no list of the account
  is loaded, it reads the list again, waiting as it does before a reconnect (from 1 second, doubling to 30 seconds,
  jittered) and with the bound of a connect's read. When a read loads the list, the windows are told as for a frame
  (every kept answer turns stale and every topic is raised), because what was held back is answered now. It stops when
  the list is loaded, by it or by anything else, when nobody is signed in, and with the socket.
- **Until the list is loaded, the databases of the app modules are closed.** While no list of the account is loaded in
  the process the offline layer treats every app module as off, the way the server answers for one that is. Before it
  reads a kept answer it takes a gate that stays closed for that read even when the list is loaded meanwhile
  (`UnloadedAppModules`, `ClosedDatabases`):
  - A kept answer that belongs to a database an app module owns is not answered, and a kept copy of one of its items is
    not used when the item's own read gets no answer, whether the server answers or not. The read goes to the server,
    whose own answer (`404` for a closed app module) is the answer and removes the kept one. An answer belongs to such
    a database when its request names it (`POST /api/databases/:id/query` and `/facets`) or reads an item of it
    (`GET /api/items/:id` with `/related` and `/page`); the item's database is the `databaseId` of the item's own answer
    or of a kept copy of it, and an item whose database is not known is held back.
  - Every other kept answer is answered without what names such a database: an element of an array that names it by
    `databaseId`, `targetDatabaseId` (of a relation property, also inside its `config`), `databaseKey` or
    `ownerModuleId` is left out. That is how the server's answer for an app module that is off differs from the one
    kept: the catalog, the schema and its relation properties, the overview, the relation targets of an item, a query
    or a copy, and the related collections. The device still starts offline with every collection that is not of an app
    module.
  - The databases an app module owns are those a catalog page (`GET /api/databases`) gave an app module's key as their
    owner, by id and by key. The device keeps what it learned from every catalog page it keeps
    (`<account>/app-module-databases.json`), only ever adding to it, because the server's own catalog stops naming them
    when the app module is switched off, and that answer, read before the first list, would otherwise make the gate
    forget them. A clear of the answers leaves it.
  - The note pages the device keeps (`OfflinePages`, one file per item id) take the same gate. The server's copy of the
    page of an item whose newest kept whole copy is in a database an app module owns is not answered, and the read goes
    to the server alone. A page that holds a local text is what the person wrote and the server does not have, so it
    is answered, as the first list's drop leaves it. An item that no kept answer places, such as one the device made and
    the server has not answered for, is not held back here: its page may be the person's only copy.
  The gate opens when the first list is loaded, after the comparison above. What a window keeps in memory of an answer
  it read while the gate was closed is therefore read again once it opens, whether or not the first list switched
  anything: `HttpCollectionReads` stamps its schema with whether the list was loaded when the request went out
  (`LoadedAppModules.isLoaded`, taken before the request), and a copy read while it was not is stale as soon as
  it is. A first list that changes no switch moves no count (`AuthenticatedApi.appModuleSwitches`) to tell the copy by,
  and without this rule the schema of the window would lack an app module that is on for the rest of the process.

## Alternatives considered

- **A loaded list per window.** Rejected: windows that share the count must share the list.
- **The answer the offline layer kept for `GET /api/app-modules` as the baseline of a process that has no list.** Only
  the settings screen reads that route through the offline layer, so the answer exists only when that screen was opened
  since the last switch was applied, and a read of that screen replaces it without applying a switch, so it can hide a
  switch as well as reveal one.
- **Reading the list only on a reconnect after a drop.** The first connect would then not load the list, and the
  reconnect would have nothing to compare with.
- **Answering from the device for the app modules the kept list has on.** It would keep these databases usable
  offline from the start of a launch, but the kept list says what was true when the device last learned it, and the
  point of the gate is that this may no longer be true. With the gate closed, a device that starts without a
  connection shows nothing of an app module until a list is read.
- **Holding back every kept answer until the list is loaded, or every one that names a database an app module owns.** It
  would need no knowledge of the shapes, and it would leave a device that starts offline with no collections at all
  whenever an app module is on: the catalog, the schema and the overview name every database. Leaving out what names
  one keeps the rest.
- **Applying the switch for every difference.** An app module that was switched on elsewhere closes nothing: what the
  device kept is a database fewer than the server holds, which the answers read again fix, so it is not dropped.
- **Not keeping the schema in memory while the list is not loaded.** It would need no stamp, but every read that
  decodes an item or opens a collection would then read the schema through the offline layer again, and the layer
  would parse the kept answer to leave the closed databases out of it each time, for as long as a device that starts
  offline stays without a list. Reading it again once, when the list is loaded, costs one read.
- **Reading the list again from the offline layer when it finds the gate closed.** A read of any screen would then
  start a request for the list, with no bound on how many do at once and no backoff; the socket already owns the
  reads of the list and its reconnects.
- **Finding the databases of the app modules in the kept catalog when the gate needs them.** The server's catalog for
  an app module that is off omits its databases and replaces the kept one as soon as a screen reads it, so the gate
  would fail open for the databases it exists for.

## Consequences

- Every connect and every frame of a switch makes one more request, and the offline layer is told of it after the
  request, so a slow or failing read delays that by its own time, 5 seconds at most. Offline the device cannot know of a
  switch, and serves what it kept. While no list is loaded and the socket is up, the socket makes one more request at
  most every 30 seconds until one succeeds, which is as often as it reconnects against a server that is down.
- A device that starts offline answers nothing of the databases of an app module from what it kept, until a list is
  read, and its catalog, schema and overview show none of them. Everything else it kept is answered as before, with
  one exception: the related collections and the note text (`/related`, `/page`) of an item that no kept answer places
  in a database are held back too while the device knows a database an app module owns, because the item may be in
  one. An item of Tasks or Events whose whole copy fell out of the kept answers, or that the device saw only in a
  calendar entry, is therefore not answered for these two reads until a list is read.
- What the gate cannot see stays: an answer that carries the content of an app module's item without naming its database
  (a count, a title copied into another database's answer), the note page of an item that no kept answer places, a page
  that holds a local text, and a database that no catalog the device read ever named as an app module's. Such an answer
  is returned until the first list drops it, and the drop removes the pages that hold no local text.
- A launch after a session in which a frame was received and the list could not be read after it drops the answers once
  when any app module is off, though nothing changed while the app was closed.
- A failed write of the file that keeps the list leaves the file as it was, like every other write of the offline
  store, so a launch after it compares with an older list.
- The list kept belongs to one account: a launch signed in as another account compares with nothing.
