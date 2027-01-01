---
status: accepted
date: 2026-12-30
area: [mobile]
supersedes: []
superseded-by: null
---

# A creation that opens a page waits for the server

## Context

[[2026-12-16-mobile-the-device-answers-a-write-at-once-and-the-server-decides]] answers the creation of an item at
once, with an id the device makes. A collection that creates an item opens its page with that answer. The page, and the
lists it opens, keep the id for good: requests are rewritten to the server's id, but what a screen compares on the device
is not, and tasks and projects carry the server's id. A refusal that comes later leaves a page of a thing that does not
exist, such as an event without a day.

Rejected: rewriting the ids of open screens. A screen holds an id in many places, and each new one would have to be
found.

## Decision

The creation a collection makes (`HttpCollectionWrites.create`) is the one exception to the rule that a queued route
shown from the queue is answered at once. It is queued as before and its caller waits for its own answer, at most
10 seconds:

- Accepted: the caller gets the server's answer.
- Refused while the caller waits: the caller gets the refusal and it is not listed among the refused changes, because
  the person gets the title back with the reason. A `403` reaches the caller as a rejection. Whether the caller still
  waits is decided once, before the write is dropped.
- No answer (no connection, the replay stops, the time is over): the answer made up on the device, as before. A refusal
  that comes later, or after the caller has gone, is listed as before.

The creations of every other sender, such as a task added in the task list, an item of the calendar or a recording, stay
answered at once.

## Consequences

- A page opened after a creation has the server's id whenever the server is reached.
- The creation takes as long as the server takes, up to the limit, with its field showing it as running.
- Without a connection nothing changes, and a screen compares the lasting id of what it holds.
