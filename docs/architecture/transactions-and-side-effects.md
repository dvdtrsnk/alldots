# Transactions and side effects

How a write's transaction is opened, what may run inside it, what must wait for its commit, and how
concurrent writers are ordered. What may be written, and by whom, is in
[data-model-and-writes.md](data-model-and-writes.md). Paths are relative to the repository root;
`data/` means `backend/packages/data/src/`.

## withTransaction is the sole transaction opener

- `withTransaction(pool, fn, { isolation? })` (`data/db/pool.ts`) is the only way to open a
  transaction on a pooled client. No call site sends `BEGIN`/`COMMIT`/`ROLLBACK` itself, even when it
  registers no callback today: a store it calls may register one later.
- Default isolation is READ COMMITTED; `repeatable_read` and `serializable` are the only options.
  A new level is added to `withTransaction`, never as a raw `BEGIN` variant.
- Only `pool.ts` internals (the scoped single-statement `pool.query`) and the migration runner
  (`data/db/migrate.ts`) issue raw `BEGIN`.
- `withTransaction` owns the whole lifecycle:
  - sets the transaction-local `app.tenant_id` from the active tenant scope right after `BEGIN`;
  - runs `fn` under an invocation-scoped `TransactionOwner`, and when it has returned the work registered with
    `runAtBodyEndOnce`, which may write like `fn`;
  - flushes registered search-lane jobs, then `COMMIT`s, then fires after-commit callbacks;
  - on any failure discards callbacks, rolls back and rethrows the original error; a connection
    whose `ROLLBACK` failed is destroyed, never returned to the pool.
- `withClient` is the non-transactional sibling for a few related statements on one connection.

### Managed transaction ownership

- `requireManagedTransaction(client)` asserts that `client` belongs to the currently active
  `withTransaction` invocation. Protected writes (value-link relation writes, rollup dependency
  writes, guarded derived-relation creation, approval projections, keyed callbacks) require it and
  fail closed on an unmanaged client.
- `markManagedTransactionRollbackOnly(client, error)` marks the invocation rollback-only. Before
  `COMMIT`, `withTransaction` rethrows the first recorded failure instead of committing, so a caller
  that catches a busy/refusal error cannot commit earlier work. The mark survives savepoint rollback.
- An escaping error from `fn` stays primary; cleanup failures never replace it.

### Transaction-local state

- `TransactionLocal` (`data/db/pool.ts`) holds a module's state for one `withTransaction` invocation,
  keyed on the invocation itself, so nothing in it outlives the transaction or reaches another one.
  A savepoint rollback does not reset it; it may only hold facts that stay safe after one. The item
  store counts each transaction's property writes per item in it, so a create or update whose hooks
  wrote the same item again re-reads the row and answers with its current `version`.

### Savepoints

- `withSavepoint(client, fn)` runs one step of the active managed transaction between `SAVEPOINT`
  and `RELEASE`. When `fn` throws, the step's writes are rolled back and everything it queued
  (after-commit callbacks, keyed slots, search-lane jobs) is discarded; earlier work stays. The caller
  decides which errors are a refusal of the step and rethrows the rest.

## Side effects follow the commit

- An effect that announces a write (`NOTIFY`, realtime invalidation via `notifyInvalidation`, push,
  any delivery to the outside) is registered with `runAfterCommit(client, callback)` and runs only
  after `COMMIT` succeeded. On rollback it is discarded.
- `runAfterCommit` is internal to `@alldots/data`; it is not exported from the package root.
- A callback is synchronous. One that throws is logged and the rest still run; the committed caller
  never sees the failure. An effect whose delivery matters must report its own failure, or be a
  queue job instead.
- `runAfterCommitKeyed(client, namespace, key, callback)` reserves one slot per key in the callback
  sequence; a later registration with the same key replaces the callback (first position, last
  payload). Relation invalidations use it to emit one event per item/property key.
