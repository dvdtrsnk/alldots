---
status: accepted
date: 2026-12-26
area: [mobile]
supersedes: []
superseded-by: null
---

# A waiting change keeps its address, and a text no server takes is listed

## Context

A project can be shared, so that everything in it moves from the person's tenant into a space, and it can come back.
A device may hold changes that wait to be sent and texts of note pages the server does not have, made while the items
were in the other tenant, and it may be offline through the whole move. The server answers a write of a moved item as
the route would, with the header `X-Alldots-Space` naming the tenant that answered, and answers a read of it with
`410 item_moved`. A space that leaves the list of `GET /api/spaces` may have been lost or may have ended with its
project coming back to the person.

## Decision

### A waiting write keeps the address it was made with

A queued write is never rewritten because its item moved: its path, its space, its ids, its headers and its body stay
those of the moment the person made it, so a write whose answer was lost is sent again as the very same request and the
server can tell that it has had it. The server takes it where the item is. What moves on the device is only what says
where the write is shown (`QueuedWrite.shownIn`), the tenant of a page file and the tenant a read asks.

### A space is asked about before it is forgotten

For a space the list no longer names, the device asks the space for its root project, or for an item it shows there.
`410 item_moved` says the project came back: what waits and what is kept moves with it and nothing is refused. `404`
says the person lost the space. Any other answer, or none, decides nothing, and the space stays until a later read of
the list asks again.

### A text the server will not take is listed

A text of a page that the device cannot save any more, because its space is lost or the server answers `404` for it, is
listed among the refused changes with the lines the person wrote, to be read, selected and discarded. It is not sent
again. A `404` of a page whose item the person deleted on this device lists nothing. The page file is removed only once
the list that holds the text is on the disk.

This narrows three rules of accepted records, which stay accepted otherwise:

- "A lost space is deleted" in
  [[2026-12-19-mobile-a-spaces-content-is-kept-apart-and-deleted-when-the-space-is-lost]]: a space whose project came
  back is not lost, and the unsent texts of a lost one are listed.
- A refused page text "is deleted with the space's pages" in
  [[2026-12-22-mobile-a-text-refused-for-a-viewer-leaves-the-page]]: it stays listed.
- "a `404` forgets the page with its text" in the same record: the text is listed first.

### A step of undo or redo follows the item

A step was stored with the tenant its item was in. Its reads run with `FollowsMovedItems` in their coroutine context, and
`AuthenticatedApi` sends such a read once more where the answer says the item is, naming the databases by the ids of the
step's tenant; its writes go to the old address. The context carries it because a step is a closure over the repository
ports, whose calls stay the same for a step and for a screen: a screen must learn of the move and replace itself. Only
undo and redo use it.

Rejected: rewriting the queue to the new tenant when a move is learned. A write that may already have reached the server
would go out as a different request, the device would have to translate every id and address a later write refers to,
and a move that the person makes twice, or that is learned halfway through, would have to be undone in the stored queue.

## Consequences

- Nothing a person wrote is dropped by a move, and nothing is applied twice.
- The device follows a move it has not been told of by its next request, at the price of one extra header and one
  status it has to read.
- The list of refused changes can hold the text of a page of a space the person lost, until they discard it.
