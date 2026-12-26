---
status: superseded
date: 2026-12-26
area: [mobile]
supersedes: [2026-12-19-mobile-a-spaces-content-is-kept-apart-and-deleted-when-the-space-is-lost]
superseded-by: 2026-12-26-mobile-space-content-follows-a-returned-project
---

# A shared space's content is kept apart on the device, and what leaves the space is deleted from it

## Context

A person can be a member of shared spaces, each a tenant of its own that the server serves under
`/api/spaces/<spaceId>/api/...` with the same routes as the personal tenant. The offline layer keys what it keeps by
the request, so the same item path read in the personal tenant and in two spaces would be one kept answer, a write
queued for one space would be projected onto the lists of another, and a frame of the sync socket could not tell whose
change it announced. A space the person leaves, or that is deleted, must not stay readable on the device, and neither
must a conversation or a health record that is taken out of a shared project the person stays a member of. A space
serves its projects' mail, so mail cannot be refused there as a family.

## Decision

- **A request carries its tenant.** `ApiRequest` has a `space`, `null` for the personal tenant. Its `path` stays the
  personal form (`/api/...`) and only the request that goes out is `/api/spaces/<spaceId>` + path, so every routing
  decision (the offline set, the queue, the announced writes, the app module tables) is made on the inner path. A
  route that stays personal (`SpaceRoutes`, told by method and path) is refused in a space as `NOT_FOUND` without a
  request.
- **Keys carry the scope.** The key of a kept answer and of a queued write, the key of a kept page, the cached schema
  and the database ids of `ItemsApi` include the space; a personal key is the key it always was, and so are the
  personal files. A space's files are named with a prefix of its id, so what the device keeps of one space is found
  without reading any file, and the device records per account which spaces it keeps anything of. The projection of a
  queued write applies to kept answers of its own scope only, and an item copy comes from its own tenant only.
- **A space's content has its own entry.** `HomeSDK.space(spaceId)` returns a `SpaceContentSDK` whose ViewModel
  factories run over repositories bound to the space. The overview of a space is its databases and the member's pinned
  projects.
- **Sync is per tenant.** On each connect the socket catches up the personal tenant and every space of the spaces list,
  each with a cursor of its own, and reads each tenant's schema for the database keys of its frames. A frame with a
  `spaceId` is applied to that space's answers and pages and raises that space's topics (`SyncChanges` keeps a revision
  per tenant and topic); a frame without one is the personal tenant's, as before. A change that names ids concerns the
  personal answers only unless it is of a space.
- **A lost space is deleted.** The spaces list is read on each socket connect and whenever a request of a space
  answers `404`. A space the device knows, keeps something of, or was refused by, and that the list does not have, is
  lost: its kept answers, kept pages, cached schema, database ids and catch-up cursor are deleted, its queued writes
  are dropped and recorded as refused, and its id is emitted on a flow that its screens end on. A list that cannot be
  read changes nothing, and a `404` for a space the list still has deletes nothing.

- **A space serves its projects' mail.** The list of a project's conversations, a conversation and a message's content
  are kept offline for a space only (`OfflineRoutes`), never for the personal tenant.
- **Removed content is deleted.** When a sync frame, a catch-up, a `404` or the person's own removal says that mail or
  a health record may be gone from a space, the kept answers and page texts that name it are deleted by the ids in
  their keys and bodies (`purgeMail`, `purgeRecords`); a catch-up that cannot tell the changes deletes all of the
  space's kept mail and records. A page with a text the server does not hold is never deleted by these purges: a record
  of a shared project is read-only and has none.

## Consequences

- Reading the same path in the personal tenant and in two spaces keeps three answers, and offline each scope answers
  its own.
- A space whose list read fails stays on the device until the next read that succeeds.
- A new part that keeps something read from the databases of a space must put the space into its key and must be
  forgotten by `OfflineLayer.forgetSpaces`.
- A new kept read or kind of shared content must be covered by those purges.