- A change below a project is announced to the project's ancestors by keyed relation invalidations of a namespace of
  their own (`projects/projectTreeInvalidation.ts`), queued by the edge-changed, item delete and item restore hooks and
  sent after commit, never for a write that rolls back or that the tree guard refuses. They read the ancestors in the
  write's transaction, under the tree lock in shared mode (a move holds it exclusively, so it waits for these writers to
  commit and they wait for it), and write no ancestor row (*The project tree* in [data-model-and-writes.md](data-model-and-writes.md#the-project-tree)).
- Realtime relation messages stay under the `NOTIFY` payload limit
  (`backend/packages/realtime/src/pgNotifyPublisher.ts`): above 7000 serialized bytes `propertyKey`
  becomes `null`, which tells consumers to refetch all links of the item. A publication problem never
  rolls back a write.

### Work that must be durable

- Work that must be retried, awaited or survive a restart is a queue job enqueued **inside** the
  write's transaction (`enqueueJob(client, ...)`, `backend/packages/queue/src/index.ts`), so it
  commits or vanishes with the data it describes. Rollup recomputes, heartbeat fires and
  page-title-mirror jobs are enqueued this way.
- Search-index jobs are registered with `registerSearchJob(client, job)` and added at the pre-commit
  flush, grouped by job key in deterministic order under the tenant's search-flush advisory lock.
- `runBeforeCommitOnce(client, key, flush)` registers one pre-commit flush per key for the active managed
  transaction; the flushes run in registration order after the search-lane flush and right before `COMMIT`, a
  failing one rolls the transaction back, and a savepoint rollback does not withdraw one. Registration closes when
  the body returns. A flush takes its locks last, after every lock of the body. The mail thread change stamp is the
  one flush (`mail/mailThreadChanges.ts`, see `domain-mail-and-inbox.md`, Thread list changes).
- Blob bytes are deleted after commit, best-effort, for the storage keys the committed transaction returned; a failure
  leaves unreachable bytes but never undoes the commit. Bytes written before a transaction are deleted when it fails,
  except when it is unknown whether the `COMMIT` went through: the transaction may be committed and its rows name
  them, so they stay, unreachable if it was not. An upload (`blobs/fileUploadStore.ts`), a saved mail attachment
  (`mail/mailAttachmentSave.ts`) and the mail sync (`mail/mailSyncPass.ts`) ask `isCommitOutcomeUnknown`
  (`db/pool.ts`). A library cover (`library/libraryMetadataJob.ts`, `library/libraryCoverCandidateRouteHandlers.ts`)
  and, in `alldots-transcribe`, the audio of a transcription (`transcriptionTask.ts`) and the images of an Inbox
  attachment (`inboxAttachmentMetadata.ts`) go by whether the transaction's body had written the rows that name them:
  a failure after that is the commit's. The speech of a Semp message (`sempSpeechHandler.ts`) is deleted only after
  another transaction found no row that names it, and stays when that question fails too. The archive of a tenant
  export is deleted either way.

### Guards and idempotency

- A guard that decides whether to write runs before the write.
- An idempotency check reads inside the transaction it protects (`insertItemWithReplay` reserves
  the key and checks for a live replay in the write transaction).
- A replay returns the stored result and runs no hooks, transforms, heartbeats or invalidations.
- A route that is not idempotent by its own state honours an optional `Idempotency-Key` header through
  `withIdempotentTransaction` (`idempotency/idempotentTransaction.ts`). It opens the write's transaction, takes an
  advisory lock per (tenant, user, key, route) and either replays the stored first response or runs the write and
  stores its response (status <400) in the same transaction (`idempotency/idempotentResponsesStore.ts`, the only
  writer of `idempotent_responses`). A stored response lives 24 hours; the same key with a different request hash is
  a 400; no header runs the write as before. Each route stores a zod-checked codec of its result, never a cast.
- Routes using it: the card actions, the Inbox type change among them (see
  [agents-approvals-and-ai.md](agents-approvals-and-ai.md)), task recurrence skip, event series split, the page
  operations `createSubpage` and `duplicate`, and the task made in a space from a linked mail thread, whose response is
  stored in the space with the task. Routes whose repeat already changes nothing (series end, restore from trash,
  approval-request answers, a transcript action item's task) do not use it.
- An operation that writes in two tenants cannot hold the key's lock from the lookup to the write. The confirmation of a card into
  a space reads the stored answer first, in a transaction of its own (`findIdempotentAnswer`), before the card changes or
  the space is entered, and stores its answer with the last transaction, the personal one that writes the results; its
  reopen reads it in the transaction that finds the card to be in a space and stores its answer the same way. A refusal
  stores none. Two requests with one key that run at the same time are kept apart by the card and its attempt, not by the
  key: the items are created once under reservations of the attempt.

## Non-transactional calls

### Staleness-checked brackets

No transaction is held open across a provider call, AI gateway call, HTTP request or other
non-transactional work. Such work is bracketed:

1. **Read transaction** (typically `repeatable_read`) captures one consistent snapshot of the inputs
   plus the identity/state needed to detect change (row owner and `updatedAt`, derived values as exact
   strings).
2. **External call** outside any transaction; a failure writes nothing.
3. **Write transaction** reloads and re-derives the same values and requires an exact match before
   writing. A mismatch throws a distinct retryable error per stale input and writes nothing; the
   caller retries the whole sequence.

Reference implementation: project agent guidance drift
(`backend/packages/application/src/projectAgentGuidance/`, `GuidanceChangedError`,
`GuidanceContextChangedError`).

- Transforms and hooks run inside the transaction and therefore must not call external services.
- Byte and native I/O (blob reads, image decode) runs outside database transactions. A transferred
  blob stream has exactly one owner that settles it with `settleBlobReadStream`
  (`backend/packages/shared/src/settleBlobReadStream.ts`); a cleanup failure is fatal to the
  operation, unlike an ordinary unreadable-content outcome.

### Provider write-backs (desired/current state)

- Provider-backed user state that must converge (mail flags) stores the desired value in the same
  transaction as the item write and the last provider-confirmed value separately
  (`mail_message_flag_sync_state`, `data/mail/mailMessageFlagSyncStore.ts`).
- The declared sync owner lists rows where desired ≠ current, performs every provider write, and sets
  current only after all succeed. Provider observations update current but never overwrite a
  differing desired value. The gap is the durable retry queue.
- Account calendar Events record a user's or agent's change as a pending row of
  `calendar_event_push_state` (a revision every change raises) in the Event write's transaction, which
  holds the Event's row lock, and queue `calendarEventPush` in the same transaction
  (`data/calendar/sync/eventPushHooks.ts`). One job runs per Event at a time, under the lease its first
  transaction takes on the push's row. The job calls the provider with no transaction open and
  stores each result in its own transaction under the account's calendar sync guard, the Event's
  account calendar `FOR SHARE` and its row; it sets the status only while the revision it pushed is
  still current. A sync pass leaves an Event with a pending push unwritten (checked under the Event's
  row lock) and re-queues the push, which merges the provider's change per field against the last
  base, the provider winning a field changed on both sides
  (`data/calendar/sync/eventPushJob.ts`). A refused write of one day of a series stays pending until an applied pass
  stored the series: the transaction that counts the attempt queues that pass, and the pass's final transaction queues
  the push.
- A change of a bound space Event's pushed properties records its intent in `bound_event_push_state` in the write's
  transaction and queues `calendarBoundEventPush` (`data/calendar/sync/boundEventPushHooks.ts`). The job runs in the
  space, calls the provider with no transaction open, and stores the result in the binding member's tenant and then
  the status in the space, one transaction per scope in sequence, so a retry after a failure between them finishes the
  bookkeeping without a second provider write (`data/calendar/sync/boundEventPushJob.ts`). The push of one day of a
  series the provider has no exception of stores in both tenants after the provider's write, one transaction each: the
  state of a new exception in the member's tenant before its mark on the space item, and an excluded day on the space
  series before the snapshot in the member's tenant (`data/calendar/sync/boundEventDayPush.ts`). What a sync, a push
  or a move writes of a version of a member's copy into the space ends, in the same transaction, with a record of that version
  (`bound_event_sync_records`), but for the cancellation of a whole Event, and the member's transaction after it renews the nonce by which the record is known. So
  the run after one that stopped in between tells what the space has already, and writes the notification the other did
  not (`data/calendar/sync/boundEventSyncRecord.ts`). A pass that reads new exceptions stores their states in one
  transaction of the member's tenant before the first of them is offered to a space. A sync pass of a bound
  member does not write over a pending intent of the Event's active source binding (checked under the Event's row lock):
  the source's pass records the intent as a new revision, which keeps the count of its failed attempts, and queues the
  push, which merges the provider's change in, the pass of an observer that may write stores its state and queues it.
  There are two exceptions. A
  pass that decides that the source's member cancelled the Event (no push does; until then the deletion is held and the
  intents wait): the transaction that cancels it marks the intent and queues its push, and the change is told in the
  member's transaction that deletes the states, by the pass or, when that ended before, by the push or the next pass.
  And a pass that moves the source to the member's other copy: the transaction of the space that
  moves it reads both copies' states in a short transaction of the member's tenant that waits for no lock, writes what
  the member changed, merged with the intents that wait, and records these under the new binding with their pushes. When
  an Event rule refuses values of that copy, or the Event is in the trash, the transaction rolls back, short
  transactions of the member's tenant leave
  those versions to the merge of a later push, and the move is made again without them. It
  holds the new binding's row, for which the step that stores an observer's change waits, and which then stores nothing
  and leaves the change to the next pass (`data/calendar/sync/boundEventMove.ts`). With no intent pending, the source's
  pass reads the stored state of the event again while it holds the Event's row, in a short transaction of the member's
  tenant that waits for no lock, and writes nothing when a push stored another version since the pass was prepared. The push writes its own merge only while its revision is current. Every
  applied pass queues again the intents that waited for the member's account or for the pass itself, but for those of an
  Event whose copy has its deletion held, other than the trash of the whole Event. In the same transaction it notes that it was applied on each waiting day of a
  series that waited since before the pass read the calendars and whose series has no pending intent of its own. Two
  kinds of push wait for the pass itself. The push of a day of a series whose write the provider refused, or whose
  exception a pass may still bring or settle, counts the attempt in the space and then queues the pass in the member's
  tenant. A push that waits for a pass to tell what became of its deleted remote event
  (`domain-calendar-tasks-and-media.md`, *Writing a bound Event through*, says which do) first records that in the
  space, then marks the state in the member's tenant, which queues the passes of the member's accounts when the mark is
  new (`data/calendar/sync/boundEventSync.ts`, `data/calendar/sync/boundEventPass.ts`).

## Exactly-once approved operations

The approval flow itself is in [agents-approvals-and-ai.md](agents-approvals-and-ai.md); the
transactional contract is:

- `computeDestructiveResourceProjection` (`data/chokePoint/destructiveProjection.ts`) runs the same
  checks as the direct mutation and hashes a projection of the resource. The snapshot is stored on
  `approval_requests` when the request is created and recomputed at execution; a mismatch
  terminalizes the request as `conflict`.
- `execution_status` (`queued → succeeded | conflict`) is separate from the human decision.
  `replayApprovedGenericOperation` (`backend/packages/application/src/genericOperationGateway.ts`)
  locks the request, returns a terminal result unchanged on redelivery, and commits the mutation and
  the terminal status together.
- Direct and approved executions call the same `*WithClient` mutation; there is never a second
  implementation.
- An approval projection that must hold related state (item patch → its database row) reserves it
  with `FOR SHARE NOWAIT`, re-reads under the reservation, and holds it through the mutation;
  contention is the transient `ApprovalResourceBusyError`.

## Locking conventions

### General rules

- Writers run at READ COMMITTED. Protected paths that rely on fresh statement snapshots check the
  actual `transaction_isolation` and refuse anything else (`databaseRowLocks.ts`,
  `derivedValueAdmission.ts` → `ConflictError` `unsupported_isolation`); they never change it.
- Row locks are taken with typed helpers in the owning store (`itemsStore.lockItemById`,
  `lockTrashedItemBefore`, `lockItemTrashEpoch`, `databaseRowLocks.ts`, `lockLiveItem`).
- A writer locks an `items` row `FOR NO KEY UPDATE`, never `FOR UPDATE`, so the `FOR KEY SHARE` every
  foreign key to the item takes at commit for a dependent row written in the transaction (an edge, a view
  membership, ...) does not wait on it. Only a statement that deletes the item, and `lockTrashedItemBefore` ahead of the
  purge's delete, takes `FOR UPDATE`. Wherever these documents say an item is locked `FOR UPDATE`,
  that is this `FOR NO KEY UPDATE`; both conflict with each other and with `FOR SHARE` alike.
- Several rows of the same kind are locked in one statement, in id order, before the first of them
  is written.
- A predicate that decides whether to lock belongs in the locking statement itself (re-evaluated
  against the latest committed row), not in an earlier read.
- No lock is held across external work; no hook waits on a provider.
- Work that no member asked for and that writes content of a space (a job, a heartbeat, a system task that fans out
  over tenants) runs inside `runMemberlessContentWork`. Its transaction first takes the space's `tenants` row
  `FOR SHARE` and needs it `active`, so a move of the space waits for it and no new one starts.
- A deadlock (`40P01`) or serialization failure (`40001`) is never mapped to a domain error inside the
  data layer. Inside `retryingTransientConflicts` (`data/db/pool.ts`), a READ COMMITTED
  `withTransaction` that fails with one is rolled back and its body run again in a fresh transaction,
  at most `TRANSIENT_CONFLICT_ATTEMPTS` (3) attempts; then the original error propagates. A
  transaction opened inside a body being retried is not retried on its own. Transactions with an
  explicit isolation level are never retried: their callers handle the conflict (the Inbox tick's
  own retry, the guidance routes' 409). The HTTP adapter runs every handler in this scope, as do the `/mcp` tool
  calls and the page insert and replace listeners. Other code opts in around its own transaction, as the calendar
  sync, the closing of a failed run in the agent processes and the startup repair do; a data-layer call that nobody
  wrapped still shows its caller the deadlock.
- A transaction body is therefore safe to re-run: it does no external work and keeps no state
  across attempts other than what it returns.

### Busy refusals

Paths that cannot impose a global order use nonblocking admission instead of waiting:

- Value-link relation writes (`data/chokePoint/valueLinkRelationAdmission.ts`): nonblocking hook
  locks, `pg_try_advisory_xact_lock` on the relation definition, `FOR UPDATE NOWAIT` on the edge, then
  a transaction-local `lock_timeout` of `1ms` (restored afterwards) around the authoritative
  `FOR SHARE NOWAIT` link check and the mutation. Contention is 409 `value_link_busy`.
- Guarded manual relation creation (`derivedValueAdmission.ts`): try-locks the relation definitions,
  `NOWAIT` row reservations, then a fresh statement assesses the graph. Contention is
  `ConflictError` `resource_busy`.
- Only an actual `pg.DatabaseError` with SQLSTATE `55P03` (or a false try-lock) is mapped to busy;
  every busy marks the invocation rollback-only.

### Mandatory lock orders

A change to any of these paths must keep the order:

- **Item update:** select/multi-select property rows the patch names (`FOR SHARE`, id order, user and
  agent writers only; the same on create) → module pre-lock hooks (e.g. the Calendars default-mark
  advisory lock) → item row → value-link rows.
- **Select option removal:** property row (`FOR UPDATE`) → every item holding the key, live and
  trashed (`FOR NO KEY UPDATE`, id order, one statement) → each live item's update path.
- **Value-link item write:** item row before any link row; required link keys checked in sorted order.
- **User/agent edge write on a link rule's via relation:** edge row → rule target item rows
  (`linkRuleEdgeLockHook`, before-link-break hook) → value-link rows (`project` → `people` →
  `company` for one item).
- **Rollup dependency vs. source archive:** `upsertRollupDependency` takes `FOR SHARE` on the source
  `databases` row; archive/restore's `UPDATE` of that row waits, then scans dependencies in a new
  statement.
- **Approval item patch:** database row (`FOR SHARE NOWAIT`) → item row (`NOWAIT`) → for a patch that names
  `recurrence`, with a wait: in a space the stored occurrences of the series when it closes the current task (id order)
  → the `task_recurrence` row → the same occurrences again. A completion takes its locks behind the item row in the same
  order.
- **Pages:** host row → subpage rows (id order) → host document. The page title mirror, `page.rename`,
  `page.duplicate`, `page.createSubpage`, `page.replace` and host/page trash follow it. The mirror
  job locks only children whose `parentItemId` is its host.
- **Page documents:** `loadDocWithClient` and `mutateDocWithClient` lock the document's stored rows
  `FOR UPDATE`; a document is locked after the rows that precede it above.
- **Trash cascade:** root row (`lockItemById`) → cascade rows → per-row hooks.
- **Project tree edge write:** the caller's item row (`relation.set` only) → the relation definition's cardinality
  lock → the tenant's projects-tree lock → the edge rows. A delete takes the same locks before it deletes the row.
- **Project announcements:** the write's own locks (item rows, the cardinality lock of a content edge's definition) → the
  tenant's projects-tree lock in shared mode → the read of the ancestors, held to `COMMIT`. A writer of a content edge
  to a project, a trash and a restore of a project take it; a tree edge write holds it exclusively already. A writer
  that holds it shared and then writes a tree edge asks for the exclusive lock behind the definition's lock and can
  deadlock with a move; Postgres fails one (`40P01`) and an API write retries it.
- **Pre-commit:** every lock of the transaction body → the search-flush advisory lock → the tenant's
  `mail_thread_change_counters` row → its `mail_thread_changes` rows. The counter row is held from the flush to
  `COMMIT` and only ever waited for by a transaction that already finished its body, so it closes no cycle.
- **Project move** (`data/projectTransfer/shareMove.ts`), one transaction over two tenants with a `lock_timeout` of 5 s: the
  transfer's row → the owner's account and membership → the tenant purge advisory lock → the sync guards of the calendar
  accounts whose Events move (id order, 2 s each) → the Inbox cards that name an item
  of the project (id order, before the items as a confirm locks them) → the columns of its inline databases (before the
  items, as a write of a select value locks them) → the item rows (`FOR UPDATE`, since the move deletes them; id order,
  one statement) → the inline `databases` rows (id order) → the task tree lock and then the projects-tree lock, both
  shared → the items' edges (`FOR UPDATE`, id order: a removal of an edge locks neither end) → the project's content and
  the cards read again, which have to be what was locked → the pages' `doc_snapshots` rows, then their `docs` rows, as
  document writers lock them → the dependents, children before parents. Everything is written in the space after that, the edges last, because their cardinality
  locks are held to the commit. No search-lane work is registered in it, so it takes no search-flush lock. A lock that
  is not given in time rolls the move back, and the job repeats it. A writer that waited for a row of the project finds
  none afterwards, or fails at its commit with `23503`.
- **Project return** (`data/projectTransfer/returnMove.ts`), one transaction over two tenants with a `lock_timeout` of
  5 s: the transfer's row → the owner's account → the space's `tenants` row `FOR NO KEY UPDATE` → every membership of the space `FOR UPDATE`,
  in `user_id` order, which waits for the running transactions of members and, with the tenant row, for work without a
  member → the tenant purge advisory lock of the space → the space's rows, deleted children before parents. Then in
  the owner's tenant the originals and the other rows that receive something, then the edges, because the cardinality
  trigger locks each relation definition of the owner until the commit, and then the sync guards of the calendar accounts
  that Events return to, each waited for 2 s at most.
- **Permanent purge:** tenant purge advisory lock → module purge pre-lock hooks (an occurrence item's
  series row, for one) → item row (`lockTrashedItemBefore`) → its dependents. A transaction that locks
  item rows before it purges takes the advisory lock first (`lockTrashPurge`).
- **Archived database purge:** `FOR NO KEY UPDATE` on the database row first in every deleting
  transaction.
- **Relation property vs. target database delete:** `createRelationPropertyWithClient` reads the
  target `databases` row `FOR KEY SHARE` and holds it to commit; a purge deleting that database
  (`deleteDatabaseWithItems`) either waits for the relation's commit or, having deleted the row first,
  makes the read wait and then miss it (`validation_failed`). This orders the two; it does not remove
  the relation: when the creation commits first, the purge has already listed (or, for an inline
  database of a purged item, never lists) the dependent schema, so the new relation property keeps
  naming the deleted database. That was already so with partitions.

### Advisory locks

| Key | Held by |
|---|---|
| `hashtextextended(relation_definition_id::text, 0)` | relation cardinality trigger on every edge insert; the project tree guard (`projects/projectTreeGuard.ts`), blocking, on every write and delete of a tree edge and on the proposal pre-checks of one; try-locked by protected relation admissions |
| `projects-tree:<tenant uuid>` | exclusive: every write of an edge of the project tree (`projects/projectTreeGuard.ts`), after the relation definition's lock above, to the end of the transaction; the start of a project's share (`projectTransfer/startProjectShare.ts`), after the lock of the user's account; the start of the move of a single item, in the tenant it leaves, and the check that refuses a change of its project while it waits to cross (`projectTransfer/moveItemToProject.ts`). Shared: the ancestor announcements of a content edge to a project and of the trash or restore of a project (`projects/projectTreeInvalidation.ts`), and the move of a shared project, to the end of the transaction. Tenant from `app_tenant_default()` only |
| `trash-purge:v1:<tenant uuid>` | `lockTrashPurge`: `purgeExpiredTrashSubtree`, from entry to end of transaction, and the personal transactions of a pairing, before any row, since it purges personal Events, the move of a shared project, before any row of the tenant, and the transactions of a space that write kept mail, after the membership and before the mail-thread guard and the source rows; tenant from `app_tenant_default()` only |
| `pages-database:<tenant>` | first creation of the hidden Pages database |
| search-flush class + tenant hash | pre-commit search-lane flush |
| `calendars-default:<tenant>` | every writer of the Calendars default mark, before the calendar rows (`data/calendar/calendarRowHooks.ts`; `calendarItemUpdatePreLockHook` when a patch names `isDefault`) |
| `space-event-uid:<space uuid>:<iCalendar UID>` | the space transaction of the return of a cancelled Event for the Event's UID and its copy's, in order (`data/calendar/sync/boundEventReturn.ts`); after the membership and before the binding rows and any item. To the end of the transaction |
| `inboxSpaceConfirm:<attempt uuid>` | the space transaction that creates the items of an Inbox card confirmed into the space, after the membership and before any item (`data/inbox/spaceConfirmItems.ts`). To the end of the transaction |
| `alldots_password_reset_request:<user uuid>` | `requestPasswordReset`, after the tenant binding lock and before the recent-token count |

- Locks that guard a write are transaction-scoped (`pg_advisory_xact_lock`). Session-scoped
  try-locks are used only as single-runner guards for long jobs (tenant purge, module data
  migration, speech synthesis) and are released by their owner.

### DDL locks

- The choke point runs no DDL: creating or deleting a database writes rows only, so database writes of
  different tenants never wait on each other's locks.
- A schema change that must drain concurrent validating writers takes an explicit table lock with a
  bounded `SET LOCAL lock_timeout`, once, and fails rather than waits indefinitely.

## Chunked background sweeps

- A sweep over an unbounded set runs in keyset-paginated pages, each its own `withTransaction`:
  `WHERE <due predicate> AND id > $afterId ORDER BY id LIMIT <chunk> FOR UPDATE SKIP LOCKED`.
- The due predicate, not the cursor, prevents re-processing: a processed row leaves the predicate in
  its own committed page; a skipped locked row is picked up later.
- Each run is capped (heartbeats: `SWEEP_CHUNK_SIZE` = 100 in `data/scheduler/schedulerStore.ts`,
  per-tenant chunk cap in `data/scheduler/sweep.ts`); the rest waits for the next tick.
- Times are taken from the database (`now()` selected in the query), not the application clock.
- A failing page fails the task; committed pages stay committed. A sweep that needs whole-run
  atomicity must not use this pattern.
- System work fans out per tenant; each tenant's work runs in that tenant's scope.

## Queue

- Jobs run on graphile-worker through `backend/packages/queue/src/index.ts`. `enqueueJob` wraps the
  payload in an envelope whose `traceId` and `tenantId` come only from the producer's scope, never
  from the payload.
- Each task has an affinity (`CORE_TASK_AFFINITY`: `api`, `agents`, `transcribe`) that decides
  which service runs it; the routing table travels as `queueAffinity` through choke-point options.
- Per-tenant serial lanes use `tenantLane(lane)` (`data/tenancy/tenantLane.ts`), `<lane>:<tenantId>`.
- Debounced and deduplicated work uses a `jobKey` (`replace` or `preserve_run_at`); `cancelJob`
  removes a keyed job transactionally.
- A handler is idempotent: redelivery and retry must be safe, either by a terminal state it checks
  under lock or by an operation that converges.
