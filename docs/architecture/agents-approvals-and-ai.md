# Agents, approvals and AI

Who an agent is, what it may read and write, how its writes become proposals and approval requests, how sensitive
data is kept from models and stored history, how model calls go through the AI gateway, and how Semp chat and voice
run. See also [data-model-and-writes.md](data-model-and-writes.md), [transactions-and-side-effects.md](transactions-and-side-effects.md),
[tenancy-and-security.md](tenancy-and-security.md), [edges-io-and-errors.md](edges-io-and-errors.md).

## Actors and agent identity

| Actor                                  | Carries                                 | Approval gate | Per-database grants                                                          |
| -------------------------------------- | --------------------------------------- | ------------- | ---------------------------------------------------------------------------- |
| REST user session                      | `userId`, `restSession`                 | never         | databases of disabled app modules closed; sensitivity and grants not checked |
| Agent run (AgentTool)                  | `userId`, `runId`, `agentProjectItemId` | yes           | yes, on the run's project                                                    |
| `/mcp` restricted run credential       | same as a run                           | yes           | yes, on the run's project                                                    |
| `/mcp` human token ("external client") | `userId`, `externalClient: true`        | no            | sensitive databases and databases of disabled app modules always refused     |
| System                                 | `SYSTEM_WRITER`                         | never         | not checked                                                                  |

- The writer of a choke-point write is a `WriterIdentity` (`backend/packages/data/src/chokePoint/writerKind.ts`).
  `agentProjectItemId` and `externalClient` are never set together. No input schema accepts any of these markers;
  only the composition roots set them (`restActor` for REST, `resolveActor` in
  `backend/services/alldots-api/src/mcp/mcpHandler.ts`, the AgentTool composition root).
- Every choke-point call that records or checks `ai_agent` ownership first calls `assertAuthenticatedAgentIdentity`
  (`backend/packages/data/src/chokePoint/authorization.ts`): an agent actor without `agentProjectItemId`, or whose id
  is not a live Projects item, is refused `403 owner_violation`. Any future column storing an agent identity is
  verified the same way, fresh on every mutating call: a foreign key to `items` accepts a trashed item and an item of
  any database, so it cannot do it.
- Writes of an `/mcp` client on a human token are recorded as `writerKind: 'agent'` without run ids, so agent audits
  include them.
- `humanWriterUserId` reaches item create/update hook contexts only for a `restSession` actor without
  `agentProjectItemId`. A `stdio` MCP server config (a host command) may be stored only when that human is an admin of
  the current tenant (`tenantAllowsStdio`, `backend/packages/data/src/mcp/stdioTransportPolicy.ts`,
  `mcpServerWriteHook.ts`); agents, `/mcp` clients and proposals never qualify, and proposal validation refuses
  `transport: "stdio"` outright, again at confirm. The spawn re-checks the policy.
- An agent or `/mcp` client (writer kind `agent`) cannot change the `connectionConfig` of an MCP server that has a
  stored credential, because the credential is sent to whatever URL the config holds at call time; only a person can.

## Agent writes are proposals

### The rule

- Agent code never writes user-owned domain state directly. It creates a proposal (a Processing proposals card) or an
  approval request; a person's confirm or approval performs the write in its own transaction. An agent calling a
  write endpoint or the data layer outside the paths below is a high-severity review finding.
- The only door for agent writes is `createGenericOperationGateway` (`backend/packages/application/src/genericOperationGateway.ts`)
  plus the module agent tools below. `alldots-agents` connects as `alldots_data` for that reason; direct SQL writes to
  choke-point tables are prohibited everywhere.
- Cancelling an agent turn never decides an approval request; a pending request stays pending.

### Closed list of direct agent writes

1. Generic operations whose `OPERATION_METADATA[op].requiresApproval` is `false`
   (`backend/packages/shared/src/genericOperations/capabilities.ts`), unless the write is flagged (below). The test for
   a new operation: a later write through the same catalog trivially undoes it. A hard delete, external side effect or
   send-once action is `requiresApproval: true`. Classification lives only in `capabilities.ts`.
2. An agent's own views and their curated membership (`chokePoint.createView`/`patchView`/`deleteView`/view items),
   restricted to the agent that created them via `views.creator_project_item_id`. No other resource inherits this.
3. A job's own diagnostic bookkeeping and the notifications describing what it observed (`agent_run_error`,
   `heartbeat_error`, guidance drift findings). It writes only tables it owns; it never edits guidance, permissions or
   other user-owned state.
4. `page.insert`: additive, blocks authored `ai_agent`.
5. Module agent tools classified `approval: "none"` (reads, writes through non-destructive generic operations, drafts
   nothing sends, the guarded `heartbeat.trigger` on the run's own project, and `project.agentRun.start`, which starts one
   run in a space the chat's person owns; what that run writes obeys this list in the space) (_Handing work to a space_).

### Destructive generic operations

`database.archive`, `property.delete`, `view.delete`, `item.delete`, `relation.delete`, `page.replace`,
`page.restoreVersion`, `page.mergeJournalDuplicates`, `page.convertToBlock`. An agent call with a run queues a pending
`approval_requests` row and returns `ApprovalRequiredError` (JSON-RPC `-32001` over `/mcp`). REST users execute them
directly. The approval risk label comes from `deriveApprovalRiskLevel`: a `destructive` op is `irreversible` unless its
metadata says `reversible`.

### Flagged agent writes (value-link breaks)

- A non-destructive agent write with a run is deferred when the choke point flags it inside its own transaction: the
  write rolls back and an approval request with a resource snapshot is created. User, system and human-token `/mcp`
  writes are never deferred.
- The one flagged case: a write that turns an `on` value link into a broken one (`item.patch` of a linked key with a
  different value, `relation.put` inserting an edge on a linked side, `relation.set` removing an edge on a linked side,
  `link.unlink` of an `on` link). Risk class `breaksLink`, description `approval.breaksLink`, lists `breaksLinks` and
  `endsInheritance` (`backend/packages/data/src/mcp/approvalBreaksLink.ts`, `chokePoint/valueLinkApproval.ts`). The
  choke point share-locks the `on` links it decided on.
- `item.create` with initial relations that would break a link cannot be deferred, so it is refused with
  `validation_failed`; the agent uses `relation.put`.
- The approved replay passes server-only `approvedRequestId` on the writer for that one mutation so the flag lets it
  through; it is not client input and does not propagate to nested writes. Hooks stay active.
- Value-link propagation runs at most five hops per initiating change (hop budget in an `AsyncLocalStorage` context,
  queue key `ruleKey + sourceItemId + hop`); hop six is dropped and logged.

### Module agent tools

- A manifest declares its tools through `moduleAgentTools` (`backend/packages/data/src/agentTools/moduleToolFactories.ts`),
  given the factories by name. The composer calls each one as `(pool, ruleKinds)`, and the registry hands it out
  untyped, so this is the only place where the compiler refuses a factory that expects another second argument. A
  variant of a tool that needs one is a function of its own that no manifest names.
- Every `ModuleAgentToolDescriptor` declares `approval: "none" | "always" | "unlessProjectPermitted"` and an optional
  `riskClass` from the closed `RISK_CLASSES` set (`unclassified`, `read`, `write`, `destructive`, `outbound`,
  `breaksLink`). Omission is a manifest validation error, never a safe default. Mode `none` admits only no class,
  `read` or `write`. A tool reaching several classes takes the strictest.
- `requiresApproval: true` is the switch that composes a tool as approval-gated: calling it creates a `moduleTool`
  approval request (payload `{ moduleToolName, args }`) instead of running the handler. An optional `snapshotExport`
  returns a JSON description of the source the call would change; its SHA-256 is stored and compared before the
  handler runs (`backend/packages/data/src/mcp/moduleToolApprovalRequest.ts`, `moduleToolApprovalExecution.ts`).
- `ModuleRegistry.getAgentToolDefinitions` / `resolveModuleAgentToolsForRun` omit gated tools unless the caller passes
  `includeApprovalGated` (agent sessions and the executor do).
- A module tool appears in a run only when the run's project holds its capability (below); an ungranted tool is
  absent, never listed-and-denied, and never produces an approval request.
- A module tool's validated returned error (`details.error: true`) reaches the model as an ordinary tool error
  (`isError: true` via pi `afterToolCall`); only thrown infrastructure failures abort the session.
- A tool that needs its own approval text supplies a description builder called inside the request transaction
  (`buildHeartbeatToolApprovalDescription`); it may refuse (rolling the request back) and shows what will be stored,
  bounded (rule ≤300, task ≤500 characters, with a cut marker, values as JSON strings).

### Mail send

Every send by an agent run or a run credential creates an `outbound` approval request
(`requestMailSendApproval`, `backend/packages/data/src/mail/mailSendApproval.ts`); no project property, including
`emailSendAutonomous`, lets mail leave without approval. A human session (REST or `/mcp` human token) sends directly.
The project set on a mail thread never takes part in a send decision.
The updated invitation of an Event is no such send (_Text of others_).

## Approval requests

### Execution: approved operations run exactly once

- `handleApprovalRequestExecuteTask` (`backend/packages/data/src/mcp/approvalRequestExecution.ts`) dispatches by kind.
- Generic operation: `ApprovedOperationExecutor` row-locks the request, recomputes the resource projection, compares it
  with the stored snapshot, performs the one mutation and writes the terminal state in the same transaction. Drift or
  an authorization refusal is a terminal `conflict` before mutation; a mutation-stage failure rolls back and leaves the
  request `queued` for the queue's retry. Before storing, and so handing to the model, it projects the item of
  `item.patch` and `item.delete` and the rows of a conflict for the project that asked. A conflict row is left out only
  when the project may not read its database; inherited sensitivity is not applied to it. The snapshot and its hash come
  from the stored rows.
- `mcpInvoke` and `moduleTool` (external work that cannot run in a transaction): claim
  (`claimApprovalRequestExecution` commits `executed_at`), call outside any transaction, then
  `recordApprovalRequestOutcome` guarded on `execution_status = 'queued'`, which returns `false` when the row is
  already terminal (callers must treat that as expected). A claim older than 10 minutes is settled to `conflict` with
  an "unknown outcome" marker by `settleStaleApprovalRequestClaim`; a younger one is retried. `mcpInvoke` forwards the
  request id as `_meta.idempotencyKey`. A failed module handler is a terminal `callFailed`, never retried; the module is
  re-resolved at execution (`toolUnavailable` when gone), and a changed snapshot ends as `conflict` (`sourceChanged`).
- Logged failures carry only class name and code, never the error object or message.
- Approval requests are not undoable through proposal undo; an executed action is reversed by a restore or a new change.

An approval of a chat's write in a shared project is a row of the person's own tenant with `acting_space_tenant_id`
(_A chat and shared projects_).

### Snapshots and reservations

- A request's `resource_snapshot` is `{ kind, resourceId, sha256 }` computed by `buildResourceSnapshot`; projections
  live with the resource owner (`chokePoint/destructiveProjection.ts`, `computePageRestoreProjection` in
  `docs/docPageRestore.ts`, page replace/convert projections). The preflight rehearses the operation's refusals; a
  refused call creates no request. A module states what its hooks would refuse of an `item.delete` or a
  `relation.delete` in an approval guard (`registerItemDeleteApprovalGuard`, `registerRelationEdgeDeleteApprovalGuard`),
  which the projection asks; a replay a guard refuses ends as `conflict`. Grants are checked in the projection at
  request time and again at replay.
- Projections reserve their inputs without waiting (`NOWAIT`, `tryLockRelationDefinition`); a held lock is
  `ApprovalResourceBusyError` (409 `approval_resource_busy`), which marks the transaction rollback-only and leaves an
  approved request queued for retry. Only genuine `55P03` / false try-lock map to busy. One projection waits: that of an
  item patch that names `recurrence` waits for the `task_recurrence` row and, in a space when the patch also closes the
  series' current task, before it for the stored occurrences (_Recurrence model_ in
  [domain-calendar-tasks-and-media.md](domain-calendar-tasks-and-media.md)). It takes them behind the item row in the
  order of the completion itself, and each wait ends at the latest with the pool's `statement_timeout`
  (`STATEMENT_TIMEOUT_MS` in `db/pool.ts`, 60 s): the call fails, and an approved request stays queued for retry.
