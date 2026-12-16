---
status: accepted
date: 2026-12-16
area: [mobile]
supersedes: [2026-11-23-mobile-writes-wait-in-an-ordered-queue-without-a-connection]
superseded-by: null
---

# The device answers a write at once and the server decides

## Context

[[2026-11-23-mobile-writes-wait-in-an-ordered-queue-without-a-connection]] queued a write only without a connection
or behind other queued writes. Online, every write still waited for the server, so a completed task, a moved event or
a new project appeared only after a round trip, and each screen made up its own optimism for that wait (a spinner, a
row it kept itself, a copy of the event it moved). A refused write was counted, but the person could not see which
change it was, nor send it again.

The answers of the offline set already show every queued write (`QueuedWriteProjection`), so the device can show a
change before the server has it, the way offline-first apps that keep the server authoritative do: the device answers
at once from its own data, sends in order behind, and takes the server's version when it comes.

Rejected: a CRDT or a merge per field on the device. The server already decides every conflict (`ifVersion` and its
`409`, idempotency keys), and a second decider on the device would have to agree with it field by field. Rejected too:
keeping the online wait and only hiding it behind each screen's optimism, which is what made the screens disagree.

## Decision

- **Queued routes.** `POST /api/databases/:id/items`, `PATCH` and `DELETE /api/items/:id`, the relation and value-link
  writes of an item, the storing of a series occurrence, a task's repetition, host event, completion in an event and
  day time, an invitation's and an event attendance's answer, the invitees of an event, the ensuring of a diary
  period's page, the change of one sleep night (`PUT /api/sleep/nights/:night`), the notification preferences, the
  account's language, a page's title, a subpage made from a block and a duplicated subpage, the change and removal of
  a property option, the skip of a task's next repetition, the end of an event series, a transcript's speaker, the
  state and task of its action items, the edit, removal and type of an Inbox item, the confirmation, rejection,
  reopening and recomputation of a proposal and the decision of an approval request (`QueuedRoute`). A write that the
  server would carry out again when it is sent twice (`keyed`) carries an `Idempotency-Key` made on the device and
  kept with it in the queue, so a repeat after a lost answer replays the server's first answer. A confirmation that
  carries a credential is sent at once and never queued, so no credential is written to the device. Still sent at
  once: the creation of a property option and the split of a series, whose answers name what the server makes; the
  edit, revision and reset of a proposal's values, which the server recomputes; the restore from the trash. `POST /api/calendar/items/:id/duplicate` is not queued, because the server cannot
  recognize it when it is sent twice. An Inbox capture waits in its own outbox
  ([[2026-11-27-inbox-captures-wait-in-a-device-outbox-that-outlives-the-session]]).
- **Shown at once.** A queued route that the answers of the offline set show from the queue (`shownAtOnce`: an item's
  create, change and delete, its relations, a stored occurrence, an invitation's answer, the notification
  preferences, a property option's change and removal, and a proposal's confirmation or rejection and an approval's
  decision, which take the card out of the Inbox stack and its count) is always queued and
  answered at once with what `QueuedAnswers` makes up, with or without a connection, and the queue sends it behind.
- **The other queued routes** keep the earlier rule: with nothing queued and the process online they are sent directly
  and only wait in the queue without an answer, on a `5xx` or a `429`; offline they are queued at once; behind other
  writes they are queued and their caller waits up to 10 s for its own answer.
- **A sleep night** changed while it waits shows in the sleep nights with the times, the alarm and the skipped
  triggers of its change and the length they give; a change back to the plan is shown only when the server answers,
  because the plan's times are the server's. It is not shown at once online, because the calendar's sleep entries do
  not show it yet.
- **The offline set grows**, answered at once and read again behind like the rest of it: the account summary, the transcripts and one transcript, the trash, an event's tasks and its
  transcripts' action items, the approval requests, their count and one request, the summary of Semp's status and of
  the AI usage. At most 2000 answers are kept per account. Mail, search, Semp's runs and projects, the sessions and the
  AI usage details still always go to the server.
- **Reads after a write.** A read of the offline set answers at once with the queue applied. A read outside the offline
  set first waits, up to 10 s, until the queue of the account is empty or the process is offline, so it never reads the
  server before the server has the device's own changes.
- **No flicker when the server answers.** A write the server answered moves from the queue to the settled writes of
  the account (the newest 200 in `queue.json`) with a sequence number, and the account counts every answered write. A
  kept answer records the count it was received under. A read applies the settled writes newer than that count, then
  the waiting ones, so an answer kept before the server's acknowledgment still shows the change, and a fresh answer
  from the server shows the server's version alone. A create the server answered is not added twice: an item with the
  same id is already there.
- **Replay and outcomes** are as before: one write at a time per account in order, with the server's ids replacing the
  device's; success maps the id; no answer keeps it; a `5xx` or `429` keeps it and drops it after 8; `401` stops the
  replay; `404` of a `DELETE` is done; `409` of a `PATCH /api/items/:id` with `ifVersion` reads the item and sends the
  change on its current version (last writer wins); any other answer drops it.
- **A refused write is visible and recoverable.** A dropped write records its write, its kind (created, changed,
  deleted, other), the title of what it touched (from the body, or the kept item) and its `FailureKind`. The status
  lists them, and the Apple app opens the list from the banner's refused line; each one can be sent again (queued once
  more at the end, with a created id no longer counted as dropped) or discarded. Signing out warns how many changes
  have not reached the server, because ending the session drops them.
- **The queue** of an account lives in `<account>/queue.json`: the waiting writes, the settled writes, the
  acknowledgment count, the server ids of the device's ids, the dropped ids and the failures. It is removed with the
  rest at every end of the session.

## Consequences

- Every change of an item, its relations or its occurrences shows on every screen of the offline set before the server
  answers, also online, and the screens need no optimism of their own for them.
- A screen that reads outside the offline set waits for the queue to empty before it reads, at most 10 s.
- The server stays the one decider: a refused change disappears from the answers and is listed until the person sends
  it again or discards it.
- The queued routes that are not shown at once still wait for the server online; showing them at once needs their
  projection first.
