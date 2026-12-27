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

- **Requests carry their tenant.** `ApiRequest.space` is null for the personal tenant; its path remains `/api/...`.
  Only the outgoing space request gains `/api/spaces/<spaceId>`. Routing, the offline set and the queue use the inner
  path. A route reserved for the personal tenant is refused in a space as `NOT_FOUND` without a request.
- **Keys carry the scope.** Kept answers, queued writes, pages, cached schemas and database IDs include the space.
  Personal keys and files retain their existing form. A space's files have its ID as a prefix, and the account records
  which spaces have kept content. A queued write is projected only onto answers of its current scope, and an item copy
  comes from its own tenant.
- **A space has its own entry.** `HomeSDK.space(spaceId)` supplies ViewModels bound to that space. Its overview shows
  its databases and the member's pinned projects.
- **Sync is per tenant.** Each tenant has its own catch-up cursor. A frame naming a space affects that space's answers,
  pages and topics; a frame without one affects the personal tenant. A change naming IDs affects personal answers only
  unless it belongs to a space.
- **A space serves its projects' mail.** Project conversation lists, conversations and message content are kept offline
  for the space, never for the personal tenant.
- **Removed content is purged.** A frame, catch-up, `404` or removal can identify mail or health records that may have
  gone. The device deletes matching kept answers and page texts by the IDs in their keys and bodies; a catch-up unable
  to identify changes removes all kept mail and records of that space. A page holding text absent from the server is
  never deleted by these purges.


For a space absent from the membership list, the device asks the space for its root project or an item it shows.
A `410 item_moved` means the project returned: kept content and waiting changes follow it. A `404` means the space was
lost. Any other answer leaves the space until a later check. Only a genuinely lost space is forgotten; an unsent page
text is listed among refused changes before its page is removed. A failed membership-list read changes nothing.

A connect uses `GET /api/sync/connect` for the spaces, tenant changes, schema versions and database keys. It reads a
full tenant schema only when its version is new, and falls back to individual catch-up when needed, as specified by
[[2026-12-25-mobile-a-connect-reads-every-tenant-with-one-request]].

Waiting writes keep their original address and are sent unchanged, as specified by
[[2026-12-26-mobile-a-waiting-change-keeps-its-address-and-its-text-is-listed]].

## Consequences

- The same path in different tenants has separate kept answers.
- Content kept from a space must include its scope and be forgotten when the space is lost.
- A new kept read or shared content kind needs coverage by the removal purges.
