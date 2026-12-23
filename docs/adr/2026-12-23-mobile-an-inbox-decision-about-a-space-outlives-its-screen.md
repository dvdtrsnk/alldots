---
status: accepted
date: 2026-12-23
area: [mobile]
supersedes: []
superseded-by: null
---

# An Inbox decision about a space outlives its screen

## Context

[[2026-10-24-shared-screen-viewmodel-lifecycle-and-native-hosting]] runs a shared screen ViewModel's work in
`viewModelScope`, so closing the screen cancels it. A decision about an Inbox card within the personal tenant survives
that, because it waits in the queue of the device ([[2026-11-23-mobile-writes-wait-in-an-ordered-queue-without-a-connection]]).
The confirmation of a card into a project of a space and its undo cannot be queued: each needs the server's own answer,
because the server may refuse it for the role, the project or the card, and members of the space see what it makes.
Cancelled with the screen, a request that is on its way may still be carried out while the device ignores its answer:
it would not learn that what it keeps is stale, or that the person lost the space.

## Decision

`HttpInboxSpaceRepository` runs these decisions, and the discard of a card whose confirmation into a space got no
answer, once they are handed to it, in `NonCancellable`:

- Closing the Inbox cancels neither the wait for the changes that go out first, nor the request, nor the read of the
  person's spaces after a refusal that names the space. That wait and each request have their own time limits, so the
  work ends.
- The answer changes what the device keeps, as every write does. The screen is gone, so nobody is told how the decision
  ended: a refused card is in the stack when the Inbox opens again, as personal.
- A decision that still waits in the ViewModel for an earlier change of the card is cancelled with the screen and is not
  sent, because the card may not become what the person approved.
- What the ViewModel does after an answer, such as asking again about a confirmation that got no answer, ends with it.

This narrows the lifecycle decision for these requests. A new ViewModel whose work must survive its screen needs a
decision of its own.

## Consequences

- Leaving the Inbox right after an approval into a space does not lose the approval once it was handed over.
- The request keeps the closed ViewModel in memory until it ends, because the cancelled coroutine waits for it.
- An answer that arrives after the screen closed is shown nowhere, a refusal included.