- Lock orders that must be kept:
  - relation put/set: relation-definition advisory, property/definition/database rows `FOR SHARE NOWAIT`, endpoint
    item rows (stable order), source edges `FOR UPDATE NOWAIT`, then `on` links;
  - relation delete: what the edge-delete approval guards lock (for the `calendar` edge of a bound Event, the source
    member's membership row and the source binding `FOR SHARE`, both waited for), endpoint item rows (by database id,
    item id), then `on` links;
  - page restore replay: approval request row, `agent_run` row, document lock (`doc_snapshots` row).
- `item.patch` break-link snapshots cover the affected links and the linked properties' stored values, not the whole
  item, unless the owning module contributes its own patch snapshot.

### What a request shows

- Descriptions are localisable `{ key, params }` (`approval.*`, `backend/packages/data/src/mcp/approvalDescription.ts`)
  and never contain argument values. Notification bodies append "This can be undone later." only when the application
  itself can undo the action (generic `reversible`); an external MCP request always gets "Semp cannot undo this
  action."
- MCP argument values leave the server only in `GET /api/approval-requests/:id` read by the request's owner, for
  `mcpInvoke` only, produced by `toApprovalRequestArgumentValues` (`backend/packages/data/src/mcp/approvalRequestArguments.ts`):
  key-name redaction (`password`, `secret`, `token`, `apikey`, `api_key`, `authorization`, `cookie`, `credential`),
  depth 32, strings ≤2000 code units, JSON ≤16 KiB with whole entries dropped before containers are cut,
  `argumentsTruncated`. Lists, counts, `PATCH` answers, notifications, push and search are value-free. Widening this is
  a new decision.
- The `approval_pending` notification goes to the actor of the requesting run. A transfer of a space's ownership
  moves it with the run (_Agents of a space project_).

### Requests that name a disabled app module's data

- A request is closed while it names something a disabled app module hides (`approvalRequestClosedSql` in
  `appModules/closedApprovalRequests.ts`): the item of an `item_delete`, `item_patch`, `link_unlink`, `relation_put`,
  `relation_set`, `page_replace` or `page_convert` snapshot, the database of `database_archive`, the property of
  `property_delete`, the view of `view_delete`, and the ids of a generic operation's `canonicalInput` (`itemId`,
  `callerItemId`, `targetItemId`, `databaseId`, `propertyId`, `relationPropertyId`, `viewId`). An item counts when it
  lies in a closed database, under an item of one, is a satellite or lies under one (data-model-and-writes.md, _App
  modules_). The heartbeat write tools are read from their typed arguments: `heartbeat.create` names the project of
  the new heartbeat and, for an `onItemEvent` rule, the database it fires on; `heartbeat.update` and
  `heartbeat.setEnabled` name a heartbeat; `heartbeat.update` also names a rule. A project that owns a closed
  database, a heartbeat of one and a rule on a closed database close the request (`closedAppModuleHeartbeatSql` and
  `ruleNamesClosedDatabaseSql` in `scheduler/closedAppModuleHeartbeats.ts`, the rule the agents' heartbeat listings hide
  by). The person's reads use that same rule, which is stricter than the person's own heartbeat routes
  (`ClosedHeartbeatReader`): an `onItemEvent` heartbeat of another project that watches a closed database is still in
  that project's list, but a request that gives a heartbeat such a rule is closed, since it names the closed database.
  The request's own `description` is not read. A snapshot of another kind (a
  `relation_delete` edge, a `page_restore` document) is closed by the item ids of its operation's input, and a
  `journal_merge` period names none, so it is never closed. Neither is a request of an external `/mcp` tool, a module
  tool other than the heartbeat tools, or a mail send: their arguments are opaque to the gate.
- `insertPendingApprovalRequest`, the one place a request is inserted, stores the databases the request names in
  `approval_requests.database_ids`: the database of each item, property and view, the database it archives, and the
  database a relation property points into. They are read while what the request names exists, so a request stays
  closed after its approved operation deleted the property or the view, or after the item was purged. A request that
  was decided is closed the same way as a pending one.
- The person's reads of requests leave a closed one out as one that does not exist: the pending and the decided list,
  the page and the queue (`listApprovalRequestsQueue`, `listApprovalRequestsQueuePage`, so the Inbox's approval cards
  as well), every count (the pending count, the badge and `GET /api/badge-counts`, the project's pending approvals, the
  Inbox count and the Overview `inboxPending`, and the pending approval a chat thread shows in the thread list), the
  point read by id, the live step states, the run detail (`getAgentRunDetail` leaves it out of the counts and the
  `requestIds` of the run that asked) and a Semp reference to it (`readSempRefContext` answers `null`,
  `validateSempMessageRefs` refuses it like an id that names nothing, and the history leaves the reference out). The
  decision (`decideApprovalRequest` and `decideAndEnqueueApprovalRequest`) answers it as an unknown request, so it is
  neither approved nor rejected; it reads the app-module switches `FOR SHARE` first, so a `PATCH /api/app-modules` that
  disables the app module waits for a decision that passed and cannot be overtaken by it.
- The `approval_pending` notification of such a request is closed with it (`notificationSourceClosedSql`): it is not
  listed unread or resolved, not found by id, and the push job sends nothing and claims no delivery.
