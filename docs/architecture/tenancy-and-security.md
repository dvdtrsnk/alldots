# Tenancy and security

A tenant is a complete, isolated Alldots environment. It is either a user's personal tenant, 1:1 with that
user, or a space that several users share through memberships. Tenants share no rows; the rows of a space name
its members by their user ids. All tenants live in one database and one schema. Postgres row-level security
(RLS) isolates them, and a tenant scope that every process carries in memory selects the tenant.

Related documents:

- [../operations/database-roles.md](../operations/database-roles.md): the runtime roles, their
  grants per table, the DDL functions and the router function table. This document gives the rules
  and does not repeat those tables.
- [../operations/tenancy.md](../operations/tenancy.md): the go-live security gate and its open
  production evidence.
- [data-model-and-writes.md](data-model-and-writes.md), [transactions-and-side-effects.md](transactions-and-side-effects.md)
  and [edges-io-and-errors.md](edges-io-and-errors.md) for the write path, locking and the request edge.

## Tenant isolation

### Row-level security

- `tenants(id, kind ∈ personal|space, status ∈ provisioning|active|suspended|deleting, created_at,
status_changed_at)` is global. `users.tenant_id` is `NOT NULL UNIQUE` and names the user's personal
  tenant, and `users.role ∈ admin|member`.
- `app_current_tenant()` is `NULLIF(current_setting('app.tenant_id', true), '')::uuid`. The `NULLIF`
  is required: once a transaction-local `set_config` ends, the setting reads `''`, not NULL.
- `app_tenant_default()` returns `app_current_tenant()` and nothing else. It does not fall back to a
  sole tenant. Outside a scope a tenant table shows no row, and an insert that relies on the default
  is refused.
- Every tenant table has:
  - `tenant_id uuid NOT NULL DEFAULT app_tenant_default() REFERENCES tenants(id)`;
  - `ENABLE ROW LEVEL SECURITY`;
  - the RESTRICTIVE policy `tenant_isolation USING/WITH CHECK (tenant_id = (SELECT app_tenant_default()))`;
  - the PERMISSIVE policy `tenant_rows USING (true) WITH CHECK (true)`.

  The isolation policy is restrictive, so no later permissive policy can widen it.

- `FORCE ROW LEVEL SECURITY` is not used. The migrating superuser owns the tables and bypasses RLS
  anyway. What protects the data is that no runtime role is a superuser, has `BYPASSRLS` or owns a
  table. Every service checks this at startup (`backend/packages/data/src/db/runtimeRoleAssertion.ts`).
- Child tables reference their parent through composite tenant-consistent foreign keys over
  `(tenant_id, …)`, so a child row cannot point into another tenant. A key to an item is only
  `(tenant_id, <column>) REFERENCES items (tenant_id, id)`, with no single-column twin
  ([data-model-and-writes.md — Storage](data-model-and-writes.md#storage)).
- An operator with superuser access can read every tenant. There is no per-user content encryption
  beyond the secrets described under [Third-party secrets](#third-party-secrets).

### Table classification and unique keys

- Every table carries `COMMENT ON TABLE <t> IS 'alldots:tenancy=tenant'` or `'alldots:tenancy=global'`,
  written by the migration that creates it. Global is only for identity-plane, admin-plane and
  operator tables that hold no user content. `project_transfers` is global because a transfer belongs to two tenants;
  it holds ids and states only.
- Every unique index, unique constraint or primary key on a tenant table leads with `tenant_id`.
  Two exceptions: a server-generated surrogate key, and a key scoped by the server-generated id of a
  parent row in the same tenant (such as `properties (database_id, key)`). Unique and foreign-key
  checks ignore RLS, so any other global key works as an existence oracle and lets tenants collide.
- Keys that stay global on purpose: `users.email`, token hashes, `graph_subscription_id`, push
  endpoints and device tokens, process and check keys.

### Tenant kinds and memberships

- `tenants.kind` is `personal` or `space`. A personal tenant belongs to exactly one user, through
  `users.tenant_id`. A space has no row in `users`: a trigger on `users` refuses a user bound to a tenant of
  another kind, on insert and on a change of `tenant_id`.
- `tenant_memberships(tenant_id, user_id, role, state, created_at, state_changed_at, calendar_write_through)` is global, with the
  primary key `(tenant_id, user_id)`. `role` is `owner`, `editor` or `viewer`; `state` is `active`, `left` or
  `removed`. A row stays after the member leaves or is removed, so a reference to that member stays valid.
- A tenant has at most one `active` `owner`, held by a partial unique index. An owner row in state `left` or
  `removed` does not count, so a new owner can be added next to it.
- A personal tenant has exactly one membership: its user, `owner`, `active`. A trigger on `users` inserts it
  in the statement that inserts the user, so no user exists without it. The tenant purge deletes the
  tenant's membership rows before its users.
- A reference from a tenant table to a user is `(tenant_id, <user column>) REFERENCES
tenant_memberships (tenant_id, user_id)`, next to the single-column key to `users (id)`. It accepts a member
  of the row's tenant in any state and refuses everyone else.
- `member_property_values(tenant_id, user_id, item_id, property_id, value, updated_at, copied_from)` holds one member's value of a
  personal property of a space item. It is a tenant table with both row-level policies; `alldots_data` writes it and
  `alldots_side` only reads. Its keys are `(tenant_id, user_id)` to `tenant_memberships`, `(tenant_id, item_id)` to
  `items` and `(tenant_id, property_id)` to `properties`, the last two deleting the row with the item or property.
  Every read and write of it is keyed by the member in the request's scope; the table's row-level security isolates
  tenants only. The export of a space, a job without a member, reads the rows of the member who requested it. The purge
  of a user deletes their rows before it deletes their membership.
- `task_habits(tenant_id, user_id, series_id, enabled_on, ended_on, schedule_epochs)` holds one person's habit of a
  series of tasks, in a personal tenant and in a space, with both row-level policies, the primary key
  `(tenant_id, user_id, series_id)` and a key `(tenant_id, user_id)` to `tenant_memberships`. It is each person's own:
  every read is keyed by the person of the request, while a schedule change or the end of a series writes everybody's
  rows of it. Leaving a space and removal from it delete the member's rows in the transaction that ends the
  membership; the rows of a deleted account go with the purge of the account. The export of a space holds the rows of
  the member who requested it.
- `space_profiles` is a tenant table keyed by `tenant_id` that holds a space's name, locale and project. Its columns
  `color` and `icon` are unused leftovers that no code reads or writes. A trigger refuses a row whose tenant is not of
  kind `space`. `project_item_id` names the project the space is of, with a composite key to `items` that is checked at
  the commit and deletes nothing; it is null until the project has moved in, and again once a return has moved it back
  and the space is `deleting`. An `active` space without it cannot happen: reading its summary fails, so the list of
  spaces logs it by id and leaves it out, and `project` is never `null` in the answers of `GET /api/spaces`, of the
  offers of invitations and of an acceptance. The locale and the time zone of a space are its owner's at the moment of
  the sharing, and nothing changes them later.
- `project_transfers` is a global table (`id`, `owner_user_id`, `personal_tenant_id`, `space_tenant_id`,
  `project_item_id`, `direction`, `trash_after`, `state`, `lease_id`, `lease_until`, `attempts`, `progress_at`,
  `error_code`, `bytes_total`, `bytes_done`, `calendar_write_through`, `removed_member_ids`, `unrestored_counts`, `created_at`,
  `finished_at`, `source_tenant_id`, `target_tenant_id`, `target_project_id`) with the primary key `id`: one move of a
  project between its owner's personal tenant and the space it has of its own, or of a single item into, out of or
  between shared projects (direction `item`; see _Project spaces_). It holds ids and states and
  no content; a failure is stored as a code. Two partial unique indexes allow one `preparing` transfer per project and one
  per space; the second leaves out the direction `item`, of which several items may be on their way at once. The space and the project have no key, since a finished transfer outlives the purge of its space; the owner
  and the personal tenant have one. Its only writer is `projectTransfer/transferStore.ts`, and only `alldots_data` holds a
  privilege on it. The purge of a space leaves its rows, and the purge of a personal tenant deletes those of its user.
- `backend/packages/data/src/tenancy/membershipsStore.ts` reads memberships: the active role of a user in a
  tenant (`getActiveMembership`, and `lockActiveMembership`, which holds the row `FOR SHARE`) and the
  user's active memberships in `active` spaces (`listActiveSpaceMemberships`). It also writes them: a role change, `left` or `removed`, and the activation of a
  new or former member. The invitation, role, removal, leave and transfer actions delete no row; the purge of a
  space and of a user's personal tenant delete them.
- `space_invitations` is a global table (`id`, `tenant_id`, `email`, `role`, `invited_by`, `created_at`,
  `expires_at`, `accepted_at`, `declined_at`, `revoked_at`, `sent_at`). `email` is normalized as `users.email` is, `role` is
  `editor` or `viewer`, and a partial unique index allows one invitation per `(tenant_id, email)` that is neither
  accepted, declined nor revoked. An invitation is open for 14 days. A new invitation of an address renews the
  one it had, expired or not, with the new role and a new term. An invitation written with the share of a project is
  held back, with no term and no `sent_at`, until the project has moved. The purge of an account deletes every row addressed to
  its user, in any state and any space. Only `alldots_data` holds a privilege on the table.
- `space_calendar_feeds` is a global table (`tenant_id`, `user_id`, `token_hash`, `created_at`) with the primary key
  `(tenant_id, user_id)`, so a member has at most one calendar feed link per space, a unique `token_hash` and a key to
  the member's row of `tenant_memberships`. It holds the hash of the link's token and no content. Only `alldots_data`
  holds a privilege on it. The member's link rows of a space are deleted by `endMembership` (leaving, removal and the
  removal of a deleted account's memberships) in the transaction that ends the membership, and the purge of a space
  deletes the rest before it deletes the space's memberships.
- `space_event_bindings` is a global table (`id`, `tenant_id`, `event_id`, `user_id`, `role`, `calendar_item_id`,
  `writable`, `private_details`, `merged`, `state`, `created_at`, `ended_at`, `cancellation`) with the primary key `id`:
  which member's calendar copies follow a space Event, as `sourceOfTruth`, `mirror`, `observer` or `attendee` (see _Calendar
  bindings_ in `domain-calendar-tasks-and-media.md`). `calendar_item_id` is the member's calendar in their personal
  tenant and has no key; `user_id` is null once the member's account is erased, and has a key to the member's row of
  `tenant_memberships`. It holds no content and no address; `cancellation` holds the UID of the copy whose deletion
  cancelled the Event
  and the ids of its items that were cancelled before, is answered by no route and is cleared with `user_id`. Only
  `alldots_data` holds a privilege on it. `endMembership` ends the member's active rows in the transaction that ends the
  membership, a change of role to `viewer` ends their `sourceOfTruth` and `mirror` rows only, the erasure of a deleted account's
  membership of a space keeps them, ended, with `user_id` null, and the purge of a space deletes them before it deletes
  the space's memberships.
- `event_calendar_facts` is a tenant table of a space (`tenant_id`, `event_id`, `lock`, `organizer`, `attendees`,
  `invited_by`, `meeting_uid`, `mail_revision`) keyed by the series master or single Event and deleted with it: why the calendar or the mail decides about the Event, and the organizer and attendees as it last gave them.
  `invited_by` is the user whose mailbox invited the guests, `meeting_uid` the UID of a meeting that came by mail, and
  each attendee of a guest invited by mail names the person of the space they are, which no answer carries. Its writers
  are the move of a project, the sync of the Event's source, the job that writes the guests invited by mail and their
  answers, and the erasure of an account, which clears `invited_by` (`calendar/eventCalendarFactsStore.ts`).
  `event_days_elsewhere` is a tenant table of a space (`tenant_id`,
  `series_id`, `day`, `item_series_id`, `item_day`), deleted with the series: the days of a series whose items are in
  another project of the owner, and the series and day each item names,
  which a split of the series leaves; it names neither the item nor the project. `member_calendar_addresses` is a
  tenant table of a space (`tenant_id`, `user_id`, `calendar_item_id`, `addresses`): the addresses that make a member's
  calendar somebody's own, deleted by a job of the space after the membership ends. `shared_companion_events` is a
  tenant table of the personal tenant of the member who moved it (`tenant_id`, `companion_key`, `space_tenant_id`, `space_event_id`, `shown`): the companion of a subscribed
  event that moved into a space. `space_tenant_id` and `space_event_id` have no key.
- `shared_event_mail` is a tenant table of the personal tenant of the person whose mailbox a moved meeting is reached by
  (`tenant_id`, `space_tenant_id`, `event_id`, `ical_uid`, `kind`, `mailbox_item_id`, `invitation_item_id`, `guests`,
  `adopted`, `revision`), written by the move, the mail actions, that person's guest routes, the invitation delivery
  job (when a message was sent) and the job that adopts an organizer's update, and deleted by the return. `space_tenant_id` and `event_id` name rows of another tenant and have no key. The space never holds the
  mailbox or a delivery state.
- Meetings reached by mail cross from the personal tenant into the space in one direction and back in the other, one
  tenant at a time, as jobs of `calendarSpaceEventPairing` (`calendar/sharedEventMailJob.ts`): a change of the guests or
  an answer is written into the space, an organizer's update or cancellation is adopted there, and a change of the
  owner's meeting becomes messages in their tenant. Each enters the space only as an active member of it.
- `event_merge_proposals` is a tenant table of the member's personal tenant (`id`, `tenant_id`, `event_item_id`,
  `space_tenant_id`, `space_event_id`, `state`, `created_at`, `decided_at`) with the primary key `(tenant_id, id)`, a
  composite key from `event_item_id` to `items` that deletes with the Event, and a unique index over `(tenant_id,
event_item_id, space_tenant_id, space_event_id)`: an offer to merge a personal Event into a space Event (see _Calendar
  bindings_ in `domain-calendar-tasks-and-media.md`). `space_tenant_id` and `space_event_id` name rows of another tenant
  and have no key; the space is read only as the member, in the member's own scope, one tenant at a time. Its only writer
  is `calendar/eventMergeProposals.ts`. `GET /api/events/:id/merge-proposals` and `POST
/api/calendar/merge-proposals/:id/{accept,dismiss}` are personal-form routes that reach the table through the session's
  user (`inPersonalTenantOf`) and answer another user's proposal, and an id that is none, with 404 (an empty list for the
  `GET`); the space form answers 404.
- `semp_space_handoffs` is a tenant table of a personal tenant (`id`, `tenant_id`, `thread_id`, `space_tenant_id`,
  `project_item_id`, `agent_run_id`, `state`, `created_at`, `finished_at`) with the primary key `(tenant_id, id)` and a
  composite key from `thread_id` to `semp_threads` that deletes with the thread: a task a Semp chat handed to an agent in
  a space its person owns (see _Handing work to a space_ in `agents-approvals-and-ai.md`). `space_tenant_id`,
  `project_item_id` and `agent_run_id` name rows of another tenant and have no key. The run in the space names the
  hand-off back in `agent_runs.handoff_id`, unique per tenant and without a key for the same reason.
- A mail thread added to a shared project is linked by rows of `personal_space_links` in the adder's personal tenant.
  `shared_mail_sources` and `shared_mail_messages` are tenant tables of the space: who added which conversation, and whose
  source message each kept message stands for. Their ids of the personal tenant have no key and are shown to no other
  member (see _Mail of a shared project_ in `domain-mail-and-inbox.md`).
- Two jobs copy mail into a space: `shareMailThread` copies a conversation a member added, and `shareMailReply` a
  member's sent answer to the mail of a shared project, that message alone, with the files attached to its draft. Each
  runs in that member's personal tenant and writes the space as them, in separate transactions. What crosses are these
  messages with their headers but Bcc, bodies and attachments, as copies with blobs of the space. No Bcc, draft, message only in Junk or
  Trash, flag, folder, label, mailbox, credential, signal, summary or personal link crosses. No other member causes a
  read of the adder's mailbox, with two exceptions, both started by the owner: when the sharing of a project ends
  (`fetchKeptBodies`) and when a project is moved out of a shared project (`fetchLeavingKeptBodies`), each member's
  bodies never read of the mail that leaves are asked for once more before it does. Taking a conversation out, or erasing the adder's account, erases every copy no other
  member's source holds, past the trash, files included.
- `project_transfer_blobs` and `project_transfer_pages` are tenant tables of a personal tenant that hold what a
  transfer prepared. The page rows of a share stay until its return, which finds by them the originals of items purged
  in the space. A move of an item out of the space drops those of the items that leave, whose originals are theirs
  again.
