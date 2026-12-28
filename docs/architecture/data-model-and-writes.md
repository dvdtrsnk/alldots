# Data model and writes

How persisted item and database state is shaped and written. Transaction mechanics, side effects and
lock orders are in [transactions-and-side-effects.md](transactions-and-side-effects.md); tenancy and
RLS in [tenancy-and-security.md](tenancy-and-security.md). Paths are relative to the repository root;
`data/` means `backend/packages/data/src/`.

## The choke point

### One write path

- Every mutation of item/database state (databases, properties, items, relations, views, value links,
  page documents) goes through the generic choke point: the generic operation catalog
  (`backend/packages/shared/src/genericOperations/`) dispatched through `GenericApplicationPort`, or
  the `*WithClient` data-layer functions behind it (`createItemWithClient`, `updateItemWithClient`,
  `createRelationWithClient`, `itemDeleteWithClient`, ...).
- No service, worker, script, route handler or client issues a direct `INSERT`/`UPDATE`/`DELETE`
  against these tables. A write that bypasses the choke point skips idempotency, `ifVersion` checks,
  ownership enforcement, domain hooks, heartbeat triggers, realtime invalidation and history.
- Only `packages/data` may write `items`, `databases` and `properties`
  (dependency-cruiser `no-core-table-write-outside-choke-point`); the item store `itemsStore.ts` is
  private to the package (`items-store-private`).
- A caller that already holds a transaction calls the `*WithClient` function with its client; the
  `ChokePoint` facade methods open their own `withTransaction`.
- Three writers write these tables without the choke point: the purge of a whole tenant (_Account deletion and purge_
  in [tenancy-and-security.md](tenancy-and-security.md)), and the move of a project between its owner's personal tenant
  and the project's space (`data/projectTransfer/`), whose parts also write the tables of other modules themselves. The
  move of an item is no mutation of it. Rows leave one tenant with `DELETE ... RETURNING` and are inserted in the other
  with their ids, versions, times and attribution, so no create, update or delete runs, and no hook, heartbeat, history
  or notification with it. Devices are told with one `reset` per tenant instead of one message per row.
  The same module may write these tables for the move of a single item between tenants, only inside
  `moveBetweenOwnTenants` (_Tenant kinds and memberships_ in [tenancy-and-security.md](tenancy-and-security.md)). It
  takes the set of the named item (`itemSet.ts`), locks it and reads it again, takes its edges to former projects, links
  it to the copies the space already has, inserts the rows in the space and attaches them to the target project.
  The third is the writer of a shared project's copies of health records
  (`data/projectTransfer/sharedHealthRecords/`): it writes a copy's items, options, relations and documents in the space
  and erases them past the trash, so that no hook, rule or transcription runs on a copy, which is no event.
  - `transferTables.ts` puts every tenant table, every column that holds an id, JSON included, every unique key that does
    not begin with `tenant_id` and every queue task whose payload names an item into one class. A new one without a class
    fails `projectTransferTables.test.ts`, and stops the move before it writes anything.
  - `projectSet.ts` says what belongs to the project: the project and its live subprojects, their live tasks with the
    subtasks and stored days of a series that have no project of their own, the inline databases of any of them with
    their rows, and what each part (`transferParts.ts`) adds. The trash stays with the owner.
  - An edge inside the set moves. An edge to a person or a company leads to a copy in the space with every value of the
    original, and of the owner's own person with the name alone. The companies of a copied person are copied and linked
    too, the people of a copied company are not, and nothing else that is linked to an original leaves a trace in the
    copy. What the return of another project wrote into an original (`project_returned_values`) goes into no copy of
    this one. The original stays, and the owner keeps, per field, the value the copy last took from it
    (`project_transfer_copies.base`).
    Any other edge becomes a pointer of the owner (`personal_space_links`). The shared project's parent is a pointer of
    the owner: the relation routes and a place the owner sets change it, and the return makes it an edge. The share
    records it in the owner's `shared_project_places` too, and a member's place holds that member's own parent there; a parent
    the owner sets through a place leaves that column empty, and a write of areas alone keeps it. The return reads it only for an owner who did not share the project
    and has no pointer or edge above it.
  - The Files items linked to a moved item move with their ids when every use of them is in the set, and are copied when
    something outside uses them too. The pages of the moved items and of their subpages at any depth go along, and so do
    those of the copied people and companies (_Pages and blocks_). A trashed subpage stays in the owner's trash, where it
    is neither restored nor purged until its parent is back (`ConflictError` `project_shared`).
  - What the space keeps per member (pins, order, reminders) becomes the owner's own value there. What it has no place
    for is parked with the owner (`project_transfer_parked_rows`); the areas of a project are kept in the owner's
    `shared_project_places`. Rollups and other
    `computed` values are not carried: the space computes them anew. Files and transcriptions are the exception: their
    `computed` values cross (_Recordings of a shared project_ in `domain-calendar-tasks-and-media.md`). A stored day of a series whose
    current task is on the other side is a skipped date of the series, wherever that is: the series neither shows it nor
    stores it again.
  - An item that stays with the owner is updated in place, without a hook too, only where it named what left: the Inbox
    cards of moved items (`settleProposalsOfSharedProject`), the rollups over a moved column, which become empty, and the
    trashed rows of a moved inline database, which go to its hidden one.
  - Before a parent row is deleted the move looks for rows that still refer to it, so no `CASCADE` or `SET NULL` takes a
    row it did not move.
- A request that reaches an item after it moved can ask for an edge between a personal tenant and a space. It is written
  as the owner's pointer (`projectTransfer/pointerEdges.ts`), outside the choke point, after the relation and the target
  database are checked as for an edge; a system process's property is written by its own routes alone, and a mail
  thread's project by `mail/` alone, so a relation write that names a shared project as a thread's project is refused
  with `409 item_link_elsewhere`. A relation that
  holds one item takes no second one from a pointer, at either end, and a session user's add of an edge beside a pointer
  to another item is refused too. The rules of the task and project trees are not checked when a pointer is written;
  they are when it becomes an edge. A session user's REST set or clear of a
  single-valued relation (`PUT /api/items/:id/relations/:propertyKey`) replaces or removes its pointer, a `DELETE`
  that names the pointer's target removes it. Setting a relation of a personal item that holds one item removes what
  it held and writes the new edge or pointer in one transaction of the personal tenant; for a space's item the pointer
  and the edge lie in two tenants and are written one after the other. The host-event
  `DELETE` routes remove host pointers. A task's
  completion pointer of a personal task is also removed by the Tasks process when the task is reopened and by
  `PUT /api/tasks/:id/completed-in-event/:eventId`, whoever calls them. A relation write on a side that holds one
  item also removes the pointers no read shows; a system process's set replaces a shown one, and an agent's write beside
  one is refused. Otherwise agent tools and `/mcp` leave pointers as they are. The journal writes and removes the
  pointers of a diary page's links.
  `personalSpaceLinksStore.ts` holds the SQL of `personal_space_links` for these writes.
- The files and pages of a project are prepared before the move and only tied to their items in it
  (`prepareBlobs.ts`, `preparePages.ts`). A move that finds a file without a copy, or more than 50 pages changed since
  they were prepared, rolls back and is repeated after a new preparation.
- A writer that stores an item's id where no foreign key ties it (a view's configuration, the trail of a task, a new day
  of a series, an Inbox card) holds that item `FOR KEY SHARE` (`itemsStore.holdItems`), so that it waits for a move or a
  purge of the item and then does not find it. The classes of the move name that writer for each such column.

### Composed from domain modules

- `createChokePoint()` (`data/chokePoint/chokePoint.ts`) only composes: it builds one `ChokePointDeps`
  (`chokePointDeps.ts`) and returns `mergeOps(...)` over per-domain section factories
  (`databaseOps`, `propertyOps`, `relationPropertyOps`, `relationOps`, `itemWrites`, `itemReads`,
  `itemTrash`, `viewOps`, `viewQueryOps`, `itemCreateWithRelations`, ...).
- `mergeOps` (`mergeOps.ts`) throws on a method name defined by two sections; no silent shadowing.
- Each factory takes `Pick<ChokePointDeps, ...>` with exactly the dependencies it uses.
- `ChokePoint` is `ReturnType<typeof createChokePoint>`; there is no hand-written interface.
- There is no barrel inside `chokePoint/`: a caller imports a symbol from the module that owns it.
  A helper two domains need lives in a shared, domain-neutral module (`authorization.ts`,
  `databaseGuards.ts`, `relationEdgeContext.ts`, `destructiveProjection.ts`, `hooks.ts`).
- A compound command that spans two write owners (item plus initial edges, a select option plus
  the item values holding it) lives in its own coordinator module (`itemCreateWithRelations.ts`,
  `propertyOptionRemoval.ts`) that calls both owners on one client; the owners never import each
  other.

### Boundary rules (enforced)

| Rule (`backend/dependency-cruiser.rules.json`) | Meaning                                                                                                                                                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `no-choke-point-domain-cross-import`           | A choke-point domain module never imports another one.                                                                                                                                                                         |
| `chokepoint-knows-no-domain`                   | `chokePoint/` never imports a listed domain folder (mail, tasks, inbox, ...); it reaches domains only through the registries in `hooks.ts`. Exceptions: `schemaCoreModuleManifest.ts` and the purge imports of `itemTrash.ts`. |
| `item-trash-domain-imports-are-purge-only`     | `itemTrash.ts` imports listed domains only for `deleteItemDependents`; new purge work registers a purge hook instead.                                                                                                          |
| `no-choke-point-rollup-cycle`                  | No import cycles across `chokePoint/` and `rollup/`.                                                                                                                                                                           |

- Production source files are capped at 900 lines (`max-lines` in `backend/eslint.config.mjs`).
- A domain that needs to call back into a choke-point writer receives the writer as a parameter
  rather than importing it, when importing would close a cycle.

## One owner, one writer

- Every field of persisted state has exactly one owning process. A second writer is a defect even
  when the value it writes is correct.
- A property's `owner` and `ownerProcess` (`properties` row, seeded by module seeds) name its owner:
  - `owner: 'user'` — written only by user- or agent-initiated choke-point calls;
  - `owner: 'system'` — written only by the process named in `ownerProcess` (or, when it is null,
    only by the owning module).
- `assertWritableProperties` (`data/chokePoint/itemWrites.ts`) refuses with 403 `owner_violation`:
  a system key without an explicit `allowedSystemKeys` grant, and a system key whose `ownerProcess`
  differs from the caller's `systemOwnerProcess`. It refuses rollup keys (403 `computed_readonly`)
  and relation keys (written only through relation operations).
- `assertCallerMayWriteDatabase` refuses a user/agent write into a system database that has no
  user-owned property, even an empty one.
- A feature that seems to need a second writer gets an explicit, declared handoff, never a quiet
  extra write. Current handoffs:
  - `allowedSystemKeys` — a trusted in-process owner writes the system keys it computed itself
    (Journal lazy creation, library metadata, Tasks routes).
  - The Events property `cancelled` (owner process `calendar`) is written by the calendar sync
    (`CALENDAR_SYNC_WRITER`, with `allowedSystemKeys`) and by the materialization of an occurrence of a cancelled series,
    which copies it onto the new item; an Events create or update hook refuses any other writer, the calendar binding's
    included, with 403 `owner_violation`.
  - `systemOwnerProcess: "valueLinks"` — the link engine writes a user-owned property only while an
    `on` value link exists for that item and key (see _Value links_).
  - The move of a shared project (`data/projectTransfer/`, see _One write path_) takes the rows of every owner over as
    they are, and changes only what names or follows something on the other side: a task whose Event stays gets an empty
    `hiddenUntil` and its own `date` as `effectiveDate`, `sinceTime` loses the Events that stay, and `skipped_dates` of a
    series gets the days that are on the other side. The move of a share also sets `assignees` of every live moved task
    to the project's owner (`assignMovedTasks.ts`). Every other derived value is computed by the owner's own job, which
    the move queues in the tenant the row is in.
  - A shared project's copy of a person or company (`data/projectTransfer/syncSharedCopy.ts`) has two writers, divided by
    field: the members of the space, and the job `syncSharedCopy` of the original's owner, as the system writer, for a
    field that still holds what it last took (`base`). A field a member changed is theirs until it equals the original
    again. A company the copy took from the original is unlinked when the original unlinks it; one a member linked stays.
    Notes go from the original to the copy alone, as the difference to the present garbage-collected state of the
    original, so text that was deleted there never crosses and what members wrote stays; a member's text in a block the
    original deleted moves into a block of its own. Each run records what it is about to write before it writes it
    (`project_transfer_copies.offer`). `lastContact` is the later of the
    original's value and of what the project gives, and never goes back. Nothing writes an original from a copy while
    the project is shared. The copy follows while the original is live and its owner writes in the space; a copy in the
    trash is left alone.
  - A shared project's copy of a health record has one writer, the module `data/projectTransfer/sharedHealthRecords/`,
    which follows the original; members and the original's owner change nothing of it but its links to tasks and its
    removal from a project (see tenancy-and-security.md).
  - The return of a shared project writes no document of a person's or company's original and no value the original
    already has, but a later `lastContact`, which replaces the earlier one and is not recorded. Otherwise it fills an
    empty field or links a company and records that in `project_returned_values`; what differs
    goes to a returned page (`project_returned_pages`, see _Subpages_). A write of the item or of its company link
    deletes, in its own transaction, the rows whose value or link is gone (`sharedCopyHooks.ts`), and `page.duplicate`
    of a returned page adds the duplicate's row.
  - Provider-backed user state (mail flags) converges through desired/current state owned by the
    sync process (see transactions doc, _Provider write-backs_).
- Tables outside the item model have one writing store too: e.g. every write to `approval_requests`
  goes through `data/mcp/approvalRequestsStore.ts`; other packages call its exported functions,
  never raw SQL.

## Typed rows at the Postgres boundary

