---
status: accepted
date: 2026-12-25
area: [mobile]
supersedes: []
superseded-by: null
---

# In a space the last writer does not win

## Context

[[2026-12-16-mobile-the-device-answers-a-write-at-once-and-the-server-decides]] sends a change that the server refuses
as stale once more, on the item's current version: "`409` of a `PATCH /api/items/:id` with `ifVersion` reads the item
and sends the change on its current version (last writer wins)". Between the devices of one person that is right. In a
space it replaces what another member wrote to the same property, and nobody is told. It takes no lost connection,
since every item change goes through the queue. The project, the repetition and the title of a page were sent without
any condition at all.

A member's text must not depend on another member's attention. So the one whose change is not written is the one who is
told, not the one whose text would be gone.

Rejected: a record of the replaced values on the server, which would tell the wrong person and only after the loss.
Rejected: a question in the screen the change was made in. The change is answered at once, and the person has usually
gone on when the server refuses it.

## Decision

- **The sentence quoted above holds in the personal tenant only.** Everything else that ADR decides holds in a space
  too.
- **A queued change of a space keeps what its person saw** where it writes, for the change of an item, its single
  relations, its repetition and the title of a page: the server's raw value from the answers the device keeps
  (`before`), or what the screen passed because it knew better (`over`). An own change that the server acknowledged
  replaces it with what the server stored. Neither goes over the wire.
- **It is written only while the server still holds that.** The queue compares when the server answers `409`, and
  before it sends a change whose version at hand does not belong to what the person saw. A value also passes when it is
  the one the change sets, or when the server's nightly run moved it. When one property does not pass, the whole change
  is refused. A value the device never saw counts as another member's.
- **The person is told and decides.** A refused change is listed with the property, its value and the one that stayed.
  Sending it again replaces the value the person was shown, and is refused again when a third one came since.
- **The server closes the window** between the comparison and the write: the four routes take the version, or for a
  relation the target, that the change was compared with, and check it under their own row lock.
- **A screen that reads the item just before it writes passes what it showed.** Undo passes what its step left, a
  field that is typed in over time the text the typing began with, and a picker the values it opened with.

The two objections of that ADR do not stand against this:

- *"a merge per field on the device … a second decider on the device would have to agree with it field by field"*:
  nothing is merged. A change goes out whole or not at all, and all the device can do is hold back its own change. A
  wrong comparison costs a tap, not a text.
- *"The server stays the one decider"*: it does. Its value stays, and it checks the compared version or target again
  under its lock.

## Consequences

- A change of another property goes through without a word, and a plain change still costs one request.
- Two devices of one person count as two members in a space, because the device cannot tell them apart.
- A change is sometimes listed although no other member wrote that property: when the device kept no answer that shows
  what the person saw. Nothing is lost, and one tap writes it.
- A value that another member changed and put back is written over as if nobody had touched it.
- A new route that replaces a value of a space's item belongs to `comparedChange` and needs a condition on the server.