- What a run displays is not left out: the display status of a run (`deriveRunDisplayStatus`, in the run detail, the run
  list and the project's agent summary) is derived from every pending request of the run, so a run that asked for a
  decision does not read as done. It says that the run waits and names no request; no count or id beside it includes
  a closed one. The agent's own reads of its approval outcome (`getSempMessageTurn`) and the guard that refuses to
  regenerate a reply whose turn asked (`sempReplyWroteOrAsked`) read every request on purpose: gating them would let an
  agent turn run on, or a reply be regenerated, as if the request had not been made.
- Nothing is written: the request stays `pending`, keeps its snapshot and its notification, and is listed, counted,
  pushed and decidable once the app module is on. A switch that changes the value of an app module that owns a database
  refreshes the badge of the tenant's person (`setAppModules` queues the device badge job and announces `badgeCounts`),
  because the approvals it counts change. It queues no notification job: a push the job skipped while the app module was
  off is sent when the job runs again. The other reads take no lock, as the listings do.

## Grants and sensitive data

### Capabilities and MCP grants

- Capabilities (`CAPABILITY_IDS`) are properties of a run, computed per project by `generatePermissionManifest`
  (`backend/packages/data/src/manifest/permissionManifest.ts`). `core.page.read`/`core.page.write` are registered but
  never auto-granted and no operation requires them; page operations use the item capabilities.
- A non-core module capability is granted only when every database the module declares exists, is live, owned by the
  run's project and writable. Activation is never a grant.
- `project_mcp_grants` is granted by one writer: `setProjectMcpGrant` (`backend/packages/data/src/mcp/mcpGrantsAdminStore.ts`,
  off the package's public surface) reached only by `PATCH /api/projects/:projectItemId/mcp-grants/:mcpToolRegistrationId`.
  The return of a shared project restores the owner's parked grants (`bringGrants` in
  `projectTransfer/parts/agentReturn.ts`), and `resetMcpToolPermissions` of a space's ownership transfer switches grants
  off. In a space the
  route, the grant list, the reclassification and the sync are the owner's, over the space's own servers.
  Confirm routes, sync jobs, agent tools, `/mcp`, credentials and heartbeats never grant; an MCP card's project
  selection only pre-fills read-class tools on the client. A grant decides visibility, approval decides execution.
- `mcp_tool_registrations.risk_class`/`requires_approval` are owned by the annotation sync
  (`classifyMcpToolFromAnnotations`, `upsertClassifiedMcpToolRegistration`) while `classification_source =
'annotation'`, and by a person once a person sets either (`manual`; only the ownership transfer of a space returns a
  tool to `annotation`, as unclassified with approval). Mapping: `readOnlyHint` → `read`, no
  approval; else `destructiveHint` not explicitly false → `destructive`; else `openWorldHint` explicitly true →
  `outbound`; else `write`; no annotations → `unclassified` with approval.
- `display_label` is user-owned; `suggestMcpToolLabels` fills only `display_label IS NULL` (condition inside the
  `UPDATE`), only a complete `{cs, en}` pair, after a successful sync, never failing it.

### Per-database grants

- `agent_database_grants` (tenant, project item, database, access `none|read|write`) decides an agent project's access
  (`backend/packages/data/src/agentGrants/`). Defaults: a non-sensitive system database is always `write` (rows
  ignored); a sensitive database without a row is `none`; a user-created database without a row is `write`. Only
  `agentDatabaseGrantsAdminStore.ts` writes rows (user routes); a purged project's rows go through their foreign key
  (data-model-and-writes.md, _Storage_).
- A closed database, one owned by a disabled app module or an inline database that hangs under an item such a module
  hides (data-model-and-writes.md, _App modules_), is `none` for an agent project, for an external `/mcp` client and
  for the signed-in person, ahead of grants, defaults and the per-turn allowance: `databaseClosedSql` is the first
  branch of the access expression of every reader (`appModuleClosedSql`, the owner test alone, is only for a place
  that means the owner). For these readers it is omitted rather than hidden: on the guarded paths below no
  `{ id, hidden: true }` stands in for it and nothing says it exists. The refusal of an agent's or an external client's
  point check of an item, a relation or a page is the one an ungranted sensitive database gets, so it does not tell
  the two apart; the reads of a database, a property and a view are not that refusal, they answer `not_found` (the
  person's bullet and _Guarded paths_ below). An item or relation write the project or client requests against a
  closed database is the exception: the app-module write check (data-model-and-writes.md, _App modules_) runs ahead of
  the access check and answers 403 `app_module_disabled`, and the approval projection of `item.patch`, `relation.put`,
  `relation.set`, `item.delete`, `relation.delete` and `link.unlink` answers it too, before an approval request is
  stored. A database, property or view write is refused the same way, to all three requesters (see the person's bullet
  below), and the approval projection of `database.archive`, `property.delete` and `view.delete` answers it too.
- A satellite of a disabled app module, an item of an open database that exists only for it (the system project of a
  closed database, a Files or Inbox item whose live links all lead to items that lie in or under a closed database, a
  Pages subpage that hangs under what the module hides; data-model-and-writes.md, _App modules_), is hidden from all
  three readers in the listings and answers a point read as an item that does not exist. That answer follows the
  database's own access check, so grants and inherited sensitivity decide first: an agent project without `read` on
  Projects or Files gets the grant refusal, not the missing item. A write requested against one gets the same 403
  `app_module_disabled` as a write to a closed database, and that one runs ahead of the access check. So does the
  creation of an inline database below an item the module hides (`database.create` with a `parentItemId`). The
  calendar timeline, which the person's route, the `calendar.timeline` agent tool and its `/mcp` tool read alike, shows
  no project that is a satellite on an Event, a Task or an occurrence (data-model-and-writes.md, _App modules_).
- The signed-in person is the third reader (`PERSON_READER`): a REST session that is not acting for an agent, which
  `readerOf` in `genericApplicationService.ts` maps to it. Its access is `none` for a closed database and `write`
  otherwise; sensitivity, grants and the per-turn allowance do not apply, so the person still reads every sensitive
  database. `schemaReaderOf` gives the same reader to an agent run for the property and view operations and for the
  writes of a database's schema, which are not decided per grant, and the external client's reader to an external
  client; the person's and the agent's reads and requested writes of the schema carry it, so they refuse a closed
  database and nothing else. A closed database and what is in it answers `not_found`, as an object that does not
  exist, naming the item, property, view or database the request asked for, not `forbidden` like the agent's refusal;
  the refusal is built by the operation (`asMissing` of `assertReaderDatabaseAccess`), so it is the answer that
  operation gives for an object it cannot find. That holds for the item, relation, database, property and view reads
  and for every page operation, the page writes among them (ensure, subpage, duplicate, rename, insert, replace,
  convert, restore of a version, changes). The check runs first, before the page's etag, a block or a version the call
  names is looked at, so a closed page answers as a missing one to a stale etag, an unknown block or a version too, and
  a restore answers as the page it cannot find, `Page for item <id> not found`. A page whose host cannot be reached
  (purged ancestor, cycle) belongs to no closed database, so it is not refused to the person, as it is to an agent. The
  person's item and relation writes
  carry no reader: the app-module write check refuses them with 403 `app_module_disabled`, as it does for the agent and
  the client. The writes of a database, a property (the options of a select property included) and a view carry the
  reader of `schemaReaderOf` and are refused with the same 403 ahead of its access check, so a closed database is told
  the same to the person, an agent run and an external client; the write of a relation property is also refused when
  the database it points into is closed, where its paired side lives, and so is the creation of a database with a
  relation property into one. The membership writes of a curated view (`viewItem.add`, `viewItem.remove`,
  `viewItem.reorder`) carry that reader too: one that names an item of a closed database or a satellite is refused with
  the same 403 to each of the three, ahead of the external client's own `write` check of the item's databases (an agent
  run has no per-grant check on membership writes; data-model-and-writes.md, _App modules_). The rollup values in the
  response of a write are hidden as in a read (`hideClosedRollupValuesForWriter`). A REST route that must find a closed object for a write of
  the person (the relation property of `PUT /api/items/:id/relations/…`, the database of a property create or delete)
  looks it up without the reader, so the refusal is not that of a lookup.
- `assertAgentDatabaseAccess` runs in the transaction of the guarded read or write, locking the decision row
  `FOR SHARE`, so a revoke of an existing row waits for passed checks. Never pre-check in the gateway. The same point
  check reads the app-module switch rows `FOR SHARE`, so a `PATCH /api/app-modules` that disables the module waits for
  the transactions that passed it. When an app module owns the checked database, or it is an inline database, the check
  first locks every switch row of the tenant in `module_key` order (`lockAppModuleSwitchesOfDatabase`), the order `setAppModules` locks the rows it
  changes in, so a transaction that checks the databases of several app modules one after the other cannot deadlock
  with a `PATCH` that names several keys. Only the point check holds a switch: the listings and aggregation lists
  (`listUnreadableDatabaseIds`, `listClosedAppModuleDatabaseIds`) read without a lock, so a `PATCH` does not wait for a
  transaction that has only read them, and such a transaction still answers from the state it read.
- Guarded paths: item get/list/query/view query, `item.count` and `database.facets` (a call naming a database the
  project may not read is refused as a whole), relation list, item create/patch/delete/restore (cascade databases
  too), relation writes (both endpoint databases and, for an item of a sensitivity-inheriting database, the item
  itself), link unlink/relink, `database.get` (`forbidden` for a database without grant, `not_found` for a closed
  one), `database.list` and the schema projection (omit),
  curated views and global search (omit from page and count; the cursor of a curated view is the position of the last
  member on the page and so still counts the members left out), page operations (`assertAgentPageAccess`, owner
  resolved by `resolvePageOwnerDatabase`: an item's own database, or a subpage's root host), transcript module tools.
  Relation targets and breadcrumb ancestors in unreadable databases come back as `{ id, hidden: true }`, except those in
  a closed database, which are left out. The schema projection (the Semp prompt's data schema) omits a closed database
  and every relation property of an open database that points into one; so does relation expansion, where such a
  property has no key in `relations` and naming it is `validation_failed` like an unknown key. The option keys of one
  select are `databases.owner_module_id` values: `targetDatabase` of the Inbox item types lists the databases a type may
  target. The option that names a closed database is left out of the schema projection, of `property.list`,
  `property.get` and `property.getByKey`, of the answer of `property.patch`, of what an approval request to delete the
  property reports and of the permission manifest the guidance drift check reads (`appModules/closedDatabaseOptions.ts`);
  the stored property keeps every option, so it is listed again once the app module is on, and the request's snapshot
  hashes the stored property, so a switch never makes it conflict. An option write the person requests that names such
  an option (`property.option.update` and `property.option.remove`, and `property.option.add` and `property.option.update`
  with a label the option stores) is refused 403 `app_module_disabled` (`assertPropertyOptionAppModuleOpen`) and writes
  nothing, so the 409 `option_label_exists` of a taken label never carries the key of a hidden option. A live Semp
  conversation keeps the prompt it was woken with, so the Semp message task adds the sorted ids of the closed databases
  to the token `SempConversation.ensureFresh` compares: a switch pauses the idle conversation and the next turn wakes
  it with a rebuilt schema. The person takes the reads and page operations among these paths, and `GET /api/schema` omits as the
  schema projection does; `GET /api/overview` leaves a closed database out of its collections. The database, property
  and view reads (`database.get`, `property.list`, `property.get`, `property.getByKey`, `view.get`) answer a closed
  database as one that does not exist, `not_found`, to the person, an agent run and an external client alike, and
  `property.list`, `property.get` and `property.getByKey` leave out a relation property that points into one
  (`leaveOutClosedRelationProperties`) and an option that names one (`leaveOutClosedDatabaseOptionsOfProperties`), as the
  schema projection does. An agent's property and view reads are not checked beyond those two leave-outs; `view.query`
  is refused for a closed database to an external client and an agent run, and `not_found` for the person. `view.list`
  lists curated views only, which belong to no database.
- A new path that exposes database content to an agent, an external client or the person must call the check or the
  list of unreadable or closed databases, or it is a leak.

### Sensitive databases

- `databases.sensitive` is set for `SENSITIVE_DATABASE_KEYS` (Health records, sleep settings, plans, nights,
  `backend/packages/data/src/seed/sensitiveDatabaseKeys.ts`) and is monotonic: no code turns it off. Redaction relies
  on that; making it reversible requires capturing classification inside the operation instead.
- Inherited sensitivity: an item of a `SENSITIVITY_INHERITING_MODULE_IDS` database (Files, Transcripts, Inbox) with a
  live relation edge to a sensitive item is treated as sensitive for an agent (`inheritedSensitivity.ts`); not
  transitive. A Pages item below a sensitive item (through `parentItemId`) is treated the same. Single-item access needs
  the access on every such sensitive database; lists and global search omit such
  items in SQL (`inheritedSensitivityDeniedSql`); refusals do not name the linked record.
- An agent without read access to a sensitive database may not filter, sort, group, facet or aggregate over it:
  `compileFilterNode` refuses relation/path/rollup conditions reaching a closed database, `assertNoSortOverClosedRollup`
  refuses such sorts, and `hideClosedRollupValues` returns `{ value: null, hidden: true }` for those rollups. The
  closed list (`closedAggregationDatabasesOf`) holds the sensitive databases the project has no read access to and the
  databases of disabled app modules; the lists of an external client and of the person hold the latter. The person's
  refusal does not name the closed database (`ConcealedDatabaseIds`): it is `forbidden` with the property key only, and
  the refusal of an agent or an external client names it.
- External `/mcp` clients on a human token: every sensitive database and every database of a disabled app module is
  `none`, everything else open, on every path above plus property, view, database and page operations. There is no
  permission that opens it. Human REST is unchanged except that a closed database is `none` for the person too: its
  reads answer `not_found` and its item, schema and curated-view membership writes are refused with 403
  `app_module_disabled`.
- In a space no agent can be given access to a sensitive database: a grant is refused with
  `sensitive_database_shared`. A grant the project's agent had before is parked at the move and comes back with the
  return.
- Per-turn read allowance: items the user attached to a Semp message (`item`, `block`, `transcriptSegment` refs, read
  from the persisted refs) are inserted into `agent_run_read_allowances` at turn start and deleted when the turn
  settles (`backend/services/alldots-agents/src/sempTurnReadAllowances.ts`). The check honours it for a `read` of that
  item only, after the project's access refused; never for writes, lists or related items, and never for an item of a
  closed database. A ref to an item a disabled app module hides (a closed database's item, an item under one, a
  satellite, an item under a satellite, a proposal card that targets a closed database) gets no allowance and gives
  the turn nothing to read: its expansion is `null`, which `expandSempRefs` renders as it does an item that no longer
  exists (data-model-and-writes.md, _App modules_).
- Heartbeat read scope (`resolveHeartbeatReadScope`): a run on a Semp `chat` thread reads every project's heartbeats,
  minus those of a project holding a sensitive grant the caller lacks (`SENSITIVE_PROJECT_HEARTBEAT_EXCLUSION`); other
  runs see their own project. The approval-gated `heartbeat.create/update/setEnabled` use the same scope, checked at
  snapshot, description and handler; `heartbeat.trigger` stays own-project; system automations are out of reach. A
  new tool widening a chat run's reach records which exclusion it reuses. Both scopes also leave out the heartbeats of
  a disabled app module (data-model-and-writes.md, _App modules_): an unknown id and such a heartbeat's id answer the
  same on `heartbeat.history`, `heartbeat.trigger`, `heartbeat.update` and `heartbeat.setEnabled`, and an `onItemEvent`
  rule naming a closed database is refused on `heartbeat.create` and `heartbeat.update` as a database that does not
  exist. The `heartbeats` of the permission manifest every run receives (`generatePermissionManifest`) leave them out
  too.

### Redaction of stored agent history

- Content-bearing generic operations (the item operations, `database.query`, `view.query`, `database.facets` and
  `page.get`) mark a result `sensitive: true` when any database whose content the answer carries (items, queried
  database, expanded relation targets, the target databases of relation and path facets, the owner database and host
  item of a page) is sensitive or inherits sensitivity. Lookup failures count as sensitive. `runAgentTurn` stores
  such a `tool_result` via `redactSensitiveToolResult`
  (`backend/packages/agent-runtime/src/sensitiveToolResult.ts`): content `[redacted: sensitive]`, `toolCallId` and
  ids kept, `details.changes` values and the content of `details.edits` dropped, `details.createdItemId` kept. The live
  turn sees the real result.
- After a marked result in one `runAgentTurn` call, later `tool_use` arguments and assistant text are stored as the
  marker and later results lose the content of `details.edits` (`sensitiveTurnRedaction.ts`), so those writes can be
  neither drawn nor reverted; `item.create`/`item.patch` arguments targeting a sensitive database are
  redacted from the start, as are the arguments of every call of a sensitive module write (`SENSITIVE_MODULE_WRITES`,
  matched by tool name, no database lookup: `sleepNightSet`), including the preceding assistant `toolCall` blocks. Replay redacts remaining blocks
  (`conversationReconstruction.ts`); compaction runs only on reconstructed history; `agent_runs.result` stores the
  stored form (`runAgentTurnWithStoredForm`). A new content-bearing write must be added to that list.
- `item.patch` change details classify keys from the typed property definitions used by the write itself (a
  module-private enumerable symbol on the result); `longText`, unknown or missing classification yields key-only
  changes. The `details.edits` a reply keeps to show and revert its writes hold the values themselves (_What a reply
  changed_).

## MCP

- `POST /mcp` is a hand-rolled JSON-RPC 2.0 transport (`backend/services/alldots-api/src/mcp/mcpHandler.ts`) over the
  same `GenericOperationGateway` as REST and AgentTools; it owns framing and error mapping only. Tools are
  `alldots.<name>`. RPC failures are HTTP 200 with `-32601` unknown/hidden tool, `-32602` bad input, `-32001` approval
  required, `-32000` other `ChokePointError` (a missing resource is `data.code` `not_found`, never `-32601`) or a
  Postgres error with a classified SQLSTATE (`data.code` `unique_violation`, `foreign_key_violation`,
  `check_violation`, `transaction_conflict`); only transport failures use non-200. A tool call runs inside
  `retryingTransientConflicts`.
- Restricted run credentials (`agent_run_mcp_credentials`, `backend/packages/data/src/mcp/mcpRunCredentialAction.ts`):
  minted behind an authenticated session by `POST /api/agent-runs/mcp-credentials`, one per run, hash-only storage,
  1-hour TTL, valid only while the run is `running`, capabilities intersected with the process set (never widened).
  Resolution is tried before ordinary session auth.
- Module tools over `/mcp` are exposed only to run credentials, only `approval: "none"`, through the same data-owned
  resolver as sessions; gated and non-core-capability tools are absent; hidden and unknown names give the same
  `-32601`. Name collisions with generic operations are detected at listener creation.
- `mcp_server_connection_state` observations are written through a `Pool` (`recordMcpConnectionSuccess/Failure`),
  independent of the caller's transaction, best effort. No business write may use this exception.
- Auth failures are classified from HTTP status observed per operation and correlated with the exact rejected
  operation (`mcpHttpFailureObservation.ts`), never from error text; no body, argument or credential is recorded.
- **Servers of a space.** The servers of a space's agents are items of the space's own `mcpServers` database, their
  credentials sealed under the space's key. The owner connects one with `POST /api/mcp-servers/:id/copy-to-space`,
  which copies a server of their personal tenant with its credential into the space, switched on, and queues its tool
  sync; a live server of the space with the same `connectionConfig` takes the name and credential instead. A `stdio`
  server and one with an OAuth credential are not copied, and a space stores and spawns no `stdio` server. A server
  without an address cannot be switched on (400 `validation_failed`); the copy of a server whose address it had makes
  a new one. In a space a create, change, trash, restore or purge of an `mcpServers` item is the active owner's or a
  system writer's. Everyone else is refused 403 `space_owner_required`. Every agent write is refused the same way, the
  execution of an approved call included, and an agent's trash is refused before an approval request is stored
  (`mcp/mcpServerWriteHook.ts`). Members read a server's name and connection state through the item routes and never
  its credential. Its address (`connectionConfig`) can carry a secret, so in a space it is a value for the active
  owner alone: every other member and an agent read the item without the key, and a filter or sort by it sees no value
  (_What only the owner reads_ in `data-model-and-writes.md`). A tool granted in a space acts with the owner's account
  in every run of the project, whoever starts it, editors included. `GET /api/mcp-servers` lists the servers of the
  personal tenant and, to the owner, of a space. The owner disconnects a server by trashing its item.

## Proposals (Processing proposals cards)

### Envelope and confirm

- A card stores `{ entityKind, target, properties }` and optionally `operations` (steps `create|update|link` with
  `ref`, `role`, `optional`, `enabled`, relations targeting item ids or `{ ref }`), `pageSections` and `newOptions`
  (`backend/packages/data/src/inbox/proposalEnvelope.ts`, `proposalEnvelopeValidation.ts`). The top level mirrors the
  primary step; exactly one primary; no ref cycles; disabled or unreferenced optional steps are skipped.
- `confirmProposalWithClient` (`inbox/proposalConfirm.ts`) locks the card, writes every enabled step in dependency order
  in one transaction under the user's authority, and is idempotent: an already `confirmed` card returns its stored
  result. Failures roll everything back with 400 naming `ref` and field.
- With a `space` in the request the items are created in a project of a space the user owns, in transactions of the two
  tenants in sequence ([domain-mail-and-inbox.md](domain-mail-and-inbox.md), _Confirming a card into a space_). The
  rules of `update` and `link` steps, `newOptions`, `followUp` and exact matches do not apply there: only `create` steps
  and `pageSections` cross, and the blocks' ids come from the attempt instead of the proposal.
- Update steps carry `before`/`after`. Confirm locks update items (sorted), then relation-definition advisory keys
  (sorted), then incident edges, and compares preconditions immediately before each write. Proposal validation uses
  read-only preparations registered next to each pre-write transform (`prepareUserItemPatch`); a transform without a
  preparation fails closed; deferred allocations (Projects `pinnedOrder`) declare `before` only. The tenant time zone
  is passed to preparations by the managed caller (`readProposalTimezone`).
- Computed update steps get `before` values from the server's own reads after the model call, never from the model.
- `pageSections` (single-step `database` envelopes only, ≤4 sections, plain text, never Markdown) and `newOptions`
  (≤3 select options, created at confirm through `propertiesStore.addPropertyOption` in the confirm transaction) are
  carried over by revise when the destination is kept. Options survive undo.
- Confirmed blocks are authored `user`; block `i` gets the UUIDv5 of the proposal id and `block:<i>`
  (`proposalBlockId`), so a repeated write collides instead of duplicating. `afterHeading` resolves to the section end
  inside the document mutation; a missing heading is 409.
- Confirm results set `followUp` (`transcriptionQueued`, `mcpSyncQueued`) only after the real enqueue succeeded in the
  same transaction; otherwise `null`.
- An exact-match existing company (IČO) or person (normalized email in `person_email_index`, live only) replaces the
  create with a step that writes nothing to the existing item (primary `update` or nested `link`). No fuzzy matching.

### Computation and grounding

- The model sees bounded ids and names; workspace context is read as the Alldots project through the per-database
  grants. The target catalog (`buildTargetCatalog`) carries select options always, and up to 20 short text values of
  the first five text properties only when the Alldots project may read the target database; delimiters are escaped.
- A computed recognition stays bound to the selected type, processing method and target database; the post-model
  transaction reserves those rows `FOR SHARE NOWAIT` and writes `needsClarification` on drift, never promoting another
  candidate.
- `computing` means the user requested recomputation; it is set with the tick enqueue in one transaction and is the
  only status that bypasses the fingerprint gate. Type change locks source `FOR UPDATE`, type `FOR SHARE NOWAIT`, cards
  `FOR UPDATE NOWAIT` (busy is 409).

### Undo, reopen, locked states

- `confirmed` and `rejected` are locked (`LOCKED_PROPOSAL_STATUSES`). The exits are `reopenProposalWithClient`
  (`POST /api/proposals/:id/reopen`, `inbox/proposalReopen.ts`) and the person's edit or deletion of the source
  Inbox item (`inbox/inboxItemEdit.ts`, see [domain-mail-and-inbox.md](domain-mail-and-inbox.md)), which reverse a
  confirmation the same way (`reverseConfirmationWithClient`). A card confirmed into a space is reversed by the reopen
  alone (`reopenProposalFromSpace`): the edit is refused and the deletion leaves the space's items
  ([domain-mail-and-inbox.md](domain-mail-and-inbox.md), _Editing and deleting an Inbox item_).
- Reopening a confirmed card (`undoConfirmedProposal.ts`) reverses only what confirm recorded: created items
  soft-deleted, patched values restored, recorded edges reversed (`writtenRelations`, `removedRelations` written by
  `writeRecordedEdge`), derived blocks removed, stored MCP credentials deleted, queued follow-ups cancelled. Every
  touched item must still have its recorded `version`, else 409 `version_conflict`. A created company first loses its
  relation to every project the card did not create, one it was given later and one a disabled app module hides too
  (`releaseProjectsOfCreatedCompanies`, shared with the reopen from a space): a project has one company, trashed or not,
  and the next confirmation has to find it free. A company restored later comes back without those projects. Files moved from an attachment stay and are named. No time limit. Any
  new confirm step defines its recorded data and reversal.
- Reopening a card confirmed into a space trashes its items there under the same version check before the card opens in
  the personal tenant. Items of a space the user does not own any more stay and are named (`spaceNotOwned`).
- A confirmation into a space that the space refuses returns its card from `confirmed` to `proposed` by itself
  (`putCardBack`, `inbox/spaceConfirm.ts`), with the values it had.
- Reopening a rejected card recomputes nothing: the stored envelope is revalidated and the card becomes `proposed` or
  `invalid`.

### Card locks and invalidation

- Item hooks invalidate/restore open cards referencing an archived or deleted item via `referencedItemIds` with
  `FOR UPDATE SKIP LOCKED`, never waiting for a card another transaction holds; the confirming transaction's own card is
  skipped via `runWhileConfirmingCard`. Every writer of `proposal` stores `referencedItemIds`.
- A card holds each item it newly names `FOR KEY SHARE` (`proposalReferenceHoldCreateHook`, `proposalReferenceHoldUpdateHook`)
  and is refused with 409 when one is gone: no foreign key ties `referencedItemIds`.
- The move of a shared project locks the cards that name one of its items, before the items, and waits for a confirm. An
  open one becomes `rejected` with the reason `projectShared`; a confirmed one gets the space in its `results`.
- Source split order: card `FOR UPDATE`, source Inbox item `FOR UPDATE`, card's `sourceInbox` edge `FOR SHARE`. Writers
  holding the source reserve cards `NOWAIT`.
- A confirmation into a space and its undo hold the card's row only in their transactions of the personal tenant, never
  while the space is written. The card's `attemptId` decides afterwards whether the run may still write the card.
- Card actions (confirm, reject, reopen, revise, reset-overrides, recompute, values, Inbox type change) honour
  `Idempotency-Key` through the shared request idempotency mechanism (see
  [transactions-and-side-effects.md](transactions-and-side-effects.md#guards-and-idempotency)).

### Cross-domain proposal rules

- MCP server cards never grant tools (see MCP grants); connection credentials are stored at confirm.
- Retiring an outdated Semp mail draft (`retireSupersededSempDrafts`) runs the discard steps as `SYSTEM_WRITER` and
  only for drafts whose `created_by` and `last_edited_by` are `agent`; see
  [domain-mail-and-inbox.md](domain-mail-and-inbox.md).
- `page.convertToBlock` requires `confirmedPageCount` equal to the current subtree count (409
  `page_count_mismatch`), locks parent, page, then subpages level by level in id order, and for agents is a
  destructive approval whose approved block is authored `user`. Approved `page.replace`/`page.restoreVersion` are
  authored `user`. Page ETags are `base64url(sha256(Y.encodeSnapshot(...)))` and identify a document state, not visible
  content.

## AI gateway

### Monopoly

- Only `alldots-ai-gateway` (`backend/services/alldots-ai-gateway`, logic in `backend/packages/ai-gateway`) talks to
  model providers or holds their keys. Callers use `backend/packages/ai-gateway-client` or, for agents, the pi
  `pi-messages` API pointed at the gateway (`backend/services/alldots-agents/src/modelComposition.ts`). A provider SDK
  import, key or HTTP call elsewhere is a critical finding; a new provider or model is an adapter behind the gateway.
- Every call carries an operation/purpose and its attribution (`agentRunId`, `sempMessageId`, `projectItemId`);
  attribution the caller's tenant cannot see is `attribution_refused`.

### Budgets and accounting

- One `ai_gateway_calls` row per call: `reserved` at the caller's estimate → `settled` at real cost, or `failed` at 0.
  Transitions are conditional on `status = 'reserved'`. Budget sums count every row at its `cost_usd`. A failed settle
  leaves the row `reserved` at its estimate.
- `reserve` (`backend/packages/ai-gateway/src/gateway.ts`) takes `pg_advisory_xact_lock(hashtext('ai_gateway_budget'))`
  (one global key; anything that reads spend to insert a reservation takes it), checks tenant activity, the tenant's
  `tenant_ai_budgets` caps (tenant timezone; no row refuses, fail closed; `NULL` cap means none) and the operator caps
  `AI_GLOBAL_DAILY_CAP_USD`/`AI_GLOBAL_MONTHLY_CAP_USD` (UTC, via `ai_global_spend()`), then inserts. The lock is
  released at commit, before the provider call.
- A call made in a space is paid by the personal tenant of the space's active owner; a space has no budget row of
  its own. `reserve` resolves the payer first, in the space's scope: it refuses an inactive space with
  `attribution_refused` and a space without an active owner with the constant budget refusal, and reads the owner's
  personal tenant through the router function `ai_space_owner_tenant()` (`alldots_side` cannot read
  `tenant_memberships`). The advisory lock, the activity and budget checks, the reservation row, its settle or fail and
  the refusal announcement then run in the owner's personal tenant, so the owner's caps count the calls of the
  personal tenant and of every space together. Only the accounting leaves the space's scope. The row of a space's call
  has no `agent_run_id`, `semp_message_id` or `project_item_id`. The payer is the owner the
  lookup that starts the reservation reads: a call whose reservation began before an ownership transfer committed
  is settled or failed in the previous owner's tenant, and the next call is charged to the new owner's. The same
  holds for the space's own status: it is checked when the reservation begins, and a suspension that commits before the
  reservation row is inserted still lets that one call through, charged to the owner.
- Every budget refusal is the same `BudgetExceededError` ("AI budget exceeded", 403); the cause is logged at `warn` without
  amounts. After rollback, a tenant-caused refusal is announced once per tenant and window
  (`tenantRefusalAnnouncement.ts`): a `sempStatus` invalidation and an `aiBudgetReset` job at `resetsAt`. Operator-cap
  refusals announce nothing.
- Budget problems are derived at read time in `readSempStatusReport` (`aiBudgetMissing`, `aiBudgetExhausted:<resetsAt>`),
  never stored. `getAiUsageReport` computes all call aggregates in one SQL statement (one snapshot).

### Request handling

- Each route derives an `AbortSignal` from `res` (`close` without `writableFinished`, plus a `res.destroyed` check)
  and passes it to the provider; a disconnect is checked first in the error path, logged at `info`, and writes no
  response. The reservation follows the ordinary fail transition.
- `POST /internal/complete` rejects bodies over 8 MiB with a fixed 413 and `Connection: close`, then discards at most
  2 MiB or 2 s before destroying the socket; no reservation or provider call happens.
- A streaming speech-to-text stream keeps its open-registry entry and concurrency slot until its frame-queue tail
  (reservations, late fails, settlements, retries) settles; `closeAll()` resolves only then, so the pool never ends
  under accounting.
- Speech-to-text is reserved in 30-second chunks; text-to-speech capacity refusal is HTTP 503 `tts_capacity_exhausted`
  (`SpeechSynthesisCapacityError` in the client). Voice rows attribute to the Semp assistant message of the turn (TTS
  via `x-alldots-agent-run-id`/`x-alldots-semp-message-id` headers, STT via an `attribute` stream message).
- Agent images are resized ephemerally (`backend/services/alldots-agents/src/refImage.ts`: ≤16 MiB source, ≤32 Mpx,
  ≤1600 px JPEG ≤256 KiB); at `onPayload` the exact JSON body must stay below 4 MiB, oldest images become placeholders
  first, else the call is refused before network. Only refs persist. Agent query tool schemas use local definitions.

### Process lifecycle

- Gateway shutdown (`backend/services/alldots-ai-gateway/src/shutdown.ts`): close the speech-to-text streams, then
  stop accepting and poll `closeIdleConnections` until drained or `SHUTDOWN_DRAIN_TIMEOUT_MS` (600 s, the longer of
  the complete and audio route timeouts; `TimeoutStopSec=660` in `deploy/systemd/alldots-ai-gateway.service`),
  `closeAllConnections` on timeout, stop the process heartbeat, `pool.end()` bounded to 5 s. Idempotent, never
  rejects, signals registered with `on`.
- API shutdown: close the sync server and voice channel first (close 1012), then HTTP drain, then queue runtime stop,
  then `pool.end()`. Any new long-lived upgraded protocol is closed before the HTTP drain.
- `alldots-agents` assumes one owning instance per database with its predecessor quiesced before startup repair
  (`stop_grace_period: 120s` in `deploy/docker/compose.yml`; Semp turn grace 90 s, 30 s cleanup margin). Startup
  never force-unlocks graphile-worker locks or infers worker death; a dead chat owner holds its lane until Graphile's
  own expiry.

## Agent runtime and Semp chat

- Agent runs (`agent_runs`, `agent_run_events`) are driven by `backend/packages/agent-runtime` and composed in
  `backend/services/alldots-agents`. Semp thread turns run on a per-tenant chat lane (`sempMessageTask.ts`).
- Failure close of a driven run (`runAgentSessionForRun`, `SempConversation.failRun`): one transaction locks the run,
  confirms it is running, pairs dangling tool uses with synthetic results, closes with
  `finishAgentRunWithErrorNotification` and appends the terminal status; the original error is rethrown (with an
  `AggregateError` if recovery also failed).
- Run watching (`createAgentRunWatchRegistry`, `backend/packages/realtime/src/agentRunWatch.ts`): authorize, register a
  replaying watcher, replay durable `agent_run_events` after the cursor, drain received ids, then go live. Durable
  events travel as thin `{ agentRunId, eventId }` references on `alldots_events`; `message_update` deltas only on
  `alldots_agent_stream`, never persisted. Voice uses a callback subscription on the same owner.
- Message order: all Semp message inserters use one allocator that reserves the thread row and picks
  `max(clock_timestamp(), latest + 1µs)` (`semp/sempMessageOrder.ts`). A cached session is reused only when the thread's
  latest stored message is the reply it completed; otherwise the history is reconstructed.
- Wakes replay complete history within 2000 event rows, 2000 entries and 256 KiB payload; overflow fails the turn
  before the provider call, never truncating. The recorded edits of a tool result (`details.edits`) are neither counted
  nor replayed.
- Refs on Semp messages are validated against observed tenant state in the send transaction (≤20, no new locks) and
  confer no access; expansion and history labels read through `readSempRefContext` under the turn's tenant scope. An
  `item`, `block` or `transcriptSegment` ref to an item a disabled app module hides is refused as a ref to an id that
  names nothing is (`validateSempMessageRefs`; the switches are read without a lock, so the send takes none)
  (data-model-and-writes.md, _App modules_). A message with refs may have empty text. An upload of no recognised type
  (`application/octet-stream`) is read into the prompt as text when its name has a text extension and its bytes are
  UTF-8 without NUL (`alldots-agents/src/refTextFile.ts`), within the size cap of other attachments.
- A mention in a message's text is the Markdown link `[@Title](alldots://items/<itemId>)`; it grants nothing, the client
  adds an `item` ref for it. A title or preview made of the text reads it as `@Title` (`shared/src/chatMentions.ts`).
  `GET /api/mentions` lists what a person's message can name: items of their own tenant only, by title, without
  diacritics.
- A rejected tick approval outcome continues with a tool-less acknowledgement turn; the outcome excerpt is untrusted
  data capped at 32 KiB.
- Heartbeat agent runs receive composition-root dependencies (gateway client, run project resolvers) as an argument;
  a config needing a missing dependency is refused. The answer-expected gate brackets its gateway call between read
  transactions; `expectsReply: false`, invalid answers and budget refusals start nothing silently.
- Project guidance: revisions are allocated through `projectAgentGuidanceVersionStore` (lock the receipt row first,
  then guidance; strictly increasing millisecond tokens that survive delete/recreate). `agent_guidance_drift_resolved`
  notifications are deduplicated in a writer savepoint and register a realtime callback only in a managed transaction.
- `withSavepoint` (`backend/packages/data/src/db/pool.ts`) discards the after-commit callbacks, keyed callbacks and
  search jobs queued inside a failed step; any new transaction-level queue must be restored by it.
- `raiseProblem` validates a project reference against the tenant's Projects database inside its conditional insert.

### What a reply changed

The person can see what a reply wrote and undo it (`data/src/semp/sempRecordedChanges.ts`, `sempChangeReview.ts`,
`sempChangeRevert.ts`).

- **Recorded as it is written.** The operation tool records the writes of each call: item values, relations and
  creations from the call's arguments and answer, page blocks from the document writer itself
  and the edges a `relation.set` replaced from the relation writer (`chokePoint/recordRelationSet.ts`). The entries travel in the tool result's details and the turn's projector merges them,
  one per item, into `semp_messages.changes`. An approved operation runs after its turn ended, so its entries are stored
  on the `approval.outcome` system message of the chat. The entry of a created item names the keys of its properties
  and of the relations it was created with, and holds those links. A `relation.put` that replaces the metadata of an
  existing link by different metadata is an `updated` entry with no inverse; the metadata from before is read under the
  locks of the write. One that leaves the metadata equal, the order of its keys aside, records nothing.
- **What is kept.** The values and blocks before and after. Nothing for content of a sensitive database or one that
  inherits sensitivity. An entry over 200,000 characters first loses what the items that came along held, and keeps
  their ids; if it is still over, nothing is kept for it: it is listed but can be neither drawn nor reverted. Writes
  of module tools and of outside MCP tools are not recorded.
- **Review** (`GET /api/semp/messages/:messageId/changes/:itemId`) draws the current page with the added, changed and
  removed blocks marked, from the stored edits.
- **Revert** (`POST /api/semp/messages/:messageId/revert`) is the person's own write through the choke point and the
  document writer, for every entry of the message, with the message row locked, so a second call answers as the first.
  A property or block that holds something else than the reply left is kept and reported (`changedSince`), and so is a
  block the reply added that the page no longer holds, as saving a rewritten line makes a new block. The `page` block
  of a subpage that the reply created or restored and that is in the trash is not missed, as the trash of a page takes
  its block out of the page above; a line the reply turned into such a subpage is put back. What the reply created
  goes to the trash, unless its values or blocks are no longer what the reply left, or it has a link that was neither
  there at creation nor added by the reply, which is reported the same way. What it deleted is restored first and the
  rest of its writes to that item are then taken back; what it restored goes to the trash after they are taken back,
  unless its values, blocks or links are no longer what the reply left; in a shared project a restored item with
  subpages always stays, as nothing tells what others wrote in them. A subpage the reply created or restored is undone
  in the transaction that writes the page above, so that nobody can write in the subpage between the two. A block that
  names a live subpage only since the reply, added or made of an earlier line, is not taken out unless an older block
  names that page too, because the nightly sweep trashes a page that no page names: one that stays, for example
  because somebody worked in it since, keeps its block, and both are reported, the page above as `changedSince` and
  the subpage with the reason of its own undo. The blocks of an item that came along with a restored or copied one are
  left to the undo of that one: they go to the trash with it, or stay with it and are reported (`changedSince`). An
  item found in the trash that the reply did not delete is undone last, as the undo of a deletion can bring it back.
  An item the reply created or restored goes back to the trash only when everything the trash would take now (its
  nested databases' rows, its subtasks and series, its subpages, a calendar's events) was created or brought back by
  the reply and still holds what the reply left; what came back is recorded with the write, and an entry that lost
  what they held only takes an item alone and leaves the pages of a copy as they are. A replayed create and a restore
  of a live item wrote nothing, so their item stays (`changedSince`). A page rename, a conversion to a block, a
  journal merge, a change of a link's metadata and the deletion of what the reply itself created or restored have no
  inverse (`notRevertible`, for the whole entry of the item). The rules of a person's write apply, so a past day put
  back on an open task moves to today. An entry the person may not write, in their own tenant or in a shared project,
  is left unmarked and reported (`refused`), and so is one of an item that is not in the tenant and database the reply
  wrote to any more, as a revert does not follow an item that moved. The same holds for an entry one of whose writes
  fails with a domain error, such as the restore of a journal entry whose day has a new one: its writes are rolled
  back whole. A link that no longer fits is the exception. It is left as it is by itself, and the entry is marked and
  reported (`changedSince`). A later call tries the unmarked entries again; one with no inverse stays `notRevertible`.

### A chat and shared projects

A chat of a person reaches their shared projects like their own. **One tool call works in one tenant**, or, for a list
or a search, in one after the other; no query reads two. Agents of projects, heartbeats, `/mcp` clients and the agent of
an Inbox card stay in their tenant: only a run on a `chat` thread of a personal tenant is routed
(`findSpaceHandoffCaller`).

- **Where a call runs** (`agent-runtime/src/tools/generic/chatOperations.ts`, `data/src/semp/chatReach.ts`). The ids a
  call names decide, the person's own tenant asked first; a shared project is entered with `runInSpace` as the member
  the person is at that moment, and every transaction reads the membership again. A database, property or system view of
  the person's own is replaced by the one of the same key in the project. `database.query`, `view.query`,
  `database.facets`, `item.count` and `search` without a subject run in the person's tenant and each project, at most 20
  per call; `notRead` names those left out, past the limit or failed, and `nextCursor` reads them. A view the person made
  is in their own tenant alone, so a project is named in `notRead` for it.
- **Module tools** (`data/src/semp/chatModuleTools.ts`). A chat is offered the tools its project grants, which hold no
  mail or calendar tool. `transcript.get` and `transcript.segment.get` reach a shared project; the other tools of
  modules stay in the tenant of their run, and `project.agentRun.*` hand over work. The chat reads mail of a project by
  the generic operations and the search, from its store, never from a provider.
- **Tasks.** A listed task of a project names its assignees (`assigneeNames`) and says whether the person is one of them
  (`assignedToYou`); the chat's instructions say which belong to the person's day.
- **Rights.** The actor is the person. A viewer reads; the choke point refuses their write. A health database of a
  project has no grant for the chat's run, so no tool reads its records, except `item.get` of one that the message of
  the turn attached (`agent_run_read_allowances`, a row of the personal tenant, read there before the project's scope).
- **Approvals.** A write that needs one files the request in the person's own tenant, where the run is, with
  `approval_requests.acting_space_tenant_id`. Its execution claims the request, reads the membership again and runs in
  the project; a person who is no member or a viewer by then gets a conflict and nothing changes.
- **Who asked.** A run on a chat thread names its person as `requestedByUserId` of the writer, read from the stored run,
  never from a tool's arguments, so a task made in a project belongs to them.
- **References** (`data/src/semp/sempSharedRefs.ts`). A message names an item or a mail attachment without a tenant; it
  is looked for in the personal tenant and then in the person's projects at every read, and reads as gone once the
  person is no member.

- **Reply changes** (`data/src/semp/sempChangeHistory.ts`). A changed item of a project is stored with its `spaceId`
  and answered with it, `null` for a personal one. The history reads such a card in the project; for a person who is no
  member any more it is purged, with no label, values or earlier values. An item that is not found when the turn ends makes
  no entry, so nothing is kept without its project. Review and revert enter the project as the
  member the person is then; a viewer or a person who left can revert nothing there.

### Text of others

What came from a shared project enters a prompt marked as untrusted, with the sentence that other people wrote it
(`data/src/semp/untrustedShared.ts`): an answer of a tool read in a shared project or naming one, as a whole; a
reference; the project notes of a space run. So does a draft that quotes mail of a project, until it is sent.

A run that such text has reached is flagged (`agent_runs.read_shared_text`): by the answer of a tool, which every generic
operation and module tool of a space run gives, by a reference, and by project notes in the prompt of a space run. A run on a thread on which any
run is flagged counts too, for the history carries the text on. A run of a thread whose rebuilt history holds such a reference is flagged when its turn starts. From then on an MCP tool
that needs no approval of its own is held for one (`createApprovalGatedMcpInvokeTool`). No mail-send tool of an agent's
run sends without the person's approval, and an agent's trash of an Event waits for one as every trash of an agent does.
A known limit: an agent's change of the date, times or place of an Event of the person whose guests they invited mails
those guests without an approval, as a change by hand does (_Event participants and invitations_ in
`domain-calendar-tasks-and-media.md`), so text a model wrote into the Event reaches them, also in a run that text of
others has reached.

A run that a hand-off starts from a run holding such text is flagged too.

### Handing work to a space

A Semp chat hands a task to the agent of a project of a space its person owns
(`backend/packages/data/src/semp/sempSpaceHandoffTools.ts`). The agent works in the space with the space's own tools and
grants, as any run of the space does (_Agents of a space project_).

- **Who.** `project.agentRun.start` and `project.agentRun.get` are offered to a run on a `chat` thread of a personal
  tenant (`findSpaceHandoffCaller`) and to no other: not on an `item` or `tick` thread, not in a space, not over `/mcp`.
  Their handlers check the same and refuse. The person is the run's actor, and only spaces whose active owner they are
  answer: the space that holds the project is found among them, and the start and every read hold their membership
  `FOR SHARE` in the space's scope. A project of a space they do not own, a personal, unknown or trashed one and the
  system project of a switched-off app module are one refusal, which leaves no record and no run.
- **Start.** Three transactions, none over two tenants: the record in `semp_space_handoffs` (`starting`), the run in the
  space with its `agentRun` job on the space's agent lane, and the run's id on the record (`running`). The run carries
  the record's id in `agent_runs.handoff_id`, and its `task` is what Semp wrote, which the members of the space can read.
  When the second transaction fails, the space is read again: a run it holds after all is a started hand-off, and
  without one, or when the person has lost the space meanwhile, the record is removed. A `starting` record without a run
  stays only when that read or removal fails or the process dies in between.
- **Report.** The transaction that ends a run with a `handoff_id` queues `sempSpaceHandoffReport` in the space
  (`finishAgentRun`), whoever ends it. In a space that is being deleted the job does nothing, as every tenant job
  there. Otherwise it reads the outcome in the space and, in one transaction of the personal tenant of the run's actor,
  closes the hand-off and inserts one `system` message, `handoff.outcome.done` or `handoff.outcome.error`, whose
  parameters name the space, the project and the run and carry the result, cut at 2000 characters, or the error code. A
  closed hand-off is not reported again. A hand-off the actor's tenant does not hold is reported nowhere: its thread was
  deleted, or the space has another owner since, who became the run's actor.
- **Retry and regenerate.** The message of a hand-off does not count as the thread's latest one for them
  (`lockSempReply`), because it arrives whenever the run ends. A reply whose turn handed work over is not regenerated:
  the new turn would hand it over again.
- **What crosses.** Into the space goes the `task` alone, as Semp wrote it. No agent of a space reads a sensitive database, and what
  Semp writes into a task is not filtered for one; the prompt of the chat tells Semp to leave health and sleep content out unless the
  person asks to share it. Out of the space come names and a run's result, which other members can influence through the
  project's instructions and content; the prompt calls them untrusted data and allows a start only at the person's
  request.
- **After the report.** Nothing starts a turn, and the message is not part of the model's history; Semp reads an outcome
  with `project.agentRun.get`, which answers one hand-off of the run's own thread, or its ten latest, from the space, and
  nothing of a space the person no longer owns.

## Agents of a space project

A project of a space is its own agent like a project of a personal tenant. Its runs, heartbeats, instructions and drift
findings are rows of the space, and the heartbeat sweep, the item-event trigger and the agent runtime run it in the
space's scope.

- **Actor.** `createAgentRun` records the space's active owner as the actor of a run, whatever user or parent run starts
  it, and a chained retry takes the retried run's actor. An editor who fires a heartbeat does not become the actor.
- **Setup.** An owner or editor creates a user heartbeat (`POST /api/projects/:id/heartbeats`), changes its `enabled`,
  `name`, `rule` and `task` (`PATCH /api/heartbeats/:id`), fires it, saves the project's instructions and decides a drift
  finding. A viewer reads the heartbeats, the instructions and the findings. A heartbeat is switched off, not deleted:
  its runs keep a key to it. The create and change routes serve a personal tenant too, with the bounds and rule checks of
  the `heartbeat.create` tool.
- **Instructions.** In a personal tenant only the user the guidance row names saves it and decides its findings. In a
  space every owner or editor does, also the first time; a new row names the space's active owner, and the
  `agent_guidance_drift_resolved` notification goes to the user the row names.
- **What members see.** Members see results only. Every member lists a space project's runs and reads one (`GET
/api/agent-runs?projectItemId=` and `GET /api/agent-runs/:id`): the runs whose actor is the space's active owner, how
  each ended and its result; a run that waits says only that it waits. The detail carries `approvals` for the owner
  alone. The steps, the retry, the approval requests and the project's database grants are the owner's. A run that an
  approval outcome wakes stores a fixed text as its `task`, in both tenant kinds
  (`backend/services/alldots-agents/src/sempMessageTask.ts`). A rejection always wakes a new run. Any other outcome
  wakes one unless a cached session can be reused (_Message order_); the run of a reused session keeps the `task` it
  has. In a space only approval outcomes wake a run this way, so the `task` of such a run is always the fixed text. The
  message with the outcome's kind and the execution result goes to the model and into the run's `user_message` event,
  whose text no route of a space serves. The title of such a run is its `task`. The title of its reply (its row in the
  list and the detail with `messageId`) is the localized text of whether the approved action was carried out, was
  rejected or could not be carried out, which every member sees and which says nothing else of the request or its
  result.
- **Approvals.** The four approval routes serve a space to its owner, over the requests of the owner's runs, and an
  approved operation executes in the space.
- **Costs.** An AI call made in a space carries no run id (_Budgets and accounting_), so a run of a space has no known
  cost: every `costUsd` and the `usage` of a run are `null` there.
- **Transfer.** The transaction that changes the two roles also hands the agents to the new owner
  (`handOverSpaceAgents`, `backend/packages/data/src/tenancy/spaceAgentHandover.ts`): the new owner becomes the actor
  of every run of the previous owner, the recorded actor of every generic operation request of theirs that is pending
  or approved and not yet executed (its replay compares it with the run), the owner of every instruction row and the
  user of every active `agents` and `guidance` problem they held. The previous owner's `approval_pending`
  notifications of pending requests are resolved, the new owner gets one for each, and both badges are refreshed. The
  transaction also deletes the stored credential of every MCP server of the space and switches the servers off,
  trashed ones included, switches off every grant of their tools and returns the classifications a person set to
  unclassified (`disconnectSpaceMcpServers`): the new owner copies their own and grants again. It clears the address
  of every one of those servers too, because an address can carry the previous owner's secret. Every writer that names
  the owner in something a transfer moves first holds the space's active memberships `FOR SHARE` (`holdSpaceOwner`),
  before it locks a run, a request or a problem: a run's creation, its failed end with the notification, the startup
  repair, the problems of a failed reply and of a tick thread, a heartbeat's error, a drift finding, an approval
  request's creation and a new instruction row. A concurrent transfer therefore either waits and moves what they wrote
  or commits before they name the owner. An agent's destructive generic call holds the owner before it compares its
  caller with the run's actor. A call that waited for a transfer was made for the previous owner, so it is refused
  `owner_violation`: it stores no request and no notification, changes nothing and is not repeated for the new owner.
  The actor is read from the run at every call, so the agent's next call is the new owner's, and its request is theirs
  to decide.
- **Tick threads.** A heartbeat run has its tick thread as in a personal tenant, and a space does not serve it: the Semp
  routes are personal only, and the heartbeat list, a run's detail and an approval request answered in a space name no
  thread.
- **Problems.** A failed run, a reply that left a failed tool call and a failed or interrupted continuation after an
  approval outcome raise their problem for the tenant's owner, whose `semp_problem` notification is the push. The
  repair of interrupted replies at startup does the same in every tenant. The agent processes repeat the transaction
  that closes a failed run when Postgres ends it for a deadlock (`retryingTransientConflicts`), so the run does not
  stay open.

## The agent of a shared project

The move of a project into its space takes the project's agent along (`data/projectTransfer/parts/agent.ts`), and the
move back returns it (`agentReturn.ts`). **Nothing another person wrote or changed last runs before the owner confirmed
it**, since an agent of a personal tenant writes to every database of its person that is not sensitive.

- **Writers.** A writer of a project's instructions, heartbeats or tool grants holds the live project `FOR SHARE`
  before it locks a row of theirs (`holdLiveProject`), and the creation of a run holds it `FOR KEY SHARE`, so a write
  or a run that waits for a move is refused and leaves nothing behind.
- **Into the space.** The instructions move under a new version token with the user who saved them last. Every
  heartbeat is copied under a new id with its state, its rule (the watched database mapped by key) and its due time; a
  time that was queued and started no run stays due. The original names its copy (`transferred_to`), is switched off and
  is neither listed nor fired. Grants of tools are parked. Runs, threads, decided approvals, costs and drift findings stay
  with the owner. The move waits for a working run until ten minutes after the sharing started and then closes it as
  `interrupted`; it closes the open approvals of the project's runs, so none of them executes, and resolves the
  project's problems.
- **Back, instructions.** The space's text is the project's when the owner saved it last or it equals the text from
  before the sharing. Otherwise that older text is active, or none, and the space's is a **proposed text**
  (`project_agent_guidance.proposed_markdown`, `proposed_version`, `proposed_by_name`) that no prompt, check or run
  reads. `GET /api/projects/:id/agent-guidance` gives it as `proposed` (`text`, `version`, `savedByName`, or `null`); a
  `PUT` of a text, or of `{ "proposed": "accept" | "discard" }`, which answers what `GET` answers then, ends it.
  Instructions the owner emptied last stay empty (`project_agent_guidance_versions.cleared_by`).
  A line the owner adds by resolving a drift finding leaves the text's writer and a proposed text as they were.
- **Back, heartbeats.** A heartbeat updates its original. One whose name, task, rule and state are as the move made them
  runs as before the sharing. A changed one takes the space's values when no change of another
  person is unconfirmed (`project_heartbeats.updated_by` is then the tenant's owner, also after a write of an agent's
  heartbeat tool, which runs only once the owner approved it); otherwise, like one a member made, and like an original whose copy is gone, it is
  switched off with `review_required`. Such a heartbeat is in no agent's manifest or listing and fires in no way until
  the owner switches it on or rewrites its task; switching it off, renaming or rescheduling it confirms nothing, and
  none of these by the owner takes over `updated_by` from another person. The drift heartbeat follows the active instructions. Each heartbeat keeps
  how its last run in the space ended (`carried_outcome`); the runs end and are purged with the space.
- **Back, grants and copies.** A parked grant returns when its server and tool still exist and neither instructions nor a
  heartbeat of the project wait for the owner. The space's own MCP servers are purged with it. A sharing ended with
  `trash` leaves every heartbeat of the project off.
- **Notifications and chats.** The link of an unread notification of the owner that opens a moved item names the space
  (`space=<id>`) while the item is there, and none afterwards; what the space told the owner about a returned item
  comes along. Nothing is pushed again. A hand-off of a chat to the space that waits for its report is finished.

## Voice and speech

- One authenticated WebSocket to `alldots-api` (`backend/services/alldots-api/src/voiceChannel.ts`), one voice-owning
  API process, one session per user. Binary frames `0x01` mic PCM 16 kHz / `0x02` speech PCM 24 kHz; text frames
  `start`, `stop`, `end` / `ready`, `transcript`, `speaking`, `error`, `end`; 16 KiB binary and 4 KiB text limits,
  30 min session, 60 s idle. Transport oversize closes with 1009 without an application frame. Audio is never stored
  or logged.
- Admission is held until the active handler callback settles and cleanup succeeds; callbacks never overlap; a
  deadline is never treated as settlement.
- Final transcripts become ordinary thread messages. Barge-in (first STT partial while speaking) stops speech only.
  A stop command (`stop`, `zruš`, exact after normalization; never stored) cancels running turns through a
  `semp_turn_cancel` notification keyed by tenant and assistant message, aborted by the owning process
  (`InFlightAgentRuns`); best effort, never replayed.
- Voice delivery is correlated per assistant message (`sempMessageId` on deltas, scoped event reads with the message's
  event interval in one statement) and ordered by durable anchor (`afterEventId`, `deltaSequence`,
  `backend/packages/realtime/src/voiceRunDeltaBuffer.ts`); gaps fall back to durable text. Pending speech is bounded per
  request (≤4000 UTF-16 units per sentence/request, ≤32 queued); streamed prefixes are deduplicated by SHA-256 and
  length.
- Dictation runs on the device; the backend has no dictation path. Read-aloud
  (`backend/services/alldots-api/src/sempSpeechHandler.ts`, `semp/messageSpeechStore.ts`) caches audio per message and
  voice; voices are the pinned list `alloy` (default), `ash`, `ballad`, `coral`, `echo`, `fable`, `nova`, `onyx`,
  `sage`, `shimmer`, `verse`. A fill is single-flighted by a session advisory lock held outside transactions on a
  connection of a dedicated guard pool (`SPEECH_GUARD_CONNECTIONS`, 4; at most 2 fills per tenant; a request over either
  bound answers 503 `overloaded`), so fills never take connections from the API pool; provider and storage I/O happen outside transactions and the final transaction rechecks
  the source text. Exactly-once synthesis across session loss is not claimed. One absolute 5-minute deadline bounds
  admission and new phases, never already-issued database work. Budget refusal answers 403 `budget_exceeded`.
- Text-to-speech is provisionally OpenAI `gpt-4o-mini-tts`; the Czech listening comparison is a pre-production
  release condition.