- Every `client.query(...)` whose rows are read carries a row type: `client.query<SomeDbRow>(...)`.
  Each module declares the shape once as a named `…DbRow` type used by both the query and the mapper.
  The row type describes what the SQL selects, not the table.
- A single-row read goes through `requireSingleRow(rows, "<what>")` (`data/db/pool.ts`), never
  `rows[0]` passed on unchecked (`noUncheckedIndexedAccess` is on).
- A `DELETE`/`UPDATE` that must hit a row checks it with `requireAffectedRows(result, "<what>")`;
  a zero or null `rowCount` is not success. When a concurrent writer can legitimately have removed the row since
  the caller read it (a delete), `DELETE … RETURNING` with no row is a `NotFoundError`, not a plain `Error`.
- `@typescript-eslint/no-unsafe-*` is on for production code and off only for tests and fixtures.

## Canonical keys and reserved names

- Stored keys (`databases.key`, property keys, select-option keys, settings keys) are English
  camelCase; view-type keys are English kebab-case. The one exception is `ico`.
- Display labels are never stored as a key or hardcoded; they live in the `cs.json`/`en.json`
  catalogs keyed by the canonical key. Label fallback: stored `label`/`name` override →
  `users.locale` catalog → `en` → raw key.
- Option keys added at runtime are user content: the server derives them from the label (NFKD,
  marks stripped, camelCase, `option` when empty, lowest free numeric suffix on collision); the
  caller never chooses one.
- In a proposal card's `userOverrides`, `relations` (relation key → full target list) and `enabled`
  (step switch) are reserved keys; `PATCH /api/proposals/:id/values` refuses them as `set` keys.

## Item writes

### Create (`createItemWithClient`)

Order inside the caller's transaction:

1. For a non-system writer, the app-module check (403 `app_module_disabled`); writer access to the database;
   idempotency-key replay check.
2. Caller-key checks: `assertWritableProperties`, `assertCallerMayWriteDatabase`, color and markdown
   validation.
3. `itemsStore.insertItemWithReplay` reserves the idempotency key, then calls
   `resolveCreateProperties`: pre-write transforms, `config.default` expansion, final value
   validation (including the `member` check). On a replay the callback never runs.
4. On a real insert only: create hooks, `onItemEvent` heartbeat triggers, after-commit invalidation.
   A replay returns the stored item and runs nothing else.

### Update (`updateItemWithClient`)

1. For a non-system writer, the app-module check; writer access, archived-database guard, caller-key ownership,
   color, markdown and title checks.
2. The owning module's **update pre-lock hooks** (they take locks that must precede the row lock).
3. Row lock (`itemsStore.lockItemById`) when a transform, an update command, a value-link handoff or a
   select check needs the stored row; `ifVersion` mismatch is a `ConflictError`.
4. Pre-write transforms and update commands on the locked row.
5. Value-link handoff check for `valueLinks` writes (sorted union of caller keys and user-owned keys
   in the final patch).
6. `updateItemProperties`; approval check and link break for changed linked values; update hooks;
   heartbeat triggers; rollup recompute enqueue for every written key; after-commit invalidation.

- The returned `previous` lists only the caller's keys.
- The optimistic-concurrency token is `items.version` (a `bigint`, sent as a decimal string
  `version` on every item read and write result). Every write that advances `updated_at`
  (`updateItemProperties`, the property-migration rewrites) increments it in the same statement;
  `computed` writes, trash, restore and the derived `lastContact` of a person (`keepVersion`, which
  `people/lastContact.ts` passes, as do the sync of shared copies for a change of that date alone and
  `trashedRegularDayHook` of `calendar/cancelledOccurrences.ts` for the `occurrenceDate` an Event gets as it is
  trashed) leave both unchanged. `ifVersion` is compared with the
  locked row's `version`, never with a timestamp: two writes in one transaction-start millisecond
  still get distinct versions.
- Three more writes take an optional expectation and check it in their own transaction, after the row lock of the item;
  a mismatch writes nothing and is `409 version_conflict` with `details.currentItem`, and an absent field checks
  nothing. The item in the conflict is projected for whoever wrote (`chokePoint/writeAnswer.ts`), as that of `PATCH
/api/items/:id` is. The repetition of a task (`PUT` and `DELETE /api/tasks/:id/recurrence`, body and query) and the title of a
  page (`PATCH /api/items/:id/page/title`) take `ifVersion`. A single relation (`PUT /api/items/:id/relations/:key`)
  takes `expectedTargetItemId`, `null` for none, because an edge does not advance `items.version`; a stored target that
  a read hides (in the trash or of a switched-off app module) counts as none, and the target that is already set is a
  success. A write into an archived database is refused before any of it. A new route that replaces a value of an item
  a space can hold takes an optional expectation the same way and checks it after the item's row lock: a queued change
  of the mobile app is written only while the server still holds what its person saw, and only the server can keep
  another write out between that comparison and the write. The command that closes a task in an event (`PUT
/api/tasks/:id/completed-in-event/:event`) takes none: the app compares its status before it sends it.

### Pre-write transforms

- `registerItemPreWriteTransform(moduleId, transform)` (`data/chokePoint/hooks.ts`); a transform runs
  only for databases whose `ownerModuleId` is that id, in registration order, each receiving the
  previous output. It returns the properties to store or throws (`ValidationError` → 400).
- It receives `{ client, database, stored, patch, humanWriterUserId, writer }`; `stored` is the
  locked row on update and `null` on create.
- A key a transform adds must exist, must not be a rollup or relation, and if system-owned its
  `ownerProcess` must be null or the transform's module (403 `owner_violation`).
- Transforms run inside the transaction; they must not call slow external services.
- Tasks' derived `time` (`data/tasks/deriveTaskTime.ts`) is a transform; the generic write path names
  no module.

## Domain hooks and registries

All registries are per-process, filled at load by the single composition root
`data/domainWriteHooks.ts`, which `data/index.ts` imports before anything writes. A test that deep-imports a
choke-point module imports `domainWriteHooks.js` itself or registers its own hooks; `clearHooksForTests`
empties the write registries.

### Write-time registries (`data/chokePoint/hooks.ts`)

| Registry                                                                                                                                                                  | Runs                                                     | Notes                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ----------------------------------- |
| `registerItemPreWriteTransform`                                                                                                                                           | before insert / on locked row                            | per module, returns patch           |
| `registerItemUpdatePreLockHook`                                                                                                                                           | update, before the first row lock                        | per module; may only take locks     |
| `registerItemDelete/Restore/PurgePreLockHook`                                                                                                                             | trash/restore/purge, before the root lock                | per module                          |
| `registerItemCreateHook`                                                                                                                                                  | after a real insert                                      | gets `initialRelations` (see below) |
| `registerItemUpdateHook`                                                                                                                                                  | after the row update                                     |                                     |
| `registerItemDeleteHook` / `registerItemRestoreHook`                                                                                                                      | per trashed/restored row of the cascade                  | restore gets `deletedAtExact`       |
| `registerItemPurgeHook`                                                                                                                                                   | per row actually removed by the purge                    | gets the locked removed row         |
| `registerRelationEdgeWrite/Delete/ChangedHook`                                                                                                                            | relation edge writes                                     |                                     |
| `registerRelationEdgeBeforeLinkBreakHook`                                                                                                                                 | user/agent edge write, before link break                 | lock only                           |
| `registerRelationEdgeDeleteApprovalGuard`                                                                                                                                 | `relation.delete` approval, before endpoint locks        | first refusal wins; may take locks  |
| `registerItemUpdateCommand`, `registerItemCascadeExpansion`, `registerItemDeleteApprovalGuard`, `registerItemPatchApprovalContribution`, `registerItemDeleteImpactReader` | module-specific extensions of update, trash and approval | per module                          |

- `Set` semantics: registering the same function twice is a no-op; hooks run sequentially in
  registration order inside the caller's transaction; the first rejection rolls the write back.
- `domainWriteHooks.ts` holds one explicit, ordered list per write event (`itemCreateHooks`,
  `itemUpdateHooks`, `itemDeleteHooks`, ..., `itemPreWriteTransforms` and the pre-lock lists keyed by
  module), so the complete set of rules a write runs, and their order, reads from one list. Order
  matters only within a list.
- A domain exports its hook next to its own logic and adds it to the list of its event in
  `domainWriteHooks.ts`; it never edits `itemWrites.ts`, `relationOps.ts` or `itemTrash.ts`.

### Read-time registries

| Registry                                                | Owner module                        | Rule                                                                                                                  |
| ------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `registerAutomationBatchReader`                         | `chokePoint/hooks.ts`               | exactly one reader; a different second one throws; unregistered use fails                                             |
| `registerItemReadProjection`                            | `chokePoint/hooks.ts`               | synchronous per-item read projection                                                                                  |
| `registerSpaceOwnerOnlyProperties`                      | `chokePoint/hooks.ts`               | the property keys of a module's databases whose value a space tells its active owner alone                            |
| `registerRelatedRowContributor(databaseKey, fn)`        | `chokePoint/relatedContributors.ts` | contributed row replaces the generic row of its database, then passes the same grant/archive/order filters; read-only |
| `registerItemSearchGroup` / `registerThreadSearchGroup` | `search/searchGroupRegistry.ts`     | one definition per group type; same object twice is a no-op, a different one throws; the group decides its actor rule |

- A read contributor uses the read transaction's client for its own domain's reads only; it must not
  write.

## Items, properties and relations

### Storage

- `items` is one ordinary table: primary key `id`, `UNIQUE (tenant_id, id)` as the target of every
  item foreign key (and the access path of id lookups under RLS), `(database_id, id)` for reads and
  keyset sweeps by database, and `(tenant_id, deleted_at DESC, id)` over trashed rows for trash reads
  and the purge sweep.
  Creating a database runs no DDL; deleting one (`deleteDatabaseWithItems`) deletes its remaining items
  and then the row, in the caller's transaction.
- The keys under which both tenants of a project's move keep rows lead with `tenant_id`, so a row another tenant keeps under
  the same ids and row-level security hides never blocks the move: the primary keys of `project_agent_guidance` and
  `project_mcp_grants`, and the unique keys of a project's drift heartbeat and of `agent_guidance_drift_findings`.
- A `file` or `image` value and the preparation of a transcription in `computed` name blobs of the item's own tenant.
  A transfer of a project copies the bytes under a key of the other tenant, gives the copy a row there with a new id and
  rewrites these names; a tenant that holds the same bytes already keeps its blob.
- Attribution is a user id. `items.created_by` and `items.last_edited_by`, and `docs.last_edited_by_user`, are nullable
  and keyed `(tenant_id, <column>) REFERENCES tenant_memberships (tenant_id, user_id)`, so they name a member of the row's
  tenant in any membership state. They are read from the acting user of the tenant scope
  (`currentActingUserId`, see `tenancy-and-security.md`), not from the choke point's `actingUserId` option. An item
  create sets both to the acting user; `updateItemProperties` sets `last_edited_by` to it; a document write that sets
  `docs.last_edited_by` (the kind of writer) sets `last_edited_by_user` too. A write with no acting user (queue jobs,
  heartbeats, agent runs, system work) records none: it creates items with both `NULL` and leaves the last editor as it
  was. Relation edges, schema rows, views and document history rows carry no attribution. They reach clients as
  `createdBy` and `lastEditedBy` on the item envelope and `lastEditedByUserId` on a page summary. The purge of a user's
  account clears the columns that name them (`detachUsersFromSpaces`) and never moves them to another member.
- A value of a `member` property is stored in `items.properties` as a JSON array of user ids (see Properties for the
  checks on a write).
- Every foreign key to an item is `(tenant_id, <column>) REFERENCES items (tenant_id, id)`: FK checks
  ignore RLS, so another tenant's item id fails exactly like a random one, and the deploy-time verifier
  refuses any other shape (`itemForeignKey`). An FK violation (23503) reaches an HTTP caller as 409
  `foreign_key_violation` with no constraint name; a write that names an item still checks it first
  when the caller needs a specific error or a tenant-scoped not-found (missing, trashed and foreign ids
  alike), because the key accepts a trashed item and says nothing about its database.
- Every referencing column is indexed, alone or after `tenant_id`.
- Every item key is `DEFERRABLE INITIALLY DEFERRED`, checked at commit; `CASCADE` and `SET NULL` still act at
  the delete statement. The check at commit lets the idempotency reservation precede its item, lets the
  permanent purge (`purgeExpiredTrashSubtree`, archived-database `deleteItemChunk`) delete an item before the
  dependents its owners remove, and keeps a dependent insert from taking the item's `FOR KEY SHARE` lock ahead
  of the writer's own row lock, so concurrent item writers queue on the item row as they did without keys.
  A delete that leaves a `NO ACTION` dependent behind fails the commit.

