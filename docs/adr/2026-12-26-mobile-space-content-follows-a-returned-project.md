---
status: accepted
date: 2026-12-26
area: [mobile]
supersedes: [2026-12-26-mobile-a-space-serves-its-projects-mail-and-removed-content-is-deleted]
superseded-by: null
---

# Space content follows a returned project

## Context

A space missing from the membership list may have been lost, or its project may have returned to the personal tenant.
The device must distinguish those cases before forgetting content or waiting changes.

## Decision

The tenant-scoped requests, keys, content, sync, project mail and removed-content purges described in
[[2026-12-26-mobile-a-space-serves-its-projects-mail-and-removed-content-is-deleted]] remain in force.

For a space absent from the membership list, the device asks the space for its root project or an item it shows.
A `410 item_moved` means the project returned: kept content and waiting changes follow it. A `404` means the space was
lost. Any other answer leaves the space until a later check. Only a genuinely lost space is forgotten; an unsent page
text is listed among refused changes before its page is removed. A failed membership-list read changes nothing.

A connect uses `GET /api/sync/connect` for the spaces, tenant changes, schema versions and database keys. It reads a
full tenant schema only when its version is new, and falls back to individual catch-up when needed, as specified by
[[2026-12-25-mobile-a-connect-reads-every-tenant-with-one-request]].

Waiting writes keep their original address and are sent unchanged, as specified by
[[2026-12-26-mobile-a-waiting-change-keeps-its-address-and-its-text-is-listed]].
