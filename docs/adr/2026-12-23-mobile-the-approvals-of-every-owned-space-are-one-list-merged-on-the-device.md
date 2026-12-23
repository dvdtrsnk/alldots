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

- **The tenants are the personal one and the spaces the person owns.** `SempApprovalTenants` (`shared/domain`) reads
  the person's spaces at every read of the list or the count and asks only those with the role owner. A space where the
  person is an editor or a viewer is never asked, because the server would refuse it.
- **One cursor per tenant, and a page ends where the order is not known.** `ListSempApprovals` merges by the time of the
  request (of the decision, for the decided ones). `SempApprovalsCursor` holds for each tenant the requests read and not
  listed yet and the cursor of its next page. A page stops as soon as some tenant has another page and nothing read is
  left of it; the newer requests of the others wait in the cursor for the next page. A later page therefore never brings
  a request that belongs above one already listed, and none is listed twice.
- **The personal tenant decides the screen, a space does not.** A failed personal read fails the list and the count. A
  space whose read fails is left out, its name goes into `SempApprovalsState.unavailableSpaces`, and the pages that
  follow do not ask it. Its count adds nothing to the sum.
- **A request knows its tenant, and everything done with it goes there.** `SempApprovalItem.spaceId` and `spaceName` name
  the space; approving, rejecting, the reads that follow an approved request and its run use that tenant. A request of a
  space has no thread, so its run is what the person opens.
- **A notification opens the list with its request.** `NotificationTarget.Approval` names the request and its space. The
  list shows that request above the others with its details open, whatever its status, until the person leaves the tab,
  because a request decided meanwhile is not among the waiting ones and an old one may be pages away.

## Consequences

- Each read of the list, the count or a request of a space costs one read of the space list, and the first two one
  request per owned space.
- A page can hold fewer requests than the server's page size, even one request, when a tenant's page ran out early.
- The merge is a use case over one repository per tenant, not a merged repository: the cursor of the merged list is a
  typed value that never leaves the shared code, instead of a string a repository would have to encode.
- The Inbox's approval cards stay personal, and nothing follows the requests live: the count and the lists are read when
  their screens read them.
