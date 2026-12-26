---
status: accepted
date: 2026-12-26
area: [mobile]
supersedes: []
superseded-by: null
---

# Shared projects are merged behind the collection ports

## Context

Every shared project is a tenant of its own with its own database, option and item ids, while the person sees their
personal and shared projects as one list with one tree, one set of sections, one table and one undo. The server answers
a tenant at a time.

## Decision

The mobile data layer merges the tenants behind the two ports every collection and item screen already reads and writes
through, `CollectionReads` and `CollectionWrites`. The presentation layer and the apps see one list of items, each
saying which tenant it is of; a write is sent to the tenant that holds the item at the moment of the write.

Text of different tenants is ordered by the device's locale. Each tenant's own order is kept as its server gave it, and
only the choice of which tenant's next item comes first is made on the device.

## Alternatives

- **Merging in each ViewModel.** The collection, item, overview and search screens would each learn tenants, and every
  screen added later would have to as well.
- **A server endpoint that answers across tenants.** It would break the rule that a request reads one tenant under row
  level security, and would not work offline over kept answers.
- **A server rank to order by across tenants.** A collation of one server does not apply across databases whose rows
  never meet, so the answer would need a sort key per row.

## Consequences

- Lists and writes need no per-tenant code in a screen. A screen still passes the `spaceId` of a row or effect when it
  opens an item, so that tenant's factory builds it, and respects `readOnly` and the move question.
- Where two names compare differently on the server and on the device, the order between tenants can differ from the
  order within one.
- A list costs one request per tenant, sent together in a batched read.
