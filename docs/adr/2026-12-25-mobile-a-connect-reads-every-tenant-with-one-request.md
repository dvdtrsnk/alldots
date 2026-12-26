---
status: accepted
date: 2026-12-25
area: [mobile]
supersedes: []
superseded-by: null
---

# A connect reads every tenant with one request, and reads ahead are batched

## Context

A person with shared projects has a tenant for each of them. A connect of the sync socket that reads the list of the
spaces and then what changed and the schema of every tenant sends two to three requests per tenant, one after the
other, and a warm-up of every shared project sends each of its reads on its own.

## Decision

A connect reads every tenant with `GET /api/sync/connect`: the list of the spaces, what each tenant changed since its
cursor, and its schema version and database keys. The full schema of a tenant is read only when its version is new to
the socket. A tenant the answer could not read is caught up on its own, and a connect without a readable answer reads
tenant by tenant, so a server without the route leaves the device as it was.

Reads made inside `AuthenticatedApi.batched` go out as `POST /api/batch-read`. Each answer returns to its own read and
is kept and handled as the answer of a request of its own. A batch that cannot be read sends every read alone. A read
made outside `batched` goes out alone.

This narrows two rules of accepted records, which stay accepted otherwise:

- "by the canonical key of their database (from `GET /api/schema`, read on each connect)"
  ([[2026-11-20-mobile-screens-follow-the-sync-socket]]);
- "On every connect the sync socket reads `GET /api/sync/changes?since=<cursor>`"
  ([[2026-12-16-mobile-a-change-makes-stale-only-the-kept-answers-it-can-affect]]).

Rejected: keeping the schema the connect answers in place of the kept `GET /api/schema`. It does not name the options
of a property or their labels, which the device needs offline. Rejected: batching every read without the
caller asking for it. A screen would wait for reads it does not show.
