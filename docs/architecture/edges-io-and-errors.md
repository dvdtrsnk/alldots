# Edges, I/O and errors

What every process boundary of the backend does: the HTTP API, the realtime socket, outbound
requests, logging, failure paths and shutdown. Tenant rules at the edge (trusted tenant sources,
same-origin check, auth throttles, admin gate) are in [tenancy-and-security.md](tenancy-and-security.md).
Transactions and side effects are in [transactions-and-side-effects.md](transactions-and-side-effects.md).

## Validate at the boundary, trust inside

- Validate external input where it enters: request bodies, query strings, path segments and headers;
  socket frames; webhook payloads; job payloads; NOTIFY payloads; provider and model responses;
  stored rows that a user could have written in an older shape.
- Validate against the domain of the column that stores the value, not just its JavaScript type.
  For example, an integer must fit `int4` and respect the sign the column implies. A bad value is a
  `400` naming the field, never a `500` from Postgres.
- Parse before use. `JSON.parse` sits in a `try`; a body may be `null`, an array or malformed. Every
  array gets a maximum length, every recursive walk over client-supplied JSON or schema gets a depth
  limit, and validation is explicit at the read site (`Buffer.from(s, "base64")` does not reject bad
  input).
- No `any` crosses a module boundary. After the edge has parsed a value into a typed one, inner code
  trusts the type. It does not re-check states the types exclude and has no defensive "cannot
  happen" branches. A check that guards a write against persisted state belongs in the write's own
  transaction (see [Application port](#application-port)), not in a second validation layer.
- Shared validators live in `backend/services/alldots-api/src/adapter/requestValidation.ts`
  (`assertUuid`, `requireJsonObjectBody`, …) and in the catalog's Zod schemas
  (`GENERIC_OPERATION_BINDINGS`, `parseOperationInput`).

## HTTP API

### REST contract

- Routes carry no version segment. Every change to the item envelope, the error contract or a
  route's request or response shape is additive:
  - fields may be added, but existing fields are never removed or repurposed;
  - error codes may be added to the closed enum (`ITEM_ERROR_CODES` in `adapter/errorContract.ts`),
    but an existing code's meaning and status never change;
  - a breaking change needs a new route or field name.
- A route that declares `space: "read" | "write" | "owner"` (`RouteDefinition`, the module manifest's custom route entry
  and its `ROUTE_MATRIX` entry, which `routeMatrixCoverage.unit.test.ts` compares with the mounted route) is also served
  in the space form `/api/spaces/<id>/api/<rest>` to a member of the space whose role allows that level, as described in
  [Requests in a space](tenancy-and-security.md#requests-in-a-space). A route without the attribute is personal only,
  and its space form is a 404.
- Every JSON response carries `Cache-Control: no-store` (`sendJson` in `adapter/http.ts`), written
  last so that a caller cannot weaken it.

### Request handling

Every route is mounted through `createAdapterRequestListener` (`adapter/adapterRoute.ts`), which
provides these, so no route reimplements them:

- authentication by the session cookie or `Authorization: Bearer`, before the handler runs, and the
  admin gate for `admin: true` routes; a `crossTenant: true` route runs its handler in system scope for any
  signed-in caller;
- a body cap on every read (`readRawBody`/`readJsonBody` with an explicit `maxBytes` per caller, `PayloadTooLargeError`
  mapped to 413). `readRawBody` has no default; a mounted route reads at most 1 MiB unless it declares its own
  `maxBodyBytes` (a custom route in its manifest entry);
- errors: a `ChokePointError` becomes `{ error: { code, details } }` at its status through
  `toErrorResponseBody`. `details` pass through `publicErrorDetails`, which drops anything that is not
  a flat record of primitives. A `pg.DatabaseError` (narrowed with `instanceof`) with a classified
  SQLSTATE is answered by `databaseErrorResponse` (`adapter/errorContract.ts`) with only its code:
  `23505` → 409 `unique_violation`, `23503` → 409 `foreign_key_violation`, `23514` → 400
  `check_violation`, and `40001`/`40P01` that outlived the transaction retry → 503
  `transaction_conflict` with `Retry-After: 1`. Any other error is logged and answered `500 internal_error`;
- the item of an answer and the item of a `version_conflict` are shown as the signed-in person reads them
  (`adapter/shownItems.ts`): with their own values of personal properties, without what only the owner is told, and with
  a rollup over a closed database hidden. It happens in the scope in which the handler ran, so a route only returns the
  stored row. `version` is the row's, and an answer stored under an `Idempotency-Key` stays raw and is projected when it
  is sent. An error of the projection is an error of the request. A route that answers a row inside a `body` projects it
  itself. The envelope functions of `adapter/itemEnvelope.ts` serialize a row as it is given: a test fails when a file
  outside `adapter/`, other than `itemsHandler.ts` whose routes project in their own transaction, imports one of them;
- authorization covers ownership of the resource being mutated, not just the existence of a session.
  An identifier in the body (a user id, a "decided by") is a claim to check against the
  authenticated identity;
- a foreign resource id gets the same status, body and headers as a random id. Resolve the
  resource inside the tenant before any conditional branch (ETag/304, cache headers, early return). The one
  exception is a session user naming something that another tenant of their own holds, moved or not: see below.

A request can arrive after its item moved between the user's personal tenant and a space, with the ids and at the
address it was made with. Only a session user's request is looked for (a run credential, a job, `/mcp`, a feed and a
voice session get the plain 404), and only among the user's personal tenant and the spaces they are an active member of
(`locateMovedItems`). It happens in one place (`adapter/movedItems.ts`, and `adapter/movedPages.ts` for the page and
upload listeners): after a route refused because something is not there (`not_found`, `validation_failed` or a
foreign-key violation), and, for a read whose filter or query names an item, before the route runs, since it would
answer an empty list. An item of a disabled app module is not looked for.

- A read by id, and a query, overview or timeline whose filter names a moved item, answer `410 item_moved` with
  `{ itemId, spaceId }` (`null`: the personal tenant), never an empty list. So does a read whose query names it.
- A write listed in `FOLLOWING_ROUTES` runs once more in the tenant of its subject, the item of its path or the one a
  new item is put under, through the same route, with the role read as for any request there, and answers with
  `X-Alldots-Space`. Databases, properties and relation definitions are translated by key, copied people, companies
  and files to their copies; properties that are personal in a space are written as the member's own, and those a
  personal tenant lacks are left out. A column key a return gave anew is replaced by the new one wherever a followed write names a column: a value, the
  relation of the path, a new item's relations and a view's configuration. Every non-`GET` route is in that list, in `STAYING_ROUTES` or in
  `FILTERED_READS`; a test fails for one in none. The writes to an inline database, its properties and views follow it
  by its own id, and a restore from the trash and an upload that attaches to an item follow that item.
  The areas of a project (`Projects.tags`) a write brings into a space from the person's own tenant, an ended space
  included, stay the person's own: no option of theirs is added to the space, the project there gets no value, and
  after the write has succeeded they go into the person's own `shared_project_places` row of the project, an empty
  list too. A late create gives its areas only to a row it makes and leaves an existing one as it is, so a repeated
  create undoes no areas chosen since. The space and the row are in two tenants: a failure between the two writes
  leaves the one in the space, and the request is answered with the error. An area that is no option of theirs refuses the write before anything is written in the space. A `PATCH` of
  nothing but the areas needs only the membership, writes nothing in the space and answers the project as it is there,
  with `409 version_conflict` for an outdated `ifVersion`.
  A `PATCH` whose `ifVersion` is not the item's adds no option to the space's schema; the write checks the version
  again, and one that loses a race in between may leave an option.
- A create or a relation write that links an item that stayed to one that moved leads to the latter's copy, or becomes
  a pointer edge, which takes no metadata except the `addedAt` of a task's host event. A link from a space's item to the member's own item becomes a pointer only
  for the owner of the shared project; for any other member the write, and a whole create that asks for it, stays
  refused. A link that leads to a copy is not restricted by this. A single value of a personal item is replaced, edge or
  pointer, in one transaction of the personal tenant. For a space's item the pointer is written first and the cleared
  edge second, so no failure loses both, and a repeat finishes the clear; an edge that replaces its pointer is written
  before the pointer is removed. `expectedTargetItemId` is met by the pointer or by the edge, and a
  pointer another request wrote since it was checked refuses the write with `409 version_conflict`. Between two shared
  projects it is `409 item_link_elsewhere`. A task put into an Event elsewhere, or closed in one, is a pointer too,
  and only while the task is live. A personal task's completion writes the `completedInEvent` pointer and the status in
  one transaction. A space's task, which the owner alone can close in an Event of their own, has its pointer in the
  personal tenant: the pointer is committed first and the status after it, and a repeat finishes a stop between them.
  The host-event `DELETE` routes remove a host pointer and, as for an edge, leave the completion. Reopening a personal
  task, or closing it in an Event of its own tenant, removes its completion pointer. A write in a space touches no
  personal tenant, so a space's task keeps its pointer until its project returns, which drops every completion pointer
  of a task that is not done.
  A pointer of a single-valued relation is refused when the item has an edge, and one whose target is held by at most
  one item when the target has an edge or another pointer. An edge of the personal tenant is read in the pointer's
  transaction. A space's edge and the pointer are in two tenants, so it is read before the pointer is written and again
  after, and the pointer that write made is taken back. The other way round, the route that adds an edge refuses one
  beside such a pointer. It reads the pointers before its write, and for a personal item again in the edge's own
  transaction, under the lock the pointer is written with (`pointerRivalEdgeWriteHook`). A space's edge and the
  pointers are in two tenants, so there the first read is the only one. A space's item set to a personal project is still shown
  under the space's root; its pointer takes effect when the project returns.
- A repeated create whose item left answers that item, and a repeated action whose answer was stored in the tenant the
  item left answers from that stored response. A repeated task of an action item answers the task made where the
  request knows its transcript.
- The former owner's request to a space whose project came back to them is followed into the personal tenant, from
  the commit of the return's move. The return keeps in `moved_ids` which id or key became which, so this works after
  the space is purged; after a second sharing the request goes through the personal tenant to the new space. Anybody
  else gets the 404 of an unknown space. An upload that names no item, the schema and a download of a blob by the id the
  space had are answered from the personal tenant the same way, with `X-Alldots-Space: personal`. A blob that moved is
  otherwise read at its new id alone, which the read of its item answers.

The MCP endpoint (`/mcp`, `src/mcp/mcpHandler.ts`) authenticates by bearer token and dispatches the
same generic catalog.

### Custom routes

- A module manifest may declare `customRoutes`. Each entry has a method, a path under `/api`, a
  `handlerExport` and one of exactly two justifications: `transactional-semantics` or
  `single-consumer-read`, and may raise the route's body cap with `maxBodyBytes` and open it to spaces with `space`. CRUD over module data belongs on the generic endpoints instead. A custom
  route still writes item and database state only through the choke point.
- `ModuleRegistry` refuses, at startup, two modules that claim the same method and path text.
  `alldots-api` mounts the active set (`getCustomRouteDefinitions()`) through the shared adapter.
- Matching follows declaration order: modules in load order, then each module's routes in manifest
  order, and the first match wins (`mountRoutes`, `adapter/routeTable.ts`). Routes are not ranked by
  specificity. When two routes of one method in one manifest overlap, the narrower is declared
  first (for example `mailThreadFacets` before `mailThreadDetail`). Overlap between two modules needs
  its own decision.
- A factory has the shape `(pool, dependencies) => AdapterHandler`. `CustomRouteDependencies`
  (`adapter/customRouteMount.ts`) is built by the composition root (`src/serve.ts`), and every member
  is optional. A handler reads a member with `requireCustomRouteDependency`, inside the request,
  never while the factory runs. A missing member fails that one request with
  `CustomRouteConfigurationError`, which becomes a generic 500, not a domain error.
- A handler in `packages/data` types its request from `data/customRoute.ts`, which mirrors the
  adapter's request structurally so the package imports no HTTP types: its context is the
  intersection of the parts it reads (`RouteParams & RouteBody & RouteUser`, ...), and it answers
  `CustomRouteResult`. The module also holds the parsers handlers share (`requireUuidParam`,
  `requestUrl`, `requireBodyObject`).

### Application port

- `backend/packages/application/src/genericApplicationService.ts` is the only implementation of
  `GenericApplicationPort`. It imports only `@alldots/data`'s public entry points and shared types,
  never a store file, SQL or a service. Each composition root builds one instance per `Pool` and
  dispatches every catalog operation through it.
- Transport adapters (REST, MCP, agent tools) only build the canonical command from their own input
  shape, validate it with the binding's Zod schema and dispatch (`dispatchGenericOperation`). They
  never reimplement a business rule, and they never build their own `createChokePoint` for an
  operation the catalog covers.
- Anything that must be atomic with the write (idempotency, events, ownership, locked or archived
  checks, ordered invariants) is checked inside the choke-point transaction. Do not split it into a
  pre-check call followed by a write call.
- A port method outside the catalog exists only to return results from a single choke-point
  transaction. It is REST-only, validated with the matching catalog operation's schema, built from
  existing choke-point calls and named `<operation>With<Extra>` (`patchPropertyWithDatabase`, `deletePropertyWithDatabase`). If a
  second transport needs the same shape, it becomes a catalog operation.
- `packages/shared` never imports `packages/data` (dependency-cruiser rule `no-shared-data-import`).
  `shared/src/genericOperations/rows.ts` mirrors the data row types by hand and is updated in the
  same change as `packages/data/src/types.ts`.

### Bounded reads and pagination

- Every list read has a cap, and every walk over stored structure has a bound and remembers what it
  has visited:
  - `getItemPath` (`chokePoint/itemReads.ts`) stops after 1000 elements or at a repeated id, and never
    fails on a stored cycle;
  - creating a subpage refuses a parent chain with a cycle or with more than 1000 pages
    (`ValidationError` on `parent`).
- Keyset pagination keeps timestamp ties. `GET /api/notifications/resolved` takes `since` and
  optional `afterId`, orders by `(resolved_at, id)`, caps a page at 500 rows and returns
  `nextCursor`. The timestamps are formatted in SQL with six fractional digits and never pass
  through a JS `Date`.
- `page.changes` (`docs/pageChanges.ts`) replays history in one `repeatable_read` snapshot, in
  `update_id` order. It replays at most 5000 updates and 16 MiB, reads sizes before bytes, and stops
  once `limit` is filled. Exceeding the budget is a `ValidationError` on `since` with reason
  `history_window_too_large`.
- Page HTTP bindings: `POST /api/items/:id/page/insert` (`page.insert`, `core.page.write`),
  `GET /api/items/:id/page/changes` and `GET /api/items/:id/page.md` (the HTTP binding of `page.get`
  with `format: "markdown"`). `page.createSubpage` is on `core.item.write`.

### Subtree scope of project reads

- A read that scopes content by a project takes the query parameter `includeSubprojects`: `GET /api/items/:id/related`
  of a project, `GET /api/mail/threads`, `/changes` and `/facets` under it, and `GET /api/transcripts`. Absent means
  `true`, the project and its live subtree; `false` is the project's own content. What the subtree is and what each read
  counts is in [data-model-and-writes.md](data-model-and-writes.md#the-project-tree). The response shapes are the same
  either way.
- One parser serves every one of these reads (`parseIncludeSubprojectsParam`, exported by `@alldots/data`). Absent means
  `true`; otherwise exactly one occurrence that is the literal `true` or `false` is accepted. Anything else (`1`, `TRUE`,
  an empty value, a repeated parameter whatever its occurrences say) is 400 `validation_failed` with `details.field`
  `includeSubprojects`, decided before the read. A value that does not apply (an item that is not a project, a list
  without `projectId`) is validated all the same and changes nothing.
- `GET /api/items/:id/related` parses it in the handler right after the id and before the item is looked up, so a bad
  value is 400 for an unknown and a foreign id alike, and a valid value on a foreign id answers as a random id does, 404
  `not_found`. The parsed boolean is the optional `includeSubprojects` of the operation `relation.related`, whose schema
  REST, agent tools and `/mcp` share; a caller that sends none (an agent tool) gets the application service's default,
  `true`.
- The mail and transcript reads parse it in their route handlers with the same function. Their list of an unknown or
  foreign `projectId` is empty, as it is for a random id.

### Reading many tenants at once

A shared project is one more tenant of each of its members, so two routes answer for many tenants in one request. Both
are `crossTenant: true`, read one tenant at a time in a transaction of its own, and take the tenants a person has from
their memberships as they are during the request.

- `GET /api/sync/connect?since=personal:<cursor>,<space id>:<cursor>` (`syncConnectHandler.ts`) answers
  `{ tenants: [...] }` for the personal tenant and every space the caller is an active member of
  (`acrossUserTenants`). Each entry is `{ tenant, space, cursor, reset, changes, schema, error }`: `tenant` is
  `personal` or the space id, `space` is the entry of `GET /api/spaces` (`null` for the personal tenant), `cursor`,
  `reset` and `changes` are those of `GET /api/sync/changes` since the cursor `since` names for it, and `schema` is
  `{ version, databases: [{ id, key, properties: [{ id, key }] }] }`. `version` is a hash of the body
  `GET /api/schema` answers this person in this tenant, without `tenant.today`; both routes build the body with one
  function (`schemaBody.ts`). A tenant in `since` that the caller does not have is not looked at; a malformed or
  repeated one is a 400.
  - A tenant whose changes or schema cannot be read has `error: { code }`, `null` in `cursor`, `changes` and `schema`,
    and keeps its `space`. The personal tenant is always listed.
  - A space whose profile cannot be read is logged and left out, as `GET /api/spaces` leaves it out. So is a space
    whose membership ended while the request ran.
- `POST /api/batch-read` (`batchReadHandler.ts`) takes `{ entries: [{ tenant, method, path, body? }] }`, at most 60,
  and answers `{ entries: [{ status, etag, body }] }` in their order. An entry runs `POST /api/databases/:id/query` or
  `/facets`, or `GET` of the habits, the calendar timeline, agenda and reminders, the search, `/api/transcripts`, the
  open approvals or their count; `path` is the personal form, and `tenant` picks the space form. Each entry goes
  through the dispatcher as a request with the session and origin of the batch, so authentication, the membership
  check, the scope, the role and the error mapping are those of the single route. Any other method or path, a space
  path included, is answered `404 not_found` in its place without running anything.
  - Entries run one after the other. The bodies of an answer add up to at most 8 MiB; an entry whose body would pass
    that, or one not started within 15 s of the batch or after its caller hung up, has `status: 0` and `null` in
    `etag` and `body`, and the client asks for it again.

## Realtime

### Channels and tenant envelope

- `alldots_events` and `alldots_agent_stream` (`backend/packages/realtime/src/pgNotifyPublisher.ts`)
  carry `{ "tenantId": <uuid>, "message": … }`. Postgres builds the envelope with
  `app_tenant_default()` in the publishing statement, never from the message body. `session_revoked`
  takes the tenant of the session's user instead.
- The `LISTEN` connection is opened under `runAsSystem`. Each envelope is validated and then handled
  under `runInTenant(envelope.tenantId)`. An envelope that fails validation is dropped with one
  `realtime_message_without_tenant` warning, which names the channel and type and never the content.
- Delivery goes only to the sockets that `isRecipient(client, tenantId, userId?)` in `syncServer.ts`
  chooses: open sockets that receive that tenant, optionally narrowed to one user. A socket receives its user's
  personal tenant, which is the tenant it authenticated with, and every space in which its user holds an `active`
  membership of an `active` space. `sendToTenant` sends to them at once; `sendUnlessClosed` sends the `item`,
  `relation`, `schema` and `inboxCards` invalidations to them once the closed database gate has let the message
  through. There is no broadcast.
- A socket stays bound to its session. Its spaces are read in system scope (`listActiveSpaceMemberships`) when it
  connects, before the upgrade completes, and again for each socket of a user whenever `alldots_membership` names that
  user. Every write of `tenant_memberships` (`membershipsStore.ts`) publishes `{ "spaceId", "userId" }` on that channel
  in the writing statement, so Postgres delivers it on commit and never on rollback, and a space that becomes `active`
  publishes it for its active members (`membershipSignal.ts`). The sync server treats the signal as a hint: it
  validates the two uuids, reads the user's spaces again, and applies the result at once, so what a payload claims
  grants nothing. A message that arrives while a read is running waits for it, in arrival order, and is delivered by
  the spaces the read found. A space the user no longer has loses its queued frames and the socket's documents of it;
  a space that was added starts delivery without a reconnect. A read that fails closes that user's sockets with 1012.
  The tenant deactivation signal (`alldots_tenant_status`) of a space, which `serve.ts` hands to
  `syncServer.closeTenant`, ends that space's delivery to every socket the same way and closes no socket.
- A frame of a space carries `spaceId`; a frame of the personal tenant carries none. The binary document frames
  have no room for one, and the client opened the document with its `spaceId`. An `item`, `relation` or `schema`
  invalidation of shared content reaches every socket of its tenant, whoever wrote it and whether or not the writing
  scope carries a member: `wireRealtimeHooks` drops the writer's `userId` from it in spaces and in personal tenants
  (`toRecipients`, `realtimeHook.ts`), while the process that wrote hears the event with the writer. An `item` one that
  names a member because their personal values changed (`memberOnly` on the event) keeps the user and reaches that
  member alone, and so do the user-addressed scopes (`approvalRequest`, `agentRuns`, `notificationPreferences`,
  `badgeCounts`, `account`) and the notification frames.
- The hooks of `wireRealtimeHooks` publish after the commit they announce, in the tenant of the writer's scope but
  without its member, as *Requests in a space* of `tenancy-and-security.md` describes. A change of a member who was
  removed or left right after it is therefore announced and logged like any other.
- Inbound frames resolve inside the socket's tenant. `doc:open` looks up the document under RLS,
  doc-sync subscriptions are keyed by `tenantId:docId`, and agent watchers and deltas are matched on
  tenant (agent run watching is personal). `forwardNotification` re-checks the fetched row's `userId` against the
  payload. `doc:open` takes an optional `spaceId`: with one, the socket's user must hold an active membership in that
  active space, else the open is dropped exactly like an unknown document, and the document's reads and writes run
  in `runInSpace` as that member, so every transaction re-reads the membership and the write is attributed to them.
  When the document left because its item moved, the socket's user is told so with `doc:moved` (below), for `doc:open`,
  an update and a space the user has left alike. A viewer's update (SyncStep2 or Update) is refused like an update to a closed document, without a write, a fan-out
  or an acknowledgement, and the viewer keeps receiving the other members' updates. A membership that has ended, a
  role that has changed and a space that has left `active` apply to the next frame and the next update.
- Every use of a document asks whether a disabled app module closes it, not only `doc:open`: the app module
  can be switched off while a socket has the document open. The question is the person's page access check of
  the page operations (`isPageOpenToPerson`, `assertAgentPageAccess` for the person), so a page is closed when
  its item lies in a closed database (one an app module owns, or an inline database under an item it hides), when it is
  a satellite of a disabled app module, and when it is a subpage whose root host is one of them: the page of a Book's
  subpage is as closed as the Book's own. `doc:open` of such
  a document is dropped exactly like an unknown document, and so are a SyncStep1 for it, an update to it (refused
  without an acknowledgement), the fan-out of an update of it and its document invalidation. In each case the
  socket also loses its subscription, a re-sent `doc:open` included. A trashed item's document still opens. The
  closed databases are read from the database in the socket's tenant scope each time, never from a cache.
- What carries the page content is checked and done in one transaction that holds the app module's
  switch rows `FOR SHARE` (`withAccessibleDoc` in `docSync.ts`): the answer to a SyncStep1, the bytes of a
  fan-out, and an update's write. A `PATCH` that closes the database waits for that transaction, so it
  cannot commit between the check and the read or write it allowed; the frame is sent right after the
  commit. The lock is taken only where an app module can close the page (a host database that an app module
  owns, an inline database, or a Projects, Files, Inbox or Pages host, as the page operations take it): typing in any
  other page never waits for a `PATCH`. `doc:open` takes the same lock for the length of its own check and holds nothing after it.

### Payloads

- Frames are thin: identifiers, `op` and `updatedAt`, never a row's content. A client heals by
  refetching over REST. The server never buffers or replays a missed frame; a reconnecting client asks the
  change log what it missed instead ([Catch-up after a reconnect](#catch-up-after-a-reconnect)).
- `OutboundFrame` carries an optional `spaceId` on every text frame, set by the sync server when the frame is about a
  space (`labelled` in `syncServer.ts`) and never read from a message. `doc:ack` of an update to a space's document
  carries it too. `doc:open` of a space is `{ "type": "doc:open", "docId", "spaceId" }`.
- There are two exceptions. The `notification` frame carries the resolved row, and doc-sync frames
  (`docSync.ts`) carry Yjs bytes. When a referenced `doc_updates` row is gone, doc sync falls back to
  a full SyncStep2 from `doc_snapshots`. Doc-sync writes are rate-limited per socket
  (`MAX_UPDATES_PER_WINDOW`), and inbound frames are capped (`MAX_INBOUND_FRAME_BYTES`).
- `spaces` tells a user's sockets that their list of shared projects changed, and with it that everything is to be
  read again. It follows every membership signal (a sharing, an acceptance, a removal, a change of role, an end; and, to
  the invited account alone, an invitation that is made, renewed, revoked, declined or whose space stops being
  active) and
  stands for the live message `{ "type": "reset" }` of `publishSyncReset`, which no client sees.
- `doc:moved` (`docId`, `itemId`, `movedTo`) answers a socket that uses a page whose item is now in another tenant of
  its user; the page there has a document of its own, which the client asks for by the item.
- Document invalidations are coalesced per `tenant/docId` (`docInvalidationThrottle.ts`): one leading
  lookup, one dirty flag, and one fresh tenant-scoped read at the trailing boundary of a 1 s window.
  At most one lookup runs per key. The trailing read sends the current persisted state, even when
  its `lastEditedAt` is smaller than one already sent. `close` stops new reads and waits for the
  lookups it owns.
- A database is closed while its app module is off. `item`, `relation`, `schema` and `inboxCards` invalidations
  pass `closedDatabaseGate.ts` before they are sent: it reads the tenant's closed databases from the database
  in the tenant's scope, never from a cache, and drops what names one. A `relation` invalidation names
  both ends of its edge (`databaseId` and `counterpartDatabaseId`, set where the edge is announced and not
  sent to a client) and is dropped when either end is closed. An `item` or `relation` invalidation also
  names an item (the one that holds the edge, for a relation), and the gate drops it when a disabled app
  module hides that item although its database is open (`listAppModuleHiddenItemIds`): a Pages subpage
  under a hidden host, a satellite such as the system project of a closed database or a Files item only it
  links to, what hangs under a satellite, and a proposal card that targets a closed database, trashed
  or live. An `inboxCards` invalidation names a proposal card and no database, and the gate drops it for the same
  card test: a card that targets a closed database, and a recording card or the card of a transcript while Transcripts
  is off. The item test is skipped while no database is closed. The other end of an
  edge is known by its database only, so an edge from an open item to a hidden item of an open database
  (a satellite project) is still announced as a change of the open item, which a client refetches and
  reads without the edge. The `schema` invalidation of an app module switch (`appModuleSwitch`) is never
  checked: it is sent at once, even for a closed database, so a client drops it, and it does not depend on
  a read that can fail. A document invalidation is dropped when the lookup that resolves it finds its item
  in a closed database or hidden by a disabled app module (`isPageOpenToPerson`).
- A `notification` frame, created or read-state, is not sent for a notification that a disabled app module hides:
  `forwardNotification` fetches the row with `getNotificationById`, which answers `null` for it, so the frame is
  dropped like one for a deleted notification. Those are an `automation_error` of a closed database, an
  `approval_pending` whose approval request names data a disabled app module hides (an item, a database, a property, a
  view, a heartbeat or a rule of it), a `heartbeat_error`, `agent_run_error`, `agent_guidance_drift` or
  `agent_guidance_drift_resolved` of a heartbeat or project that a disabled app module owns, and a `semp_problem`
  about any of them, a failed reply in the tick thread of such a heartbeat included (the _Problems and notifications_
  and _Approval requests and their notifications_ bullets of
  [data-model-and-writes.md](data-model-and-writes.md#app-modules)). That check reads the switches without a lock, so
  a frame decided just before a `PATCH` closes the database can still arrive after it.
- The gate decides the messages of a tenant in arrival order, in one read per batch that arrived while the
  previous read ran. A frame goes to the sockets that were open when its message arrived and still are, and
  nothing is read for a message that no open socket of the process would receive. A read that fails drops
  its messages and logs, because a frame about a database that may be closed is never sent unchecked.
  `close` drops what is still waiting and waits for the reads running. The read takes no lock: a frame is
  a thin reference to a change that was committed while its database was open, so one decided just before
  a `PATCH` closes the database can arrive after that `PATCH`'s own frames, as a frame waiting in a slow
  socket's coalescer can. It carries identifiers only.

### Catch-up after a reconnect

- The messages on `alldots_events` that a client acts on are also logged in `sync_changes`, a tenant table
  with RLS, by the same statement that sends the `NOTIFY` (`publishWithChangeLog` in
  `backend/packages/data/src/sync/syncChangeLog.ts`, called by `publishRealtimeMessage`): the row and the
  notification go out together or not at all. A row names the one user the message is delivered to, or none
  for every user of the tenant or space, by the same rules `isRecipient` applies (`changeLogOf` in `pgNotifyPublisher.ts`);
  a message dropped for want of its user is not logged either. Document updates, agent stream deltas and
  `session_revoked` are not logged: pages are read from `docs.last_edited_at` instead, and the others are
  not state a client keeps. A message published outside a tenant scope is sent and not logged.
- Each logged change deletes up to 100 of its tenant's rows older than `SYNC_CHANGE_RETENTION_HOURS` (24 h).
  The log is not exported and not a durable record.
- `GET /api/sync/changes?since=<cursor>` (`syncChangesRoute.ts`) answers `{ cursor, reset, changes }`: the
  changes the caller would have been told from the cursor's time on, each once, as `{ scope, …identifiers }`,
  the pages edited as `{ scope: "doc", itemId }`, and the notifications as `{ scope: "notifications" }`. A cursor
  is a time in microseconds since the epoch, taken when the read began, so it tells a caller nothing about other
  tenants. The read starts 30 s before the cursor, because a change is stamped when it is logged and its
  transaction can commit later; a change handed out twice only costs a second read.
- The route serves a space (`space: "read"`): `GET /api/spaces/<id>/api/sync/changes` reads that space's log in its
  scope for a member of any role, and a caller who is no member gets the unknown-space 404. A space's log holds the
  changes for every member and the changes addressed to one member, so a member reads the shared changes of the
  space and their own personal-value changes, and nothing of another member's. A client keeps one cursor per tenant
  it reads, because a cursor is a time in that tenant's log.
- What the closed database gate drops is left out by the same decision (`withheldInvalidations` in
  `backend/packages/data/src/appModules/withheldInvalidations.ts`, which the gate calls too); a page is left out
  as an `item` invalidation of its item would be.
- `reset: true`, with no changes, tells the client to read everything again: without a cursor, for a cursor in
  the future or older than the retention less the 30 s, for a catch-up over 2,000 rows or 500 changes, and for one
  that reads a logged `reset` (`publishSyncReset`), which a write of very many rows leaves in place of one change per
  row. A malformed cursor is a 400.

### Backpressure and outages

- Every outbound frame goes through `sendWithBackpressure` (`backpressure.ts`), never `ws.send`. Above
  `MAX_BUFFERED_BYTES` (4 MB) it closes the socket with 1013 and never drops a frame silently.
- While a socket is behind, item-scope invalidations are coalesced per `(databaseId, itemId)`, keeping
  the newest frame (`invalidationCoalescer.ts`). Only thin, idempotent frame types may be coalesced.
- Losing or regaining the `LISTEN` connection closes every socket with 1012. Clients treat 1012 and
  1013 as "reconnect and refetch": what changed, through the catch-up, or everything when it answers `reset`.
- Closing a tenant's sockets for a revoked session or a deactivated tenant uses 4401.

## Outbound requests

### Stored user-supplied URLs

A URL that a user supplies and the server will request later is validated when it is accepted
(`validateWebPushEndpoint`, `backend/packages/data/src/push/webPushEndpointValidation.ts`, as the
baseline):

- `https:` only, no userinfo, and no explicit port unless the protocol needs one;
- the host is a DNS name, and `localhost`, `*.localhost` and every IP literal are refused.

A bad URL is a `ValidationError` naming the field. The stored value is never normalised. Where a
feature can avoid taking a URL at all, it does.

### Connect-time address policy

- Every request to a user-supplied host goes through `backend/packages/data/src/net/outboundAddressPolicy.ts`:
  - `createOutboundHttp()` builds a `fetch` (undici) and an `https.Agent`;
  - `createPolicyLookup()` is used by raw TCP/TLS clients, including IMAP and SMTP in
    `mail/mailServerConnections.ts`.

  Node's global `fetch` or a default agent is never used for such a host.

- The lookup resolves once (`dns.lookup(…, { all: true })`), refuses the connection with
  `OutboundAddressNotAllowedError` unless every address is allowed, and pins the socket to the vetted
  address.
- The denied ranges are a `node:net` `BlockList` (loopback, RFC 1918, CGNAT, link-local,
  documentation, multicast, reserved, ULA, and IPv4-mapped or NAT64 judged by the embedded IPv4).
  Addresses are compared numerically, never as strings.
- IP-literal hosts and non-`https:` protocols are refused by the client itself, and redirects are
  refused (`redirect: "error"`). A caller that must follow redirects asks for `redirect: "manual"`,
  gets the 3xx back unfollowed and requests the target through the same client, so every hop passes
  the policy; only the CalDAV session (`calendar/sync/adapters/caldav/caldavHttp.ts`, at most three,
  each inside the account's credential scope, which only a well-known delegation of an account with no
  CalDAV server stored may move, once, on the first redirect off the well-known address's origin) does.
- MCP maps a refusal to `McpConnectionError("address_not_allowed")`. Web push treats it as a
  permanent failure and revokes the subscription.
- `allowLoopbackOutboundForTests()` throws unless `NODE_ENV=test` and is exported only from test
  support.
- Host egress filtering by service uid (`deploy/README.md`, "Egress of uid alldots") stays the second
  layer.

### Timeouts, caps and release

- Every outbound call has a timeout, including handshakes (MCP `initialize`). A wrapper combines the
  caller's `AbortSignal` with its own deadline (`AbortSignal.any`).
- Every response body has a size cap, fallback paths included. Results accumulated over many calls
  (an IMAP fetch, paginated listings) cap both count and total size.
- Release what you open on every path. Use `withClient(pool, fn)` or `withTransaction` (`db/pool.ts`)
  rather than a bare `pool.connect()`. Nothing that can throw runs between acquiring a resource and
  entering the `try` that releases it. A listener registered per connection is removed when the
  connection is replaced.
- Each MCP connection and web-push send builds its own connection pool and destroys it afterwards.
- A refusal the call asked for (an AI gateway budget refusal, a provider 429) is surfaced, not
  retried in a loop.

## Logging

- Each process creates one named root logger with `createLogger(name)` (`backend/packages/shared/src/logger.ts`).
  It writes newline-delimited JSON to stdout, and `LOG_LEVEL` (default `info`) selects the level.
  The logger belongs to the process entrypoint and is never exported for another process to use.
- Every executable entrypoint calls `installFatalHandlers(logger)` before its startup work. An
  uncaught exception or unhandled rejection writes one fatal record and exits non-zero.
- The factory redacts authorization headers and password, token and credential fields. That is a
  backstop, not permission to log secrets.
- Logs are not tenant-scoped. A log line or client-facing error carries ids, counts, error `name` and
  known `code`, and never user content (item properties, mail subjects, bodies or addresses, file
  names, prompts, model output) or a secret. Never log a caught error object raw: its message and
  properties can carry the content that failed.

## Error handling

- **Never swallow.** No empty `catch`, `.catch(() => {})` or `void promise` that can reject, including
  an injected async function you assume never rejects. When a failure genuinely does not matter,
  log it at the right level and say in one line why it is safe to go on. An empty `catch` written
  for one expected throw catches every unexpected one too, so catch the expected error by type or
  code and rethrow the rest. A memoized promise evicts itself when it rejects.
- **Never map an unknown exception to a domain error.** Catch only what you can identify (a typed
  error, a SQLSTATE, a provider code) and let everything else propagate to the adapter's
  `500 internal_error`. An infrastructure failure (a dropped connection, a timeout, a bug) never
  becomes `ValidationError`, `NotFoundError` or any other user-facing code. Lock contention such as
  `55P03` reaches the caller unchanged unless a decision maps it.
- **Cleanup failures never replace the original error.** `ROLLBACK`, closing a pool, removing a temp
  file or releasing a lock in `catch` or `finally` gets its own `try`/`catch`, which logs the cleanup
  failure and rethrows the primary error. `withTransaction` does this and destroys a connection whose
  `ROLLBACK` failed. Within one failure path the write that closes the state (mark failed, release the
  claim) comes first. Best-effort extras come after it in their own `try`.
- **Provider failures that carry secrets stay private.** Errors from OAuth, mail servers, MCP servers,
  model providers and similar sources can embed client secrets, tokens, URLs or content. Keep the
  original as the internal `cause` for diagnosis, and at every public boundary (HTTP body, socket
  frame, agent tool result, CLI output, log line) project only a fixed, safe classification such as
  a status, a short provider code or a fixed failure line. See `mail/oauthTokenExchange.ts` (status and short
  provider code only) and `agentTools/describeModuleToolFailure.ts` (class name and code only).
- **Leave state consistent and report the outcome you had.** A run marked started is reset or closed
  with an error status when its work throws. A step that did not do its work does not report
  success, and a partial success is its own outcome in the return value.
- **One step, one failure path.** Do not wrap several awaits in one `catch` when some of them commit
  something. Give each segment the handling its state needs. A refactor keeps the error types,
  statuses and bodies of the code it moves.
- An expected refusal is a `ChokePointError` subclass (`backend/packages/data/src/errors.ts`) with a
  code from the closed enum.

### Records that must survive a failure

An append-only row whose purpose is to record a failure (a failed `login_attempts` row, an attempt or
audit row that may stand alone) is written as an auto-committed statement on the `Pool`, never on the
client of an enclosing transaction that would roll it back. Such a function takes a `Pool`, not a
`Pool | PoolClient`, and says so in its docstring. Ordinary state writes never use this pattern.
Test it through the real route, not a shared test transaction.

## Shutdown

- A process stops in dependency order. In `alldots-api` (`src/shutdown.ts`) the order is:
  1. the tenant deactivation listener, bounded by `LISTENER_CLOSE_TIMEOUT_MS`;
  2. the sync server (1012 to every client, `LISTEN` released);
  3. the voice server (1012 to every client);
  4. the HTTP drain (`SHUTDOWN_DRAIN_TIMEOUT_MS`, then `closeAllConnections`);
  5. the Gmail Pub/Sub dispatcher;
  6. the mail live-sync root;
  7. the queue runtime;
  8. the kept IMAP sync sessions (each closes with a bounded LOGOUT);
  9. the speech guard pool, then `pool.end()`, each bounded by `POOL_END_TIMEOUT_MS`.
- A server tearing itself down uses `terminate()`, not a `close()` handshake that one unresponsive
  client can hold forever. The sync and voice servers' 1012 close is the exception, and it is safe
  only because their `WebSocketServer`s are `noServer: true`.
- Set a `closed` flag before the shutdown loop and check it when in-flight work resolves, so a late
  completion (an authentication that attaches its socket) is rejected.
- A bounded wait that elapses is not evidence that the work stopped. Log it and move on, and keep
  observing the underlying promise.

## Service entrypoints and packaging

- A workspace package that a compiled entry reaches has `main: dist/index.js`, `types: src/index.ts`,
  and a root export with the ordered conditions `types: ./src/index.ts`, `browser: ./src/index.ts`,
  `default: ./dist/index.js`. Plain Node loads the build, and type checking and browser consumers
  use source. Subpaths get an entry only where they already exist (`@alldots/queue` and
  `@alldots/data` `./testSupport`).
- The three backend Vitest configs alias each such root, spelled exactly `^@alldots/<name>$`, to its
  `src/index.ts`, so the test tiers run against source.
- `backend/scripts/check-native-entrypoints.mjs`, run as the last step of the backend image build
  (`deploy/docker/backend.Dockerfile`), starts every compiled entry with only `PATH` and `HOME` set. Each
  entry must reach its own configuration refusal without a module-resolution failure.
  `nativeEntrypoints.e2e.test.ts` fails when a deployed entry is missing from the checker's table.
  A package that an entry newly reaches gets the manifest contract in the same change.