- `personal_space_links`, `project_transfer_copies`, `project_transfer_parked_rows` and `moved_create_keys` are tenant
  tables of a personal tenant that hold what a project left behind when it moved into its space. A pointer
  (`personal_space_links`) is an edge between an item of the owner's and one of the space: the names of its relation
  (`database_key`, `relation_key`), both ends as tenant and item, and the edge's id and metadata. The other three name
  the space (`space_tenant_id`). A copy row names the person or company that stayed and its copy in the space with the
  value of each field the copy last took from it, what the original has where a member keeps another value, and the edge
  to each company that came from the original (`base`), a copied file or subpage, or the inline database that moved and the hidden database its trashed rows
  stay in. A member's answer to an invitation whose meeting is already an Event of a project writes a pointer too
  (`projectTransfer/projectEventLinks.ts`), and before such an answer the pointer or the `shared_event_mail` row whose
  Event has left the space is deleted, so that the member answers in their own calendar (`forgetLeftProjectEvent`); an
  Event in the trash is still there. A parked row is a row, or a part of one, that the space has no place for (`table_name`, `parked_row`), kept
  for the way back. A create key names the item it made and the space the item is in now. An id of the space has no
  key, because it is a row of another tenant. Each is written through its own store of
  `projectTransfer/`, by it alone, but for `personal_space_links`: `mail/` writes the pointers with `database_key`
  `threads` and `relation_key` `project`, for the threads added to a shared project, and the Tasks process writes and
  removes completion pointers, both through that table's store. Through the same store, the
  journal writes and removes the pointers of a diary page's links, `projects/` moves the pointer to a shared project's
  parent with its place, and relation writes remove the pointers they replace. The `healthRecord` rows of
  `project_transfer_copies`
  are written through `sharedHealthRecords/store.ts`.
- `shared_project_places` is a tenant table of a personal tenant: the person's own place of a project of a shared
  project (`space_tenant_id`, `project_item_id`), with its `areas` (options of their own `Projects.tags`) and, for the
  shared project itself, `parent_project_id` (a live project of their own). `GET /api/shared-projects/places` and
  `PUT /api/shared-projects/:projectId/place` read and write it for active memberships only. The move writes the
  owner's rows and the return gives them back; a project without a row gets the areas of the nearest one above it
  that has one. A removed area option leaves it. A row goes with its membership and project: ending membership or
  purging the project queues `forgetSharedProjectPlaces` in the member's personal tenant. A job for a space
  keeps the rows of a member who has an active membership when it runs, so one who rejoined before loses no place; a
  job for a purged project deletes that project's row.
- A diary page removes the pointers of links it no longer has with its other links. A new link to an item the tenant
  does not hold is looked up by `linkJournalSharedEvents`, which reads the person's spaces separately and writes the
  pointers in the personal tenant.
- A personal item names a target in a shared project by a pointer. A read of its relations lists it with `spaceId`, and
  relation writes follow the rules over edges and pointers together; `Threads.project` refuses a target in a space with
  `409 item_link_elsewhere`. `GET /api/projects/:projectId/personal-links` answers the person's own links to a shared
  project and its content, and `GET /api/shared-projects/copies` their originals that have a copy there, both from
  their personal tenant. The first leaves out an original only when the space links its copy to every item that the person's
  own links to it name, a health record by its own rule; the second names on each copy the live projects of the space it is linked
  to, read with the person's membership. For each health record among them it also names every file the record brought
  into the space, with the original it was made from and no projects, read from `shared_health_record_items` with that
  membership; only the person whose record it is gets these, and a subpage is not named. A project of a space the person is no member of answers as one that does not exist.
- `project_returned_pages` and `project_returned_values` are tenant tables of a personal tenant that say what returned
  projects left at the owner's people and companies.
- An operation that writes in two tenants, as the hand-off of a task and the confirmation of an
  Inbox card into a space do, uses transactions in the person's personal tenant and in the space, each in its own scope,
  never one transaction over both. There is one exception: the move of a project between its owner's personal tenant and
  the space it has of its own is one transaction over both, because the project must be in exactly one of them at every
  moment. Only `moveBetweenOwnTenants` opens it (_Scope API_), and both tenants belong to the same person. The same
  transaction, and no other, is permitted for the move of a single item (direction `item`): between the personal tenant
  of the person who moves it and a space that they own or move into as an active editor, or from one space they own to
  another with their personal tenant in between. It must take every tenant from the locked transfer, hold the person's
  right in each under lock and enter each once.
- A card confirmed into a space, and its reopen, start and end in the personal tenant with the space in between
  (_Confirming a card into a space_ in `domain-mail-and-inbox.md`). The first confirmation takes the space from the body;
  the settle job, a repeated confirmation and the reopen take it from the card, a row of the user's own personal tenant,
  and the job takes the user from the tenant it runs in, never from its payload. Every one of them enters the space only as its active owner
  (`runInSpace`, `ownerOnly`), so after a transfer or a departure nothing in the space is read or written. The card
  keeps the ids and labels of what it made; the space keeps no reference to the card or its source.
- A task and a copy of an attachment made from a linked mail thread (_Mail of a shared project_ in
  `domain-mail-and-inbox.md`) read the personal tenant, write no row there and make their items in the space. The bytes
  of a file cross from one tenant to another only as a copy: they are read from the personal tenant's storage and streamed
  into the space's own file ingest, which stores them under the space's key with a blob row of the space. The transfer of
  a project copies its files the same way, in either direction, and deletes a source file only after the move committed
  and the copy that names it is on disk. Bytes only the
  provider holds are first staged in the personal tenant's mail attachment storage and removed after the copy. No row and
  no storage key is shared, so deleting the mail or the personal file leaves the space's file readable, and the other way
  round.
- A hand-off starts from the personal tenant: the record there, the run in the space, the run's id on the record. The
  space's id is an argument the model gave, so the space is entered only as its active owner (`runInSpace`, `ownerOnly`), with the
  membership held `FOR SHARE` in the transaction that writes the run. The report goes the other way: its job runs in the
  space, takes the person from `actor_user_id` of the space's run, never from its payload, and reaches their personal
  tenant with `inPersonalTenantOf`.
- The pairing job of a space enters a member's personal tenant to pair only for an active member of the space: the one
  its payload names, or each one it lists for an Event. To end a source without a bound state it takes the user from the
  Event's active `sourceOfTruth` binding, holds the Event's bindings in the space and reads that tenant once, in a
  transaction of its own that takes no lock.
- `GET /api/events/:id/bindings`
  is served in the space form only (`read`) and answers a member every binding of a space Event, an empty list for an
  Event without one, 404 for an unknown Event and in the personal form. The sync's pairing of a member's calendar copy
  reads the member's spaces one at a time in the member's own scope and writes the binding from the member's personal
  tenant after reading the membership `FOR SHARE`.
- Invitations go to addresses, and an address that has no account gets the same answer as one that has: the
  inviting route answers 202 `{ ok: true }` for every valid input, records the invitation in both cases, and mails
  the address after the commit only when an account has it. An address that is already an active member, the
  owner's own included, is answered the same and changes nothing. The send is not awaited; a failure is logged with
  the invitation id and `describeMailFailure` and never changes the answer. A user sees only the pending,
  unexpired invitations of their current address, and answers one only while signed in with that address; an
  invitation that is unknown, resolved, expired or addressed to another address is the same 404.
- Accepting makes the user an `active` member with the invitation's role, or reactivates the `left` or `removed`
  row with that role; a row that is already `active` is left as it is. A member may leave, except the owner,
  who first hands the space over (409 `space_owner_cannot_leave`).
- The owner routes (the invitation routes, role change, removal and ownership transfer) answer 404 to a caller who is not an active member and 403 `space_owner_required` to another member.
  Every one of these routes, and the member routes, is `crossTenant`: it runs in system scope and takes the user
  from the session, and the data layer decides from the membership or invitation rows it reads itself, under the
  locks below wherever it writes. `PATCH /api/account/profile` queues the rebuild of a personal tenant's search
  documents when the locale it stores differs (`enqueueTenantSearchReindex`), because they hold option labels in the
  tenant's language. The owner's
  own row is changed only by a transfer, which makes the chosen active member the owner
  and the previous owner an `editor` in one transaction (409 `space_member_is_owner` for any other change that
  names the owner). A transfer's transaction runs in the space's scope and also moves what the previous owner held for
  the space's agents to the new owner: runs, pending and unexecuted approval requests, their notifications,
  instructions and agent problems (`agents-approvals-and-ai.md`, _Agents of a space project_). The same transaction
  deletes the stored credential and the address of every MCP server of the space, switches the servers off and takes back
  the grants and person-set classifications of their tools. It also ends the exports of the space (_Data export_): a
  pending or running one fails and a ready one expires.
- Every write of these actions takes its locks in one order: the space's `tenants` row `FOR NO KEY UPDATE`, then
  the membership rows involved `FOR UPDATE` in `user_id` order, then invitation rows. `FOR NO KEY UPDATE` serializes
  the membership changes of a space without waiting for the foreign-key checks of rows that requests write in the
  space, which a `FOR UPDATE` would; a request holds its own membership `FOR SHARE` from its first statement, so a
  `FOR UPDATE` on `tenants` could deadlock with it. A request's transaction and a change of the same member's
  membership wait for each other on that row. Accepting an invitation takes one lock before these: the user's account
  through `lockUserTenantBinding`, since an account deletion locks the user first and the spaces after it, but for a
  `provisioning` space it waited for (_Account deletion and purge_). A writer
  that names the space's owner in what a transfer moves (`holdSpaceOwner`) holds every active membership row
  `FOR SHARE`, in `user_id` order, before it locks any row that the transfer moves.
- A space has no single tenant user: no row of `users` is bound to it, and its members are only
  memberships. Code that asks for "the user of this tenant" belongs to one of four classes, each with its own
  lookup in `backend/packages/data/src/auth/usersStore.ts`:
  - **Tenant language**: text stored in the tenant (seed names, search documents, generated titles of tenant
    content, labels of an approval description) uses `getTenantLocale`, the user's `locale` in a personal tenant
    and `space_profiles.locale` in a space.
  - **Responsible person**: a problem (of a failed run or reply included), a heartbeat or observability failure, an
    approval waiting for a decision, a badge of pending approvals, the actor of a run that names no user, and in a
    space the actor of every run and the owner a new instruction row names, use `getTenantOwnerUserId`, the user
    of a personal tenant and the active `owner` of a space. In a space it reads `tenant_memberships`, which
    `alldots_side` cannot read, so it runs on an `alldots_data` connection.
  - **Per-member delivery**: reminders, the push badge and dismissal and calendar change notifications are
    addressed to one member. They branch on `getTenantKind` and do nothing in a space.
  - **Personal-only path**: mail, sleep, library, Semp, internet calendar accounts, the Inbox, the Journal's
    duplicate check, the AI usage report's account start and the account entry of a personal
    tenant's export belong to the one user of a personal tenant. They keep calling `getTenantUserId` and
    `getTenantUserLocale`, which throw `SpaceTenantUserLookupError` (a plain `Error`, so a 500) in a space;
    statements that read `users` directly call `assertPersonalTenant` first or read the tenant kind in the
    same statement and throw it.
    A new caller picks its class; no helper returns a guessed user for a space.
  - The MCP stdio policy (`tenantAllowsStdio`, `mcp/stdioTransportPolicy.ts`) is a permission rather than a lookup of
    the user: it answers no in a space, so a `stdio` server is neither stored nor spawned there.

### Space provisioning

