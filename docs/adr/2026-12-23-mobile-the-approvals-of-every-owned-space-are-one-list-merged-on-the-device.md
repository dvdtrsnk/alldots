---
status: accepted
date: 2026-12-23
area: [mobile]
supersedes: []
superseded-by: null
---

# The approvals of every owned space are one list, merged on the device

## Context

An approval request belongs to the tenant whose agent made it: the person's own, or a shared space. The server gives
the requests of a space to the space's owner only and serves them under the space's path, a page at a time with a cursor
of its own; no route merges tenants. A person who owns spaces would have to look for waiting requests in each of them,
while the bubble counts one number and a notification leads to one request. The list is paged, unlike the calendar's
window, so putting one page of each tenant side by side and sorting is not enough: the next page of one tenant could
bring a request that belongs above one the person already sees.

## Decision

- **The tenants are the personal one and the spaces the person owns.** `SempApprovalTenants` (`shared/domain`) reads the
  person's spaces when the list is opened and counted, and before a further page that some space has a part in, and asks
  only those with the role owner. A space where the person is an editor or a viewer is never asked, because the server
  would refuse it.
- **One cursor per tenant, and a page ends where the order is not known.** `ListSempApprovals` merges by the time of the
  request (of the decision, for the decided ones). `SempApprovalsCursor` holds for each tenant the requests read and not
  listed yet and the cursor of its next page. A page stops as soon as some tenant has another page and nothing read is
  left of it, because its next request may be newer than what is left of the others, which waits in the cursor for the
  next page. A later page therefore never brings a request that belongs above one already listed, and none is listed
  twice.
- **The personal tenant decides the screen, a space does not.** A failed personal read fails the list and the count. A
  space whose read fails is left out, its name goes into `SempApprovalsState.unavailableSpaces`, and the pages that
  follow do not ask it. Its count adds nothing to the sum.
- **A request knows its tenant, and everything done with it goes there.** `SempApprovalItem.spaceId` and `spaceName` name
  the space; approving, rejecting, the reads that follow an approved request and its run use that tenant. A request of a
  space has no thread, so its run is what the person opens.
- **A decision made here is the server's or it fails.** `HttpSempApprovalRepository.decide` is not queued, because what
  follows, the outcome, is shown on the request, and an answer made up on the device has none. The reads that follow an
  approved request go to the server past the answers the device keeps. The Inbox card queues its decision
  (`docs/adr/2026-12-16-mobile-the-device-answers-a-write-at-once-and-the-server-decides.md`), as it shows no outcome.
- **A notification opens the list with its request.** `NotificationTarget.Approval` names the request and its space. The
  list shows that request above the others with its details open, whatever its status, until the person leaves the tab,
  because a request decided meanwhile is not among the waiting ones and an old one may be pages away.

## Consequences

- Opening the list and counting read the space list and ask each owned space. A further page asks only the tenants with
  nothing read left to list, and reads the space list only when some space still has a part in the list. The request a
  notification names reads the space list too, from the server when the kept one does not name the space as owned. A
  decision and the reads that follow it do not.
- The space list is one the device keeps. After the person handed the ownership of a space over, the requests kept of it
  can still be listed until that list is read again, and the server refuses to decide them.
- A page can hold fewer requests than the server's page size, even one request, when a tenant's page ran out early.
- The merge is a use case over one repository per tenant, not a merged repository: the cursor of the merged list is a
  typed value that never leaves the shared code, instead of a string a repository would have to encode.
- The Inbox's approval cards stay personal. The bubble, the chats and the list of a window that follows changes
  (`SempSDK.forWindow()`) read the requests again when the server reports a change of one, in the personal tenant or in a
  space; on a device without that, the count and the lists are read when their screens read them.
- A refresh puts the newest page over the pages read before. It does so only when every space it brings is one those
  pages were read with; otherwise the list goes on from the new page, because older requests of that space were never
  asked for.
