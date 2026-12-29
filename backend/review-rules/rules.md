- All writes to item/database state go through the generic choke-point API
  (`POST`/`PATCH /api/items`, the relation endpoint, `confirm`/`revise`) — a new
  endpoint or process that mutates rows directly, bypassing it, is a high-severity
  finding. The exceptions are the purge of a whole tenant (`tenantPurge`) and the move
  of a project between its owner's personal tenant and the project's space
  (`packages/data/src/projectTransfer/`), which takes whole rows from one tenant to the
  other, and the move of a single item through the same module and `moveBetweenOwnTenants`. In `personal_space_links` alone there are further writers, because no edge crosses tenants: of the pointer a
  late relation write is stored as, `projectTransfer/pointerEdges.ts` and, for a task closed in a moved Event,
  `tasks/completeInMovedEvent.ts`; of the pointers of a diary page's links, `journal/`; of the pointer to a shared
  project's parent, `projects/sharedProjectViews.ts`; of the removal of pointers a relation write replaces,
  `chokePoint/relationPointerValues.ts`; of the removal of a task's completion pointer,
  `tasks/completeInMovedEvent.ts`, `tasks/taskCompletedInEventHook.ts` and `tasks/taskHostEventRouteHandlers.ts`; and of the links of mail threads added
  to a shared project, `mail/`. All go through that table's store. The read-only copies of health records a shared
  project shows are written past the choke point by `projectTransfer/sharedHealthRecords/` alone, and those writes are no event
  of anybody. A member's link of a copy to a task, and the removal of its link to a task or a project, are ordinary
  relation writes (`docs/architecture/data-model-and-writes.md`, *One write path*).
 
- Production holds the owner's real data, so `0001_baseline.sql` (comments included) and
  the data the seed and the module manifests store are frozen. A change of either, a second migration file, a backfill,
  a data cutover, a conversion of stored data, a reconcile of already seeded tenants, or a
  compatibility shim or reader branch for data an older version wrote is medium unless the
  issue records the owner's consent to it (`docs/architecture/migrations-and-seeding.md`).
 
- No new abstraction, helper, or config flag beyond what the current issue's Task
  section asks for — speculative generality is a smell, not a virtue.
 
- Every LLM/AI-provider call goes through `alldots-ai-gateway` (which logs to
  `ai_gateway_calls` and enforces the daily/monthly budget caps). A direct provider
  SDK import or HTTP call to a model API from any other package or service is a
  critical finding — it bypasses both cost control and observability — unless the
  diff is inside the gateway itself.
 
- Only `alldots-transcribe` runs `ffmpeg`/`ffprobe`, and its production code spawns them
  only from `src/mediaNormalization.ts`. Spawning either binary anywhere else, or adding
  an npm package that bundles them, is a high-severity finding — it spreads a native host
  dependency and a parser of untrusted uploads to a process with neither the timeout nor
  the cleanup handling.
- AI/agent code never writes persisted state directly: agent-originated changes are
  proposals that go through the approval queue / `confirm` flow, where a human (or an
  explicit grant) authorizes the write. Agent code calling a write endpoint or the
  data layer directly is a high-severity finding.
 
- Canonical stored keys (`databases.key`, property keys, select-option values,
  settings keys) are English camelCase; view-type keys are English kebab-case
  (e.g. `mailbox-client`, `journal-inbox`). A Czech key introduced in code or a
  migration is a high-severity finding. User-facing label strings are never
  hardcoded — they resolve through the i18n layer (`cs.json`/`en.json` keyed by the
  English canonical key, selected by `users.locale`); a hardcoded user-facing label
  is medium.
- TypeScript: no `any` at a module boundary (external input, DB row, API payload) —
  parse/validate at the edge, trust internal types after that.
- Secrets, tokens, and credentials never appear in a log call, an error message
  returned to a client, or a committed file.
- A process that owns a piece of state (per the module contract / ownership model)
  is the only writer to it — a second writer appearing anywhere is a high-severity
  ownership violation, independent of whether the write itself looks correct.
 
- A change that contradicts a rule stated in `docs/architecture/` without updating that
  document in the same pull request is medium. A local pattern (one module, one
  operation, one lock order) needs no document; asking for an ADR or architecture
  entry for one is not a finding, and a new backend ADR file is itself medium.
- Comments describe current behavior and non-obvious reasons. An added comment that
  carries an issue number, changelog narration ("now", "previously", "after the
  cutover") or an ADR/architecture citation for ordinary code is medium; a docstring on
  a self-explanatory function is low. A missing docstring is not a finding.
- Validate at the boundary, trust inside: a guard or "cannot happen" throw for a state
  the types or schema already exclude is low (a simplification), never a request for a
  test.
- Tests cover behaviors and acceptance criteria. A new behavior or criterion with no test
  is medium; a branch without its own test, or a missing test for a defensive or
  unreachable branch, is not a finding. Permission checks are tested on both sides and
  tenant isolation through the shared harness on real Postgres; missing either is high.
- A targeted `DELETE`/`UPDATE` must check the rows it actually affected (`rowCount` or
  `RETURNING`) and act on it. Reporting a zero-row write as success is high: the client
  that trusted it will not retry.
- A pre-check that decides whether a write is allowed, or builds the "prior state" a
  response reports, is a guard only inside the write's own transaction. One run before
  `BEGIN` or on another connection is high: a concurrent request can change the row in
  the gap.
- A numeric request field is validated against the storing column's domain (integer
  width, sign, range), not just `typeof number`. A value Postgres rejects reaching the
  query is high: the caller gets a 500 instead of a 400 naming the field.
