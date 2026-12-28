---
status: accepted
date: 2026-12-25
area: [mobile]
supersedes: []
superseded-by: null
---

# An item is routed to the tenant the reads named

## Context

A shared project lives in a tenant of its own and stays one of the person's projects, so a screen may show items of
several tenants. An item can also move between tenants, and it keeps its id when it does: a screen that was opened with
the tenant the item had would then ask the wrong one.

## Decision

- `ItemTenants`, one per `HomeSDK`, holds which tenant an item is in, by the item's id alone. The merged catalog and a
  finished move write it, the latest write wins, and a lost space is forgotten.
- `TenantItemRepository` asks it at the moment of each call. An item nobody told of is asked in the tenant of the asking
  screen.
- Of an id that two tenants answer, the merged catalog keeps the shared one's.
- A move between tenants is never queued: it goes out after every waiting change, or not at all.

This does not replace the calendar's rule
([the calendar merges a person's tenants on the device](2026-12-19-mobile-the-calendar-merges-a-persons-tenants-on-the-device.md)):
a value that carries its tenant is keyed by it and acted on in it. The registry is for a call that has only an item's id.

## Rejected

Carrying the tenant with every route and call that names an item: a route keeps the tenant it was opened with, which a
move makes wrong.
