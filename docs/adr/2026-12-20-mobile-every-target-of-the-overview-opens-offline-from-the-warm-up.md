---
status: accepted
date: 2026-12-20
area: [mobile]
supersedes: []
superseded-by: null
---

# Every target of the Overview opens offline from what the warm-up read ahead

## Context

[[2026-12-16-mobile-a-change-makes-stale-only-the-kept-answers-it-can-affect]] has the warm-up read the offline set
ahead of the screens, and [[2026-11-23-mobile-keeps-the-answers-of-the-offline-set]] keeps a collection only once it
was opened, and leaves mail and the recordings online only. Without a connection, a row of the Overview then opened a
page that failed, or none at all: the collections showed the server could not be reached, the Recordings and Finance
rows were missing, the pinned projects opened without their notes, and the databases of the app modules were hidden
because the list of the app modules cannot be read before the sync socket connects.

The owner wants every page the Overview leads to open at once from what the device keeps, without a spinner, an error
or a layout that moves after it was shown.

## Decision

This adds to [[2026-12-16-mobile-a-change-makes-stale-only-the-kept-answers-it-can-affect]]; what it does not name
stands.

- **The warm-up reads the targets of the Overview.** Besides what it read, it reads, with the requests the screens
  send, the first page of every collection the overview lists (`CollectionDatabase.openingQuery`, the query a
  collection opens with; for the Projects database, which nests, the whole list and the project context), the detail,
  related collections, note summary and page of every project the overview lists, the list of recordings, and, for mail, the first
  page of threads through the thread list cache, the filter counts and the mailboxes.
- **Two more reads are kept.** The mailboxes and the filter counts of mail join the offline set. The thread lists
  themselves stay in the file cache of mail, and a mail thread is still read online.
- **Notes of a project go through the device's pages.** `HttpCollectionReads.page` reads through `OfflinePages`, so the
  warm-up keeps the page of a project and an offline read returns it, with the text waiting in the queue.
- **A process that starts without a connection goes by the list the device kept.** The first read that gets no answer
  while no list of the app modules is loaded takes the list kept for the account as the loaded one. The databases of
  the app modules it has on are answered from the device, the ones it has off stay hidden, and the windows are told.
  The first list read after the connection returns replaces it and applies a switch when it differs, so what a switch
  made elsewhere while the device was away left on the device is dropped then and not before. Until a read finds no
  connection the gate of [[2026-12-16-mobile-a-change-makes-stale-only-the-kept-answers-it-can-affect]] holds.
- **An upload makes kept answers stale** as any other successful write does, so the list of recordings is read again
  after a recording was uploaded.
- **Kept rows raise no notice.** A mail list that shows the rows the device kept and fails to refresh does not raise the
  failure notice; the offline banner already says the server was not reached.
- **Measuring.** `DebugNetwork` makes every request fail as one that got no answer and the sync socket not open;
  `-AlldotsDebugOffline YES` switches it on at launch of the app, for the UI test that opens each target offline.

## Consequences

- A warm-up sends about a request more for every collection of the overview, for every project and for mail; each
  distinct request goes out once and the answers it repeats come from the device.
- An app module switched off on another device while this one was offline shows its kept data until the connection
  returns.
- An app module's collection is warmed only while it is on and listed by the server.
