---
status: accepted
date: 2026-12-12
area: [mobile]
supersedes: []
superseded-by: null
---

# The first list of the app modules after a launch is compared with the list the device kept

## Context

[[2026-12-11-mobile-a-connect-reads-the-app-modules-and-applies-a-switch-no-frame-told]] compares the list a connect reads
with the list the windows of the process loaded, and says that a process with no loaded list only loads the one it
reads: a switch made while the app was not running is not noticed. After a relaunch that follows a switch made on
another device, the answers the device kept of the app module that was switched off are then answered at once, from
disk, until their requests are read again, and the offline layer starts answering them before the first connect has
read the list at all. This record decides both and replaces that one statement; the rest of that record stands.

## Decision

- **The device keeps the list.** With an offline layer, every list that becomes the loaded one (the list a connect
  read, or the answer of the window's own successful `PATCH /api/app-modules`) is also written to the offline
  directory, per account, next to the answers it describes (`<account>/app-modules.json`, `KeptAppModules`). It goes
  with the answers when the session ends.
- **The first list is compared with it.** When a process loads the first list of an account, the list kept on the
  device is read, and when an app module it has on is off in the list read, the switch is applied as for a frame
  (`AuthenticatedApi.appModulesSwitched`, so every kept answer and the pages that hold no local text go), before the list
  becomes the loaded one. An app module that was off and is on drops nothing, and neither does an account that has no
  list kept, such as a first launch. A read that fails changes nothing: the list kept, the answers and the next
  comparison stay as they were, and the first list that is read successfully later is the one compared.
- **A switch no list told leaves the list untrusted.** Applying a switch clears the answers
  (`OfflineStore.clearAnswers`). A frame brings no list, so the answers read after it are under a list nobody read. In the
  same step every list kept is rewritten to say that every app module is on, so the next launch drops the answers of
  every app module the server then holds off, and the list kept is the truth again once a list is read or the window's
  own `PATCH` answers with one. A list is kept as it is only while its stamp is the count of the switches applied (the
  rule of the loaded list itself); a list that a switch overtook is kept as every app module being on.
- **Until the list is loaded, the databases of the app modules are closed.** While no list of the account is loaded in
  the process, the offline layer neither answers a kept answer of a database an app module owns nor falls back to a
  kept copy of one of its items, whether the server answers or not. The read goes to the server, whose own answer
  (`404` for a closed app module) is the answer and removes the kept one. Which databases these are is read from the
  device itself: the kept `GET /api/databases` answers name the owner of each database, and the app modules are the owners
  whose key is the key of an app module. An answer is one of such a database when its request names the database
  (`POST /api/databases/:id/query` and `/facets`) or reads an item of it (`GET /api/items/:id` with `/related` and
  `/page`; the item's database is the `databaseId` of a kept copy of the item). The gate opens when the first list is
  loaded, after the comparison above.

## Alternatives considered

- **Answering from the device for the app modules the kept list has on.** It would keep these databases usable
  offline from the start of a launch, but the kept list says what was true when the device last learned it, and the
  point of the gate is that this may no longer be true. With the gate closed, a device that starts without a
  connection shows nothing of an app module until a list is read.
- **Holding back every kept answer until the list is loaded.** It would need no knowledge of the databases, and it would
  leave a device that starts offline with no collections at all: the answers that list or count databases and the
  databases that belong to no app module would wait for a connection too.
- **Applying the switch for every difference.** An app module that was switched on elsewhere closes nothing: what the
  device kept is a database fewer than the server holds, which the answers read again fix, so it is not dropped.

## Consequences

- A device that starts offline answers nothing of the databases of an app module from what it kept, until a list is
  read. Everything else it kept is answered as before.
- The answers that list or count databases (the schema, the catalog, the overview) are not answers of a database, so
  they are answered at once after a launch and may still name an app module that was switched off, until the first list
  is loaded and drops them. The note pages the device keeps (`OfflinePages`) are not answers of the offline layer and
  are not held back either; the drop removes the ones that hold no local text.
- When no kept catalog names the databases of an app module (the device never read the catalog, or its answers were
  cleared), nothing is held back: the gate knows a database by what the device kept of the catalog.
- A launch after a session in which a frame was received and no list was read afterwards drops the answers once when any
  app module is off, though nothing changed while the app was closed.
- The list kept belongs to one account: a launch signed in as another account compares with nothing.