A space holds Projects, Tasks, People, Files, Events, Companies, Transcripts, Threads, Emails and Health records
(`sensitive`, filled by copies alone, see [Health records of a shared project](#health-records-of-a-shared-project))
with every relation among them (but a space's Emails has no `senderPeople` or `recipientsPeople`; sender and
recipients are text there) and none that reaches Journal; the System settings database and its one item with a
`timezone` and no `selfPerson` relation; the Calendars database with its default calendar only (no relation to
Mailboxes) and its Subscribed events database; the heartbeats of task day rollover, file transcription trigger,
transcription requeue, next-occurrence refresh and the two drift checks, all attached to the Calendars project; the
`mcpServers` database, without an owning project and so without agent instructions; and the app module rows,
`transcripts` on and every other one off. A space has the Threads and Emails databases, for the mail of a shared
project, and no Folders or Mailboxes; the transcription trigger knows `Emails.attachments`, so a saved attachment is
not transcribed by itself. A space never has the "Alldots" project, system project guidance, Library, mailboxes, the
Inbox pipeline and its default types, the "MCP" project, the Invitations database, Recipes, Sleep or Journal.
`seedSystem` chooses between this seed and the personal one by `getTenantKind` (`seed/seedSystem.ts`), under the
same per-tenant advisory lock and tenant admission rule.

After the seed the settings item of a space has no writer. Its `name` and `timezone` are system properties of the
process `spaceSettings`, which the seed writes them under, so the choke point refuses every member who may write, the
owner included, and every agent the create and the change of an item of that database with 403 `owner_violation`. A
delete hook and a restore pre-lock hook (`tenancy/spaceSettingsGuard.ts`) refuse its trash and its restore with the same
answer, and a delete approval guard refuses an agent's delete before an approval request exists. An item that cannot be
trashed is never purged. In a personal tenant both properties are the user's and the item routes write them.

The seed of one tenant holds locks on that tenant's rows only, so no write of another tenant waits for a seed.

#### Project spaces

A space with a row in `project_transfers` or a `project_item_id` in its profile is a project space: the hidden space of
one project that its owner shares. `startProjectShare` (`projectTransfer/startProjectShare.ts`) creates it in one
transaction in the scope of the owner's personal tenant, which writes the tenant (`provisioning`), the owner's membership,
the transfer and its job. It locks the owner's account (`lockUserTenantBinding`) and then the project tree. It refuses a
project that is missing, trashed or another user's with 404, a system project with 409 `project_not_shareable`, and one
with a `preparing` return of its own, or a `preparing` transfer of a project above or below it, with 409
`project_transfer_running`; a share of the project that is `preparing` is returned as it is. The project itself is not changed.

The system task `projectTransfer` (`projectTransfer/transferJob.ts`) carries the transfer to its end. Its payload is the
transfer's id; both tenants come from the row, and each is entered in its own scope.

- **Lease.** A run takes the transfer for 5 minutes and renews the lease in the first statement of every transaction in
  which a step writes. That statement locks the row to the commit, so a run whose lease ended writes nothing more. The
  system task `projectTransferSweep` queues every minute the unfinished transfers without a live lease. What a step does
  through the code of mail or of notifications is written in transactions of that code, without the lease, as their jobs
  and requests write it; the take-outs of mail a move between two shared projects finishes first are such work.
- **Steps** (`projectTransfer/transferSteps.ts`). Each direction lists its `prepare` steps and its `move`, run while the
  transfer is `preparing`, and its `settle` steps, run once the move has written `settling`. A step may run again at any
  time. A direction without a `move` ends as `failed` with `move_missing`.
- **Preparation of content**, before either move: the files are copied into the other tenant's directory
  (`project_transfer_blobs` of the owner names each attempt before it writes), and the pages are prepared as detached
  documents in the space, or brought into their originals on the way back (`project_transfer_pages`). Too little disk
  space ends the transfer with `storage_full`. After the move the settle step deletes the files no row names. On a share it
  waits while an export of the owner's tenant runs; a return does not, since the space that was left is purged.
- **Completion of the space**, the first step of a share. In one transaction it writes the profile (the project's name
  cut to 120 characters, or the neutral word for projects when it has none, and the owner's locale) and the seed with the
  owner's time zone; what is there already is left as it is. The profile's name is a copy for messages that have no access
  to the project.
- **The move of a share** (`projectTransfer/shareMove.ts`) is one transaction (`moveBetweenOwnTenants`), whose commit
  also names the project in the space's profile, makes the space `active` and writes `settling`. A move whose project
  changed while its rows were being locked is tried up to three times in one run. Content that no part of the move can carry
  ends the share as `failed` with `project_not_shareable`, and nothing has changed. What crosses is described in
  [data-model-and-writes.md](data-model-and-writes.md#one-write-path). Its settle step queues the search documents of the
  space and those of the owner's items that lost an edge, in batches.
- **Status.** `provisionTenant` never activates a project space, so it stays `provisioning`: it is in no list of spaces and
  takes no request and no accepted invitation. The deploy seed leaves one without a profile to its transfer, because the
  owner's locale and time zone cannot be read in the space's scope.
- **Failure.** A failed attempt is repeated after 5 s, doubled by each failure up to 5 minutes. While the transfer is
  `preparing`, the tenth one, or 30 minutes without progress, ends it as `failed`; a share whose project is trashed or
  gone ends at once. A share that is still `preparing` is `cancelled` when its owner's account is not active or its
  space is no longer `provisioning`. A `preparing` return waits for the account: it is looked at every 5 minutes,
  which counts no attempt and as progress. A share that fails or is cancelled turns its space from `provisioning` to
  `deleting` in the same commit (`abandonProvisioningSpace`) and leaves a space in any other status alone. A return
  that fails changes neither tenant, except that the content of a page in the space may already be in the owner's
  detached original, which no route reads and a later return does not append again.
- **After the move** nothing fails: the project has arrived, so a `settling` transfer ends only as `done`, whatever
  its owner's account is. The commit of the move sets `attempts` to 0. From the tenth failed attempt on the pause is
  one hour, and each failure is logged as an error with the transfer's id. As long as there is such a transfer the system
  check `projectTransfers` is `alerting`, and the operators are told once (`process_stale`, process `projectTransfer`,
  without an id of the transfer or a tenant).

**A single item.** `POST /api/items/:id/move-to-project` (`moveItemHandler.ts`, `crossTenant`) puts a task, an Event,
a file, a transcript or a project with its subtree into another project (`projectTransfer/moveItemToProject.ts`, which
decides the dry run and the move alike). Within one tenant it is the ordinary change of the relation. From the person's
personal tenant into a shared project it is a transfer with the direction `item`, which its owner and editors may start;
out of a shared project the direction `item` runs from the space to the personal tenant of its owner, who alone may start
it, and between two shared projects from one space to the other, which only the owner of both may start. What moves is closed as the set of
a project is (`projectTransfer/itemSet.ts`), loses its former projects and gets the target one. On the way in its tasks
are assigned to the person who moves it, and a copy the space already has of a person, a company or a file of the same
original is used and keeps its `base`. On the way out what moves is taken and brought as a return does for a whole space, restricted to the set, and the space
lives on (`projectTransfer/moveItemOut.ts`): the tasks lose their assignees, the copies of people and companies stay and
the items are linked to their originals, a copied page folds into the one the person has, and so does a copied file
nobody changed or used as a recording, an edge to something that stays becomes a pointer of theirs, and a page leaves a detached document and a `document` row of `moved_ids` behind.
Between two shared projects (`projectTransfer/moveItemBetween.ts`) the source gives the set as on the way out, what the
person keeps about it is re-keyed to the target in their personal tenant, and the target takes it with the person's own
values and habits; what other members keep for themselves does not cross. The target gets only the present content of
each page, and the trash of an inline database stays in the source (_Documents and their items_ in
[data-model-and-writes.md](data-model-and-writes.md#documents-and-their-items)). A conversation that a staying project shows too
stays in the source and the target gets a copy, as on the way out. People and companies are copied from the
person's originals, never from the copies of the source; the copies the target has are read before the transaction and
checked in it, which rolls back and runs again when they differ. No unfinished take-out of mail crosses
(_Mail of a shared project_ in [domain-mail-and-inbox.md](domain-mail-and-inbox.md)). The step
`settleTakeOutsBetween` finishes those of the conversations that leave, of every member, as the mail job does: in the
member's tenant and then in the source, without the run's lease. The transaction of the move takes the purge lock of the
source, and when a removed source of these conversations is there it moves nothing and leaves the transfer `preparing`.
A move without files and pages is done in the request; another one, or one the request could
not finish, is the transfer's job, and the item stays where it is until the commit. While an item's transfer is
`preparing`, this route refuses to move that item elsewhere, within their own tenant neither; an ordinary relation write
is not refused, and the commit replaces the project it set with the target one. And a return of the target
project that has started fails the move. A move that ends without moving is told to the person
once, as `item_move_failed`, unless their account is not active or the item is in the trash or gone. A transfer of the
direction `item` is no state of a project's or a space's sharing.

Inside a project space the project is the root of the tree and is guarded (_The project tree_ in
[data-model-and-writes.md](data-model-and-writes.md#the-project-tree)).

**The end of a project space.** Its owner ends the sharing with `startProjectShareEnd`
(`projectTransfer/startProjectShareEnd.ts`), which writes a transfer with the direction `return` in the space's scope
and revokes the open invitations. While that transfer is `preparing`, invitations, acceptances, role changes, removals
and a handover are refused with 409 `project_transfer_running`; a handover is refused during any
share or return of the space. A transfer of the direction `item` refuses none of these.
The move makes the space `deleting`, which answers them as a space that does not exist. Members keep working until the move.

- **The move of a return** (`projectTransfer/returnMove.ts`) is one transaction (`moveBetweenOwnTenants`). Everything
  the seed did not make goes back, trashed rows included. The space's MCP servers and the history of its agent (runs,
  approvals, threads, drift findings) do not, and are purged with the space
  ([agents-approvals-and-ai.md](agents-approvals-and-ai.md#the-agent-of-a-shared-project)). Every membership ends with
  what the removal of a member takes away. The same commit makes the space `deleting` and writes `settling`. A space that holds content of a part
  the move cannot carry ends the return as `failed` with `project_not_shareable`, with the space unchanged.
- **What comes back.** A copy of a person or a company folds into its original with what a member changed in it, told
  by the value the copy last took, or was being given by a run that has not confirmed: an empty field is filled, and a value that differs is written to a returned page
  under the original, named after the project, except a last contact, of which the later date holds. That page also gets
  what was written on the copy's page and subpages; the original's own document is not written. A copied file folds into
  its original while its values are the ones it was made with and it has no recording request, checkpoint or open job
  of a transcription; any other is a file of its own. A pointer becomes an edge again, or stays when its other end is in
  another space, its relation has no room or the guard of the task or project tree refuses the edge. Where the pointer
  set another place for an item the space keeps under its root, the pointer's edge takes the place of the root's. The areas of
  returned projects come from the owner's places, deleted in the same commit. The shared project's parent comes back
  with the owner's pointer, which becomes an edge; for an owner who did not share the project and has neither a pointer
  nor an edge above it, it comes from their place. A row that was parked returns when what it names still exists (a grant of a tool only when nothing of
  its project waits for the owner), a newer row with the same key wins,
  and what does not return is counted by kind in `project_transfers.unrestored_counts`.
  The mail the space keeps comes back with them (_Mail of a shared project_ in `domain-mail-and-inbox.md`).
- **What a copy never takes along.** No copy, whatever project it is made for, takes a returned page or anything under
  it. A copy made for another project also leaves out the values a return filled into a field and the companies it
  linked (`project_returned_values`); a copy for the project they came from gets those values and companies. A value the
  owner removes and enters anew is theirs and goes to every project. `lastContact` is never left out.
- **The space is left empty.** The purge of a space whose project went back first checks for an item or a database that
  the seed did not make. When there is one it logs `project_space_not_empty` and purges nothing in that run: it moves
  what is left the same way for an `active` owner, and waits while the account is not active. It also waits, logging
  nothing, until the return transfer is `done`, whose settle step still deletes files. A move that met something not
  prepared is left for the next run; any other failure fails the purge of that tenant alone, which the job repeats. Other rows alone do not
  hold the purge back: the move takes every view, option and grant, and nothing writes them after it. The space of an owner whose
  account is gone or being deleted is purged, since there is nobody to bring the content to.

The sharing of a project is the one way a space is made. `GET /api/spaces` is mounted with `crossTenant: true`: the
handler runs in system scope for any signed-in caller, takes the user from the session only and enters one space's scope
at a time, so no query reads two tenants. For each active space the caller is an active member of it answers `id`,
`role`, `name`, `locale`, `timezone` and `project`.

### The sharing of a project

Four `crossTenant` routes of `alldots-api` (`projectSharingHandler.ts`) start, follow and end the sharing of a project.
They name the project, never its space, and take any project the user can read: in their own tenant, or in a space they
are an active member of (`projectTransfer/locateProject.ts`). Every other id is 404, so is one that a disabled app module
hides.

- `GET /api/projects/:id/sharing` answers the state: `none`, `preparing`, `shared`, `ending` or `failed`, read from the
  last transfer of the project or of its space. A subproject of a shared project answers the state of its root. A member
  who is not the owner is answered `shared` until the project is gone. The Events of a `failed` state and the reason
  they give are read anew for each answer, and only a full disk (`storageFull`) is told from the code the transfer ended
  with; the Events of a failed return and their accounts are told only to the member the return is for, another owner is
  told none of them. A return that is `settling` or `done` answers `none`.
- `GET /api/projects/:id/sharing/preview` answers what a share would move, copy and leave behind, or why the project
  cannot be shared now, counted from the set the move forms. It is for the owner, and changes nothing. It counts nothing
  that a disabled app module hides, and names a subproject shared on its own only to a member of its space. A number
  counts the rows its screen lists, by the same condition: the automations a person made, the tools a project's page
  shows switched on, the rows of its list of runs, what of the trash hangs on the project, and the links a related list
  has. Three are meant otherwise, because they say what moves or what the others will see: tasks include subtasks and
  the stored days of a series, people and companies are those the space gets a copy of, and conversations are those with
  a message that may be shared. The dry run of a move counts by the same rules.
- `POST /api/projects/:id/sharing` takes 1 to 20 invitations and `calendarWriteThrough` (default `true`) and starts the
  share. A share that is running or finished is answered as it is, whatever the body says. A project with an Event that
  stands in the way is 409 `project_not_shareable` before anything is written.
- `POST /api/projects/:id/sharing/end` takes `{ trash }` and starts the return, for the owner.

The invitations of a share are written with the transfer and told by its first settle step
(`projectTransfer/sendInvitations.ts`): each is opened, and only an address with an account is notified, and mailed
when mail delivery is configured. It is marked with `sent_at` once the notification or the mail went out; one that
keeps failing is given up after five attempts, and an invitation with neither stays unmarked. A share that fails or is cancelled deletes them. A user starts at most
100 shares a day and writes at most 200 invitations with them (`projectShare`, `projectShareInvite`); a refused request
counts for nothing. `GET /api/spaces/:spaceId/members` of a project space gives a member who is not the owner the address
of an active member without a name and no other.
`GET` and `PUT /api/calendar/write-through` also answer
`connectedEvents`, the Events of the space the member edits through a connected calendar. A rename of the project
renames its space in the same transaction.

### Membership notifications

A space invitation and a change of membership are announced in the app with notifications of the category `invites`,
written by `tenancy/spaceNotifications.ts` through `writeNotification`:

| Kind                          | Written to                  | When                                                                   | Push |
| ----------------------------- | --------------------------- | ---------------------------------------------------------------------- | ---- |
| `space_invitation`            | the invitee                 | an invitation of an address that has an account is recorded or renewed | yes  |
| `space_member_removed`        | the removed member          | the owner removes them                                                 | yes  |
| `space_role_changed`          | the member                  | the owner changes their role, or a transfer makes them the owner       | no   |
| `space_deleted`               | every other `active` member | the owner ends the sharing of the project                              | yes  |
| `project_invitation_accepted` | the owner                   | an invitation of a project space is accepted                           | yes  |

Every one is written in the personal tenant of its recipient, never in a space, because the recipient may not be (yet,
or any longer) an active member of it, and the only space content that leaves the space is its name. Each runs in a
transaction of its own, in the recipient's scope, in sequence after the space's transaction. Those of a change that a
request makes run after its commit: a failure is logged with the invitation id, or with the space and user ids, and
never changes the answer of the change. Those that a transfer's job writes, the invitations of a share and the
`space_deleted` of an ended sharing, are awaited in the job's step: a failure is logged or thrown and the step runs
again, for an invitation up to five attempts. A space is named by the name it has in its own scope when the
notification is written. A member who leaves, and the owner acting on themselves, are told nothing.

The invitation notification is source `space_invitations` with the invitation id, one transition per term: a renewal
resolves the invitee's earlier notification of that invitation and writes a new one, and accepting, declining or
revoking resolves it. The write locks the invitation row `FOR SHARE` in its own transaction and is skipped when that
term is no longer the pending one, so an answer or a renewal that commits first leaves nothing to resolve and one
that comes later waits for the write. For an invitation made through the routes, writing and resolving it are not awaited, like the invitation mail, so the inviting and revoking
answers keep the status, body and timing class they have for an address without an account.

`space_member_removed` and `space_role_changed` have source `tenants` with the space id and a fresh transition each,
since no later write of the same change exists to deduplicate with.
`project_invitation_accepted` has source `space_invitations` with the invitation id and one transition per accepting
member. `space_deleted` has source `tenants` with the space id and the transfer id as its transition, so a repeated run
of the return's settle step writes nothing more.

Two of them name a person, by their address when they have no display name, in the personal tenant of somebody else.
`project_invitation_accepted` names who accepted, and its transition is `accepted:<user id>`. The `payload` of a
`space_invitation` holds the id of who invited as `inviterUserId`. The purge of that person's account finds both by
these and deletes them (_Account deletion and purge_); until then they stay, also after the sharing has ended.

### Deploy-time verification

`backend/packages/data/src/db/tenancyInvariants.ts` (`verifyTenancyCli.ts`, run by every deploy)
refuses a catalog that breaks any of these: table classification, `tenant_id` column shape, RLS and
both policies, the strict `app_tenant_default()`, runtime role attributes, foreign keys to `items` over
`(tenant_id, id)`, `SECURITY DEFINER` function shape, validated tenant foreign keys, and personal tenants (no
user bound to a tenant that is not personal, and every personal tenant with a user holds that user's `active`
`owner` membership). The verifier checks the declared shapes. It does not prove arbitrary policy expressions or function bodies correct.

## Database roles

### Runtime roles

The roles and their grants are listed in [database-roles.md](../operations/database-roles.md).
The rules:

- `alldots_data` hosts the choke point. Only `alldots-api`, `alldots-agents` and
  `alldots-transcribe` connect with it.
- `alldots_side` can read the choke-point tables but cannot write them, and has full DML on module
  side tables and the queue schema. Every other process connects as `alldots_side`. A write to a
  choke-point table from this role fails in Postgres.
- A table that holds a bearer credential, a session secret or a delivery endpoint, or a row that
  makes an actor (`agent_runs`, `agent_run_mcp_credentials`, `approval_requests`,
  `push_subscriptions`, `sessions`, `password_reset_tokens`, …), is granted directly to
  `alldots_data` and gets nothing on `alldots_side` beyond what that document lists. A compromised
  side process must not be able to mint a session or an MCP run credential, or register a push
  endpoint.
- A new table extends the grant lists explicitly in its own migration. No default-privilege rule
  grants tables automatically.
- Accepted remainder: `alldots_side` still reaches every module side table of any tenant it names
  with `set_config`, including the encrypted `external_credentials` and the wrapped `tenant_keys`.

### SECURITY DEFINER functions

- A runtime role gets a DDL capability only through a `SECURITY DEFINER` function created by a
  migration. Such a function is owned by the migrating role, runs exactly one narrow statement with
  identifiers and literals escaped through `format('%I'/'%L')`, references objects
  schema-qualified, revokes `EXECUTE` from `PUBLIC` and grants it to the one role that needs it. A
  runtime role never gets DDL through a schema `CREATE` grant or through table ownership. No such
  function exists: the choke point runs no DDL.
- A definer function that reads or writes a tenant table confines itself to `app_current_tenant()`,
  either by filtering on it or by checking the referenced row's tenant.
- Its `search_path` is `pg_catalog`, then only schemas in which no runtime role can create objects,
  then `pg_temp` last. Without `pg_temp` at the end, a session could shadow a type or relation the
  body names and run code as the owner. The verifier refuses any other shape in every schema.
  Qualifying names inside bodies is also recommended, but the guarantee rests on the setting.

### Cross-tenant router functions

- An external identifier that names a tenant before any tenant is known (a Graph subscription id, a
  Gmail address, a calendar push channel id), or an operator aggregate across tenants, goes through a `SECURITY DEFINER`
  function owned by `alldots_router`. That role is `NOLOGIN BYPASSRLS` and holds column-level
  `SELECT` only on the columns its functions read.
- A router function pins `search_path` (ending in `pg_temp`), revokes `EXECUTE` from `PUBLIC`,
  grants it to exactly one runtime role, and returns only ids or numbers, never content. The caller
  then enters `runInTenant(<returned tenant>)` and reads everything else under RLS.
- Each router function needs its own migration, a row in database-roles.md and a privilege test.
- The following are never allowed: a runtime role with `BYPASSRLS`, superuser or table ownership;
  `SET row_security = off`; a permissive policy that widens visibility; one query that reads several
  tenants' rows.

## Tenant scope

### Scope API

`backend/packages/shared/src/tenantScope.ts` keeps the scope in an `AsyncLocalStorage`:

| Current scope | `runInTenant(T)`           | `runAsSystem(r)`           |
| ------------- | -------------------------- | -------------------------- |
| none          | enters T                   | enters system `r`          |
| system        | enters T                   | system, inner reason wins  |
| tenant T      | runs `fn`                  | `TenantScopeConflictError` |
| tenant U      | `TenantScopeConflictError` | `TenantScopeConflictError` |

- `runInTenant` accepts only a canonical UUID. Postgres sees a system scope as no tenant.
- `runDetachedAsSystem` starts a fresh system scope whatever the current one is. It is used to
  open shared I/O resources; to leave a tenant's scope for
  another tenant that the caller's own state names: one user's tenants (below), a shared project of the person of a Semp
  chat, entered as the member they are, and their personal tenant from inside it (_A chat and shared projects_ in
  `agents-approvals-and-ai.md`), a space whose active owner they are for a hand-off (_Tenant kinds and memberships_) and the AI gateway's accounting of a space's call, which enters the personal tenant of the space's owner, a tenant id that the router function
  `ai_space_owner_tenant()` returns for the space in scope; and to announce a committed write, where the realtime
  publish re-enters the tenant of the caller's scope without its member ([Requests in a space](#requests-in-a-space),
  "Every transaction"); and to stamp the envelope of the job that the end of a membership in another tenant queues
  for its space (`formerMemberUnassign`, _The end of a membership_). Do not use it for other work in the caller's tenant, which would then run without the member's
  checks.
- `moveBetweenOwnTenants(pool, transferId, { readHalf, bookHalf, writeHalf })` (`projectTransfer/moveBetweenOwnTenants.ts`) is the
  one transaction over more than one tenant. It starts in a system scope outside every transaction. Under the lock of the
  transfer's row it takes the tenants from that row alone, and it checks that the transfer waits for its move, that the
  personal tenant is the person's, that their account is active and that they are the active owner of the space. For
  the direction `item` the source and the target must be that personal tenant and the space, or two spaces of which the
  target is the transfer's space. Into the space the person is
  an active owner or editor of it, with the tenant row of the space and then the membership held `FOR SHARE` to the
  commit, so a removal, a change of role and the end of the sharing wait for the move or refuse it. Out of the space the
  person is its active owner, and the tenant row and every membership are locked as the return locks them, so no member
  writes while the set is read and taken. Between two spaces the person is the active owner of both: the two tenant rows
  are locked in the order of their ids and then the memberships in the same order, so that moves in opposite directions
  end. An account that is not active
  moves nothing and leaves the transfer `preparing`. A return that has moved already, run
  again by the purge for rows that came late, is accepted in `settling` or `done` when the space is `deleting`; it has
  no membership left to check. `readHalf` runs in the scope of the tenant
  the project leaves, `writeHalf` in that of the one it comes to. Between two spaces, and only there, `bookHalf` runs
  between them in the scope of the personal tenant. It writes what that tenant keeps about the items and the transfer:
  the map of copies, parked rows, pointers, `moved_ids` rows of pages, create keys, merge proposals, hand-offs of Semp,
  places of projects, shown health records, the link of a heartbeat to its copy, the state, kept days, companions and kept mail of events, the rows of shared pages,
  notifications and the transfer's own rows and job. It writes no row of an item, no page and no bytes. Each half is a managed transaction of its own tenant:
  what the first registered for the end of its transaction has run before the tenant changes, so a job, a search document
  or a callback never belongs to the other one. Every statement runs as the ordinary role and sees the rows of one tenant.
  A whole project and a single item both move this way; what is permitted for them is stated in _Tenant kinds and
  memberships_.
- Use `AsyncLocalStorage.run` only, never `enterWith`, which would leak the scope into the
  surrounding async context.
- `enforceTenantScope(site)` runs at every database access site. When `ALLDOTS_TENANT_SCOPE` is unset,
  empty or `strict`, a missing scope throws `TenantScopeMissingError` before a connection is taken.
  `warn` is an operator escape hatch that only logs `tenant_scope_missing`, and production must not
  set it.

### Acting user

A scope also carries the user whose write the work is, read with `currentActingUserId()`: the member of a space scope
(`runInSpace`), or the session user a personal request enters its tenant with (`runInTenant(T, fn, userId)`, which
adds no membership read). `createAdapterRequestListener`, `openRequestScope` and the realtime document sync, which
writes a socket's document updates as the socket's user, set it; a listener that enters its tenant on its own enters
without one. Entering the same tenant again
with `runInTenant(T, fn)` keeps the scope's acting user; entering it for another acting user throws
`TenantScopeConflictError`. System scopes, queue jobs, heartbeats and agent runs enter without one, and what they write
records no user. Item and page attribution (`data-model-and-writes.md`, Storage) reads it.

### Pool paths

In `backend/packages/data/src/db/pool.ts`, an active scope sets the GUC `app.tenant_id` (`''` for
system):

- `withTransaction` runs `set_config(..., true)` right after `BEGIN`;
- `pool.query` runs `BEGIN`, a transaction-local `set_config`, the statement and `COMMIT` on one client;
- `pool.connect()` sets the GUC for the session, and `release` resets it. A failed reset destroys the
  connection.

The transaction of `moveBetweenOwnTenants` begins in a system scope and is the only one in which the setting changes: it is
set to the tenant of each half right before the half, so no tenant is entered twice. No other code
outside `pool.ts` sets `app.tenant_id`, which `moveBetweenOwnTenants.test.ts` checks in the sources.

In a scope with a member each of these also re-reads the membership (see [Requests in a space](#requests-in-a-space)).

Two paths write from a personal tenant into a space, each for one user and each as three transactions that see one
tenant apiece (`projectTransfer/syncSharedCopy.ts`): in the personal tenant of an original, the run records what it is
about to write and the ids of what is new (`project_transfer_copies.offer`); in the space, as the user, who must be an
active owner or editor there, it writes that; in the personal tenant again it confirms. A run that stops is finished from
the record, under the same ids. The space transaction holds the user's membership and reads the space's status again, so
the end of the sharing and the removal of the member wait for it and nothing is written afterwards. The job
`syncSharedCopy` runs in the tenant of an original, queued in the transaction that writes the original (its page: at most
one run per 10 seconds of writes), and `POST /api/shared-projects/:projectId/copies` brings a person or company of the
session user's own into a project (`bringIntoSharedProject`; a viewer is answered `403 space_read_only`, and `404` a
project or item that is not the user's). A member who can write again has their copies of that space queued from their
own tenant (`syncSharedCopiesOfMember`).
The copy of a health record is made by the same job and the same route through its own module (see
[Health records of a shared project](#health-records-of-a-shared-project)). The route asks an `owner` or `editor` for a
record too; the job follows one for any active member, a viewer's too.

Physical connections open inside `runDetachedAsSystem`. A socket's callbacks run in the async context
that opened it, so a connection first opened inside a request would otherwise deliver its `LISTEN`
notifications in that request's tenant for its whole life.

### Health records of a shared project

A health record linked to a project of a shared project is shown there as a copy that follows the original and that
nobody edits. Everything of it is in `projectTransfer/sharedHealthRecords/`, the only writer of the copies.

- **What says it is shown.** The `healthRecord` row of `project_transfer_copies` in the person's tenant, with the
  projects in `shown_project_ids`. The move of the project writes it for the live records linked to a project of the
  set; later only `POST /api/shared-projects/:projectId/copies` does (owner or editor, with a dry run). A pointer of
  `personal_space_links` alone shows nothing.
- **What crosses**, and nothing else: the record's values, its notes page with the live subpages as their present
  garbage-collected state (links to items that are not in the space lose their address), the files linked to it with
  their bytes (a file the project has already is linked, not copied), and its links to tasks of the project. Never another record, another project, or that there is one.
- **In the space**, `shared_health_records` names each copy and whose it is, `shared_health_record_items` its files and
  subpages, each with its original; `GET /api/shared-projects/copies` names the files of the person's own records from
  there. Triggers refuse every write to them, their pages and relations, and the creation of an item in Health records,
  with `403 health_record_locked`, unless the module's writer set `alldots.health_copy_writer` for its transaction; an
  owner or editor may link a record to a task and take it off a project. A copy is written past the domain hooks, so
  nothing is transcribed and no rule fires.
- The bytes of a copy are the copy's alone to the members: an upload that would be matched to them by content hash, a
  recording included, and a value of another item that would name their blob are `403 health_record_locked`, because
  another reference would keep the bytes after the copy is erased; the transcription job ends without reading a file of
  a copy, because a recording of a copy is never sent to a provider from the shared project. The same bytes in the
  person's own tenant are untouched.
- **Following.** `syncSharedCopy` compares the whole and replaces the copy's pages. It goes on while the person is a
  member, also a viewer. In a space that is not active a run adds nothing.
- **One transaction per tenant**, the same for the job, the request that brings a record in and what follows the person's
  own removal (`followHealthRecord`): the space names the record and its `revision`; the person's tenant takes the
  removals marked there, unless its row already has that revision, takes the request's consent and reads the original;
  the space, under its tenant row, the membership and the record's row, writes only if the revision is still the one
  read. Every write of the record's row draws a new one from a sequence. The request makes the row, showing
  nothing, before it reads the person's tenant. The settle step reads the person's rows first and then makes the space's
  rows, so a removal that comes before it makes the row itself.
- **Erasure** is in the space's transaction that ends the showing, past the trash (items, pages, search rows, edges,
  unreferenced blobs; the bytes by `deleteSharedHealthBytes`): the link removed by either side, the last live project of
  the space gone, a project moved out of it (of the copies no project that stays shows), the membership ended, the end of the sharing (before the content moves back). An original in the trash
  erases the copy and keeps the record's row suspended until it is restored. A record shown nowhere keeps the space's
  row and the person's, until its original is purged, the membership ends or the sharing ends. A run deletes the person's
  row only when it shows nothing or the original is gone, so a say given while the run lasted stays, and the request
  makes the space's row again. A person's removal of their link fails in a space that takes nothing of them.
- **A deleted account** ends its memberships from the personal tenant, which queues `eraseSharedHealthOfAccount` for
  each space. The purge of the account erases what is left in every space the person was in, bytes included, before it
  drops the memberships, and does not finish while that fails. The purge of a space deletes its copies with its other
  rows, as their writer.
- **The export** of a space leaves out the copies of everybody but the person who asks.

### Trusted tenant sources

Only these sources may supply a tenant identity:

- the authenticated session;
- a space named by the request path, once the session user's active membership in it has been read (see
  [Requests in a space](#requests-in-a-space));
- the tenant that holds an item, database, property or view that a session user's request names and the asked tenant does
  not: one of the user's own
  tenant and the spaces their active memberships name, each read in its own scope
  (`projectTransfer/locateMovedItem.ts`);
- a return in `project_transfers` whose move has committed (`settling` or `done`), by which the former owner's
  request to a space that ended is served in their personal tenant;
- a space named by the body of a personal route, or stored in a row of the user's own personal tenant, once that user's
  active membership in it with the role the operation requires has been read; the scope that then opens for them
  (`runInSpace`) reads it again in the space's transaction. The copy of an MCP server
  (`POST /api/mcp-servers/:id/copy-to-space`), the confirmation of an Inbox card into a space
  (`POST /api/proposals/:id/confirm` with `space`), the job that settles it (`inboxSpaceConfirmSettle`) and its undo
  (`POST /api/proposals/:id/reopen`), which read the space off the card, require the `owner` (`ownerOnly`), and the sync
  of a calendar binding and the merge proposals act with the role the member has. Adding a mail thread to a shared project and taking it out (`PUT`
  and `DELETE /api/mail/threads/:threadId/space-project`) take an `owner` or `editor`, as does the writing of their jobs
  and what is made in the space from a linked thread (`POST /api/mail/threads/:threadId/space-tasks`, `POST
/api/mail/messages/:emailId/attachments/:attachmentId/copy-to-space`),
  and a reply to kept mail (`POST /api/mail/drafts` with `replyTo`) takes any member; the route that brings a person or company into a shared project
  (`POST /api/shared-projects/:projectId/copies`), which finds the space among the session user's memberships by the
  project, and the job `syncSharedCopy`, which takes it from the row of `project_transfer_copies` its payload points to,
  both an `owner` or `editor`, except that the job follows a health record for any active member, a viewer too;
- the queue job envelope, stamped from the producer's scope by `enqueueJob`;
- a NOTIFY payload whose tenant Postgres computed in the publishing statement;
- a caller authenticated with an internal token, cross-checked against a row visible in that tenant;
- an MCP run credential;
- the secret of a space's calendar feed link, whose hash selects the link's row and with it the space and the member;
- a row of `project_transfers` named by the job of a transfer, which gives the person's personal tenant and the space;
  the move reads it again under the row's lock and checks both against that person;
- the space id in the job that refreshes a shown companion event (`calendar/sharedCompanionJob.ts`), stored in a
  `shared_companion_events` row of the user's own tenant, once that user's `owner` or `editor` membership in the space has been
  read, in the space's transaction too;
- the user id in the payload of a job a space queues for one member's account (`calendarBoundEventReply`,
  `calendarBoundAttendeesChange`), stamped by the server with that member's own write or request; the job opens the
  personal tenant of that user alone, and `calendarBoundAttendeesChange` reads their membership and binding in the
  space first;
- the space id in a job of a meeting reached by mail (`calendar/sharedEventMailJob.ts`) and in its invitation job,
  queued by the server with the write that caused it, once the active membership of the tenant's user in it has been
  read, before the space is entered and, for what is written there, in the space's transaction too. The facts, adoption
  and invitation jobs also need the `shared_event_mail` row of that tenant; the answer job needs the membership alone;
- `event_calendar_facts.invited_by`, which the job of a changed meeting reads from the space in scope, once that user's
  active membership in it has been read;
- the shared projects of the person of a Semp chat, from their active memberships, for a tool call, for a reference of
  a message and for a hand-off (_A chat and shared projects_ in `agents-approvals-and-ai.md`);
- the space of a meeting that the user's own invitation names, found by its UID and organizer in the spaces of their
  active memberships (`findProjectMeeting`, `projectTransfer/projectEventLinks.ts`); the transaction that writes the
  pointer and queues the answer holds the space and the membership (`lockSharing`) and checks both again;
- a router function that resolves an external identifier.

A tenant id from a request body, query string, caller-settable header, job payload
field or model output is a claim by the caller and is never trusted, and so is a path segment. These claims become a
source once the membership listed above has been read: the space id of a space-scoped path, the space of a hand-off, which the person owns,
the `acting_space_tenant_id` of an approval of a chat, the space that a personal route's body or a row of the user's own personal tenant names, and the space id in the payload
of a job of a meeting reached by mail.
Code never picks "the" user or
tenant by earliest, first or `LIMIT 1`.

### Requests in a space

A request names a space through the space-scoped path `/api/spaces/<id>/api/<rest>`, the space form of
`/api/<rest>` (`createDispatcher`, `app.ts`). The space id is a claim until the membership is checked.

- **Path.** The dispatcher strips `/api/spaces/<id>`, keeps the query string and offers the inner path to the custom
  and resource routes that declare `space` (`read`, `write` or `owner`; absent means personal only; `mountRoutes`
  refuses a route that declares `space` together with `admin`), then to the content listeners. The routes that serve a space are the
  ones whose `routeMatrix/` entry declares `space`: items, relations, value links, pages (read, ensure, subpages,
  duplicate, title, convert, version restore, changes), databases, properties and options, views and curated view
  items, queries, search, the trash lists and restore, and the task and event series: a task's recurrence (set,
  clear, skip), a task series' edit and occurrence materialization, a task's host events, completion in an event and
  day time, an event series' occurrence materialization, end and split, and the duplicate of a calendar item, and the
  calendar's timeline, agenda and cancellation impact (`read`), a project's heartbeats (`GET
/api/projects/:id/heartbeats` is `read`; `POST` on it and `PATCH /api/heartbeats/:id` and `POST
/api/heartbeats/:id/trigger` are `write`) and agent instructions (`GET /api/projects/:id/agent-guidance` and its
  `drift` are `read`; `PUT` and `POST /api/agent-guidance-drift/:id/resolve` are `write`), and the member's own
  calendar feed link (`GET`, `POST` and `DELETE /api/calendar/feed-link`, `read`, answering 404 in the personal form; `GET` is `read` and `PUT
/api/calendar/write-through` is `write` and sets the member's own `calendar_write_through`, 404 in the personal
  form), the recordings and transcripts
  (`POST /api/transcriptions` and its rerun, `DELETE /api/transcripts/:id`, a speaker's assignment and an action item's
  state and task are `write`; the transcript list, detail, speakers, speaker candidates and summaries are `read`), and
  an event's page (`POST /api/events/pages/:ref`, `read`: a viewer opens the page of a stored Event, and the choke point
  refuses a viewer's materialization of a series occurrence), its tasks and its transcripts' action items (`read`). The
  habit routes (`PUT` and `DELETE /api/tasks/series/:seriesId/habit`, `GET /api/habits` and `GET
/api/habits/:seriesId`) are `read`: each member, a viewer too, tracks habits of their own. An event's list of people and its invitations stay personal. `PUT /api/events/:id/people` and `POST
/api/events/:id/people/:personId/invite` are `write` and serve a meeting whose guests were invited by mail alone, any
  other Event answering 404; `GET
/api/calendar/events/:id/attendance` and `POST .../attendance/respond` are `read`, and `POST
.../attendance/invitees` is `write`: a meeting whose guests were invited by mail takes it from that user alone, any
  other Event from who may change its guests (_Who changes the guests_, `domain-calendar-tasks-and-media.md`). A space project's runs are any
  member's to read (`GET /api/agent-runs?projectItemId=` and `GET /api/agent-runs/:id`, `read`); their steps and retry
  (`GET /api/agent-runs/:id/steps`, `POST /api/agent-runs/:id/retry`), the four approval request routes and a project's
  database grants (`GET` and `PATCH /api/projects/:id/database-grants`) are `owner`, as are the space's MCP servers
  and their tools (`GET /api/mcp-servers`, `POST /api/mcp-servers/:id/sync`, `GET /api/projects/:id/mcp-grants`,
  `PATCH /api/projects/:id/mcp-grants/:registrationId` and `PATCH /api/mcp-tool-registrations/:id`). `POST
/api/mcp-servers/:id/copy-to-space` is personal only: it reads the session user's personal tenant and writes the named
  space in one transaction each, the space entered as its owner. So are `PUT` and `DELETE
/api/mail/threads/:threadId/space-project`, which enter the named space as the member, an owner or editor, and write
  it and the personal tenant in separate transactions. In the space form, the kept mail's list, detail, message content
  and bytes are `read`, and its task, attachment save and `DELETE /api/mail/threads/:threadId/project` are `write`; a
  path whose first declared route is personal answers 404 there. `POST /api/mail/threads/:threadId/space-tasks` and `POST
/api/mail/messages/:emailId/attachments/:attachmentId/copy-to-space` are personal only too: they read the thread's link
  in the personal tenant and write the linked space, entered as the member, an owner or editor. `POST /api/proposals/:id/confirm` and
  `POST /api/proposals/:id/reopen` are personal only as well and may write a space the user owns: the first confirmation
  the one its body names, a repeated confirmation of an unfinished attempt and the reopen the one stored on the card. The
  content listeners are the page
  Markdown read (`read`), replace and insert (`write`), `POST /api/files`, `POST /api/blobs` and `POST /api/recordings`
  (`write`), `GET /api/blobs/:id` and `GET /api/schema` (`read`), notification visits (`read`), the approval request
  and run paths above, the four MCP tool routes of the project's AGENT page and the download of an export (`owner`). The
  export routes (`POST` and `GET /api/account/exports` and `GET /api/account/exports/:id/download`) are `owner`; the rest
  of `/api/account` is personal only. The move of a single item (`POST /api/items/:id/move-to-project`, `write`), the
  changes since a cursor (`GET /api/sync/changes`), the bindings of an Event (`GET /api/events/:id/bindings`) and the
  reminders (`GET /api/calendar/reminders`, all three `read`) serve the space form too. Every other path in the space
  form, the remaining bespoke listeners and personal-only routes included, answers 404 `not_found`, also for a member. A
  segment that is no canonical UUID answers the same 404.
- **Session only.** A space-scoped path accepts a session. An MCP run credential presented as the bearer token, which
  the page Markdown insert and replace listeners accept in the personal form, answers the same 404 on every space-scoped
  path.
- **Edge check.** After authentication and before the body is read, `resolveSpaceIdentity` reads the session user's
  `active` membership in the named tenant, which must be an `active` tenant of kind `space`. A user without one (not a
  member, removed, left), a personal tenant and an unknown id are one 404 `not_found` with one body (some requests of the former
  owner of a space whose project came back are served instead, see
  [Request handling](edges-io-and-errors.md#request-handling)). A `viewer` on a
  `write` route is refused 403 `space_read_only`, and an editor or a viewer on an `owner` route 403
  `space_owner_required`. The handler then runs in `runInSpace`, whose scope carries the acting
  member (user id and the role the edge read), with an identity whose `tenantId` is the space, `role` is `member` and
  `spaceRole` is the member's role. Nothing in a space-scoped request reads the personal tenant from the identity. The
  content listeners, which read their own body or answer non-JSON, make the same check: each enters its tenant through
  `openRequestScope` (`adapter/requestScope.ts`), which in the personal form authenticates and runs in the session's
  tenant, and in the space form authenticates, calls `resolveSpaceIdentity` with the listener's `read`, `write` or
  `owner` and runs in `runInSpace`. A blob written in a space's scope lands under the space, because its storage key is prefixed with
  the tenant of the scope.
- **Every transaction.** Each transaction opened in a scope with a member (`withTransaction`, `pool.query`, and the
  session of `pool.connect()`) re-reads the membership with `lockActiveMembership` (`FOR SHARE`) right after setting
  the tenant and before its first statement. A membership that is no longer `active`, or in a space that is no longer
  `active`, fails it with the same 404, and a change of state or role waits for a `withTransaction` or `pool.query` transaction that holds the row. In a request of an
  `owner` route, whose scope says so, a re-read role other than `owner` fails it with 403 `space_owner_required`. The session of
  `pool.connect()` runs no transaction of its own, so its read holds the row for one statement only. A scope without a
  member (personal requests, system work, queue jobs) opens transactions as before. The realtime publish that follows a
  commit runs in the same tenant without the member (`publishWithoutMember`, `realtime/src/wireHooks.ts`): the write it
  announces is committed, so a membership that ended since then must not stop it. It takes the tenant from the scope,
  never from the message.
- **Viewers.** A `viewer` is refused twice: at the route (`write` routes, before the body) and in the choke point,
  where the entry points of item create, update, trash, restore and purge, relation writes, value-link changes, document
  updates and creation, blob row writes and every database, property, option and view write throw 403
  `space_read_only` when the scope's member is a `viewer` or the enclosing transaction found the role to be `viewer`,
  whatever route or path reached them. A role that became `viewer` while a request holds an editor scope thus fails
  that request's next write and leaves its reads working. The writes beside the choke point make the same check
  (`assertMemberMayWrite`) inside their transaction: the routes that write heartbeats and instructions, and the
  functions that set and clear an action item's state, queue a transcription, archive or restore a database, write a
  task series' template and end or split an event series. A scope without a member (personal requests, workers, the
  replay of an approved operation) is not refused. `PUT /api/calendar/write-through` writes the member's own membership
  row, outside the scope, and its update matches an `active` owner or editor only.

### Notifications in a space

A notification written in a space belongs to its recipient and lives in the space. The recipient's view of their
notifications spans their personal tenant and every space in which they hold an `active` membership; the policy that
decides what is pushed is always their own, read in their personal tenant.

- **One user, several tenants.** Work that spans a user's tenants leaves the caller's scope with
  `runDetachedAsSystem` and enters each tenant of the user explicitly, one transaction per tenant and in sequence:
  `acrossUserTenants` (`tenancy/userTenants.ts`) runs a function in the personal tenant, then in each space of the
  user's `active` memberships under `runInSpace` with that user as the member, and `inPersonalTenantOf` runs one in
  the personal tenant. The user comes from the session or from the notification a job was given, never from a payload
  field. No query reads two tenants. A failure in one tenant fails the work, unless the caller takes it with
  `onFailure` because it can say which tenant failed: the badge counts and `GET /api/notifications/unread` log a space
  that fails and answer the others (a failure of the personal tenant still fails them).
- **List and read state.** `GET /api/notifications/unread` and `/resolved` read one tenant at a time and merge in the
  order and within the limit the personal-only routes use, and `POST /api/notifications/mark-all-read` marks in each
  tenant in its own transaction (`notifications/userNotifications.ts`). Every entry names its `spaceId`, `null` for the
  personal tenant. A space the user left is no longer read. `POST /api/notifications/:id/visit` has a space form (`read`)
  through `openRequestScope`; the other notification routes answer 404 in the space form.
- **Badge.** `loadBadgeCounts` and `computeBadgeForUser` sum the counts of the personal tenant and of every such space.
  The refresh job is keyed `badge-refresh:<userId>` when enqueued in a personal tenant and
  `badge-refresh:<spaceId>:<userId>` in a space, so a refresh in one tenant never replaces a pending one of the same
  user in another. The job runs in the tenant it was enqueued in, sends only when the user belongs to that tenant
  (`belongsToCurrentTenant`), and sends the merged badge.
- **Push.** The fanout of a notification of a space runs in the space and sends only while the recipient is an `active`
  member. It reads the recipient's preferences and sleep mute window in their personal tenant, so a category the
  recipient switched off or a sleep window holds the push back as for a personal notification; a held push is
  re-enqueued in the space. A notification that is resolved when a run of the job reads it is not pushed, in a space and
  in a personal tenant alike, whether the run is the first, a held or a retried one. The payload names the space
  (`space.id`, `space.name`; `space_id` and `space_name` in the APNs body, `spaceId` and `spaceName` in the Web Push
  body). A calendar change of a space Event is written in the personal tenant of the member whose calendar the Event is
  bound to; its APNs body names the Event's space in `space_id` too. A dismissal reaches the devices of its recipient
  only while they are an `active` member of the space of the job.
- **Assignment.** A Tasks write in a space that adds users to `assignees` writes `task_assigned` (category `reminders`,
  push) in the same transaction for each added member other than the writer, linking to the task. A write without an
  acting user writes none. An occurrence of a series the Tasks module stores (`TASK_SERIES_WRITER`) carries over the
  assignees of the series' current task, which is no new assignment: it writes none, whoever completed or stored the
  occurrence. The title and body hold at most 120 characters of the assigner's and of the task's name. The
  notification's `payload` holds the assigner's id as `assignerUserId`, by which the purge of that account deletes it.
  A new task created without the key `assignees` has the person who makes it as its assignee, with the exceptions of
  [domain-calendar-tasks-and-media.md](domain-calendar-tasks-and-media.md), and they are told nothing. The move of a
  share assigns every live task it moves to the project's owner alone and notifies nobody
  (`projectTransfer/assignMovedTasks.ts`), finished ones too: the owner's day, past days included, keeps them, and an
  invited member's holds none of them.
- **The end of a membership** in a space that goes on (leaving, removal, the deletion of the account) takes the person
  out of `assignees` of the open (`notDone`) tasks of the space through the choke point
  (`tasks/unassignFormerMember.ts`): a task that was theirs alone is then assigned to nobody. The write also drops any
  other former member still named on such a task, since the choke point refuses a write that names one. A finished task
  keeps the name, as the record of whose it was, and so does a task in the trash. The end of a sharing is not this: the
  return clears `assignees` whole.
  - Leaving and removal do it in the transaction of the end, in the space's scope. The tasks are locked after the
    membership row, so a write of another member that holds such a task and waits for the row deadlocks with it; the
    end retries (`retryingTransientConflicts`).
  - An account deletion and its replay end memberships in the personal tenant's transaction, which writes no other
    tenant's rows: it queues `formerMemberUnassign` for each ended membership, and the job does the same in the space's
    scope. It takes the person out whatever their membership is by then, does nothing for a space that is gone or being
    deleted, and may be repeated.
- **Reminders.** `GET /api/calendar/reminders` serves the space form (`read`): each member's own personal values of
  alert, travel time, notifications and alarm, and their own `notify` value of the space calendar, decide what they are
  reminded of. The resync job of a space sends its silent push to the `active` iOS registrations of every `active`
  member.

### System work fans out per tenant

- Long-lived loops, listeners and registries start inside `runAsSystem` and re-enter a tenant
  explicitly for each message or job.
- Scheduled sweeps call `forEachActiveTenant` (`backend/packages/data/src/tenancy/forEachActiveTenant.ts`).
  It runs the work in each active tenant's own scope, one tenant after another, starting at a
  rotating offset. When one tenant fails, the others still run. Failures are logged by error class
  name only and rethrown afterwards as one `AggregateError`, so the job is retried. Suspended,
  provisioning and deleting tenants are skipped. Calling the helper from a tenant scope throws. With `personalOnly` it
  visits personal tenants alone: the mail and calendar account sweeps, the live-sync discovery and the mailbox checks
  of the observability tick, as a space has no account.
- Deploy-time per-tenant work (provisioning and keeping tenant data current) uses
  `forEachMaintainedTenant` (`tenancy/provisionTenant.ts`). It visits `provisioning`, `active` and
  `suspended` tenants, never `deleting` ones.
- Queued tenant jobs of a non-active tenant complete as no-ops. That is the status of the job's own tenant: a job that
  goes on in another user's personal tenant to use their account reads that tenant's status itself first
  (`hasActivePersonalTenant`, `tenancy/userTenants.ts`). The bound event push then leaves its change waiting and the
  bound event reply and the bound change of guests give their answer and change up, all without a provider call.

### Queue lanes and job keys

- Serialized work and bulk or heavy work run on a `<lane>:<tenantId>` queue built by
  `tenantLane(lane)` (`tenancy/tenantLane.ts`). The lane comes from the enqueuing scope, never from
  payload data. Lanes run independently across tenants and stay serialized within one tenant.
- graphile-worker job keys are global. A producer whose key could repeat across tenants embeds the
  scope's tenant id in the key, for example
  `valueLinksPropagate:<tenantId>:<ruleKey>:<sourceItemId>:<hop>`. It rejects a missing or system
  scope before enqueueing.
- Item-search jobs (`itemSearchReindexDependents`, `itemSearchBackfill`, `itemSearchPageText`) are
  queued only through `search/searchLaneEnqueue.ts`. That module registers the prepared job on the
  managed invocation (`registerSearchJob` in `db/pool.ts`) and does not call `add_job` inline. A
  registration is refused when it comes from a client other than the active owner's, when the task
  is not a search task, or when its tenant differs from the one the invocation was opened in.
- Between a successful body and `COMMIT`, the invocation flushes its registrations:
  - it checks that the search task identifiers are registered, and fails closed if they are not;
  - it takes the advisory transaction lock `(2332, hashtext(tenantId))`, or `(2333, 0)` for system
    scope;
  - it adds the jobs in (identifier, key) order.

  `ensureQueueSchema` (`backend/packages/queue/src/index.ts`) pre-registers the three identifiers, so
  the flush never inserts task rows. These rules keep search enqueues from deadlocking against each
  other.

- Two-key advisory lock classes in use: 2331 (seed), 2332/2333 (search flush), 2334 (session device),
  2335 (queue schema grants).
  A new two-key lock takes an unused class.

## Third-party secrets

- Every third-party secret is stored in `external_credentials` and sealed with XChaCha20-Poly1305
  (`backend/packages/credentials/src/index.ts`) under a per-tenant 32-byte data key. The associated
  data is `alldots:external-credential:v1:<tenantId>:<itemId>` (both lowercase), so a ciphertext copied to another
  row or tenant does not open.
- The one exception is an Apple identity's refresh token, sealed under the same key on its
  `user_external_identities` row (see [External identities](#external-identities)).
- The tenant data key lives in `tenant_keys`, wrapped under `CREDENTIALS_MASTER_KEY` with the
  associated data `alldots:tenant-key:v1:<tenantId>`. `master_key_version` records which master key
  wrapped it. The key store is `backend/packages/data/src/credentials/tenantKeysStore.ts`.
- `tenant_keys` has no `UPDATE` grant (a rewrite would orphan everything sealed under the key) and no
  `ON DELETE CASCADE`. Deleting the row is the crypto-shred of account deletion.
- `tenant_keys` is kept out of the long-retention main backup and has its own 7-day backup. Losing
  that backup loses every tenant's secrets.
- Only the processes that decrypt credentials hold the master key. Neither side-role process does.

## Identity, sessions and credentials

### Sessions and login

- Browser sessions use the cookie `Path=/; HttpOnly; Secure; SameSite=Lax`. Native clients send the
  session token as `Authorization: Bearer` (preferred over the cookie, `authHandler.ts`). MCP clients
  on `/mcp` send a bearer token too.
- A session's `platform` is `web`, `ios`, `macos` or `android`. Only `web` gets the cookie; the three
  apps get the token in the body and authenticate only through `Authorization: Bearer`. The idle
  lifetime is 30 days for `web` and 90 days for the apps. A `deviceKind` must belong to the platform:
  `iphone`/`ipad` on `ios`, `mac` on `macos`, `androidPhone`/`androidTablet` on `android`; another
  is 400 `validation_failed`.
- `verifySessionToken` reads the session and tenant status without locking and writes only
  `last_seen_at`. A suspension stops the next request, not one that is already authenticated.
- `login` reads the tenant binding without locking for every known user before `verifyPassword`, so
  a refusal for a non-active tenant costs the same as a wrong password.
- On success, `login` runs one transaction that first re-reads `users.password_hash` with the user row
  held `FOR SHARE` and refuses the login (a failed attempt) unless it is the hash that was verified, so a
  password reset or change either waits for the login and then revokes its session, or is seen by it.
  It then creates the session through `issueSession` (`auth/sessionIssuance.ts`), which:
  1. re-reads the binding with `lockUserTenantBinding` (user row `FOR KEY SHARE`, then tenant row
     `FOR SHARE`);
  2. takes the installation lock `lockSessionDevice`, which is
     `pg_advisory_xact_lock(2334, hashtext('alldots_device:<userId>:<deviceId>'))`;
  3. creates the session and revokes the user's other unrevoked sessions with the same `deviceId`
     (`sessionsStore.revokeSessionsForDevice`), together with their push subscriptions.

  A login without a `deviceId` revokes nothing. The mechanism relies on READ COMMITTED.

- An account may have no password (`users.password_hash` is `NULL`): one created by accepting an
  invitation with an external identity. `login` verifies such an account against the same dummy
  hash an unknown email uses and answers like a wrong password; `changePassword`, and
  `deleteOwnAccount` given a password, refuse it with `reauthentication_failed`. It deletes itself
  after a [re-authentication](#re-authentication). A password-reset mail to its address, or
  `POST /api/auth/password-set` after a re-authentication, sets its first password.
- A failed `login_attempts` row is auto-committed on the `Pool` so that the operation's rollback
  cannot erase it (see [edges-io-and-errors.md](edges-io-and-errors.md#records-that-must-survive-a-failure)).
  The per-(email, address) lockout reads these rows.

### Credentials issued on tenant status

- A path that issues credentials or tenant-bound state because the tenant is active (`login`,
  `requestPasswordReset`, `resetPassword`, `changePassword`, `acceptSpaceInvitation`) re-reads the
  status with `lockUserTenantBinding` in the transaction of the write, never from an earlier unlocked read.
- Lock order is user row, then tenant row, then session rows, then push subscription rows. An account
  deletion locks the rows of the user's spaces between the user row and the tenant row, so
  `acceptSpaceInvitation` takes the user row before the space row. The exception is a `provisioning` space whose seed an
  account deletion met: its next attempt locks that row before the user row (_Account deletion and purge_). `transferSpaceOwnership` and `inviteToSpace` lock a
  user row through a foreign key while they hold the space row, so they can deadlock with that user's account
  deletion; Postgres then ends one of the two.
  Inserting a session or token takes `FOR KEY SHARE` on the user row through its foreign key, so
  locking the tenant row first would deadlock against a suspension.

### Password reset and change

- A new path that marks or consumes `password_reset_tokens` either takes the token rows before it
  locks the user row (with a wait), or takes them under the user-row lock without waiting
  (`FOR UPDATE SKIP LOCKED`).
- `changePassword` (`auth/passwordChangeActions.ts`) runs in one READ COMMITTED transaction:
  1. mark every unconsumed token (`consumeAllPasswordResetTokensForUser`);
  2. lock the user row `FOR UPDATE`;
  3. `lockUserTenantBinding`;
  4. compare the hash;
  5. mark the unlocked tokens again (`consumeUnlockedPasswordResetTokensForUser`), and refuse with
     `reauthentication_failed` if any token is still unconsumed;
  6. write the hash, revoke the other sessions, record the attempt.

  It must not raise its isolation level.

- `setPassword` (`auth/passwordSetActions.ts`, `POST /api/auth/password-set`) gives an account
  without a password its first one, hashed before the transaction. It runs in one READ COMMITTED
  transaction in `changePassword`'s order:
  1. mark every unconsumed token (`consumeAllPasswordResetTokensForUser`);
  2. lock the user row `FOR UPDATE`;
  3. `lockUserTenantBinding` (an inactive tenant is 401);
  4. refuse a hash that is already set with 409 `password_already_set`;
  5. require the calling session to be recently re-authenticated (`isRecentlyReauthenticated`, which
     takes the tenant row and then the session row), else 403 `reauthentication_required`;
  6. mark the unlocked tokens again and refuse with `password_already_set` if a reset still holds one;
  7. write the hash. Other sessions stay signed in.

  Of two concurrent calls the second waits on the user row and then finds the password set.

### Email change

- An account's email changes only through a link mailed to the new address
  (`auth/emailChangeActions.ts`, `accountHandler.ts`). The token's SHA-256 is stored in
  `email_change_tokens` (global) with the normalized new address; a token is valid 30 minutes, once.
- `POST /api/account/email-change/request` (session) takes `{ newEmail }` with `currentPassword`
  (verified with `login`'s lockout rules; a failure is 403 `reauthentication_failed` and records an
  attempt), or without it for a session recently re-authenticated (else 403
  `reauthentication_required`). An invalid address or the account's own is 400 `validation_failed`.
  One transaction locks the user row `FOR UPDATE`, then the tenant row (an inactive tenant is 401),
  rejects a hash changed since the verification, marks the user's open tokens consumed (superseded),
  stores the new token and mails the link after the commit. It answers `{ ok: true }` without
  looking at whether another account uses the address.
- `POST /api/account/email-change/confirm` is public: the token is the credential. One READ
  COMMITTED transaction:
  1. read the token's user (an unknown token is refused);
  2. mark the user's password-reset tokens (`consumeAllPasswordResetTokensForUser`);
  3. lock the user row `FOR UPDATE`, then `lockUserTenantBinding`;
  4. consume the token in one guarded `UPDATE` (the user's, unused, unexpired);
  5. mark the unlocked reset tokens again, and refuse with 409 `password_reset_in_progress` if a reset
     still holds one;
  6. set `users.email`; the unique index `users_email_key` decides an address another account took
     (409 `email_taken`).

  Every unusable token (unknown, used, superseded, expired, or of an inactive tenant) is 400
  `email_change_token_invalid`. A refusal rolls everything back, the token included. After the commit
  the previous address gets a notice. Sessions stay signed in.

- Both paths lock the user row before any `email_change_tokens` row: the request supersedes token
  rows while it holds the user row, so a confirmation that consumed its token first and then waited
  for the user row would deadlock with it.

### External identities

- An account links at most one Google, one Microsoft and one Apple identity (`user_external_identities`,
  global). An identity is the pair (`iss`, `sub`) of an ID token that `openid-client` validated
  (signature through the provider's JWKS, `iss`, `aud`, `exp`, `nonce`); unique indexes on
  (`issuer`, `subject`) and (`user_id`, `provider`) decide a conflicting link. An email address never
  identifies, links or merges an identity: the provider's `email` claim is kept only for display.
  Microsoft is discovered at its `common` endpoint, so `openid-client` expects each token's issuer to
  be `https://login.microsoftonline.com/<tid>/v2.0` for the token's own `tid`; nothing else
  re-implements that check.
- An external sign-in never matches an account by email: only an identity somebody linked signs in,
  into its own user. An external identity creates an account only by accepting an invitation
  (`purpose: "acceptInvitation"`), and that account's email is the invitation's address, which the
  invitation mail proved, never the provider's `email` claim. An unknown identity and an inactive tenant get the same
  `external_sign_in_refused`. The session is created by `issueSession` (`auth/sessionIssuance.ts`),
  the same locked issuance `login` uses (see [Sessions and login](#sessions-and-login)); the
  identity's `last_used_at` is written in that transaction by an `UPDATE` matching its row, so an
  identity unlinked before that write rolls the session back.
- `POST /api/auth/external/start` needs, for a `link` or a `reauthenticate`, a session of the body's
  `platform` (a web cookie session, or an app's Bearer session), whose user and session id the state
  stores, and none for a `signIn` or an `acceptInvitation`. The purpose is validated first, so a
  missing or unknown one answers 400 before a session is asked for. An `acceptInvitation` is also
  counted under `invitationAccept` (one limiter shared with `POST /api/invitations/accept`), refuses
  an unusable invitation with the same 404 and stores the invitation id and the normalized display
  name in the state. The start writes one
  `external_sign_in_states` row (global): the SHA-256 hash of `state`, the `nonce` and the PKCE
  verifier, valid for 10 minutes, and the client's binding. The verifier is stored unsealed: the
  master key only wraps tenant data keys, and the verifier is single use and useless without the code
  the provider sends to the browser.
  - A browser (`web`) is bound by a random value whose SHA-256 is stored and which goes to the browser
    as the cookie `alldots_external_sign_in`
    (`Path=/api/auth/external; HttpOnly; Secure; SameSite=Lax`).
  - An app (`ios`, `macos`, `android`) runs the flow in a system browser sheet (on Android a Custom
    Tab) and is bound by the S256
    `handoffChallenge` of a verifier only it holds; no cookie is set. A check on the table requires a
    binding hash and no challenge for `web`, and the reverse for an app.
- `GET /api/auth/external/callback` consumes the state in one guarded `UPDATE` and commits it, so a
  state is used at most once whatever follows. A `web` state is consumed only together with its
  binding cookie; an app's state by `state` alone, so whoever completes an app's authorization URL
  in any browser reaches the callback. What the callback hands an app is therefore useless without
  the app's verifier for a sign-in and an invitation acceptance (a handoff code), and an app's link
  and re-authentication write nothing in the callback (see the completion below). It redeems the
  code outside any transaction, then runs the purpose's write in its own transaction. A browser's
  link re-reads the binding with `lockUserTenantBinding` and requires the state's session to be
  unrevoked and unexpired (`FOR SHARE`); a browser's re-authentication marks that session (see
  [Re-authentication](#re-authentication)); a web sign-in also sets the session cookie.
  An invitation acceptance runs `acceptInvitation`'s own steps (`tenancy/acceptInvitation.ts`,
  shared rather than copied): the invitation locked usable `FOR UPDATE` (a refused one is
  `external_sign_in_failed`), the tenant and the `member` account with no password and the state's
  display name (else the token's `name` claim), the identity, the invitation marked accepted, all in
  one transaction; an identity already linked anywhere is refused by its unique index
  (`external_identity_in_use`) and nothing is kept. After the commit the tenant is provisioned and the
  system project guidance seeded, then the session is issued as for a sign-in: the cookie and
  `result=invitationAccepted` on the web, a handoff for an app.
  - A `web` state's callback always clears the cookie and answers `303` to
    `/?page=external-sign-in&result=<result>`.
  - An app's callback sets no cookie and answers `302` to `alldots://sign-in` with `handoff=<code>`
    for a sign-in, `completion=<code>` for a link or a re-authentication, or `error=<code>` with the
    web codes.
  - A state that cannot be used is answered on the platform that started it; an unknown state on the
    web. Every answer carries `Referrer-Policy: no-referrer`. Log lines carry a failure reason or
    error name, never a code, state, nonce, verifier, handoff, token or the binding.
- An app's sign-in gets no session from the callback, because any app can claim the
  `alldots://` scheme. The callback checks the identity and the tenant as for a browser and writes an
  `external_sign_in_handoffs` row (global): the SHA-256 of a one-time 32-byte code, the state's
  challenge, the platform, the user and the identity, valid for 2 minutes. The insert reads the
  identity `FOR KEY SHARE` after the user and tenant locks, so an identity unlinked in between is
  refused. `POST /api/auth/external/handoff` (public, throttled as `externalSignInHandoff` before the
  body is read) redeems `{ handoff, handoffVerifier, platform }` in one transaction:
  1. the code's user row and tenant row are locked (`lockUserTenantBinding`) before the handoff row,
     the order an unlink uses (see [Sign-in methods](#sign-in-methods));
  2. one guarded `UPDATE` matches the code hash, the platform and the S256 of the verifier on an
     unused, unexpired row;
  3. `issueSession` creates the session for that platform with the device fields `login` accepts;
  4. the identity's `last_used_at` is written. The handoff's foreign key keeps the identity while the
     code exists.

  It answers `{ token, user }` like the native password login. Every refusal (unknown, used, expired,
  wrong verifier or platform, inactive tenant) is the same 401 `unauthorized`.

- An app's link and re-authentication cannot finish in the callback: the app's start returns the
  authorization URL to the app, so a link started by one person can be completed by another in any
  browser, and a verifier held by the person who started the flow binds nothing about who completed
  it. The callback verifies the identity as for a browser (including the state's session, active)
  and writes an `external_sign_in_completions` row (global) instead of the link or the mark: the
  SHA-256 of a one-time 32-byte code, the state's purpose, provider, platform, challenge, user and
  session, the identity's issuer, subject and email, and for an Apple link its refresh token sealed
  under the tenant data key with the associated data
  `alldots:external-sign-in-completion-refresh-token:v1:<tenantId>:<codeHash>`; valid for 2
  minutes. The code goes to the app only through the callback's redirect, so only the client that
  completed the provider's page holds it. `POST /api/auth/external/finish` (authenticated, a
  Bearer session of the body's `platform`) redeems `{ completion, handoffVerifier, platform }`: one
  guarded `DELETE` matches the code hash, the platform, the S256 of the verifier, and the calling
  user and session, then commits; the write runs as the browser callback's does (a link adds the
  identity and tells the account's address, a re-authentication marks the session, with the same
  checks). It answers `{ ok: true }`, or 400 `{ error: { code } }` with the callback's codes; every
  unusable completion (unknown, used, expired, wrong verifier, another user or session) answers
  `external_sign_in_failed`.

- Sign in with Apple (`provider: "apple"`) runs the same states and callback, with three differences:
  - The client secret is not stored. For each token request the registry signs a JWT with the team's
    `.p8` key (`ES256`, `kid` the key id, `iss` the team id, `sub` the services id, `aud`
    `https://appleid.apple.com`, valid for five minutes; `auth/externalIdentityProviders.ts`), so
    nothing has to be rotated by hand. Any of `APPLE_SIGN_IN_TEAM_ID`, `APPLE_SIGN_IN_KEY_ID`,
    `APPLE_SIGN_IN_PRIVATE_KEY` and `APPLE_SIGN_IN_SERVICES_ID` unset leaves Apple unavailable.
  - The authorization request asks for `openid name email` with `response_mode=form_post` to
    `/api/auth/external/callback/apple` and no `prompt`. Apple cannot be asked to re-authenticate, so
    a browser `reauthenticate` with Apple is refused at the start (400 `validation_failed` on
    `provider`); the app's sheet below reports `auth_time` instead.
  - Apple answers with a cross-site form `POST` from `https://appleid.apple.com`, which carries no
    `SameSite=Lax` binding cookie. `POST /api/auth/external/callback/apple` (public, throttled as
    `externalSignInCallback` before the body is read; at most 16 KiB of
    `application/x-www-form-urlencoded`, else 413 or 400 `validation_failed`) trusts nothing it
    receives: it stores the `firstName` and `lastName` of the optional `user` field, joined and
    normalized as a display name, as `provider_name` on the open Apple state the posted `state` names
    (an unknown, used, expired or other provider's state stores it nowhere), then answers `303` to
    `/api/auth/external/callback` with the same `state` and `code` (or `error`). The browser's
    same-site `GET` carries the binding cookie, and the shared callback finishes the flow. The grant
    presents the form post URL as `redirect_uri`, as the authorization request named it.
  - Apple sends the person's name only on the first authorization and never in the ID token. An
    account created by an invitation takes the state's display name, else that `provider_name`, else
    the token's `name` claim.
  - The refresh token of Apple's code exchange (browser or app) is kept on the identity, to revoke at
    account deletion (see [Account deletion and purge](#account-deletion-and-purge)):
    `refresh_token_ciphertext` and `refresh_token_nonce`, sealed under the tenant data key with the
    associated data `alldots:external-identity-refresh-token:v1:<tenantId>:<identityId>`, and
    `refresh_token_client_id`, the client it was issued to (the services id, or the bundle id for the
    app's sheet). A check keeps the three set together and only on an Apple identity. A link seals it
    in its own transaction, which runs in the user's tenant scope; an invitation's account stores it
    in a second transaction in the new tenant's scope once the tenant is provisioned, under the user
    and tenant row locks, and stores nothing once the tenant is no longer active. Google and
    Microsoft keep none.
- On iOS and macOS the app uses its own Sign in with Apple sheet (`ASAuthorizationController`), which
  answers the app directly with an identity token and an authorization code, no redirect:
  - `POST /api/auth/external/start` with `provider: "apple"`, an `ios` or `macos` platform, the app's
    `handoffChallenge` and `flow: "native"` stores the same state as an app's redirect flow (any
    purpose, a `reauthenticate` included) and answers `{ state, nonce }`; the app gives the sheet the
    nonce. `flow: "native"` with another provider or the `web` or `android` platform is 400
    `validation_failed`: the Android app signs in with Apple through the redirect flow.
    Without `APPLE_SIGN_IN_BUNDLE_ID` (the app's bundle id) it is 400 `external_provider_unavailable`.
  - `POST /api/auth/external/apple/native` (public, throttled as `externalSignInCallback` before the
    body is read) takes `{ state, identityToken, authorizationCode, handoffVerifier, platform }`, the
    native device fields and an optional `fullName` (`{ givenName, familyName }`). One guarded
    `UPDATE` consumes the open Apple state of that platform whose challenge is the S256 of the
    verifier; a wrong verifier or platform leaves it unused. Outside any transaction the identity
    token is verified with `jose` against the JWKS of Apple's discovery document
    (`https://appleid.apple.com/auth/keys`): `ES256` or `RS256` only, `iss` Apple, `aud` the bundle
    id, unexpired, `nonce` the state's, and for a `reauthenticate` an `auth_time` at most five minutes
    old. The code is then redeemed with the bundle id as the client and a client secret signed as
    above with `sub` the bundle id; the ID token Apple answers must name the same `sub`
    (`auth/appleNativeSignIn.ts`).
  - The state's purpose completes as in the shared callback. A `signIn` and an `acceptInvitation`
    (named by the start's display name, else the sheet's `fullName`) answer `{ token, user }` of a new
    session of the request's platform, like the native password login; a `link` and a
    `reauthenticate` answer `{ ok: true }`. A refusal is 400 `{ error: { code } }` with the shared
    callback's codes. Neither the token nor the code is ever logged.
- `externalSignInStatesSweep` deletes states and handoffs expired for over an hour; the tenant purge
  deletes a user's handoffs, identities and states with the user.
- `authRecordsSweep` (daily 04:10, `api` runtime, system task) deletes `password_reset_tokens` and
  `email_change_tokens` expired for over a day, and the `login_attempts` of every email+IP pair whose newest
  attempt is older than 90 days, so a pair with a recent attempt keeps its whole failure streak. Sessions are not
  swept.

### Sign-in methods

- `GET /api/auth/methods` answers the calling user's `{ password, identities }`: whether the account
  has a password, and its own identities (`id`, `provider`, `emailAtProvider`, `createdAt`,
  `lastUsedAt`), oldest first.
- `POST /api/auth/external/identities/:id/unlink` (`unlinkExternalIdentity`,
  `auth/signInMethodsActions.ts`) runs in one transaction: the user row `FOR UPDATE`, the tenant
  binding (`lockUserTenantBinding`), the calling session's [re-authentication](#re-authentication)
  (else 403 `reauthentication_required`), the identity among the user's own (else 404 `not_found`,
  the same for another account's identity), then the last-method rule, then the identity's
  handoffs and the identity are deleted.
- Last-method rule: an account without a password keeps its last identity (409
  `last_sign_in_method`). It is decided under the user row lock, which a link, a first password and
  every other unlink also take, so two concurrent unlinks of an account's two identities leave one.
- An exchange of a handoff locks the user row before the handoff row, so it never holds a handoff
  an unlink waits to delete while it waits for that unlink's user row.
- Every link and unlink tells the account's address (`auth/externalIdentityNoticeMail.ts`): after the
  write commits, the password reset's mailer sends `externalIdentityLinked` or
  `externalIdentityUnlinked` in the user's locale, naming the provider and telling the reader to
  change their password and review their sign-in methods if they did not do this. A refused or
  rolled-back write sends nothing, and an identity created by accepting an invitation sends nothing.
  The send is not awaited: a failure is logged with the user id and `describeMailFailure` and does
  not change the answer.

### Re-authentication

- A signed-in person confirms a sensitive change without a password by signing in again with an
  identity linked to their own account: `POST /api/auth/external/start` with
  `purpose: "reauthenticate"`. The authorization request adds `prompt=login` and `max_age=300`, and
  the callback requires the ID token's `auth_time` to be at most 300 seconds old.
- The callback requires the token's (`iss`, `sub`) to be an identity of the state's user; any other
  identity, an old or missing `auth_time`, an inactive tenant and a session revoked or expired since
  the start answer `external_sign_in_failed` and mark nothing. In one transaction it re-reads the
  binding with `lockUserTenantBinding`, sets `sessions.reauthenticated_at = now()` on the state's
  active session only, and writes the identity's `last_used_at` by an `UPDATE` matching its row, so an
  identity unlinked in between rolls the mark back. It answers `result=reauthenticated` to a
  browser; an app's callback stores a completion instead and the mark is written when the app
  finishes it (see [External identities](#external-identities)).
- The mark confirms a write for 300 seconds (`REAUTHENTICATION_WINDOW_SECONDS`). Only
  `isRecentlyReauthenticated` (`auth/sessionsStore.ts`) decides it, in the transaction of the write
  that requires it, reading the session row under a lock. `POST /api/account/delete` without
  `password`, `POST /api/auth/password-set` and an unlink require it of the calling session (else 403
  `reauthentication_required`); a deletion with a password runs the password check as before.
- Lock order: the user row, the tenant row, then the session row. The mark takes them through
  `lockUserTenantBinding` and its `UPDATE`; `isRecentlyReauthenticated` through
  `lockUserTenantBinding` and `FOR SHARE`. Account deletion locks the user row `FOR UPDATE` before
  either.

### Public auth throttles

- The routes reachable without a session (login, password-reset request and consume, invitation
  acceptance, the email change confirmation (`emailChangeConfirm`), the external sign-in callback (`externalSignInCallback`) and handoff
  (`externalSignInHandoff`), the mail OAuth callback, the
  Google and Graph calendar webhooks, the Graph mail webhook) are throttled per
  client address, and a space's calendar feed (`calendarFeed`) per hash of the link's token, in process memory
  (`createClientIpThrottle` in
  `backend/services/alldots-api/src/clientIpThrottle.ts`, limits in `CLIENT_IP_THROTTLE_LIMITS`). The
  same throttle counts six signed-in actions per user id: an email change request, which mails a link
  (`emailChangeRequest`), mailbox credential verification, a mail
  provider fetch on demand (`mailContentFetch`), a mail search that asks the providers
  (`mailRemoteSearch`), a native client's IMAP history claim or upload (`mailHistoryUpload`) and a
  project mail signals preview, which scans the tenant's whole mail index (`mailSignalPreview`).
  Starting an external sign-in (`externalSignInStart`) is counted per client address like the public
  routes.
- The external sign-in callback, the mail OAuth callback (`mailOauthCallback`), both calendar webhooks (`calendarWebhook`, one
  budget shared by the two) and the Graph mail webhook (`mailWebhook`, its own budget) count every
  request before any database read; a refused one gets `429` with `Retry-After` (an empty body on
  the webhooks). A Graph calendar or mail batch looks each distinct `(subscriptionId, clientState)`
  pair up once, at most 20 per batch (`distinctGraphNotifications`). Both Graph webhooks answer the
  validation handshake through `answerGraphValidationHandshake`: the token echoed as
  `text/plain; charset=utf-8` with `X-Content-Type-Options: nosniff`, a token over 1024 characters
  refused with 400.
- `tryAcquire` reserves a slot before the body is read. Outcomes that must not count release the
  slot. A refused attempt gets `429 rate_limited` with `Retry-After`.
- An IPv4 address is its own key, an IPv4-mapped address counts as its IPv4 address, and any other
  IPv6 address is grouped by its `/64`. At most `maxKeys` keys are held.
- This holds only because there is one `alldots-api` process. A second process needs a new design.
  Addresses come from `clientIpFromRequest`, so the throttle is only as trustworthy as `TRUST_PROXY`.

### Same-origin check

- A request counts as same-origin when it has no `Origin`, or when its `Origin` is an `http:`/`https:`
  URL whose host (lowercase, with port) equals the `Host` header. Forwarding headers are never read.
- `dispatch` (`alldots-api/src/app.ts`, check in `src/originCheck.ts`) answers any method other than
  `GET`/`HEAD`/`OPTIONS` that fails the check with `403 origin_not_allowed` before routing.
- One exemption (`isAppleSignInFormPost`): a `POST` to exactly `/api/auth/external/callback/apple`
  whose `Origin` is `https://appleid.apple.com` (or absent, which passes anyway). Sign in with Apple
  delivers its answer as a form post from that origin, and the route cannot be reached any other way.
  It is safe to exempt because the route authenticates nobody and reads no cookie: it only stores a
  name on the open Apple state the posted value names and redirects to the shared callback, where the
  state together with its binding cookie is the credential. Any other origin, method or path is still
  checked, including other routes posted from Apple's origin.
- The `WS /api/sync` upgrade refuses a foreign `Origin` with a raw `403` before authentication
  (`src/syncHandler.ts`).
- The check trusts `Host`, so a proxy in front of the API must pass `Host` through.

### Secret links

- A link that carries a secret token puts it in the URL fragment: `/?page=password-reset#token=…`
  (`buildPasswordResetUrl`, `auth/passwordResetActions.ts`) and `/?page=invite#token=…`
  (`tenancy/invites.ts`) and `/?page=email-change#token=…` (`buildEmailChangeUrl`,
  `auth/emailChangeActions.ts`). The page that reads the fragment clears it with
  `history.replaceState` on mount.
- Tokens are base64url (`auth/token.ts`), single use and expiring. Compare them in constant time.
- The setup wizard's bootstrap `?token=` is the one query-string token.
- A space calendar feed link is the exception: its token is in the URL path (`/api/calendar/feeds/<token>`), because a calendar app subscribes to a plain URL, and it lives until the member
  replaces or revokes it or their membership ends. Only its SHA-256 hash is stored (`space_calendar_feeds`); the token is shown once,
  by the answer that makes it. The public listener counts a well-formed token under `calendarFeed` per hash of the
  token before reading, and a token that is malformed, unknown, replaced, revoked, of a member who is no longer an
  `active` member of an `active` space or of a member whose own account is not `active` answers the same 404. A
  suspension leaves the link's row, so the link answers again after a reactivation. No log holds a token that opens a
  feed: Caddy cuts
  the address after `/api/calendar/feeds/` in every line it writes (`deploy/Caddyfile`, `deploy/docker/Caddyfile`) and
  drops the `Location` of an answer, in which the redirect to HTTPS repeats the whole address. The API
  logs a path that can be a feed's through `loggablePath` (`calendarFeedHandler.ts`), which replaces the token. Another
  spelling of the path (`//api/calendar/feeds/<token>`, `/API/calendar/feeds/<token>`) is no feed, but its token works,
  so both also replace a token by its shape wherever it stands in a path: a run of 43 or more base64url characters, a
  percent-encoded character counted as one of them. A UUID is shorter, so a path of ids is logged as it is, and so is a
  token that lost a character under such a spelling.
- The channel token a Google webhook carries in `X-Goog-Channel-Token` is dropped from every line Caddy writes.

## Admin plane

### Admin role

- Admin means `users.role = 'admin'`. A route opts in with `admin: true` on its `RouteDefinition`.
  Members get `403 admin_required` after authentication and before the body is read.
  `mountRoutes` (`adapter/routeTable.ts`) throws at startup for an `/api/admin/` path without the
  flag.
- Admin handlers run in `runAsSystem("adminRoute", …)` and read only global tables and router
  aggregates. They never read tenant content, and there is no impersonation. ESLint forbids
  importing `runInTenant` in `adminHandler.ts` and `accountsAdminStore.ts`.
- The one exception is account deletion (`tenancy/deleteAccount.ts`). It enters the target tenant only
  for the deletion transaction and reads no content.
- `admin_audit_log` is append-only for the runtime roles, holds ids and scalars only and has no
  foreign keys. `recordAdminAction` inserts on the mutation's own client. Every admin mutation calls
  it and adds its action to `ADMIN_AUDIT_ACTIONS`.

### Admin membership and tenant status

- After provisioning, only `transitionTenantStatus` (`tenancy/tenantsStore.ts`) changes
  `tenants.status`: a conditional `UPDATE … WHERE id = $1 AND status = ANY($from)`. Zero rows mean
  `409 invalid_account_status`, or `NotFoundError` when the tenant is missing. A share that ends without its move deletes
  the space it had begun (_Project spaces_).
- A mutation that can change who counts as an active admin (a role change, or a status change of a
  tenant with an admin) starts with `lockAdminMembership`
  (`pg_advisory_xact_lock(hashtext('alldots_admin_membership'))`), locks the target user row
  `FOR UPDATE`, runs `assertAnotherActiveAdminRemains`, and only then writes. Hot paths never take
  this lock.
- Suspending an account suspends its personal tenant and leaves the spaces it owns `active`. The other members of such
  a space go on working and its sweeps run. AI calls in it are refused, because the tenant that pays for them is not
  active, and pushes to the owner's calendar wait. An administrator can delete the account only when none of its spaces
  has another active member (409 `space_ownership_pending` otherwise): the others left, or the account was reactivated
  and its owner transferred or deleted the space.

## Tenant lifecycle

### Deactivation teardown

- A writer that moves a tenant out of `active` calls `publishTenantDeactivated(client, tenantId)`
  (`tenancy/tenantStatusSignal.ts`) inside the status-changing transaction. It sends a NOTIFY on
  `alldots_tenant_status` with the payload `{"tenantId":"<uuid>"}`. Postgres delivers it only on
  commit. Reactivation publishes nothing. The exception is a space deleted with its owner's account:
  `completeSpaceDeletion` publishes after the status change has committed, and the purge of the space
  publishes again (_Account deletion and purge_).
- `startTenantDeactivationListener` runs `LISTEN` and then reads every `suspended`/`deleting`
  tenant. It does this on the first connect and on every reconnect (backoff 200 ms to 5 s), and it
  buffers notifications that arrive during setup. Consumers are idempotent.
- Every in-memory per-tenant registry (sockets, hosted lifecycles, caches, timers) has an idempotent
  teardown wired to its process's listener, for example `SyncServer.closeTenant` (close code 4401)
  and `MailLiveSyncRoot.stopTenant`.
- A process closes the listener before the components its handler calls, bounded by
  `LISTENER_CLOSE_TIMEOUT_MS`.

### Data export

- `POST /api/account/exports` inserts a `pending` row and enqueues `tenantExport` (`maxAttempts: 1`)
  in one transaction. At most one export per tenant is pending or running. The routes serve the personal tenant and, for
  its owner alone, a space. The list answers the exports the reader requested. The downloaded file is named
  `alldots-export-<day>.zip` and that of a space `alldots-project-export-<day>.zip`, without the space's name.
- `tenancy/tenantExportJob.ts` exports of a personal tenant every public table commented
  `alldots:tenancy=tenant`, except `EXPORT_EXCLUDED_TABLES`. A new tenant table holding a server-only
  secret must be added to that list in the same change; a server-only secret column of an exported
  table is listed in `EXPORT_EXCLUDED_COLUMNS` and left out of every row, in a space too. Rows are read with
  `to_jsonb(t) WHERE t.tenant_id = app_current_tenant()` through a cursor, inside one
  `repeatable_read` transaction, so every file describes one instant.
- Of a space it exports the tables `SPACE_EXPORT_TABLES` (`tenancy/spaceExportTables.ts`) names as exported. Every tenant
  table is in exactly one class there, and `tenantExport.test.ts` fails for one without a class. The shared content of
  the space is exported whole, but for the health record copies of everybody except the requester, which are left out
  with their documents, blobs, edges and the options only they use. Documents without an item are left out with their
  content: the page of an item that moved to another shared project, and the pages a transfer prepares. Of
  `member_property_values` the archive holds the rows of the member who requested it, without `copied_from`, and of
  `task_habits` the requester's rows.
  Left out are what is addressed to one member (notifications, preferences, problems), the owner's agent work (run
  steps, Semp threads, approval requests, grants, AI calls), secrets, technical state and the tables only a personal
  tenant writes. The properties a module withholds from the other members (`registerSpaceOwnerOnlyProperties`) are
  removed from the exported items, because an address can carry a key.
- The archive (`formatVersion` 1, written with `yazl`) holds `account.json`, `tables/<t>.jsonl`,
  `blobs/<blobId>` and `manifest.json`, which is written last and includes `missingBlobIds`. The archive of a space holds
  a document with its name, time zone, locale and creation time, which is `project.json` for a space that names its
  project and `space.json` for one that does not, and `members.json` (every membership in every state, with name
  and address) instead of `account.json`. An archive is stored at `<tenantId>/exports/<exportId>.zip`.
- On shutdown between entries, the job deletes the partial file, sets the row back to `pending` and
  requeues it. A failure marks the row `failed`. A `ready` export expires after seven days. Then it
  answers the same 404 as an unknown id, and `tenantExportExpirySweep` deletes it. The same sweep
  marks an export still `pending` or `running` after 24 hours `failed`, so a worker that died mid-build does not
  block new exports, and deletes whatever archive a failed export left behind.
- An export of a space ends with the ownership of the member who requested it. A transfer marks a `pending` or `running`
  export `failed` and expires a `ready` one, in its own transaction, after it has locked the memberships; a request for
  an export holds its member's row `FOR SHARE`, so it commits first and is failed, or finds the new role and is refused.
  A job whose export was ended while it ran, by a transfer or by the sweep, stores nothing, deletes its file and ends
  without an error or a retry, also when a shutdown or an error interrupted it. A download that already streams goes on.

### Account deletion and purge

- `beginTenantDeletion` moves the tenant to `deleting` (from `active` or `suspended`, and a space from `provisioning`
  too; a `provisioning` personal tenant is 409 `invalid_account_status`), revokes its sessions and push subscriptions,
  deletes its `tenant_keys` row and publishes deactivation. A tenant whose users' identities hold an
  Apple refresh token keeps its key until the purge has revoked them (below); the check runs after
  the status change, which waits for a link holding the tenant row `FOR SHARE`. A space has no users, so it
  revokes nothing and deletes the key at once. From the status change every space-scoped request answers 404 and
  the space is no longer listed.
- A space is made `deleting` by the end of its sharing and by the deletion of its owner's account (below).
- Account deletion (`deleteOwnAccount`, `deleteAccountAsAdmin`; the account route is `crossTenant` and the admin
  route runs in system scope, since a space is entered from no tenant scope) is decided by one transaction in the
  personal tenant's scope, so a refused deletion changes nothing.
  - It locks the unfinished transfers of the account, takes the admin membership lock and the user row `FOR UPDATE`,
    and then, in one pass by space id over the spaces the user holds a membership of that are not being deleted, the
    space row `FOR NO KEY UPDATE` and, of a space the user owns, every membership row `FOR UPDATE`, else the user's own.
  - Under these locks it refuses the last active admin, a stale password hash or missing re-authentication, and an
    owner of a space with another `active` member (409 `space_ownership_pending`, `details.spaceIds` listing those
    spaces). Members that left or were removed do not count.
  - Otherwise the user's `active` memberships in the other spaces become `removed`, with the job that takes the user
    out of the space's open tasks (_The end of a membership_), the unfinished transfers are cancelled, and the spaces
    the user owns, a project space and a `provisioning` one included, become `deleting` together with the personal
    tenant.
  - A request of the user in a space holds their membership row and then asks for the user row through a foreign key,
    so the two can deadlock; the decision runs in `retryingTransientConflicts`.
  - A running seed holds its space row `FOR SHARE` and may need the user row, so the pass takes the row of a
    `provisioning` space without waiting. When the row is held, the decision rolls back and is made again, and that
    attempt waits for the row right after the transfers, before the user row, and holds it, so no seed of the space
    starts meanwhile. The transfers come first because the seed of a share takes its transfer before the space row.
  - After the decision, one transaction per deleted space in that space's scope does what `beginTenantDeletion` does
    beside the status: the invitations are no longer offered, the key is deleted and the deactivation is published
    (`completeSpaceDeletion`). A failure there is logged and leaves the deletion of the account standing; the purge of a
    `deleting` space does the same again.
  - The membership rows stay in state `removed` until the purge, so a reference from the space's content to the
    member stays valid and the content stays in the space.
- Apple refresh tokens defer the shred. Apple requires an app that offers Sign in with Apple and
  account deletion to revoke the person's Apple tokens when the account is deleted, and revoking
  needs the refresh token, which is sealed under the tenant data key like every other tenant secret.
  The revocation is a network call that can fail, so it runs in the purge, which retries, not in the
  deletion request's transaction; the purge can open the tokens only while the key exists.
  - `beginTenantDeletion` deletes `tenant_keys` only when no identity of the tenant's users holds an
    Apple refresh token (`user_external_identities.refresh_token_ciphertext IS NOT NULL`); otherwise
    the key stays and the tenant is `deleting` as usual, its sessions revoked and every route
    refusing it.
  - A token is stored only while the tenant is active, under the tenant row lock that the deletion's
    status change waits for (`lockUserTenantBinding` takes `tenants` `FOR SHARE`;
    `transitionTenantStatus` `UPDATE`s it). So a token committed before the deletion is seen by the
    deletion's check, which runs after its status change, and none is stored once the tenant is
    `deleting`.
  - A tenant with an Apple identity therefore keeps its data key from the deletion request until the
    purge has revoked its tokens: normally the next purge run, longer while Apple cannot be reached.
    Its secrets stay readable by the processes that hold the master key during that time; nothing
    serves the tenant any more. A tenant without Apple tokens is shredded at deletion start.
  - Another secret that must be used during the purge follows the same rule: it defers the shred
    while it is stored, and the purge clears it before deleting the key. Revoking inside the deletion
    request (a network call in the transaction, no retry) and sealing the tokens under a key that
    survives the shred (a second key hierarchy for one value) were rejected.
- `tenantPurge` (`tenancy/tenantPurgeJob.ts`, cron every minute) erases `deleting` tenants. It runs in
  system scope and deliberately works outside the choke point, because nobody can observe the tenant
  any more.
  - It takes a per-tenant session try-lock
    (`pg_try_advisory_lock(hashtextextended('alldots_tenant_purge:' || id, 0))`) on a dedicated
    connection, then re-reads the tenant.
  - Apple tokens are revoked before the data key is erased (`auth/appleTokenRevocation.ts`): in the
    tenant's scope it opens every Apple refresh token of the tenant's users and, one at a time,
    `POST`s it to Apple's `revocation_endpoint` (`https://appleid.apple.com/auth/revoke`) with the
    client id it was issued to, that client's signed client secret, `token` and
    `token_type_hint=refresh_token` (15-second timeout), then clears it from its identity. Apple's
    `invalid_grant` counts as revoked. Any other answer, a network failure, a token without its key
    or no configured Apple client for its client id fails the step, and the next run revokes what is
    still stored. Only then is `tenant_keys` deleted. No log line carries a token.
  - Bytes are removed before rows: blob keys from both roots, export files, and the `<root>/<tenantId>`
    directories, again just before finalisation. A failed file deletion blocks finalisation.
  - It purges every table commented `alldots:tenancy=tenant`, children before parents in the
    foreign-key order computed by `orderTablesForPurge` (`tenantPurgeOrder.ts`), so no delete meets a
    key a later table still holds. Deletes run in chunks of 1000, one transaction per chunk, each with
    an explicit `tenant_id = $1` predicate on top of RLS. A row a running writer adds behind the
    order fails a delete or the final check, and the tenant is retried on the next run.
  - Spaces are purged before personal tenants, so the personal tenant of a member does not wait for a space
    being deleted. A space is purged like a personal tenant (its `space_profiles` row is a tenant row), deletes
    no user and ends like one.
  - Before a personal tenant's own steps, in system scope, the purge detaches its users from the spaces they hold
    a membership in and that are not `deleting`, one transaction per space in that space's scope, with the
    space row `FOR NO KEY UPDATE` (`tenancy/spaceMemberErasure.ts`). It deletes what exists for the user alone:
    their notifications with the push deliveries of those, notification preferences, app preferences, personal
    property values, problems, stored responses of repeated requests (`idempotent_responses`) and rows of the change
    log (`sync_changes`) (`mail_oauth_states` cascades with the membership). A row that names the user as
    the actor or owner of content (`agent_runs.actor_user_id`, `project_agent_guidance.owner_user_id`,
    `space_invitations.invited_by`) names the space's `active` owner instead. So does `tenant_exports.requested_by`, and
    the export, a failed one included, expires at once: nobody is shown it, and the next `tenantExportExpirySweep` finds
    its file by the row and deletes both. A decision or resolution by the user
    (`approval_requests.decided_by`, `agent_guidance_drift_findings.resolved_by`) and the actor of a credential access
    (`credential_access_log.actor_id`) are cleared. The attribution of content (`items.created_by`, `items.last_edited_by`,
    `docs.last_edited_by_user`) is cleared and the content stays. A `task_assigned` notification names the
    member who assigned in its title, so every one whose `payload.assignerUserId` is the user is deleted with its push
    deliveries, whoever received it and whether it is read, resolved or neither. These notifications are locked
    `FOR UPDATE` before their deliveries are deleted, so a push job adds none in between. No realtime message, push
    dismissal or badge refresh is sent, a push job that still waits finds no notification and ends, and the assignment
    stays.
  - Then, before finalisation deletes the users, the purge of a personal tenant deletes what names them in other
    people's personal tenants (_Membership notifications_): in every other personal tenant that is not `deleting`, the
    `project_invitation_accepted` notifications whose transition is `accepted:<user id>` and the `space_invitation`
    notifications whose `payload.inviterUserId` is the user, read, resolved and open ones, with their push deliveries.
    The invitations and memberships that led there may be gone, so it goes through all of them: one transaction per
    tenant in that tenant's scope, which locks the notifications `FOR UPDATE` before it deletes the deliveries. It
    changes no other row, and the recipient is told nothing. A tenant that fails does not stop the others; the purge
    of the account then fails before finalisation and the next run repeats the step. An abort stops it between two
    tenants. Known limits: a `space_invitation` without `payload.inviterUserId` stays, and so does a notification
    written into a tenant after the step has passed it.
  - After that the id alone stays in these places of a space:
    - the payload of a decided approval request, which names its actor and records what was decided;
    - items (a changed one with its former values), views and page summaries recorded as the result of a request, of a
      run's step or of another member's stored response;
    - the arguments of an approval request or of a run's step that name the member, for example as an assignee;
    - the saved filters of a view (`views.config`);
    - the values of a `member` property that was deleted before the purge, which stay in `items.properties`;
    - a queued job of the space that names the member (calendar pairing and reply, badge refresh, push dismissal, the run
      of a heartbeat that a member started, the sync of an MCP server copied to the space, `formerMemberUnassign`), until it has run or, once its
      attempts are used up, is pruned.

    Such an id resolves to nobody once the account is gone, and no name, address or personal value of the member is
    recorded with it. Text that a member or an agent wrote, a run's task and result included, is content and stays as
    written. `spaceDeletion.test.ts` lists every key to `tenant_memberships` and every tenant column whose name
    speaks of a user without such a key, and fails when a new one needs a decision.

  - Finalisation, in one transaction:
    1. assert that no tenant row remains;
    2. refuse to go on while one of the users has an `active` membership, or any membership in a space that is
       `deleting` (the purge of that space deletes its rows); the failure is logged and retried;
    3. delete the `space_invitations` rows of the tenant itself, which only a space has, then its
       `tenant_memberships` rows;
    4. delete the user's identity rows, their memberships in other tenants, then the invitations addressed to them in
       every space and in any state and their `project_transfers`, then the user;
    5. insert the tombstone `tenant_deletions(tenant_id, requested_at, completed_at)`, which holds no
       email or user id;
    6. delete the `tenants` row;
    7. under `LOCK TABLE graphile_worker._private_jobs IN SHARE ROW EXCLUSIVE MODE` with a 2 s lock
       timeout, delete the tenant's idle `_private_job_queues` rows and check that none remain.

    The purge is the only writer of that queue table outside graphile-worker.

  - It checks `helpers.abortSignal` between chunks. When one tenant fails, the purge goes on with the
    others and rethrows the failures together.

- `replayTenantDeletions` (backup restore, below) treats a space like any tenant: it has no user, so no admin
  guard applies, and one the backup holds as `provisioning` is marked too, while a `provisioning` personal tenant is
  `refused` as `unexpectedStatus`. For a personal tenant it also ends the user's `active` memberships in other
  spaces the way the account deletion does. An owner's membership is left to the space's own ledger entry: the
  personal tenant is `refused` as `spaceOwned` while the user still owns an `active` or `provisioning` space, and
  replaying the space first lets the rerun mark it. A refused tenant is left unchanged, its user's memberships
  included. The purge of the personal tenant waits for the space. The ledger of the Docker host names no space
  that ended by a return while the account that got the project back exists: ending a sharing deletes nothing a person asked to have deleted, while a snapshot
  made before it holds the project in that space alone, so replaying the space would erase the project.

### Backup restore

The runbook is in [`deploy/docker/README.md`](../../deploy/docker/README.md#restoring), its tools are
`deploy/docker/host/alldots-restore-database` and `replayTenantDeletionsCli.ts`, and no restore test is
scheduled. `deploy/README.md` and its restore scripts are not used in production.

- Before `pg_restore`, the target cluster gets `alldots_side`, `alldots_data` and `alldots_router` with
  their migration attributes. The restore keeps owners and privileges and sets no password: `roles.sql`
  has none, and the deploy's `db-roles` sets them through `\getenv`, never through argv.
- Services, workers and the backup timer stay offline throughout the restore, key import and deletion
  replay. The operator starts them as the runbook's last step, only after every step before it has
  succeeded; any refusal (`lastAdmin`, `unexpectedStatus`, `spaceOwned`) keeps them offline.
- Before the replay the operator checks the ledger against the restored database (step 4 of the runbook),
  because it can name a space whose project is alive. The operator stops and asks the owner of the product
  where a listed space has no active owner or a handover after the snapshot cannot be ruled out.
- Key import takes only the newest key dump, which the operator selects explicitly. It never searches
  older snapshots, decrypts or rewraps.
  - The checksums of both artifacts are verified first. The cluster's superuser, which restores the
    whole dump, stages the rows in a temporary table of the restored database and inserts them in the
    same transaction; the insert never upserts, and any error rolls it back.
  - A key is imported only for a tenant that exists, is not `deleting` and has no tombstone. A key
    missing from the dump means the credential is unavailable.
- Restore tooling owns every exec and connection it starts and never kills by name or pattern. Its
  CLIs print fixed failure lines, never tenant ids, SQL or raw errors.

## Tenant-scoped write paths

### Item links in Markdown

Page insertion and replacement (`docs/pageMarkdown.ts`) call `assertItemLinksExist` after parsing,
on their tenant-scoped write client and before persisting. Malformed, missing, foreign and deleted
targets get the same `ValidationError` on the Markdown field. One exception: a replacement, and its check, accept a
link to an item that is no longer live when the page already holds that link, so a page stays writable after an item it
names was trashed (`page.replace` in [data-model-and-writes.md](data-model-and-writes.md)). The shared parser stays pure and has no
database access.

### Trash restore locking

- Trash and restore cascades run the delete and restore hook registries (`chokePoint/hooks.ts`, which
  domains register in `domainWriteHooks.ts`). Hooks run inside the cascade's transaction, and a hook
  that rejects rolls back the whole cascade.
- The epoch is the root's `deleted_at` at full microsecond precision. Restore locks the matching
  subtree rows `FOR UPDATE` in root-first order before it restores any of them. Restore hooks get
  `deletedAtExact` and compare it in SQL, never through a JS `Date`.
- A restore hook that must lock a row which another path locks before the root uses
  `lockItemByIdNowait`. `55P03` propagates and rolls the restore back. It is not retried or mapped.
- Page restore locks the item `FOR UPDATE` and re-checks it before it locks the page's `doc_snapshots`
  row. Never lock an item after its document. An approved replay locks approval request, agent run,
  item, then document. Its staleness token `updateVersion` is the greatest retained update id, read
  in one tenant-scoped statement under the document lock.