| Column                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | On item delete      | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `item_relations.item_a`, `.item_b`; `view_items.item_id`; `item_search_index.item_id`; `docs.item_id` (doc children cascade from `docs`); `value_links.item_id` (sources cascade from the link); `task_recurrence.item_id`; `project_kept_dates.item_id`; `project_returned_pages.page_id`; `project_returned_values.item_id`; `item_automation.item_id`; `item_origins.item_id`; `library_cover_candidates.item_id`; `calendar_feed_state.calendar_item_id`; `calendar_account_sync_state.account_item_id`; `calendar_event_push_state.event_item_id`; `calendar_remote_state.calendar_item_id`; `calendar_push_channels.account_item_id`, `.calendar_item_id`; `event_remote_state.event_item_id`, `.calendar_item_id`; `bound_event_remote_state.calendar_item_id`; `bound_event_push_state.event_item_id`; `bound_event_sync_records.event_item_id`; `agent_database_grants.project_item_id`; `project_mail_signals.project_item_id`; `recording_requests.file_item_id`; `transcript_action_item_states.transcript_item_id` | `CASCADE`           | Rows derived from or keyed by the item whose removal is a plain delete with no side effect.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `mail_account_server_settings.mailbox_item_id`; `mail_account_sync_state.item_id`; `mail_attachments.message_item_id` (blobs and Files items stay); `mail_message_flag_sync_state.message_item_id`; `mail_message_content_cache.item_id`; `shared_mail_messages.email_id`; `external_credentials.item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `CASCADE`           | Plain deletes with no side effect; mailbox removal deletes the settings, sync state and credential itself when the mailbox is trashed. An MCP server's credential goes with its item too.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `mail_folder_sync_state.item_id`; `mail_drafts.email_item_id`; `mail_oauth_states.mailbox_item_id`; `mail_sent_copies.mailbox_item_id`; `mcp_server_connection_state.mcp_server_item_id`; `member_property_values.item_id`; `person_email_index.item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `CASCADE`           | State of the item that no reader needs once it is gone; a purged person's addresses become claimable by another person.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `idempotency_keys.item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `CASCADE`           | Reserved before its item is inserted in the same transaction (`insertItemWithReplay`); a replay that finds no key creates the item again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `value_link_sources.source_item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `NO ACTION`         | Removing the sources ends links left without one and invalidates their items (`deleteItemDependents`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `inbox_attachments.inbox_item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `NO ACTION`         | Removing an attachment releases its blobs when unreferenced (`deleteItemDependents`); a cascade would leak them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `mail_message_meta.item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `NO ACTION`         | Removing the meta row may trash the thread's Threads item and delete the thread (`mailItemPurgeHook`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `space_profiles.project_item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `NO ACTION`         | The project of a project space; its guard refuses the purge, and the key refuses a delete outside it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `item_origins.inbox_item_id`, `.source_transcript_id`; `mail_drafts.source_email_item_id`; `recording_requests.event_item_id`, `.project_item_id`; `transcript_action_item_states.task_item_id`, `.owner_person_id`; `task_recurrence.trashed_active_item_id`; `semp_problems.project_item_id`; `semp_threads.subject_proposal_id`; `views.creator_project_item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `SET NULL (column)` | Optional references whose row outlives the item; every reader already treats the item as possibly gone, and null reads the same as a missing item.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `item_origins.proposal_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | no key              | Provenance read after its Processing proposals card is purged (siblings grouped by card); `NOT NULL`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `project_transfers.project_item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | no key              | A row of a global table that names the project, or the moved item, in either of two tenants and outlives the purge of the space.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `shared_project_places.project_item_id`, `.parent_project_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | no key              | The project is in a space; the personal parent may be purged and is then read as absent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `personal_space_links.item_a`, `.item_b`; `project_transfer_copies.original_id`, `.copy_id`; `project_transfer_parked_rows.item_id`; `moved_create_keys.item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | no key              | Written by the move of a shared project and by the sync of its copies, and the ends of `personal_space_links` also by a late relation write (`projectTransfer/pointerEdges.ts`, `tasks/completeInMovedEvent.ts`), by the journal, by relation writes and by a shared project's place, and the `personal_space_links` rows of mail threads added to a shared project by `mail/`, and those of an invitation whose meeting is an Event of a project by its answer; they may name a row of either tenant. `original_id` and `copy_id` name a person, a company, a Files item or a subpage, whose original stays in the row's own tenant, or for the kind `database` an inline database that moved and the hidden one of its trashed rows. |
| `project_returned_pages.item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | no key              | The person or company a returned page is at; the row goes with its page.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `docs.detached_item_id`; `project_transfer_pages.item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | no key              | Written by `projectTransfer/` alone; they name an item of either tenant. A detached document does not go with a purge of its item: the return deletes the originals of the items purged in the space.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `shared_mail_sources.project_item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | no key              | Written by `mail/sharedMail/` alone. A source outlives a trashed or purged project of its space: its kept mail stays until somebody takes it out.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `databases.parent_item_id`, `.owner_project_item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | no key              | `items.database_id` references `databases`, so a key would close a cycle the tenant purge cannot order; an inline database whose owner is purged while it still holds items outlives the owner.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `mail_message_meta.mailbox_item_id`; `mail_drafts.mailbox_item_id`; `mail_message_move_sync_state.mailbox_item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | no key              | A mailbox and its emails are separate purge roots in no fixed order; the email's rows must outlive a purged mailbox.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `mail_message_move_sync_state.message_item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | no key              | The provider-move ledger, which no path deletes; a cascade would drop an operation the drain may still own, `NO ACTION` would block every moved message's purge.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `mail_threads.item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | no key              | The thread row belongs to its messages and is deleted with the last of them; it can outlive its Threads item, and a key would block that purge or cascade into the messages.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `credential_access_log.item_id`; `ai_gateway_calls.project_item_id`; `agent_runs.project_item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | no key              | History that must keep the id after the item goes. Writers may name a purged project (a heartbeat of a purged project still runs), and a gateway call must never fail to record its cost.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `agent_run_read_allowances.item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | no key              | Per-turn rows built from stored message references, which may name items purged since.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `project_heartbeats.project_item_id`; `project_agent_guidance`, `project_agent_guidance_versions`, `agent_guidance_drift_findings` (`.project_item_id`); `mcp_tool_registrations.mcp_server_item_id`; `project_mcp_grants.project_item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | no key              | Agent state with no purge path: it outlives its project or MCP server. A cascade would skip the domain delete (guidance) or run into run history that `NO ACTION`/`RESTRICT` keys protect (heartbeats, registrations); `NO ACTION` would block the project's purge; the grants route accepts an unchecked project id.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `semp_threads.subject_inbox_item_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | no key              | A thread stays listed after its subject is gone (`subject_exists`); `NOT NULL` for an item thread and its messages are protected by `ai_gateway_calls`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `semp_problems.source_id`, `notifications.source_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | no key              | Polymorphic, keyed by `source_table`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

### Properties

- A seed schema-locks system databases (`databases.schema_locked`). `assertDatabaseSchemaUnlocked`
  (`data/chokePoint/propertiesStore.ts`) refuses create, retype, config change and delete with
  403 `schema_locked`; display names stay writable.
- The only exception: `property.option.add`, `property.option.update` and `property.option.remove`
  change `config.options` of a select/multi-select on a locked database. Add and update never
  remove, reorder or rekey an option.
  Labels are 1–60 UTF-16 units without NUL or lone surrogates; a label equal (case/diacritic-
  insensitive, against stored labels and both catalogs) to another option's is 409
  `option_label_exists`; at most 100 options. All three run under `SELECT ... FOR UPDATE` on the
  property row, as does `property.patch`.
- The select `targetDatabase` of the Inbox item types lists databases: its option keys are `owner_module_id` values.
  An option write the person requested (the option operations are REST only) that names the option of a closed
  database (one a disabled app module owns) is refused 403 `app_module_disabled` and writes nothing
  (`assertPropertyOptionAppModuleOpen`): `update` and `remove` by the key they name, ahead of the row lock; `add` and
  `update` also when the label they set is the one that option stores, checked once the store reports
  `option_label_exists` for it (`writeOptionRefusingHiddenLabelConflict`, after the row lock), so the refusal never
  carries the key of an option the reader is not told. The check takes the switch rows of the tenant `FOR SHARE`, and
  does so only for that property of that database (a select keyed `targetDatabase` in another database takes none). A conflict with an option that is not hidden stays 409 `option_label_exists` with its
  key. A call without a reader is the system writer's and is not refused.
- `property.option.remove` (REST only, `DELETE /api/properties/:id/options/:key`, 204) refuses a
  system-owned property (400 `system_owned`). In its transaction it drops the option and a
  `config.default` naming it, then clears the key from every item value holding it, live and
  trashed: a select becomes `null`, a multi_select loses the key. Live items are written through
  `updateItemWithClient` as the system writer (hooks, item invalidation, search reindex); trashed
  items get the value set directly (`setTrashedItemProperty`). A user or agent item create or update
  holds every select/multi-select property its own keys name `FOR SHARE` from before the option
  check (`assertSelectValuesKnown`) to commit, so a removal and such a write serialize on the
  property row and no user or agent write stores the removed key after the removal commits.
  System writers skip the option check and take no such lock.
- A `member` property holds `null` or a JSON array of distinct lowercase user ids, stored like a `multi_select`. A user,
  agent or system item create or update that names it reads the ids' membership rows of the tenant `FOR SHARE` in its
  own transaction (`assertMemberValuesActive`) and refuses with 400 `validation_failed` unless each is `active`, so a
  member who leaves or is removed after the check waits for the write and a later write is refused. A value already
  stored stays when its member leaves or is removed, except in `assignees` of the open tasks of a space
  ([tenancy-and-security.md](tenancy-and-security.md), _The end of a membership_); else only the purge of the user's
  account removes the id
  (`detachUsersFromSpaces`), and it does not reach the values of a deleted property, which stay in `items.properties`.
  The type has no conversion to or from another type, cannot be sorted by and has no facet; a
  filter on it takes `in` (any of the given ids), `is_empty` and `is_not_empty` and refuses every other condition with 400.
  A space's Tasks have the user-owned `assignees` of this type; a personal tenant's do not.
- A property marked `personal` (`properties.personal`, set by the seed only, never by a property write) holds one value
  per member in a space and an ordinary item value in a personal tenant. The seed marks Projects `pinned` and
  `pinnedOrder`, Tasks `manualOrder`, `notifications` and `alarm`, Events `alertMinutes` and `travelMinutes`, the
  calendars' `notify` and `hidden`, and, in a space only, the Events `response`, a `privateNote` on Projects, Tasks
  and Events and the `timelineVisibility` of Tasks and Events (a select, `shown` or `hidden`, with no default, which
  puts one Task or Event into or out of the member's own calendar day). `GET /api/schema` publishes the flag as `personal` on every property, in a personal tenant and in a
  space. A space's value is a row of `member_property_values`, keyed by tenant, user, item and property, and is
  never in `items.properties`. A member who set none reads the property's `config.default`, else no value; a `null`
  write deletes the member's row. The space's calendar `notify` defaults to `true`.
  - An item create or update in a space that names a personal property, from any writer, is refused with 400
    `validation_failed`, and a create does not expand a personal default. Series and duplicate writes that copy a
    template put no personal value into the new item's row in a space; which series writes copy the members' own
    `member_property_values` rows is in `domain-calendar-tasks-and-media.md` (_Recurrence model_, _Event series and
    occurrences_). A write in a personal tenant is unchanged.
  - A member writes their own values through `PUT /api/items/:id/personal` (`chokePoint.setPersonalValues`), in the
    scope of `space: "read"`, so a viewer may. Every key must name a personal property of the item's database and every
    value must pass the property's type check; the write is refused for an archived database, a closed app module and a
    trashed item. It holds the item `FOR SHARE`, writes only the member's rows, runs `registerPersonalValueWriteHook`
    hooks in its transaction (the Events reminder ranges, an Event series' stored occurrences that follow its alert and
    travel time, a Tasks series' occurrences that follow its current task, the reminders resync, the Projects pin)
    and announces an item invalidation addressed to that member alone after the commit. In a personal tenant the
    route updates the item itself.
  - A project that becomes done or archived loses every member's `pinned` and `pinnedOrder` rows; a pin without an
    order goes last among the member's own pins.
  - A member-less scope (the system writer, a job) reads and writes no personal value in a space. The user's purge
    deletes their rows (`detachUsersFromSpaces`); the purge of an item deletes theirs.
- An item create or property update made under an acting user records it as the item's attribution, whatever properties
  it writes; none of the property types takes it from a value (see Storage).
- Property read order is `initial_position ASC NULLS LAST, key`. `createDatabaseWithProperties`
  stores positions (title 0, then input order); every later property has a null position.

### Relations

- Relation values are edges, never item properties. Cardinality is enforced by a trigger under a
  per-definition transaction advisory lock
  (`pg_advisory_xact_lock(hashtextextended(relation_definition_id::text, 0))`).
- `createItemWithRelationsWithClient` (`itemCreateWithRelations.ts`) inserts the item, runs create
  hooks, then validates and writes each edge in input order, all on one client. A replay writes no
  edge.
- Create hooks receive `initialRelations` (property id + target ids) as an announcement, not a fact:
  nothing is checked or written yet. A hook may leave a write to the create (the default-calendar
  hook writes no calendar edge when the create names one).
- Realtime relation invalidations collapse to one final event per item, property key and counterpart
  database per transaction (`runAfterCommitKeyed`). The counterpart database is in the key because the
  realtime server withholds an event whose other end is closed.
- A relation of a database to itself keeps both properties in that database, so an item can hold edges on
  both sides. The cardinality pre-check of a proposed edge (`assertRelationTargetLinkableWithClient`) counts only
  the edges the target holds on the side it would take.

### Values derived from a project

- An Event's company is read through its project (`data/derived/`); an Event without a live project
  shows its own `company` edges only.
- While an Event has a live project, the choke point refuses a new own `company` edge
  (`assertNotDerivedValueWrite`, `GUARDED_DERIVED_VALUE_SOURCES`). An Event's own `company` edge is
  not removed when it gets a project.
- A change of a project's `company` edge queues `derivedValuesInvalidate`, which announces the
  project's live Events after commit (`derived/projectDerivedValueInvalidation.ts`).
- An Inbox card offers no field for a value derived from the project.

### The project tree

Projects form a tree through a relation of the Projects database to itself. Content is never copied or rewritten for
it: a task, file or event keeps its direct project, and a parent reads the union through its subtree at query time. The
decision and its rejected alternatives are in
[projects form a tree through a self relation](../adr/2026-12-14-projects-form-a-tree-through-a-self-relation-and-a-parent-reads-its-subtree.md).

- **Relation.** `Projects.subprojects` (side A, many) and `Projects.parent` (side B, at most one) are the two
  properties of one `one_to_many` system relation, seeded in `seed/seedTenDatabases.ts`. An edge is stored from the
  parent (item A) to the child (item B), written through the choke point like any edge, so related counts, search and
  realtime come with it. A move is one `relation.set` on `parent`, which replaces the edge in its own transaction;
  `null` clears it. A project without a parent is a root, level 1; a project space has one root beside its system
  projects.
- **Guard** (`projects/projectTreeGuard.ts`, a relation edge write hook and delete hook in `domainWriteHooks.ts`). It
  runs inside the write's own transaction for every writer and every path that writes an edge from either property,
  `relation.put`, `relation.set`, `createRelationIfAbsent`, the move of edges and the pre-check of a proposal included.
  It refuses with a `ValidationError` whose `details.code` is the first reason that applies, in this order:
  `projectParentSelf`; `projectSystemNotNestable` (a project carrying `systemActive`, true or false, as parent or child;
  `details.projectId`); `projectParentCycle` (the parent lies below the child); `projectDepthExceeded` (the parent's
  chain plus the child's subtree passes `PROJECT_TREE_MAX_DEPTH` = 10 levels, `details.maxDepth`). It measures the
  stored tree, trashed projects included: a trashed project keeps its edges, so a decision taken against live projects
  alone would let a restore close a cycle or pass the limit. Removing an edge refuses nothing. The hooks run for every
  edge write of every relation: the guard returns before any query unless the relation points back at its own database
  under the key `subprojects` or `parent`, and the announcement hook of the _Realtime_ bullet reads one statement to
  find out whether the relation reaches Projects, and the tree only for an edge that does.
- **Locks.** Before it reads an ancestor or a descendant the hook takes the definition's cardinality lock
  (`relationsStore.lockRelationDefinition`, the key the trigger takes on insert) and then the tenant's tree lock
  (`lockProjectTree`, `projects-tree:<tenant>`), both until commit. The delete hook takes the same two before the edge
  row is deleted, so a move holds them from its first write. The guard relies on READ COMMITTED, the default of
  `withTransaction`: a write that waited for the locks reads what the one before it committed, so of two moves that are
  fine alone and not together the second is refused. A writer of a tree edge must not raise the isolation level, since
  a snapshot taken before the wait would hide the other move. A writer of a tree edge holds the tree lock exclusively and
  the definition lock beside it, so between two moves the tree lock excludes nothing the definition lock does not; it
  states the invariant, and the guard stays correct if a writer ever skips the trigger's lock. It does exclude the
  writers that announce a project's ancestors (_Realtime_ below): they take the same lock in shared mode
  (`lockProjectTreeShared`), without the definition lock, so a move waits for each of them to commit and each of them
  waits for a move that has not.
- **Root of a project space** (`projectTransfer/projectSpaceGuard.ts`, hooks in `domainWriteHooks.ts`). In a space
  whose profile names a project (_Project spaces_ in
  [tenancy-and-security.md](tenancy-and-security.md#project-spaces)) that project is the root. Its trash, restore and
  purge, and every edge that would put it under another project, are refused for every writer with 409
  `project_shared`; the hook of the trash runs before a row is locked and also when an agent's request is judged, so
  no approval is queued. Nothing stands beside the root: a project without a parent, and a Task that is no subtask, an
  Event or a Transcript without a project, gets the root when the body of the transaction that created or restored it,
  removed its edge or purged its project or a task above it has returned (`runAtBodyEndOnce` in `db/pool.ts`), so a write
  that gives the item its place in the same transaction keeps it. A write that puts an item of the root into another
  project takes the root's edge away first, also a `relation.put`, which otherwise never replaces a value; a pre-check
  of an edge takes nothing away. System projects stay without a parent. In every other tenant the hooks change
  nothing.
- **Subtree read** (`projects/projectTree.ts`). The subtree of a project is the project and every project reachable
  below it through live projects: a walk follows an edge only to a project that is not trashed, so the children of a
  trashed project read as top level and nest under it again when it is restored, with no write. The project the walk
  starts from is not checked. The walk is bounded by 10 levels and by the ids already on its path, so a cycle in stored
  edges, which no write leaves, ends it. This is one set-based statement and not the iterative walk of `getItemPath`.
  The ancestor read (`listProjectAncestorIds`) follows the same rule upwards and ends at a trashed ancestor, and
  `listLiveProjectAncestors` (`projects/projectAncestors.ts`) reads the live ancestors of many projects at once, with
  their names when asked, in one statement and not one per project. Only the guard measures the stored tree, trashed
  projects included.
- **Filter** `relation_in_project_subtree` `{ property, value }`: `property` is a relation to Projects, `value` a project
  id; it matches an item related to that project or to any project of its subtree, and counts an item related to
  several of them once. It compiles to one uncorrelated `WITH RECURSIVE` (`ARRAY(...)`, evaluated once per statement),
  restates `tenant_id` on every table, and leaves out an edge to a satellite of a disabled app module as the other
  relation conditions do. It is validated in `shared/genericOperations/filterSort.ts` and `data/views/filterTree.ts`.
  The condition through an intermediate item has a subtree form of its own, `relation_path_in_project_subtree`
  `{ path: [property, property], value }` (`relation_path_contains` stays the exact form): hop 1 is a relation
  property of the item to an intermediate item (`Transcripts.event`), hop 2 a relation property of the intermediate
  item to Projects (`Events.project`), and it matches an item whose live intermediate item is related to the project
  `value` or to any live project below it, counted once however many intermediate items or projects of the subtree it
  names. It compiles to the two-hop structure of `relation_path_contains` with the end of the path in the same
  uncorrelated subtree walk, restates `tenant_id` on the relation and item tables of the path and of the walk, and
  for a reader leaves out an edge to a satellite at the intermediate item and at the project. A hop 2 that is not a relation to Projects is a
  `validation_failed` on `filter`, as is a malformed path, which both schemas name `filter`. The properties of hop 2
  carry their Projects flag and tree relation from the same query that reads the target relations
  (`views/filterProperties.ts`), so no further query is made.
- **Related collections** (`GET /api/items/:id/related`, operation `relation.related`, one input schema for REST, agent
  tools and `/mcp`). A project reads its collections through its subtree: the input takes `includeSubprojects`, `true`
  when absent, and `false` limits every row to the project's own records. The data layer reads a project's own records
  unless its option `includeSubprojects` is `true`, which is how the delete impact reads, so a caller below the
  operation states the scope it wants. A row counts the distinct live records related to the project or to a live
  project below it through a relation property that points at Projects, each record once however many projects of the
  subtree it names, and its `filter` is `relation_in_project_subtree` on those properties (`relation_contains` with
  `false`); the response shape does not change. A trashed record counts nothing, and neither do a trashed subproject
  and everything below it. For a reader a record related only to a satellite of a disabled app module in the subtree
  counts nothing either, as the filter leaves that edge out, so a row's count equals what its filter selects. Because Projects relates to itself, a project has one Projects row, its subprojects: every
  live descendant, or with `false` its live direct children, selected through `parent`. The property on side A is left
  out of the properties that point at a project, so the parent is never a row, a project never counts itself, and a
  project that has only a parent has no Projects row. The Transcripts row names a recording by its own `project` edge
  and by its event's project (`Transcripts.event`, then `Events.project`), both through the subtree
  (`relation_in_project_subtree` and `relation_path_in_project_subtree`; with `false`, `relation_contains` and
  `relation_path_contains` on the project alone), so a recording that only an event of a subproject carries is in the
  row of its parent, at any depth. Every row of a project, the Transcripts row included, equals the project's own row
  plus the own rows of its descendants, each record once (`projectTreeRelated.test.ts` checks it for tasks, events,
  files, health records, transcripts and people). A recording takes its event's project onto its own `project` edge while the value
  link is on (`transcriptProjectFromEvent`); the path through the event is what finds a recording whose project was set
  to another one, or cleared, by hand. The only other route that goes through an intermediate item is the company's
  (`companyRoutes`: a record reaches a company through its project); it asks for the company of the project itself,
  which a subproject does not inherit, so it has no subtree form. The Threads row has no filter; a client opens the
  thread list by the project id. A record that is not a project, the satellite rule and the reader's access are read as for any
  record.
- **Other reads of a project's content** take the same `includeSubprojects`, `true` when absent: the mail thread list,
  its delta and its facets (`GET /api/mail/threads`, `/changes`, `/facets`) and the transcript list
  (`GET /api/transcripts?projectId=`). The parameter's contract is in
  [edges-io-and-errors.md](edges-io-and-errors.md#subtree-scope-of-project-reads). A `projectId` matches what is related
  to the project or to a live project below it, to ten levels, and `false` keeps the project's own; a subproject's view
  is not widened upward, and a trashed `projectId` starts the walk all the same, so the content of its live descendants
  is found. The thread facets, which take no project id, count each thread for its project and for every live ancestor
  of it, so a parent whose subprojects hold threads shows a count; a trashed project and everything below it counts for
  no ancestor. No agent read tool takes a project id as a filter on content: the project id an agent tool carries is the
  identity of its run, its access is per project and database, and the generic reads scope content with a filter node,
  `relation_in_project_subtree` among them. The run list `GET /api/agent-runs?projectItemId=` names the project whose
  agent ran and is not widened. A write that creates content is never widened: an item created in the parent's detail
  belongs to the parent.
- **Delete impact.** `GET /api/items/:id/delete-impact` of a project carries a top-level number `subprojects`, its live
  direct children, which become standalone when it is deleted. A trashed child, a grandchild and the project's own
  parent are not counted, and a reader does not count a child that is a satellite of a disabled app module. The field is
  absent for every other kind of item, and the agent's `item.delete` approval snapshot does not carry it. Its `related`
  rows hold the project's own records and, in the Projects row, its direct children.
- **Trash and status.** Trashing a project trashes no subproject. An edge to a trashed project is not live: its children
  read as top level in every tree read (`listProjectAncestorIds`, `listProjectDescendantIds`, the subtree filter, the
  `parent` expansion) and nest under it again when it is restored, with no write to an edge or an item. A permanent
  purge of a project removes its edges with its `item_relations` rows; its children stay as roots, or get the root of a
  project space, and keep their own subprojects. Closing, archiving or reopening a project writes nothing to its subprojects, and a subproject's status
  writes nothing to its parent: no hook cascades through the tree.
- **Wire payload.** A project carries its parent only when the read asks for it:
  `GET /api/items/:id?include=relations&relations.parent=`, or `include.relations` of a database query. `parent` is the
  one live parent as the target a `Tasks.project` expansion gives, and an empty list for a root and for a trashed
  parent, with no marker. `subprojects` lists live children only, at most 50 per item with its key in
  `relationsTruncated` beyond that, so a client builds the tree from each project's `parent` and never from
  `subprojects`. An expansion takes at most 5 relation keys, so a bare `include=relations` on Projects is 400
  `validation_failed` and a client names the keys it needs. A project is created under a parent by naming `parent`
  among the relations of the create.
- **Realtime** (`projects/projectTreeInvalidation.ts`, registered in `domainWriteHooks.ts` as an edge-changed hook, an
  item delete hook and an item restore hook). The counts of a project's collections are derived when they are read and
  stored nowhere, so a change below a project is announced to its ancestors and no ancestor row is written: no item
  version or `updatedAt` moves, no `item` event is sent for an ancestor and no `ifVersion` of a client conflicts. After
  commit, a thin `relation` invalidation goes to each live ancestor of the project end of an edge that is created or
  deleted (a metadata update and a repeated create announce nothing); the edge's own announcement names its two ends as
  for any edge. Three cases:
  - a project set under a parent, moved or cleared, from either side: the ancestors of the old and of the new parent,
    with the Projects database as counterpart and `subprojects` as property key. The project's own counts do not
    change, so nothing is announced for its subtree;
  - a record whose edge to a project changes (`Tasks.project`, `Files.projects`, a one-way relation), from either side:
    the ancestors of the project, with the record's database as counterpart and the key of the property on the
    project's side, `null` for a relation that has none; a record moved from project C to D announces the ancestors of
    both;
  - a trash or restore of a project that has a live parent: each live ancestor, with the Projects database as
    counterpart, `subprojects` as key and `delete` or `put` as op. A project without a parent, or whose parent is
    trashed, announces nothing. The trash or restore of a content record announces nothing to its project's ancestors.

  The event has no `userId`, so it reaches every socket of the tenant, and, as every relation invalidation, no
  `updatedAt`, so a client cannot drop it as an echo of a row that did not change; a client that holds a project's
  related counts fetches them again. It names the counterpart database, so the closed-database gate decides it as it
  decides the edge's own events. Events are queued with `runAfterCommitKeyed` under a namespace of their own, one per
  ancestor, property key and counterpart database, the last registered kept, so a write that rolls back or that the
  guard refuses announces nothing. The ancestors are read in the writer's transaction, under the tree lock taken in
  shared mode (`lockProjectTreeShared`) and held to the commit, for an edge of the tree, a content edge, a trash and a
  restore alike. A move of an ancestor holds the lock exclusively until it commits and announces after that, so the
  writer either reads the chain the move left, or the move waits until the writer committed and announces after the
  record is visible; either way every ancestor of the new chain is told about the record after it is committed. Without
  the lock a move that committed between the read and the writer's commit would announce an ancestor the writer never
  names, to a client that refetches before the record exists. The price is that a write of an edge to a project, or a
  trash or restore of a project, waits for a move that has not committed, and a move waits for each of them. A
  transaction that writes a content edge and then an edge of the tree holds the lock shared and asks for it exclusive;
  two such transactions, or one and a move, can wait for each other, Postgres fails one with a deadlock (`40P01`) and an
  API write retries it. Derived values need no announcement: a project's `company` is not
  inherited, so only the project's own `company` edge queues `derivedValuesInvalidate`.

- **Mail.** The tree only decides between matches; signals stay each project's own. The rules that read it are the
  deepest of several signal matches on one ancestor chain, a company's topmost active project, the path of names in the
  project triage, and the stamps that keep the delta of a subtree view of the thread list exact
  ([Inherited values](domain-mail-and-inbox.md#inherited-values), [Project signals](domain-mail-and-inbox.md#project-signals),
  [Thread list changes](domain-mail-and-inbox.md#thread-list-changes)).
- **Not inherited, by design.** A subproject takes nothing from its parent but the place in the tree: not AGENT.md and
  guidance, heartbeats, MCP grants, database grants, mail signals (domains, addresses, keywords), `company` (the
  derived `Events.company` stays with the event's direct project), status and deadline. A parent's related People are
  those of its whole subtree, each counted once, while the mail signals of a project are its own only.

### Value links

- A value link (`value_links`, `data/chokePoint/valueLinksStore.ts`) lets the `valueLinks` process
  write a user-owned property it inherits. Every required key needs its own `on` link, even for a
  null or unchanged value; transform output is no extra authority.
- A user/agent write that changes a linked value breaks that link; system writes leave links on.
- Lock protocol for these writes is in the transactions doc.

### Reads

- `getItemPath` (`data/chokePoint/itemReads.ts`) walks ancestors iteratively, per level: a missing
  ancestor ends the walk (no error), a repeated database id ends it (cycle guard), and the chain
  length is capped. Follow this shape for any new hierarchy walk, except where a set-based read needs the whole
  subtree in one statement (_The project tree_).
- Every item read of a space returns, for a personal property, the reading member's value, then the property default,
  then nothing (`projectItemsForRead`, which every item, list, view, query and write result goes through, and related
  targets; a write result of a custom route goes through it at the edge, `adapter/shownItems.ts`, and the result of an
  approved operation when it is stored). Filters and sorts on a personal property compile to the member's own row instead of `items.properties`, so
  a query filtered or sorted by `pinned` or `pinnedOrder` sees the member's pins; a keyset cursor of such a sort
  encodes the projected value. A facet request for a personal property omits it, and a count grouped by one is refused.
- **What only the owner reads.** A module registers the properties of its databases whose value a space tells its active
  owner alone (`registerSpaceOwnerOnlyProperties`; only the `connectionConfig` of `mcpServers`). For every other member
  and for work without a member, an agent's included, the read projection, a related target and the trash list leave the
  key out, and a filter, a search or a sort finds no value. The role is the one the transaction read and holds
  (`transactionMemberRole`). A rollup that counts filled values still shows whether a value is set, never the value. The
  rule does not apply in a personal tenant.
- `item_origins.capture_time_basis` says how `captured_at` is known: `inboxCapture` (a verified
  capture instant) or `unknown` (`captured_at` is null). Readers check the basis before treating the
  value as a capture instant.

## Views

- Views are direct writes of every actor, outside the proposal flow.
- A view whose `config` has `systemKey` is a system view: unique per database
  (`views_database_system_key_uq`), read-only for every actor (`assertViewWritable` → 403
  `owner_violation`, reason `system_owned`), and only the system may set the key
  (`assertSystemKeyWritable`, reason `system_key_reserved`). Seeds create system views with
  `createdBy: "system"`.
- A module manifest's database descriptor carries the collection hints a client renders with
  (`quickFilters`, `defaultSort`, `dateLabels`, `collectionFilter`, `pickerFilter`,
  `facetBarProperty`; `packages/module-registry/src/manifest.ts`). The registry validates their
  shape when the module loads; `GET /api/schema` publishes them per database. `facetBarProperty`
  names the property whose values section a collection's list (the name is kept from when they
  were a chip bar) and is absent for a database
  that declares none; the schema handler publishes it only when it is a `select` or
  `multi_select` property of that database in the response, and any other declaration fails the
  request with 500 instead of being published or dropped.

## Pages and blocks

### Documents and their items

- A document belongs to an item (`docs.item_id`) or is detached (`docs.detached_item_id`, the item it was the page of);
  exactly one of the two is set. Only `projectTransfer/` makes and writes a detached document: the original of a page
  that went into a shared space, which keeps its whole history with the owner, and the pages a transfer prepares. No
  route, socket, search or history sweep reads it as a page; the owner's export holds it.
- A writer of a document checks in its own transaction, after its lock on `doc_snapshots`, that the document still
  belongs to an item, and else answers as for a missing one. A move locks `doc_snapshots` before `docs`, as writers do.
- What goes into a space is a new document of the present content alone: the state after Yjs garbage collection, which
  keeps the blocks and their ids and drops every deleted text, without `trashedPages`. Its version differs from the
  original's: a write to its `transfer` map, deleted again, advances the state vector. Its history starts at the move.
- On the way back the original of a page of the project returns to its item. The original of the share that made the
  space, which the owner's `project_transfer_pages` name, gets every update written in the space appended with its time
  and kind of author; what the space's history had already folded into a baseline comes as one `system` update of the
  return's time. An original of an earlier share, which an owner keeps when the project left them and came back through
  another space, gets the whole present state of the space's page merged as one `system` update of the return's time,
  also when nobody wrote there; its older versions stay, and of its `trashedPages` entries only those of a page still in
  the trash. A page without an original moves as it is, with its history. The original of the share that made the space
  is deleted when its item was purged there; an earlier share's original of such an item stays detached. The original of
  a person's or company's page, and of a subpage under it, is not written: the copies of those pages move, with their
  history, under a returned page when somebody wrote there, and leave with the space otherwise.

### Block model (`shared/block-model/`, package `@alldots/block-model`)

- A page is the Yjs document of an item (`docs.item_id`, at most one per item; _Documents and their items_). Blocks are `Y.Map`s
  in `doc.getMap('blocks')`; order is the flat `Y.Array` `doc.getArray('order')`; hierarchy is only
  `indent` (0–5).
- Closed type set: `text`, `h1`–`h3`, `bullet`, `number`, `todo`, `quote`, `toggle`, `page`. Inline text
  is `Y.Text` with `bold`, `italic`, `code`, `link`, `strike`, `underline`, and `color`/`highlight`
  holding a key of the closed `INLINE_COLORS` registry (an unknown key is dropped on read). A
  `toggle` block's children are the following blocks with a greater indent; `h1`–`h3` carry an
  optional boolean `toggle` (a toggle heading). Collapsed state is client UI state, never stored.
- Server-side writes validate strictly (400). Sync (`WS /api/sync`) cannot reject partial updates, so
  readers normalize at read time with a pure function; reading never writes.
- Markdown is only a serialization; the canonical serializer/parser in `shared/block-model/` is the
  one format every consumer uses. No native block JSON API exists.
- The package depends only on `yjs`; the backend consumes it through its pnpm workspace.

### Subpages

- A subpage is an item of the tenant's hidden `pages` system database (owner module `pages`), created
  on first use under an advisory lock (`data/docs/pagesDatabase.ts`). Its address is
  `alldots://page/<itemId>`.
- Its system-owned `parentItemId` (text, not a relation) names the host or parent page. Only the
  creation owner (`createSubpage`) sets it, and `projectTransfer/` where it copies subpages (`parts/pages.ts`,
  `copyRecord.ts`), makes returned pages (`foldCopies.ts`) and repoints a page under a folded copy to its original
  (`returnMove.ts`). No user operation reparents a page. A page is never its own ancestor.
- The `page` block's `text` in the parent document is the title's source of truth; the Pages item's
  `title` is a mirror written by `page.rename` and the debounced `pageTitleMirror` job, both under
  owner process `pages`. Trash, export, search and breadcrumbs read the mirror.
- Light editors (Markdown text properties) cannot hold `page` blocks. An orphan subpage (no block names
  it) is trashed by `data/docs/pageOrphanSweep.ts`.
- A returned page (`project_returned_pages`) holds what a returned project left at a person or company. Its parent is
  that item, whose document has no block for it; trash, restore and duplicate write none, and the orphan sweep leaves it
  alone. Its own subpages are ordinary ones. Search, export, trash and purge treat it as any subpage.

### Page operations

- Pages are reached only through catalog operations (`page.*` in `operationNames.ts`, all on
  `core.item.read`/`core.item.write`); there is no page CRUD route. Deleting a page is `item.delete`.
- `page.get` never creates a document; `page.ensure` is idempotent. A page whose only block is an empty,
  unindented `text` block (what `deleteBlocks` leaves in an emptied page) reads as an empty body too.
- A page's version is `docEtag` (`data/docs/pageMarkdown.ts`): base64url SHA-256 of the encoded Yjs
  snapshot. `GET /api/items/:id/page.md` sends it as a strong `ETag`; `PUT` of the same URL requires
  `If-Match` (428 without, 409 when stale).
- `page.replace` (`replacePageMarkdown`) and `page.restoreVersion` are destructive and approval-gated.
  Replace applies an id-preserving diff (`planBlockDiff`), validates that every `page` block names a
  live subpage of the host, and trashes subpages it no longer links. A link to an item
  (`alldots://items/<id>`) must name a live item unless the page held that link already, so a page whose
  linked item was trashed stays writable.
- `page.rename` writes the Pages item title (via `updateItemWithClient`, owner `pages`) and the first
  naming block in the parent document in one transaction.
- `page.duplicate` copies the whole subtree as new pages (cap `MAX_DUPLICATE_PAGES` = 500, planned
  before any write).
- `page.changes` fetches history in groups of at most 4 MiB; an update larger than that is refused
  (`history_window_too_large`) only when actually needed.
- `POST /api/items/:id/page/insert` alone also accepts a run credential, resolved by
  `resolveRunCredentialCaller` exactly as `/mcp` does.

## Trash, restore and purge

### Items (`data/chokePoint/itemTrash.ts`)

- Trash is a soft delete (`deleted_at`) of the item and its cascade (inline databases owned by it,
  plus module cascade expansions); restore brings back the rows of the same deletion epoch.
  `deletedAtExact` lets a trash join an earlier epoch.
- The choke point's item update never updates a trashed row. Five writers set a key of a trashed row directly
  (`setTrashedItemProperty`, no hook): the select option removal and People's `lastContact`, each in its own
  transaction, an ownership transfer of a space, which switches off a trashed MCP server's `active` and clears its
  `connectionConfig` in its own, and the return of a shared project, which takes its space off the results of a trashed
  Inbox card in the move's, and the trash of an Event that names a regular start of its series, which writes the start's
  day as its `occurrenceDate` in the trash's (`calendar/cancelledOccurrences.ts`).
  The move of a shared project also writes item rows with its own statements, trashed ones included, and runs no hook:
  folding a copy fills the empty fields of its original and writes what differs on a returned page under the original, and
  restoring parked values and the owner's project places sets them on their items.
- The permanent purge (`purgeExpiredTrashSubtree`, nightly `handleItemTrashPurgeSweepTask`) removes
  rows trashed longer than `RETENTION_DAYS` (`data/trashRetention.ts`). It locks each row with
  `lockTrashedItemBefore` (still trashed and older than the cutoff, decided by the locking statement),
  hard-deletes it, calls `deleteItemDependents`, then runs purge hooks with the removed row. Blob
  bytes are removed after commit, best-effort, in both storage roots.
- A purge hook failure rolls back that call; the sweep logs it and continues. The tenant erase runs
  no purge hook.
- Trashing a project trashes no subproject, and purging one leaves its children as roots, or under the root in a project
  space (_The project tree_).
- Trashing a task trashes every task below it in the task tree, under the same `deletedAt`
  ([_The task tree_](domain-calendar-tasks-and-media.md#the-task-tree)).
- A closed database (one of a disabled app module, see _App modules_) has no trash for the person and none for the
  sweep, and neither has what hangs under one of its items: a Pages subpage hosted by an item of a closed database, an
  item of an inline database that such an item owns, and that inline database itself once it is archived. They belong to
  the item they hang under, whether they were trashed alone or in the epoch of their host (`itemUnderClosedDatabaseSql`,
  the walk of `assertReaderItemPathAccess` in SQL, in `appModules/closedAppModuleDatabases.ts`;
  `databaseUnderClosedHostSql` for the archived inline database). The same goes for a satellite of a disabled app module
  (a Files or Inbox item that only the app module's items link to, trashed or not) and for what hangs under one
  (`itemUnderAppModuleSatelliteSql`). `GET /api/trash/items` and the account summary's trash count leave out all of
  them, `GET /api/trash/databases` and the account summary's archived database count leave out an archived inline
  database under one, and a rollup over a closed database in a listed item reads as `{ value: null, hidden: true }`.
  `POST /api/trash/restore` answers `not_found` for the id of a closed database, of an archived inline database under an
  item of one (`listDatabaseIdsUnderClosedHosts`) and for an item the app module hides (`listAppModuleHiddenItemIds`),
  as it does for an id that does not exist, and locks and writes nothing for them. The sweep does not select such an
  item (`findItemsDeletedBefore`), and `purgeExpiredTrashSubtree` purges nothing for such a root
  (`listItemIdsInClosedScope`); every step of the purge of an archived database asks `lockExpiredArchivedDatabase`,
  which holds the switches `FOR SHARE` for a database that hangs under an item and answers "not expired" for one a
  disabled app module hides. Retention is counted from `deleted_at` alone, so the first sweep after the app module is
  enabled purges what expired meanwhile. The trash listings read the switches without a lock. The restore and the purge
  hold the tenant's switches `FOR SHARE` until they commit (`listClosedAppModuleDatabaseIds` with a lock), so a `PATCH`
  that disables an app module waits for them.

### Pages and hosts (`data/docs/pageTrash.ts`)

- Trashing a page removes its `page` block from the parent document and records the position in the
  parent's `doc.getMap('trashedPages')`; restore puts it back there (or at the end), restoring
  subpages in reverse id order.
- Trashing any other row (a host) trashes its live subpages into the host's epoch
  (`hostItemDeleteHook`); restore brings back the subpages of that exact epoch.
- Nested trash/restore runs with the hook context's writer, agent run and acting user.

### Archived databases (`data/trash/purgeArchivedDatabases.ts`)

- Archiving sets `archived_at` and `purge_at = now() + RETENTION_DAYS × 24h`; restore clears both.
  Only user databases are archived or purged.
- After `purge_at` the daily task purges in repeatable steps: items in chunks of 500 (owned inline
  databases first, depth-first, each item with `deleteItemDependents` and purge hooks), then one final
  transaction that removes dependent schema in other databases (rollups over it, paired relation
  sides, one-directional relations targeting it) and deletes the database. Every
  deleting transaction first re-checks the database under `FOR NO KEY UPDATE`.

## App modules

An app module is an optional part of Alldots (Books, Movies/TV, Recipes, Transcripts, Finance, Habits, App blocking) that the signed-in person
switches on or off. It is not a module-registry manifest: the `library` manifest declares both Books and Movies, and the
`systemDatabases` manifest declares Transcripts next to the core databases. Finance owns no database, so its switch is
stored, listed and announced like any other and decides only what a client offers: it closes no database, and no
`schema` invalidation follows it. Habits owns no database either, but a switched-off Habits refuses the habit routes
(`PUT`/`DELETE /api/tasks/series/:seriesId/habit`, `GET /api/habits`, `GET /api/habits/:seriesId`) with 403
`app_module_disabled` (`requireAppModuleOn`, which reads the switch row `FOR SHARE`) and empties the habit summary of
the Overview; its `task_habits` rows are kept and come back when it is switched on. That gate is not covered by the ADR below.
App blocking owns no database in the catalog either, yet it has data: the `appBlocking` module manifest declares the
system databases `appBlockingSettings` (one seeded item: `landingPage` `overview|calendar|journal`, `waitSeconds`,
`returnMinutes`, `allowSkip`) and `appBlockingPauses` (append-only: `appName`, `appKey`, `day`, `waitedSeconds`, `openedTarget`,
`openedAt`), and their `owner_module_id` values
are not in the catalog entry's `databaseModuleIds`. A switched-off App blocking therefore does not close them to readers;
it refuses every write to them (create, patch, trash) with 403 `app_module_disabled` from choke-point hooks
(`appBlocking/appBlockingWriteHooks.ts`: a pre-write transform that calls `requireAppModuleOn`, then checks the merged
properties, and an item delete hook that calls it), and the rows are kept and writable again when it is switched on.
The same transform rejects a `landingPage` outside the options, a `waitSeconds` that is not an integer from 5 to 300,
a `returnMinutes` that is not an integer from 0 to 720 (0 switches the return window off), an `allowSkip` that is not a boolean (seeded true: the person may go on to the
blocked app before the wait is over), and a pause without
`appName` or a calendar `day`, with a present `appKey` that is blank or longer than 200 characters, `waitedSeconds` not
an integer from 0 to 86400 or a non-boolean `openedTarget`.
`openedAt` is a system property (`owner: 'system'`, owner process `appBlockingPauses`, date with time) that the same
pre-write transform stores, like any derived system field, on the server's clock when a
write leaves `openedTarget` true on a pause that did not have it true; a later write keeps the first stamp, and a client
that writes `openedAt` itself is refused as for any system property. The server's own `updatedAt` is not used for the
return window because every later patch of the pause would move it. A client asks whether an app was opened within its
`returnMinutes` by querying the pauses with that `appKey`, `openedTarget` true and `openedAt` newer than the cutoff. A switch of it publishes `appModules` and `overview` only, as for Finance and Habits.
How a switched-off module that owns databases closes them to every reader is decided in
[a disabled app module closes its databases to every reader](../adr/2026-12-10-a-disabled-app-module-closes-its-databases-to-every-reader.md).

- **Catalog** (`data/appModules/appModuleCatalog.ts`). `APP_MODULES` is a constant, ordered list of
  `{ key, databaseModuleIds }`: a canonical camelCase key and the `owner_module_id` values of the databases the app
  module owns (none for Finance, Habits and App blocking). `AppModuleKey` is the union of the keys. `APP_MODULES_WITH_DATABASES` is the entries
  that own at least one database, in catalog order; the closed-database expression (`appModuleClosedSql`) is built from
  it, so an app module without a database closes nothing. The catalog is code, so adding an app module is a code change.
- **Table**. `tenant_app_modules (tenant_id, module_key, enabled, updated_at)` holds one row per catalog key per
  tenant, primary key `(tenant_id, module_key)`, under the same row-level security as every tenant table. The
  seed (`seedAppModules`, called by `seedSystem`) inserts every catalog key with `enabled = false`, so a new account
  starts with every app module off. A catalog key without a row counts as off.
- **Store** (`data/appModules/appModulesStore.ts`) owns the table: other code calls its functions and writes no SQL
  against it. The one exception is read-only: `appModules/closedAppModuleDatabases.ts` reads the switch rows
  (`databaseClosedSql` is spliced into the access expressions of `agentGrants/agentDatabaseAccess.ts` so one statement
  decides and locks, `listClosedAppModuleDatabaseIds`, `lockAppModuleSwitchesOfDatabase` and
  `lockAppModuleSwitches`), and nothing there writes. A locking `listClosedAppModuleDatabaseIds` first takes
  every switch row in `module_key` order (`lockAppModuleSwitches`), as `setAppModules` does, so the scan of
  `databases` does not decide the order the rows are taken in.
  `getAppModules` answers every catalog key in catalog order. `setAppModules` works in the caller's transaction: it
  first inserts a named key that has no row (off), because `FOR UPDATE` locks only rows that exist and the insert waits
  for a concurrent insert of the same key; it then locks the named rows `FOR UPDATE` in `module_key` order, writes them
  and returns the state after the write. A value counts as changed when it differs from the locked row.
- **API** (`data/appModules/appModulesRoutes.ts`). `GET /api/app-modules` answers `{ modules: [{ key, enabled }] }`.
  `PATCH /api/app-modules` takes `{ modules: { <key>: boolean, … } }`, refuses an unknown key, a non-boolean value, an
  empty or missing `modules` object and any other top-level field with 400 before writing, and answers the same body as
  `GET` from the transaction of the write. Both routes answer a signed-in person only. They are custom routes: no
  generic operation, agent tool or `/mcp` tool exposes them, because a switch is a user preference and not data an
  agent proposes.
- **Writes** (`assertDatabaseAppModuleOpen` in `chokePoint/databaseGuards.ts`). A write that a person, an agent run or
  an external `/mcp` client requested against a closed database, which is one a disabled app module owns or an inline
  database that hangs under an item the app module hides (_What hangs under a hidden item_), is refused with 403
  `app_module_disabled`, next to `database_archived`; the message names the database id and no item content. The check
  runs in `createItemReportingReplay` (an idempotent replay included), `updateItemWithClient`, `itemDeleteWithClient`
  and `restoreItemWithClient` for the root's database, in the relation writes (`create`, `set`, `update`, `delete`, and
  the assertions that precede a create) for both endpoint databases of the edge, and in link unlink and relink (the
  item's database and, when the relinked property is a relation, both endpoint databases). It never runs for the system
  writer, so a hook or a link rule that writes as a consequence of an allowed write is not refused: soft-deleting a
  Person that a Movies/TV item links by `watchedWith` succeeds while `movies` is off, and the edge goes with the Person
  when it is purged exactly as with `movies` on. A delete or restore reads the root's database only; the databases of
  its cascade rows are left to the per-writer cascade access check (`assertWriterCascadeAccess`), which refuses a closed
  one to an agent run or an external client with `forbidden` and does not check a person. It runs before the writer's
  per-database access check, so every actor gets the same answer, and `computeDestructiveResourceProjection` runs it for
  each kind it projects (`item.patch`, `relation.put`, `relation.set`, `item.delete`, `relation.delete`, `link.unlink`),
  so no approval request is stored for a closed database. `item.delete` and `relation.delete` always reach the
  projection first; the other kinds reach it after the write's own check passed, so the projection answers a switch that
  was turned off since. It reads the switch rows `FOR SHARE` in the write's transaction after taking them in
  `module_key` order (`lockAppModuleSwitchesOfDatabase`, which also takes them for an inline database), so a `PATCH
/api/app-modules` that disables the app module waits for a write that passed the check and a write that starts after
  it commits is refused. Every caller of these functions with a non-system writer inherits the refusal, the Inbox
  confirm and the Library and Recipes routes included. The same callers refuse a write to a satellite (next bullet).
- **Schema writes** (`assertReaderDatabaseWrite`, `assertReaderPropertyWrite` and `assertReaderViewWrite` in
  `chokePoint/readerObjectAccess.ts`). The database, property and view writes a person, an agent run or an external
  `/mcp` client requested are refused with 403 `app_module_disabled` against a closed database, ahead of the reader's
  own access check: `database.patch`, `database.archive`, `database.restore`, `property.create`, `property.patch`,
  `property.delete`, the select-option writes, `view.create`, `view.patch` and `view.delete`. The select-option writes
  are refused against a closed database and also when they name the option of one, which the select `targetDatabase`
  of the Inbox item types lists (_Properties_ above). A relation property is
  checked for the database it lies in and for the database it points into, where its paired side lives and which a
  patch or delete of this side reaches; `createRelationProperty` checks its source and its target database, and
  `createDatabaseWithProperties` (`database.create` with `properties`, a signed-in person's alone) checks the target of
  each relation property before it creates anything. A database that does not exist passes the check for the person
  and an agent run, so the operation answers for it as it does without a reader (a relation property whose target is
  missing is `validation_failed`, naming `targetDatabaseId`); an external client's reader answers it `not_found`.
  `computeDestructiveResourceProjection` runs the check for `database.archive`, `property.delete` and `view.delete`
  ahead of its other checks, so no approval request is stored for a closed database, and the replay of a request
  approved before the switch ends it as `conflict` without writing. The check takes the switch rows `FOR SHARE` in the
  write's transaction as the item writes do. A call to the choke point without a reader is the system writer's and is
  not refused, so the seed and provisioning create and change the databases of a disabled app module as before. The
  reads of the same objects answer a closed database as one that does not exist (agents-approvals-and-ai.md,
  _Per-database grants_).
- **Curated view membership** (`assertReaderViewMemberWrite` in `chokePoint/readerObjectAccess.ts`). A curated view
  lies in no database, so its members are written through the item a request names. `viewItem.add`, `viewItem.remove`
  and `viewItem.reorder` carry the reader of `schemaReaderOf` (the person's for the person and an agent run, the
  external client's own for `/mcp`). A request that names an item of a closed database, which is one an app module owns
  or an inline database that hangs under an item it hides, or a satellite is refused with 403 `app_module_disabled`
  before the view is looked up. The item counts live or trashed, so a member added while the app module was on cannot
  be removed or moved while it is off, and the membership rows stay as they are. A request for an id that is no item is
  answered as before (`not_found`). The refusal comes from `assertViewMemberAppModuleOpen`, which takes the switch rows
  `FOR SHARE` in the write's transaction as the other guards do, and names the item the request named, not its
  database. An external client is then checked against the item's databases as before; an agent run has no per-grant
  check on membership. A call to the choke point without a reader is the system writer's and is not refused. What a
  curated view lists leaves out the members that lie in a closed database or are satellites for every reader
  (`view.query`, live and in the trash), and lists them again once the app module is on.
- **Satellites** (`appModuleSatelliteHiddenSql` in `appModules/closedAppModuleDatabases.ts`). Some items of open
  databases exist only for an app module: the system project that owns a closed database
  (`databases.owner_project_item_id`), an item of the Files or Inbox database that has at least one live relation
  edge, every live edge of which leads to a live item that lies in a closed database or under one (an item of an
  inline database that hangs under an item of it, a Pages subpage of such an item, at any depth), and a Pages subpage
  that hangs under what the app module hides (_What hangs under a hidden item_). An edge is live while the item at its
  other end is not trashed. The rule is not transitive: one live edge to an item of an open database keeps the item
  visible, and so does an edge to an item that is hidden only because it is a satellite or hangs under one (the link
  rule does not call itself), and so does having no live edge. An Inbox item that capture created is always linked to the Journal day of
  its date, an item of an open database, so it stays visible. `systemActive` plays no part: clearing it would make the
  project deletable and searchable.
  - Reads. A satellite is hidden from every reader, the person, an agent run and an external `/mcp` client; a call
    without a reader (the system) sees it. The filter is part of the SQL of `item.list`, `database.query`,
    `item.count` (plain, filtered and grouped), `database.facets` and filtered and curated `view.query`
    (`excludeAppModuleSatellites`, or the condition of the statement itself), so a page, its cursor and its count
    cover the same items. A satellite that is the target of a relation is left out as if the edge did not exist: in
    `relation.list`, in an expansion at the top level and nested, in the counts of `item.related` (its route filters
    compile like any filter), among the values of a facet over a relation and in the groups of a count by a relation.
    The relation conditions of a filter (`relation_is_empty`, `relation_is_not_empty`, `relation_contains`,
    `relation_not_contains`, `relation_in_project_subtree`, `relation_path_contains` and
    `relation_path_in_project_subtree`, through the intermediate item and the item the path ends on) ignore such an
    edge too, so a filter, a facet and a count agree with the relations
    the reader reads.
    A project that is a satellite is no source of a value link (`include=links`) and no project of the derived values
    (`include=derived`): a derived Company that only it leads to is left out. The satellite itself answers `item.get`,
    `relation.list` and `item.related` with `null`, which the services turn into the 404 of an item that does not
    exist, and every page operation refuses its page and the pages below it as a missing item. That answer follows
    the database's own access check. Global search lists no satellite in any item group, whoever asks. The listings
    take no switch lock, like the other listings. A point read does: `isAppModuleSatellite` first takes the switch
    rows of the tenant `FOR SHARE` in `module_key` order for an item of Projects, Files, Inbox or Pages, so a
    `PATCH /api/app-modules` that disables the app module waits for a read that decided the item is no satellite and
    a read that starts after it committed sees the app module off. An item of another database takes no lock.
  - Writes (`assertItemAppModuleOpen` in `chokePoint/databaseGuards.ts`). A write that a person, an agent run or an
    external client requested against a satellite is refused with 403 `app_module_disabled`, in the places
    `assertDatabaseAppModuleOpen` runs: the idempotent replay of a create (only a replay can name an existing item),
    `updateItemWithClient`, `itemDeleteWithClient`, `restoreItemWithClient`, the relation writes for the caller and
    the target the call names, link unlink and relink for the item, and `computeDestructiveResourceProjection` for
    each kind it projects. The system writer is not refused, nor is what a hook, a link rule or a cascade writes: a
    `relation.set` checks the caller and the new target it names, and the edge it replaces goes as a consequence of
    the request, so replacing or clearing an edge to a satellite is allowed and its refusal would name an item the
    actor never mentioned. The undo of a confirmed card removes the edges of a company it created to the projects the
    card did not create the same way (`deleteConsequentRelationWithClient`): both databases must be open, but of the two
    items only the company is checked, so a project that is a satellite does not refuse the undo. For an item of
    Projects, Files, Inbox or Pages, which are the databases a satellite can lie in, the check first takes the switch
    rows of the tenant `FOR SHARE` in `module_key` order (`isAppModuleSatellite`), as `lockAppModuleSwitchesOfDatabase`
    does, so a `PATCH /api/app-modules` that disables the app module waits for a write that passed the check and a write
    that starts after it commits is refused; an item of another database takes
    no lock.
- **What hangs under a hidden item** (`databaseClosedSql`, `appModuleSatelliteHiddenSql`). A Pages subpage hangs
  under its host item (the `parentItemId` property) and an inline database hangs under the item that owns it
  (`databases.parent_item_id`); both lie in a database no app module owns, and both belong to what they hang under. A
  host is hidden when it lies in a database a disabled app module owns, hangs under one, is a satellite, or hangs under
  a satellite, and whatever hangs under a hidden host is hidden with it, at any depth, trashed or live. The walk goes up
  through the same chain as `getItemPath` and is one recursive statement. The access expressions and the satellite test
  run it only when some database of the tenant is owned by a disabled app module, since nothing hangs under a hidden
  host while none is.
  - An inline database that hangs under a hidden host is a closed database, live or archived, and what is said of the
    databases an app module owns holds for it: it is `none` for the person, an agent's project and an external client,
    so its record, its place in the database listing, its items (list, query, point read and count), the pages of those
    items and its schema are refused or left out for each of them as those of an owned database are, and a requested
    write to it or to one of its items is refused with 403 `app_module_disabled`. `databaseClosedSql` is what the
    access expressions of `agentGrants/agentDatabaseAccess.ts`, the write guard and `listClosedAppModuleDatabaseIds`
    (and so the realtime gate) decide by.
  - The realtime gate asks about the item an `item` or `relation` invalidation names as well
    (`listAppModuleHiddenItemIds`, without a lock), so a client is told nothing of a subpage or a satellite either, and
    nothing of the page below one ([Realtime](edges-io-and-errors.md#realtime)).
  - A Pages subpage that hangs under a hidden host is a satellite: it is left out of every list, query, count, facet,
    view, relation target, search group and breadcrumb, answers a point read with `null`, has its page refused as a
    missing item, and a requested write to it is refused with 403 `app_module_disabled`, in the places
    `assertItemAppModuleOpen` runs.
  - A Files or Inbox item whose every live link leads to items that lie in or under a closed database is a satellite
    like one linked to the closed database itself, so a file attached only to an item of an inline database that hangs
    under a Book is hidden with the Book. The link rule asks the walk (`itemUnderClosedDatabaseSql`) for the databases
    a disabled app module owns, not for the satellite rule, which would recurse into itself: a file linked only to an
    item that is hidden because it hangs under a satellite stays visible, like one linked to any item of an open
    database.
  - A request to create an inline database below a hidden item (`database.create` with a `parentItemId`, for the person,
    an agent run and an external client; `assertItemHostAppModuleOpen`) is refused with 403 `app_module_disabled`, the
    refusal of a write below a closed database, checked before the reader's own path check; the message names the item
    the request named. The project's database access listing (`GET /api/projects/:id/database-grants`) leaves
    a closed database out like the database listing, and a grant written for one is refused the same way.
- **Routes that read outside the generic service**. These REST routes read the data layer directly, so each applies the
  person reader (`PERSON_READER`) or its checks itself.
  - Path (`GET /api/items/:id?include=path`, `getItemPath(id, expansion, reader)`). The requested item is checked like
    a point read: an item of a closed database, a Pages subpage or an item of an inline database under a hidden host
    answers as an item that does not exist, and a satellite answers an empty chain, which the route turns into the same 404. Nothing under a hidden host is readable, so an item the person can read has no hidden ancestor; the chain still
    leaves out an ancestor that lies in a closed database or is a satellite, as defense in depth for a read that races
    a `PATCH`. The requested item's values and relation expansion follow the reader (`hideClosedRollupValues`,
    `expansionForReader`). Only the requested item's check holds the switch rows. The ancestors are filtered with the
    closed databases read without a lock, like the breadcrumbs of the generic page operations, the listings and the
    relation expansion of an item read (`agents-approvals-and-ai.md`, _Per-database grants_: only the point check holds
    a switch), so a `PATCH` does not wait for a path read that has passed the requested item and answers from the state
    it read.
  - Delete impact (`GET /api/items/:id/delete-impact`). `computeDeleteImpact` runs as the person: an item of a closed
    database and a satellite are left out of every count and list, a project's `subprojects` included, and the item
    itself, when it is in a closed database or is a satellite, answers 404. It reads in one repeatable-read transaction
    that is not retried, so a `PATCH /api/app-modules` that commits during the read can make it answer 503
    `transaction_conflict`.
  - Blobs (`GET /api/blobs/:id`, `isBlobHeldOnlyByHiddenItems` in `blobs/closedBlobs.ts`). A blob answers 404, as an
    unknown blob does, when at least one item references it and every referencing item, live or trashed, lies in a
    closed database, is a satellite or lies under an item of a closed database or under a satellite (a Pages subpage, or
    an item of an inline database that such an item owns). A blob that a shown item, a mail attachment or an Inbox
    attachment also references is served, and so is a blob no item references. The check takes the switch rows
    `FOR SHARE` first, as a point read does, and scans nothing while every app module is on; otherwise it reads the
    references only from the databases that declare a `file` or `image` property, since no index serves a blob id inside
    a property value. The download's file name is that of the lowest-id Files item that is not a satellite,
    so the name of an item the person cannot see does not reach the response.
  - Library custom routes (`locateLibraryItem` in `library/libraryAutomationRouteHandlers.ts`: the retry route, and
    the cover candidates list, refresh and select routes). They answer 404 for an item of a closed database before they
    read or write anything: the lookup runs the person's database access check, which takes the switch rows `FOR SHARE`
    in the route's transaction, ahead of the job configuration, the automation row and the host calls. The select
    route's first read, of the candidate before the cover is downloaded, has no transaction, so it holds no lock; the
    write transaction that follows refuses a closed database with 403 `app_module_disabled`.
  - Item origin (`GET /api/items/:id/origin`, `createItemOriginRouteHandler`). The origin of an item of a closed
    database or of a satellite answers 404 "Item origin not found", as for an item that no card created. The
    `siblings` of an item that stays visible are the other items the same card created, so each sibling a disabled app
    module hides is left out of the list with its label. Both decisions come from `listAppModuleHiddenItemIds` in the
    route's transaction, which takes the switch rows `FOR SHARE`, so a `PATCH /api/app-modules` that disables the app
    module waits for a read that passed. The `item_origins` rows are not changed, and the origin is served as before
    once the app module is on.
  - Calendar timeline (`GET /api/calendar/timeline`, `readCalendarTimeline`, which the `calendar.timeline` agent tool
    and `/mcp` tool call too). The project and people an Event or a Task shows are read through the timeline lookups'
    `itemsByIds`, which leaves out a satellite (`getItemsByIdsAmong` with `hideSatellites`, in the statement itself): an
    Event or a Task that links to the system project of a disabled app module shows no project. Every occurrence of a
    recurring series shows the Project of its latest-edited stored occurrence, and that pick leaves a satellite out in
    its own query (`appModuleSatelliteHiddenSql`), so the series shows what it would show if the edge to the hidden
    project did not exist. The switches are read without a lock, like the listings. The Events, Tasks and Calendars
    databases belong to no app module, but the transcript of an Event and its status do come from one: the
    Transcripts database. `readEventTranscripts` reads them in one statement that joins that database, and while
    `transcripts` is off the statement finds no row, so an Event and a real occurrence of a recurring series carry
    `transcript: null`, as an Event without a transcript does. The Journal day (`GET /api/journal/periods/:type/:period`
    with `day`) lists the Events of that same read, so it lists no transcript either.
- **Realtime**. A call of `setAppModules` that changes at least one value publishes after commit the tenant-wide
  scope `appModules` and `overview`, and one `schema` invalidation per database of each changed app module (none for an
  app module that owns no database). When a changed app module owns a database, it also refreshes the badge of the
  tenant's person, because the pending approvals the badge counts leave out those of a disabled app module: after commit
  a `badgeCounts` invalidation scoped to that person, and, in the call's own transaction, the debounced device badge
  refresh job (`badge-refresh:<userId>`). A tenant without a person gets neither, and a change of Finance, Habits or App blocking alone
  publishes `appModules` and `overview` only. A changed `transcripts` value also queues, in that same transaction, the
  recompute of people's last contact (the _Last contact_ bullet below). A call that changes nothing, or whose
  transaction rolls back, publishes and queues nothing. Those `schema` invalidations carry `appModuleSwitch`, which
  makes the realtime server send them without checking the closed databases, so one about a database that has just
  closed arrives; every other invalidation about a closed database is withheld
  ([Realtime](edges-io-and-errors.md#realtime)).
- **Problems and notifications** (`appModules/closedProblemSources.ts`). A `semp_problems` row whose `source_table` is
  `item_automation` names an item as its source (the Library metadata and the transcription failures). While that
  item's database is closed, the problem is left out of the active problems, the active count and the services' state
  of `GET /api/semp-status`, and so out of `GET /api/semp-status/summary`, the Overview `problemCount` and the
  profile's `problemCount`; a problem resolved within the last seven days is likewise left out of its
  `resolvedRecent`, whose titles name the database or the item. The Library problem is keyed per database
  (`automation:<databaseId>`) and keeps the first failing item as its source, so the database named by the key closes
  it too: it stays closed after that item was purged. A problem is left out as well when its source is a heartbeat a
  disabled app module owns (`source_table` `project_heartbeats`, see _Heartbeats_ below), when its source is a message
  of the tick thread of such a heartbeat (`source_table` `semp_messages`: the `reply` problem of an attempt the person
  asked of that thread), or when it was raised for a project that owns a closed database (`project_item_id`: a failed
  run of the project, a guidance drift finding of its guidance); the status then lists no problem, project name, retry,
  open-chat or open-project action that names the system project or one of its heartbeats, runs, messages or threads,
  and the `agents` service's `lastActivityAt` is the start of the latest run that neither ran in such a project nor was
  started by such a heartbeat. A reply problem of any other thread is listed as before. A notification is left out when it is an
  `automation_error` with such a source, a `semp_problem` whose problem has one of the sources above, a
  `heartbeat_error` of a heartbeat a disabled app module owns, an `agent_run_error` of a run that such a heartbeat
  started or that ran in a project that owns a closed database, an `agent_guidance_drift` or
  `agent_guidance_drift_resolved` about a finding of such a project, or
  an `approval_pending` whose approval request names closed data (see _Approval
  requests and their notifications_ below): it is not in `GET /api/notifications/unread` or `/resolved`, `POST
/api/notifications/mark-all-read` leaves it unread, `POST /api/notifications/:id/visit` answers it as an unknown id,
  and `getNotificationById` answers `null`, so the push job (`notificationFanoutJob.ts`) sends nothing and claims no
  delivery and the realtime server sends no `notification` frame. Every one of these reads the switch rows without a
  lock. Nothing is resolved, deleted or read by being left out, so the problem and the notification show as they are
  once the app module is on, and the raise points (the heartbeat fire, the end of an agent run, the guidance drift
  check), `raiseProblem`, `resolveProblem` and `resolveNotificationsBySource` keep working on them: a failure that
  arrives while the app module is off is stored and listed once it is on. A push skipped while the app module was off
  is not queued again when it is switched on.
- **Heartbeats** (`data/scheduler/closedAppModuleHeartbeats.ts`, used by `schedulerStore.ts`). A heartbeat belongs to a
  disabled app module when its project owns a database a disabled app module owns (`databases.owner_project_item_id`)
  or it is an `onItemEvent` heartbeat whose rule names a closed database (`databaseClosedSql`, so an inline database
  under an item the module hides counts: a rule's `databaseId` names a database, not an owner; the rule's id compared
  in lower case, as the rule schema keeps it as written). The sweep does not select such a
  heartbeat and `triggerOnItemEventHeartbeats` does not enqueue it, so nothing about it changes: a scheduled heartbeat
  stays enabled and keeps its `next_fire_at`, and the first sweep after the app module is on fires it once. Agents do
  not reach it: the listings and lookups of both read scopes, the manual trigger of the agent tool and the write tools
  leave it out (agents-approvals-and-ai.md, _Sensitive databases_), and so does the permission manifest every run of a
  project receives (`manifest/permissionManifest.ts`), so neither the name of a hidden heartbeat nor the id of the closed
  database its rule names reaches the run's context. The person's manual trigger (`POST /api/heartbeats/:id/trigger`)
  applies the first half of the rule: a heartbeat of the system project that owns a closed database answers `not_found`
  as an unknown id does, and nothing is enqueued. An `onItemEvent` heartbeat of another project that watches a closed
  database answers as before, `409 heartbeat_event_triggered` like every event-triggered heartbeat, since the person's
  list of that project still shows it. The person's other heartbeat routes, the retry of a run included, do not apply
  the rule. A fire task or queued job that exists already runs: the
  occurrence is not cancelled and the Library metadata job stores its result. Unlike the gate on database content,
  none of these paths takes the switches `FOR SHARE`. A fire decided while a `PATCH` is switching the app module off is
  work that started before it, like a job already queued, and both run whichever side of the commit they were queued
  on, so a lock would change nothing the person can observe. The refusals of `heartbeat.create`, of the rule path
  of `heartbeat.update` and of the routes that create and change a heartbeat read the switches without a lock for the
  same reason: a heartbeat that names a database that has just closed is hidden and never fires, like one written an instant earlier. The tick thread of such a heartbeat
  is left out of the Semp threads list (`GET /api/semp/threads`) before the page, the search and the cursor are cut, so
  neither the heartbeat's name nor its project's reaches the list; it is listed again once the app module is on.
- **System health and the routes keyed by a project id**. `GET /api/system-health` lists the failed items of a
  database in `itemAutomationErrorsByDatabase` (`observability/systemHealthReport.ts`); a closed database has no entry,
  so neither its id nor the number of its failed items is reported, and an entry of an open database is unchanged. The
  rest of the report names no database. The switches are read without a lock, like the other listings. The system
  project that owns a closed database (a satellite) is a project that does not exist to the routes of the signed-in
  person that work on it: the project agent guidance (`GET` and `PUT /api/projects/:id/agent-guidance`), the drift
  findings of that guidance (`GET /api/projects/:id/agent-guidance/drift` and, keyed by the finding, the resolution
  `POST /api/agent-guidance-drift/:id/resolve`, which cannot decide a finding of a satellite or save its guidance), all
  through `requireProjectOpenToPerson` in `projectAgentGuidance/projectAgentGuidanceSections.ts` (the resolution asks
  `isAppModuleSatellite` for the finding's project), the project agent summary (`GET /api/projects/:id/agent-summary`),
  the project heartbeats list and creation (`GET` and `POST /api/projects/:id/heartbeats`; all through
  `findProjectVisibleToPerson` in `scheduler/heartbeatRunScope.ts`) and, keyed by the heartbeat, the manual trigger
  (`POST /api/heartbeats/:id/trigger`),
  which refuses a heartbeat of that project (above, _Heartbeats_). The guidance, drift and project reads decide with
  `isAppModuleSatellite`, so they hold the switch rows `FOR SHARE` like a point read, and a guidance save stores
  nothing. Three of them run in an explicit isolation level, which `withTransaction` never retries, and a `PATCH` writes
  every row it names whether or not the value changes, while the check takes every switch row of the tenant for any
  project, so a `PATCH /api/app-modules` that commits while one of them waits for those rows makes it fail with a
  serialization failure (`40001`), whichever app module the `PATCH` switches and whichever project the request is about.
  The drift read (repeatable read) answers 503 `transaction_conflict`, as the delete-impact read above does. The guidance
  save and the resolution of a drift finding (serializable) answer their existing `409 version_conflict`, whose `current`
  is the guidance as it stands, so the version the client sent is still the current one and repeating the request
  succeeds; when the `PATCH` switched the app module of the project off, the retry read finds the project closed and
  the request answers 404 `not_found` instead. The reads of the summary, the heartbeats list and the guidance run in
  read committed, which waits for the `PATCH` and then reads the new state. The other routes keyed by a project id (the
  database and MCP grants, the mail signals) do not apply the rule.
- **Transcripts** (`transcription/transcriptsAppModule.ts`). The Transcripts database is the only database of the
  `transcripts` app module and has no system project, so no system project is hidden with it; a Files or Inbox item
  that only items of its database link to is still a satellite. The Files item of a recording is not one, because the
  transcript names it in its `link` property, which is a string and no relation edge, so the item stays visible. The
  checkpoints the pipeline keeps in its `computed` (`create`, `prepare`, `diarize`, `asr`, which holds the text,
  `suggestSpeakers` and `eventRecommendation`) are left out while the app module is off, by a closed computed value
  hider (`transcriptionCheckpointsHider`, registered like the one of the Journal days below), so they are gone from
  every read that runs the hiders and from the item that `POST /api/files` answers when identical bytes already have a
  Files item. The stored value is not changed, a read without a reader (the pipeline's own) still sees it, and
  switching the app module on gives the checkpoints back. The custom routes of the signed-in person decide
  before they read or write a row: while the app module is off they answer 404 `not_found`, with the message and
  details the route gives for an id that does not exist, for every id (`GET /api/transcripts`, `GET` and
  `DELETE /api/transcripts/:id`, the speaker, speaker-candidate and action-item routes under `/api/transcripts/:id/`,
  `POST /api/transcriptions/:id/rerun`, and `GET /api/events/:id/transcript-action-items`, which says the Event is not
  found), and `POST /api/transcriptions` and `POST /api/recordings` (the upload of a recording, refused before its body
  is read) are refused with 403 `app_module_disabled`, as every requested write to a closed database is.
  `GET /api/transcript-summaries` counts no transcript, so every id it is asked for has zero.
  These routes take the switch row `FOR SHARE` in their own transaction, so a `PATCH /api/app-modules` that disables
  the app module waits for one that passed; the summaries read it without a lock, like the listings. The upload of a
  recording streams its body between two transactions, so it checks the switch twice: in the preflight transaction that
  refuses before the body is read, and again as the first statement of the transaction that stores the item and queues
  the jobs, which is the one a `PATCH` waits for and which a `PATCH` that committed during the body fails, rolling the
  item and the bytes back. The agent tools
  `transcript.get` and `transcript.segment.get` answer as for a transcript that does not exist, before they read the
  transcript or the run's grants. While Transcripts is on, the routes still leave out what another disabled app module
  hides: the system project of a closed Books, Movies or Recipes is no project of a transcript (`context.project`, the
  sources of its links, the `projectId` filter of the list), a source file only that app module links to has no
  playback, and `POST /api/transcriptions` answers 404 for it as for an id that names nothing. The calendar
  timeline and the Journal day leave the transcript of an Event out (_Calendar timeline_ above). The related
  collections (`GET /api/items/:id/related`) list no Transcripts collection: the database is one the person may not
  read, and for such a reader `listRelatedWithClient` neither counts its route in `relatedRoutes.ts` nor ranks its key
  in the declared related order. The work the app module would start on its own does not start while it is off, and
  work that already started finishes: the Files transcription trigger and the requeue sweep enqueue nothing
  (`isTranscriptsAppModuleClosed`, read without a lock, as the heartbeat paths read the switch), the Inbox tick writes
  no recording card, the write hook of the speaker suggestion queues no `transcriptSpeakerSuggestion` job for a change
  of an Event's participants (the `people` edge is written all the same, since Events and People are open databases),
  and a job queued or running is neither cancelled nor refused, so the transcript it stores is hidden until the app
  module is on
  ([Transcription and recordings](domain-calendar-tasks-and-media.md#transcription-and-recordings)).
- **Last contact** (`people/lastContact.ts`). A person's stored `lastContact` counts the transcripts the person speaks
  in only while the `transcripts` app module is on: the statement that reads a person's sources leaves out a source
  whose database a disabled app module owns, reading the switch without a lock. The value is stored, so it changes when
  a job has recomputed it, not in the transaction of the `PATCH`. A changed `transcripts` value makes `setAppModules`
  queue, in its own transaction, one `peopleLastContactTranscriptsRecompute` job for the tenant (job key
  `people-last-contact-transcripts:<tenantId>`, on the tenant's `people-last-contact` lane, which the per-person
  recomputes share). The job lists every person with a relation edge to a transcript (a trashed transcript counts) and
  every trashed person that holds a stored value (the edge may be gone while the person was in the trash), and
  recomputes each in its own transaction through `recomputePersonLastContact`, which outside the sync of a shared
  project's copy is the one writer of `lastContact`, and which
  writes only when the value changes and leaves the person's `version` and `updated_at`, live or trashed, since the
  value is derived and no edit: a client's `ifVersion` and the undo of a card that created the person stay valid. The
  hooks, the invalidation and the realtime frame of a live person's write are those of any item update. The recompute a
  write queues leaves a trashed person as it is, because the choke point's item update refuses a trashed row; the job's
  recompute (`includeTrashedPerson`) writes it with `setTrashedItemProperty`, so the Trash list (`GET /api/trash/items`
  lists a trashed person's properties) never shows the date of a recording the switch hides. Each recompute reads the
  switch when it runs, so changes made in a row collapse onto the one pending job and the last one decides; a switch
  change that happens while the job runs queues another. A rolled-back change queues nothing. The write hooks of a
  transcript queue the recompute of its speakers whether or not the app module is on; while it is off, that recompute
  ignores the transcript.
  A person with a copy in a shared project keeps the stored date when a recompute derives an older one or none, since
  the events and transcripts that moved there are no longer read. The recompute of the app module switch above does not
  keep it, so that the date of a hidden recording is taken away.
- **Inbox** (`inbox/proposalClosedTargets.ts`). The Inbox types and the pending proposal cards that target a closed
  database are left out of what the person sees and of what an agent reads or is told, and an action on such a card is
  refused with 403 `app_module_disabled`. While Transcripts is off that includes the recording cards and the Event and
  speaker cards of a transcript
  ([Inbox](domain-mail-and-inbox.md#proposals-and-types-of-a-disabled-app-module)). The stored cards are not changed.
- **Semp references** (`appModules/appModuleHiddenItems.ts`). A message the person sent to Semp stores refs. An `item`,
  `block` or `transcriptSegment` ref whose item a disabled app module hides is omitted: the item lies in a closed
  database, hangs under an item of one or under a satellite (a Pages subpage, or an item of an inline database that such
  an item owns, at any depth, trashed or live; the page operations refuse "the pages below" a satellite the same way),
  is a satellite, or is a proposal card that targets a closed database (`listClosedProposalIds`: the databases its
  stored envelope writes to, and the Transcripts database for a recording card and a card of a transcript), which lies
  in the open Processing proposals database and is told to nobody while its app module is off
  (`listAppModuleHiddenItemIds`).
  `readSempRefContext` answers `null` for it, as for an item that does not exist, before it reads anything of the
  item, so neither a wake's refs nor the replay of an earlier turn's history gives the agent a title, a property or a
  block of it. What a visible item names is left out the same way, whoever the reader is: the relation targets that
  `relatedNames` lists (for an `item`, `taskTrace` or `taskOccurrence` ref) and the Inbox items and cards that
  `inboxRelatedItems` hands over skip every hidden item, and an omitted target leaves no `{ id, hidden: true }` entry.
  `openTurnReadAllowances` inserts no per-turn allowance for a hidden item. `listSempThreadMessages`, which serves the
  messages a client receives, leaves two things out for it: `resolveSempHistoryContexts` the ref in the served
  `context`, and `resolveSempHistoryChanges` the change card in the served `changes` (a card names its item and
  resolves its current title and values), so a message whose cards are all hidden is served without `changes`. The
  stored `semp_messages.context` and `changes` and the run events are not changed, so everything is read and served
  again once the app module is on. The text of messages, the steps of a reply, run events, checkpoints and thread titles
  stays as it was written, and so do `agentRun` refs. The read of one ref holds the tenant's switches `FOR SHARE` until
  its transaction ends, so a `PATCH /api/app-modules` that disables the app module waits for a read that found the item
  open; the relation targets, the allowances and the served history read the switches without a lock, as the listings
  do. So does the validation of the refs of a message being sent (`validateSempMessageRefs`), which decides first, for
  every `item`, `block` and `transcriptSegment` ref of the message at once, which of them the app module hides and
  refuses such a ref with the `validation_failed` of an id that names nothing, so the answer does not tell the person
  that the item exists and no ref to a hidden item is stored while the app module is off. A send that decided just
  before a `PATCH` switched the app module off stores a ref that every reader above omits, so nothing waits for it.
- **Journal days** (`appModules/closedComputedValues.ts`, `inbox/journalInboxClosedTargets.ts`). The `inboxItems` that
  a Journal day keeps in `computed` name, for an entry whose card is proposed, the item the card would write to
  (`proposalSummary`: its name and id), and for one that is confirmed, the item it wrote (`openTarget`: its id and
  database key, with `spaceId` for a card confirmed into a space, and `null` once the user is no member of it). Whoever is served the day gets both as `null` for an entry whose card targets a closed database or item
  (the rule that the Inbox list leaves a card out by, `listClosedProposalIds`); the entry itself, its text and its
  status stay, since they are the person's own capture. The stored `computed.inboxItems` is a cache derived from the
  cards and is not changed, so the values are served again once the app module is on. The hide is a registry
  (`registerClosedComputedValueHider`, registered in `domainWriteHooks.ts`) that `hideClosedRollupValues` runs after
  the rollup values, so it reaches every generic read that hides rollups (an item, a list or a query, for the person,
  an agent's project and an external `/mcp` client), and the Journal period read
  (`GET /api/journal/periods/:type/:period`, which serves the day's item) calls it itself. The transcription
  checkpoints of a Files item (_Transcripts_, above) are hidden by the same registry. A read without a reader, the
  compute of the day and the search index are not served this way: the search document of a day holds the text of its
  entries only, so it names no target. The reads take no lock, as the listings do.
- **Approval requests and their notifications** (`appModules/closedApprovalRequests.ts`). A request whose resource
  snapshot, operation input, heartbeat tool arguments or stored `database_ids` name an item, a database, a property, a
  view, a heartbeat or a rule that a disabled app module hides, pending or decided, is left out of the approval lists,
  page and queue, the Inbox's approval cards, every count (the pending count, the badge, the Inbox count, the Overview
  and the project's pending approvals), the pending approval of a chat thread, the counts and ids of the run that asked,
  and the Semp references to it; it answers as an unknown request by id and cannot be decided; its `approval_pending`
  notification is left out of the unread and resolved lists, answers as an unknown id and is not pushed
  (`notificationSourceClosedSql`). The request is not changed and shows again, decidable, once the app module is on
  (agents-approvals-and-ai.md, _Approval requests_). The decision takes the switches `FOR SHARE`; the other reads take
  no lock.
- **The origin of an item** (`GET /api/items/:id/origin`) answers as for a missing origin when the item is hidden and
  when the card that created it targets a closed database (the origin names that card), and lists no hidden sibling.
