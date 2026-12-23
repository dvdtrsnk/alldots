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
- **The older pages stay only below a page that joins them.** A refresh keeps them when the new page has a next page,
  reaches a request the list shows already and brings no space they were read without. Otherwise there may be requests in
  between, or older requests of a space that were never asked for, and the list goes on from the new page. What was
  decided in this list, the request the list was opened with and the requests of a space that could not be read this time
  stay in either case.
- **A space no longer owned takes its older requests along.** They leave the kept pages at the refresh.

This changes the last consequence of the record above, for a window only. The rest of that record stays in force, also
that the Inbox's approval cards stay personal.

## Consequences

- One reported change costs a window the reads of a count and of a first page: one request for each owned space.
- After a new space comes into the list, or more than a page of new requests, the person loads the older pages again by
  scrolling.
