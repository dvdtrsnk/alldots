---
status: accepted
date: 2026-12-23
area: [mobile]
supersedes: []
superseded-by: null
---

# A mail write that is shown as done is finished after its screen

## Context

[[2026-10-24-shared-screen-viewmodel-lifecycle-and-native-hosting]] ends all work of a shared ViewModel with its screen,
and [[2026-12-23-mobile-a-batch-of-mail-threads-and-a-draft-on-its-way-outlive-their-screen]] excepts only batches and
moving drafts. Two more writes of the mail show their result before the server answers and have no state that says they
are under way: the flag of an open thread, and the discard of a draft in the list of drafts. A person who flags a thread
and opens the next one has seen the flag; ended with its screen, the write is lost and nobody is told.

The native side could hold the model until the write ends, as the Mac app does for writes with a state of their own.
That needs a "writing" state nobody shows, bridged to every platform, and each host would have to remember it.

## Decision

- `MailThreadViewModel` writes a flag, and `MailDraftsViewModel` discards a draft, in `withContext(NonCancellable)`.
- **The work is one request**, which ends with the client's request timeout. Nothing is repeated.
- **Only that request goes on.** After it the coroutine checks that its screen is still there: a closed one reads
  nothing again, changes no state and tells of no failure. The one thing a flag does for a closed screen is to store its
  step in the session's undo center, as a batch does.

A write that shows it is under way, such as sending, moving or saving, is not covered: its host decides whether to keep
the model until it ends. Any other work that must survive its screen still needs a decision of its own.

## Consequences

- What a thread or the list of drafts showed as done is asked of the server, unless the app itself ends.
- A refusal after the screen is gone is shown to no one; the list shows what the server holds when it is read again.
- A closed ViewModel stays in memory until its request ends.
