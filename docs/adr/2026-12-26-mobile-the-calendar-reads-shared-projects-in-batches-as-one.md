---
status: accepted
date: 2026-12-26
area: [mobile]
supersedes: []
superseded-by: null
---

# The calendar shows the shared projects with the person's own as one

Narrows `2026-12-19-mobile-the-calendar-merges-a-persons-tenants-on-the-device.md` and
`2026-12-25-mobile-an-item-is-routed-to-the-tenant-the-reads-named.md`, which stay accepted. This record replaces the
one request per tenant of the first, its rule that the system calendars hide only the personal tenant's items as far
as tasks go, and who writes `ItemTenants` in the second.

## Context

A shared project is a tenant of its own, and to its members one of their projects. A person may be in many of them, one
request per tenant and read grows with each, and the same item can be answered by two tenants while one of them has not
heard of its move yet. The server gives a shared project a calendar and a Tasks calendar that no member sees as a
calendar of their own.

## Decision

- **The reads of all tenants go out together.** With an active space, the merged repositories read each tenant through
  its own repository inside `batched`, so the reads are sent many in one `POST /api/batch-read`. The merge stays on the
  device and no repository builds a request of its own, so each answer is still kept for its tenant, under the key the
  warm-up fills, and the calendar opens offline.
- **A shared project is named and coloured as a project.** The calendar, the agenda and the list of calendars name a
  space that holds a project by the project and colour it from the merged project tree.
- **The shared copy of an item wins.** An item that two tenants answer is shown once, as the shared one has it.
- **The project decides the tenant of a new item.** The person picks a project, never a calendar of a shared project.
- **The personal Tasks calendar hides the tasks of every tenant,** a shared project's own among them, since its Tasks
  calendar is nobody's to see.
- **The calendar writes `ItemTenants` too.** The merged window and agenda record the tenant of every item read, and a
  create or a duplicate records its new item's tenant before it answers.

## Consequences

- The reads of many shared projects share requests. A batch holds at most 60 reads, so more projects take more batches,
  and a first load reads each tenant's schema on its own.
- A space made without a project keeps its own name and calendar, and with only such spaces the project tree is not
  read.
