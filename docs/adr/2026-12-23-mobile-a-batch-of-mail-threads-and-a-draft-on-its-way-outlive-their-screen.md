---
status: accepted
date: 2026-12-23
area: [mobile]
supersedes: []
superseded-by: null
---

# A batch of mail threads and a draft moving to another mailbox outlive their screen

## Context

[[2026-10-24-shared-screen-viewmodel-lifecycle-and-native-hosting]] ends all work of a shared ViewModel with its screen,
and asks for a decision for each exception. Two pieces of mail work consist of several requests of which the first ones
cannot be left alone:

- An action on several selected threads writes them one after the other, because the server has no request for a batch.
  The rows already show the change when the list is closed or another folder is opened. Ended there, some threads would
  be archived and others not, with no undo for those that were.
- A draft cannot change its mailbox on the server, so it is made again in the other one: created, its files attached,
  the old one discarded. Ended in between, the draft stays in both mailboxes or without its files.

An owner in the data layer would have to know the selection, the rows and the undo of a list, or the fields of an open
composer, for work that only that screen starts.

## Decision

- `MailBatchFlow` runs the writes of one batch, and `MailHeldDraft` the steps of one move, in
  `withContext(NonCancellable)`.
- **The work is bounded by its requests.** A batch makes one for each selected thread. A move makes two to create
  and fill the new draft, one for each file it attaches or takes off, and one to discard the old draft. Each ends with
  the client's request timeout, and nothing is repeated.
- **Only that work goes on.** After it the coroutine checks that its screen is still there: a closed list reads
  nothing again and tells of no failure, a closed composer does not send or save. The one thing a batch does for a
  closed screen is to store its step in the session's undo center, which outlives screens itself.
- **A person who leaves without the message leaves no copy of it.** A draft discarded while it moves is discarded in
  the new mailbox too.

A new ViewModel whose work must survive its screen still needs a decision of its own.

## Consequences

- Leaving a list or a composer never leaves half of what the person asked for, unless the app itself ends.
- A failure after the screen is gone is shown to no one; the list shows what the server holds when it is opened again.
- A closed ViewModel stays in memory until its last request ends.
