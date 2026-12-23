---
status: accepted
date: 2026-12-23
area: [mobile]
supersedes: []
superseded-by: null
---

# A window that follows changes reads its approvals again

## Context

[[2026-12-23-mobile-the-approvals-of-every-owned-space-are-one-list-merged-on-the-device]] says that nothing follows the
approval requests live: the count and the lists are read when their screens read them. A Mac window stays open for hours
beside the other windows and the phone, so the shared layer gives it a `SempSDK.forWindow()` that hears what the server
reports. Following only the personal tenant would leave the requests of an owned space stale in the same list.

The list is paged. Reading only its newest page again keeps the older pages the person loaded, but they were merged from
the spaces the person owned when they were read.

## Decision

- **A window hears every tenant of the list.** The bubble, the chats and the approvals of `SempSDK.forWindow()` read the
  requests again when the server reports a change of one, in the personal tenant or in a space.
- **Other hosts read as before.** On a phone the count and the lists are read when their screens read them.
- **The newest page goes over the older ones only for the same spaces.** A refresh keeps the older pages when every
  space the new page brings is one they were read with. Otherwise the list goes on from the new page, because the older
  requests of that space were never asked for.
- **A space no longer owned takes its older requests along.** They leave the kept pages at the refresh.

This changes the last consequence of the record above, for a window only. The rest of that record stays in force, also
that the Inbox's approval cards stay personal.

## Consequences

- One reported change costs a window the reads of a count and of a first page: one request for each owned space.
- After a new space comes into the list, the person loads the older pages again by scrolling.