- A migration that creates a table states `COMMENT ON TABLE <t> IS 'alldots:tenancy=tenant'`
  or `'alldots:tenancy=global'` in the same file. A tenant table also gets, in that file,
  `tenant_id uuid NOT NULL DEFAULT app_tenant_default() REFERENCES tenants(id)`,
  `ENABLE ROW LEVEL SECURITY`, the RESTRICTIVE `tenant_isolation` policy
  (`USING`/`WITH CHECK (tenant_id = (SELECT app_tenant_default()))`) and the PERMISSIVE
  `tenant_rows` policy (`USING (true) WITH CHECK (true)`). Global is only for
  identity-plane, admin-plane and operator tables that hold no user content. Missing any
  of these is high: an unclassified or unprotected table is invisible to the mechanical
  isolation guarantee.
- A unique index, unique constraint or primary key on a tenant table that does not lead
  with `tenant_id` is high, unless it is a server-generated surrogate key or is scoped by
  the server-generated id of a parent row in the same tenant (such as
  `properties (database_id, key)`). Unique and foreign-key checks ignore RLS, so a global
  key is an existence oracle and a cross-tenant collision.
- Tenant identity taken from a request body, query string, path segment, a header an
  untrusted caller can set, a job payload field, or model output is critical: the caller
  chooses whose data it reaches. Its only sources are the authenticated session, the
  queue job envelope stamped from the producer's scope, a NOTIFY payload stamped by its
  publisher, an internal-token-authenticated caller cross-checked against a row visible
  in that tenant, an MCP run credential, and a router function resolving an external
  identifier (a Graph subscription id, a Gmail address) to its tenant. So are the tenant that
  holds an item, or a database, property or view, that a session user's request names, among the user's own tenant and the spaces of
  their active memberships, and the personal tenant of the former owner of a space whose project's
  return has committed (`adapter/movedItems.ts`, and `doc:moved` on the socket). Three claims become a
  source once a membership read by the server confirms them, and are then not a finding: the
  space id of a space-scoped path, after the session user's active membership in it; the space
  a Semp chat's `space.*` tool names, after the run actor's active `owner` membership; and a
  space named in the body of a personal route or stored in a row of the user's own personal
  tenant, after that user's active membership with the role the operation requires (`owner`
  for the copy of an MCP server, what is made in the space from a linked mail thread and the
  confirmation of an Inbox card into a space with its settle job and undo, `owner` or `editor` for
  the attach of an Event and for adding a mail thread or taking it out, any member for a `replyTo`
  draft), read again in the space's
  transaction
  (`docs/architecture/tenancy-and-security.md`, *Trusted tenant sources*).
- New code that reads or writes a tenant table must run in a scope established from one
  of those sources, or as explicit system work under the next rule. New code that relies
  on the transitional sole-tenant fallback as its tenant, or that picks "the" user or
  tenant by earliest, first or `LIMIT 1`, is high, because it silently breaks the day a
  second tenant exists; it is critical when it lets one tenant reach another's rows.
  Pre-existing scope-less code the pull request neither adds nor changes is not reported.
 
- Cross-tenant system work enumerates tenants and does each tenant's work inside that
  tenant, and one tenant's failure must not skip the others. The alternative is a
  `SECURITY DEFINER` function owned by a dedicated `NOLOGIN BYPASSRLS` router role:
  column-level `SELECT` only, pinned `search_path`, `EXECUTE` revoked from `PUBLIC` and
  granted to one runtime role, returning only ids or numbers. Any of the following is
  critical, because it removes the second enforcement layer: granting a runtime role
  `BYPASSRLS`, superuser or table ownership; `SET row_security = off`; a permissive
  policy that widens visibility; one query reading several tenants' rows; one transaction
  that works in two tenants. The last has one exception,
  `projectTransfer/moveBetweenOwnTenants.ts`. It takes every tenant from the transfer it
  locks, enters each at most once and holds, under lock, the right of the transfer's
  person in each: for the move of a whole project the personal tenant and the space of
  its owner; for the move of a single item (direction `item`) the person's personal tenant
  and a space, which they own, or into which they move as an active editor, or their
  personal tenant and two spaces they both own. A return that has moved already, run again
  for rows that came late while the space is `deleting`, has no membership left to hold
  there; the space is still the one its locked transfer names and the personal tenant its
  owner's. Any other use of it is critical. Outside tests and `testSupport/`, it and
  `db/pool.ts` are the only code that sets `app.tenant_id`; a third place is critical.
