---
status: accepted
date: 2026-12-25
area: [mobile]
supersedes: []
superseded-by: null
---

# A tick or a skip in an event is compared without a version

## Context

[[2026-12-25-mobile-in-a-space-the-last-writer-does-not-win]] compares a queued change of a space with what its person
saw, for the changes of an item, a single relation, a repetition and the title of a page. A tick or a skip of a task
inside an event is a command (`PUT /api/tasks/:id/completed-in-event/:event`), which the queue sent as it was: made
without a connection, it replaced whatever status another member had set meanwhile, and nobody was told. A tick followed
by a skip did the same on a task's own row: the tick found the status it wanted, the queue took that for what the person
saw, and the skip replaced it.

Rejected: a condition on the command's route. It takes no field besides the status, and a change of the server is not
needed to close all but one round trip of the gap. Rejected: to send the command as a change of the item. Only the
command says in which event the task was closed.

## Decision

- **The status that the command sets is compared too, before it is sent**, as the ADR named above compares the other
  changes. Like a repetition it always goes through the queue in a space, also when the queue is empty.
- **The route takes no version**, so the server does not close the window between the comparison and the write. It is the
  one exception from the consequence of that ADR that a new compared route needs a condition on the server.
- **An own status that the server already held does not replace what the person saw.** When the queue writes a status
  although the server holds the very one the change sets and its person saw another, or none that is known, the changes
  that wait behind it keep what they saw.

## Consequences

- A status another member sets between the read of the comparison and the command is written over.
- A skip behind a tick whose answer was lost is listed, although no other member wrote.