- A `SECURITY DEFINER` function that reads or writes a tenant table without confining
  itself to `app_current_tenant()` (filtering by it, or verifying the referenced row's
  tenant) is critical: it runs with the owner's privileges and so bypasses RLS for any
  caller.
- An endpoint, socket frame, MCP tool or job must answer another tenant's id exactly as
  it answers a random id: same status, body and headers, and no branch such as an
  ETag/304 check taken before the tenant check. A difference is critical, because it
  tells the caller that the foreign row exists. The one exception is a session user who is a member of the tenant that
  holds the item: a request for an item, database, property or view that the asked tenant
  does not hold and another of their tenants does, moved or not, is answered `410 item_moved` or followed
  there (`adapter/movedItems.ts`), a link between two of the user's spaces, which no
  pointer can hold, is refused `409 item_link_elsewhere`, and a socket using its page is sent `doc:moved`.
- The SQL-injection finding of `tasks/security.md` item 2 (critical) covers test code, DDL
  and trigger or function bodies. Where a statement cannot take parameters, quote inside
  Postgres (`format('%I')`, `format('%L')`) or pass the value through a table or setting.
  A provably closed value (a literal union, a generated UUID) with that invariant stated
  beside the interpolation is not that finding.
- A new unique index or unique constraint on a table that has `INSERT … ON CONFLICT`
  statements whose arbiter names a different index, left unchanged and not named as a
  follow-up in the pull request description, is high: a conflict on the new index raises
  `23505` past the arbiter and surfaces as a 500 under concurrent writes. When the
  statement's outcome also lets one tenant infer another's row (a surviving global unique
  index on a tenant table), it is critical under `tasks/security.md` item 9.
- A test that asserts tenant isolation through the superuser pool (`getTestPool()`), or
  with two users of one tenant instead of two tenants, is high: superusers and table owners
  bypass row-level security, so the test passes whether or not isolation holds.
- A log line or error message carrying user content (item properties, mail subjects,
  bodies or addresses, file names, prompts, model output) is high: logs are not
  tenant-scoped. Log ids and counts.
- A new path that exposes database content to anyone, the signed-in person included, must
  take the databases of disabled app modules into account: through the reader's access check
  (`assertReaderDatabaseAccess`), the unreadable and closed lists, or `databaseClosedSql` (a database an
  app module owns or an inline database under an item it hides; `appModuleClosedSql` is the owner test
  alone, for a place that means the owner, so a new reader that uses only it leaks the inline databases). A path
  that reads items, relations, counts, facets, pages or schema without one of them leaks a
  closed database and is high (`docs/architecture/agents-approvals-and-ai.md`, *Per-database
  grants*). A new listing, count or lookup of items of Projects, Files, Inbox or Pages, and a new path that
  resolves one as a relation target, a link source, a derived project or the operand of a relation filter,
  must also leave out the satellites of a disabled app module (`appModuleSatelliteHiddenSql`). A satellite exists
  only for its app module, so a system project or a linked-only Files or Inbox item that shows through discloses a
  module the person switched off: high. A route that reads the data layer outside the generic
  service (the item path, the delete impact, a blob download, a Library custom route) must pass the person's
  reader or run the same checks (`isBlobHeldOnlyByHiddenItems`, `locateLibraryItem`), because none of the generic
  service's reader checks run on it and a closed database, a satellite or a blob only they hold would be served: high.
  So must a route keyed by a project id, which resolves the system project of a closed database unless it asks
  `isAppModuleSatellite` (`findProjectVisibleToPerson`, `requireProjectOpenToPerson`), and a report that groups by
  database (`appModuleClosedSql`): high.
  A new reader of the refs stored on Semp messages (an agent's context, a read allowance, a payload a client
  receives) must also leave out the `item`, `block` and `transcriptSegment` refs whose item a disabled app module
  hides (`listAppModuleHiddenItemIds`), or the ref shows an item of a closed database through it: high. So must
  a path that resolves a stored item id into a payload for a client or an agent, such as the change cards of a reply
  (`resolveSempHistoryChanges`) or the relation targets and related Inbox items of a ref's context: high. So must
  the validation of a ref at send time (`validateSempMessageRefs`): it refuses such a ref exactly as an id that names
  nothing, so neither the answer nor a stored ref tells the person that the item exists: high.
  A new reader of approval requests (the pending list, the queue, a count, the badge, a description, a notification, a
  ref on a Semp message or a lookup by id) must also leave out a request that names something a disabled app module
  hides (`approvalRequestClosedSql`), and answer a lookup or a decision by id as for an unknown request, or it tells the
  person the name of an item of a closed database: high (`docs/architecture/agents-approvals-and-ai.md`, *Requests
  that name a disabled app module's data*). The counts that do not ask are those that only feed a run's display status
  and name no request: `readPendingApprovalCounts` (the run list and the project agent summary) and
  `readPendingApprovalCountsOfAnswers` (the run list, per reply).
