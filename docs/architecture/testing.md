# Testing

How tests are written and run in this repository. The `testing` skill
(`.bb/skills/testing/SKILL.md`) is the working checklist; this document is the policy it
implements. Mobile and web specifics live in their own skills and review rules.

## Policy

- **Test behaviour and acceptance criteria, not branches.** Each test states one observable
  behaviour of the unit under test: an Acceptance criterion, a documented contract, a failure
  path a caller can reach. Coverage of an `if` is not a goal in itself.
- **Do not add a test just because a branch exists.** A branch that is reachable and matters is
  covered by the behaviour it produces; a test named after the branch adds nothing.
- **No tests for unreachable or defensive branches.** A guard that only protects against a state
  the types or the database already rule out gets no test. If a defensive branch seems to need
  one, the branch is likely the thing to remove.
- **Prefer table-driven tests and shared fixtures.** Variations of one behaviour are one
  `it.each` / `describe.each` table, not copies of a test body. Repeated setup moves into a
  fixture in `testSupport/` rather than being re-written per file.
- **Both sides of every permission check.** A check that refuses something is tested on the
  refused path _and_ on the allowed path, through the real entry point. A refusal-only test
  still passes when the wiring that grants the allowed case is removed.
- **Multi-tenant isolation is tested**, for every read and write path that crosses tenant data,
  through the one shared harness (see [Tenant isolation harness](#tenant-isolation-harness)).
- **Integration tests use real Postgres.** No database mocks, no in-memory substitutes, no
  stubbed query layer. A test that needs a database belongs in the integration tier.
- **Fixtures are created through production write paths** (see [Fixtures](#fixtures)).
- **The tests an issue names are deliverables.** When an issue names a test, a harness or a
  file, that test is written with that harness against the real composition. A test that
  cannot be delivered is stated in the pull request, never quietly substituted.

## Backend test tiers

Three tiers, selected by filename; a file belongs to exactly one. Configs are at
`backend/vitest.unit.config.ts`, `backend/vitest.integration.config.ts` and
`backend/vitest.e2e.config.ts`; `pnpm run test:unit|test:integration|test:e2e` in `backend/`
runs them, and `pnpm run verify` runs all three plus lint, build and the static checks.

| Tier        | Files            | Database                                             | Tenant scope mode           |
| ----------- | ---------------- | ---------------------------------------------------- | --------------------------- |
| unit        | `*.unit.test.ts` | none; must not import any                            | pinned `warn` in the config |
| integration | `*.test.ts`      | one embedded Postgres per run, a database per worker | per file, `strict` default  |
| e2e         | `*.e2e.test.ts`  | same `globalSetup` as above                          | pinned `warn` in the config |

- Unit files must not import anything that reaches Postgres, directly or through
  `testSupport/testDb.ts`.
- E2e scenarios load real modules through `@alldots/module-registry` and wire them into the
  real queue and database as a composition root does; they assert cross-module behaviour no
  single package's suite exercises.
- All tiers resolve workspace packages to their TypeScript source through the config aliases.
- Integration runs files in parallel workers (see _Parallel integration workers_); e2e runs
  with `fileParallelism: false`. Both use `LOG_LEVEL=error` unless the developer overrides it.

### Global setup

`backend/packages/data/src/testSupport/globalSetup.ts` provisions the database for the
integration and e2e tiers:

- starts one `embedded-postgres` instance on a free port (`ALLDOTS_TEST_PG_PORT` pins one),
  UTF8 encoding, `max_locks_per_transaction=1024`, `max_connections=500`, durability off
  (`fsync`, `synchronous_commit`, `full_page_writes`: the cluster is discarded after the run),
  and sweeps stale `alldots-pg-*` directories;
- creates and migrates `alldots_test`, exports `TEST_DATABASE_URL` (used directly by e2e),
  `TEST_TEMPLATE_DATABASE`, `TEST_ADMIN_DATABASE_URL`, one runtime-role password for the run
  (`TEST_RUNTIME_ROLE_PASSWORD`, applied by `createRuntimeRolePool`) and a deterministic
  test-only `CREDENTIALS_MASTER_KEY`;
- runs the same schema steps, in the same order, as `backend/packages/data/src/db/runMigrationsCli.ts`
  (migrations, host-asset activation, queue schema and grants, tenant-scoped steps on a
  `alldots_data` pool). A step added to the CLI is added here too;
- exports `TEST_TENANT_ZERO_ID` (the tenant the migrations create) and drops the single-tenant
  guard index so the two-tenant harness can create more tenants;
- refuses to run when workspace roots do not resolve to source modules.

`resetDatabase(pool)` (`testSupport/testDb.ts`) truncates the schema and removes every tenant
except tenant zero, which keeps its id for the whole run.

### Parallel integration workers

`testSupport/workerDatabase.ts` is the first integration `setupFiles` entry:

- each worker (`VITEST_POOL_ID`) clones `alldots_test_w<id>` from the migrated template once
  and points `TEST_DATABASE_URL` at it, so files in different workers never share tables;
  files within one worker still share its database and call `resetDatabase` as before;
- every file holds a cluster-wide advisory lock for its whole run: shared normally, exclusive
  for the files in `testSupport/clusterExclusiveFiles.json`, which change roles or role
  passwords every worker sees. `workerDatabaseConfig.unit.test.ts` keeps that list equal to the
  integration files that contain such a statement;
- `ALLDOTS_TEST_WORKERS` pins the worker count; the default is half the cores, at most 6.
- A worker waiting for the clone lock or the cluster lock shows up in `pg_locks` next to the waiters of every other
  database on the server. A test that has to see a backend block observes only its own database through
  `testSupport/lockWaits.ts` (`waitForBackendBlockedBy` names the blocking backend); a bare
  `count(*) FROM pg_locks WHERE NOT granted` is answered by other workers' waits too.

A file that changes other cluster-wide state (a role, `ALTER SYSTEM`) belongs on the exclusive
list; scratch databases with unique names and terminating one's own backends do not.

vitest reports a test that passes its limit but cannot stop its body. After a failed test, an `afterEach` of
`testSupport/workerDatabase.ts` ends what the body still runs (`testSupport/leftoverWork.ts`) before the next
`beforeEach` truncates the tables:

- it looks at the client backends of the worker's own database that are not `idle`, cancels a running statement and
  terminates a session that is idle in a transaction, until several looks in a row find nothing. Each ended statement is
  printed to the console;
- work that is still there after 10 s fails the hook with an error that names it;
- a terminated session can add an unhandled "Connection terminated" error to the report of the failed run;
- a session a file keeps across tests (a pool, a queue worker, a listener) must be `idle` between them. One that runs a
  statement or holds a transaction open is ended with the leftover work of a failed test;
- a passed test pays nothing;
- a body that waits for a timer or a promise with no statement running and no transaction open is not found. What its
  idle sessions hold, such as a session-level advisory lock, stays.

CI splits the tier across `--shard` runners by measured duration, not by file count: the
sequencer in `backend/vitest.integration.config.ts` packs files by the milliseconds in
`testSupport/integrationFileDurations.json` and runs each shard's longest files first. A file
missing from that list counts as a median one, so a new file needs no entry; when the shards
drift apart, save the integration-shard job logs from one completed CI run and run
`node .github/scripts/integration-durations.mjs <log>…`.

A file is never divided between shards, so one file that runs past a shard's test step limit fails the shard. An
integration file measured over 600 s on CI is split into files that each run under it, and the new files get the
durations CI reports for them. Two suites are split this way. The route isolation suite (see "Spaces in the isolation
suites") grows by raising `SPACE_ROUTE_PARTS` in `tenantIsolationHarnessSpaceCases.ts` and adding the matching
`tenantIsolationSpaceRoutes<k>.test.ts`. The app module leak matrix (`appModulesLeakMatrixHarness.ts` in
`packages/data/src/__tests__/`) has one file per app module that owns a database, `appModulesLeakMatrix<Key>.test.ts`,
each with the data of all of them; `appModulesLeakMatrixFiles.unit.test.ts` fails when an app module has no file.

### Tenant scope mode per file

Production runs `ALLDOTS_TENANT_SCOPE=strict`: a data call outside a tenant scope throws
`TenantScopeMissingError`. The integration tier matches that per file:

- `testSupport/tenantScopeMode.ts` (a `setupFiles` entry) sets `strict` for every file, and
  `warn` only for files listed in `testSupport/tenantScopeWarnFiles.json`. A file whose path
  cannot be determined fails setup. A value the vitest process was started with overrides
  every file.
- The list only shrinks. `tenantScopeWarnFiles.frozen.json` is its pinned original;
  `testSupport/__tests__/tenantScopeWarnFiles.unit.test.ts` fails on an unsorted list, a
  duplicate, a missing file, an entry absent from the frozen copy, or a new file that switches
  itself to `warn`.
- A new integration file runs `strict`. Converting a listed file's fixtures to run in scope
  removes it from the list; nothing is ever added.
- `testSupport/__tests__/tenantScopeModeDefault.test.ts` asserts the tier really defaults to
  `strict`.

## What a test asserts

- **Failure paths assert what did not happen.** On a refusal or failure, assert the error
  _and_ the absence of side effects: no row written, no job enqueued, no notification, no
  realtime event.
- **Success paths assert exact results**: exact counts and exact values routed, not a delta of
  a running total, and not "at least one".
- **One scenario, one fixture.** Scenarios are not chained inside one test.
- **A concurrency claim needs a concurrent test.** Code or a docstring that claims
  serialisation, mutual exclusion or ordering is tested with real concurrency (a worker with
  concurrency of at least 2, explicit start/finish signals with timeouts) and assertions that
  hold whichever side starts first. Sequential calls prove nothing about a race.
- **Re-check neighbouring tests after adding a condition.** A new guard can make an existing
  race, retry or already-decided test stop early and pass for the wrong reason. Each existing
  test near the change must still reach the path its name describes.
- **A test must fail when the behaviour is removed.** A test that stays green with the code
  under test deleted is rewritten or removed.

## Tenant isolation harness

All multi-tenant tests use `backend/packages/data/src/testSupport/tenantFixtures.ts`; its
header comment is the reference. No test builds its own tenant or role setup. A seeded space comes from
`testSupport/spaceFixtures.ts` and a bound space Event from `testSupport/boundEventAttach.ts`.

- `createTestTenant(pool, { status })` creates a tenant; a cross-tenant test needs two tenants,
  not two users in one tenant.
- Isolation is asserted through `createRuntimeRolePool(adminPool, "alldots_data" | "alldots_side")`.
  The superuser pool from `getTestPool()` bypasses row-level security, so an isolation assertion
  on it proves nothing.
- Test SQL runs inside `withTenantTransaction(pool, tenantId, fn)`; production code runs inside
  `runInTenant` / `runAsSystem` (`backend/packages/shared/src/tenantScope.ts`).
  `withTenantTransaction` scopes only its own transaction; a verification read opens a new one.
- `inTenantZero(fn)` and `bindToTenantZero(target)` run a job producer (the choke point, a
  store) inside tenant zero so the jobs it enqueues carry a tenant.
- `createTenantZeroUser`, `tenantForNextTestUser` and `setTenantAiBudget` cover the common
  per-tenant setup.
- Never rely on `app_sole_tenant()` in a test: it stops resolving the moment a second tenant
  exists.
- Work that bypasses row-level security (an owner-pool step) is tested with at least two
  tenants for every join it makes: a source row in one tenant must never reach a target row in
  another.

### Spaces in the isolation suites

A space is a tenant with members, so the suites above also cover the space dimension; the membership check is the one
place that decides access to a space, and these cases are its gate. They run on the runtime role pool like every
isolation case.

- The route isolation suite is one harness (`tenantIsolationHarness*.ts`: the setup of the server, pools and two
  tenants, the helpers and the case tables `ROUTE_CASES`, `MCP_CASES` and `SPACE_CASES`) and five files that each set
  up that world in their own worker database. `tenantIsolationRoutes.test.ts` runs the personal form of every
  `surface: "api"` entry and the completeness checks, which compare the whole tables and fail when
  `tenantIsolationMcpOperations.test.ts` or a `tenantIsolationSpaceRoutes<k>.test.ts` is missing or does not register
  its cases. `tenantIsolationMcpOperations.test.ts` runs the MCP generic operations.
- `tenantIsolationSpaceRoutes1.test.ts` to `tenantIsolationSpaceRoutes3.test.ts` drive the `surface: "api"` entries of
  `ROUTE_MATRIX` in their space form (`/api/spaces/<id>` before the path) with the owner, an editor and a viewer of
  space A, a member of space B only and a user without spaces. Entry `i` of the api entries belongs to part
  `i % SPACE_ROUTE_PARTS + 1`, and each part seeds a space world of its own. An entry without `space` answers every
  one of them 404, like an unknown route. A `read` entry answers its success status to every member of A and the 404
  of an unknown space to the others. A `write` entry succeeds for the owner and the editor, answers a viewer 403
  `space_read_only` and the others that 404. An `owner` entry succeeds for the owner, answers an editor and a viewer
  403 `space_owner_required` and the others that 404. A refused caller leaves A's rows as they were, compared in every
  table with a `tenant_id` by a digest Postgres computes. Every entry that declares `space` needs a case in `SPACE_CASES`; a route whose declared
  `space` differs from the entry fails these cases. For each id such a request names, an id that exists only in space
  B or in the owner's personal tenant answers like a random id. The owner's and a member's own ids are the
  exception: a request for an item, database, property or view that the asked tenant does not hold and another of theirs does, moved or not, is answered `410 item_moved` or followed.
- A personal route can name a space too, in its path, its query, its body or a stored row: the space routes themselves,
  the copies of an MCP server and of a mail attachment, a task from a thread, an inbox proposal
  for a space. When it reads or changes the space for its caller, its case in `ROUTE_CASES` answers a user who is no
  member 404 `not_found` and every role that may not use it 403 `space_owner_required` or `space_read_only`, with the same
  comparison over the space and the caller's personal tenant (`expectRefusedUnchanged`). Some answers differ on purpose.
  The mail view of a space project is empty for whoever is no active member of the space. A proposal confirmed into a space that
  its user no longer owns is reopened, and what it made in the space stays. The owner who leaves gets 409
  `space_owner_cannot_leave`. A route that acts on the caller's own row alone answers whatever the space is: the merge
  proposals of an event leave out one whose space the caller is not in, and such a one can still be dismissed. No
  completeness check asks for the roles of a new personal route that names a space, so whoever adds one adds the case.
- `tenantIsolationRealtime.test.ts` shows that a write in a space reaches the sockets of its members, a member's own
  values only that member's, and nobody else's; that only members open its docs and a viewer's updates are not stored;
  that both end with the membership, on an open socket too, and that the space's frames end with the space.
  `tenantIsolationJobs.test.ts` runs the search, value link and
  heartbeat-action jobs of a space against the space's own rows, with the owner's personal tenant, another space and
  tenant zero as bystanders. It runs the pairing, reply and merge proposal jobs of the calendars with real work, a copy
  to pair, an answer to send and a look-alike to propose, once in the tenant the work belongs to and once in another; it
  compares `space_event_bindings` too, a global table that is in no tenant's fingerprint.
- `spaceMemberScope.test.ts` in the data package shows that a member scope whose membership is removed or left, or whose
  space is `deleting`, runs no statement through `pool.query`, `withTransaction` or `pool.connect`, and that a viewer's
  scope writes through no entry of the choke point, whether the edge read a `viewer` or the row became one after it.
  It lists every entry of the choke point as a write or a read, so a new entry has to be classified there.

## Fixtures

- Test state is built with the functions production uses: the choke point, the owning store's
  functions and the helpers exported from `@alldots/data/testSupport`
  (`backend/packages/data/src/testSupport/testDb.ts` and the `*Fixtures.ts` files beside it).
- Raw SQL `INSERT` / `UPDATE` is used only for a state the write path cannot produce, with a
  one-line comment saying why. A raw fixture skips hooks, ownership checks and derived fields,
  so the test would run against a state production never reaches.
- A fixture needed by more than one file is added to `testSupport/` once and reused.
- Fakes are limited to the outside world: provider transports, mail transports
  (`mailSendFakes.ts`), DNS (`dnsLookupStub.ts`), MCP contract servers (`mcpContractServers.ts`).
  Internal owners (accounting, dispatchers, stores, the choke point) are never faked to make a
  test pass.

## Cross-service composition

Services must not import each other (`no-service-to-service` in
`backend/dependency-cruiser.rules.json`), tests included. A test that must observe a path
through two services composes them as processes:

- The owning service's test spawns a **compiled fixture child** of the other service, kept under
  that service's `src/__tests__/fixtures/` (for example
  `services/alldots-ai-gateway/src/__tests__/fixtures/*Gateway.ts`,
  `services/alldots-agents/src/__tests__/fixtures/liveVoiceWorker.ts`), built by that service's
  existing build. The child composes the real production owners of its own service.
- Only **outbound provider transport** is replaced: the provider's fixed URL is redirected to an
  owned loopback listener that returns bounded synthetic protocol responses, and every
  unexpected destination is refused. Synthetic responses prove protocol composition, not model
  quality, and are labelled as such.
- Compiled workspace packages resolve through the test-only allowlisting resolver
  `services/alldots-transcribe/src/__tests__/fixtures/workspaceDistResolver.mjs` (wrapped, never
  widened, by a service-specific resolver where needed). It maps declared public workspace
  entries to built JavaScript and fails on anything else; it never falls back to source.
  Missing or stale builds fail the test.
- The child shares the run's database through a runtime-role connection passed in its
  environment, verifies that role is not a superuser and not `BYPASSRLS`, and binds only
  allocated `127.0.0.1` ports. IPC frames are typed and bounded and never carry credentials,
  raw text, audio or provider errors.
- The parent bounds startup, output and lifetime, awaits the child's exit, closes servers,
  sockets and pools in dependency order, and preserves the primary error over cleanup errors.
  It never kills by name or pattern.

## Test hygiene

- Restore everything global a test changes: `process.env`, module-level registries (reset in
  `beforeEach`), fake timers.
- Never patch a pooled client and return it to the pool; take a dedicated client or pool for
  fault injection.
- No dependence on wall-clock time, on row order without `ORDER BY`, or on one runtime's ICU
  output; derive locale-formatted expectations with the same `Intl` API the code uses.
- Settle every deliberately un-awaited promise before the resources it uses are released.
- Close every pool or client a test creates, in `afterAll` or `finally`.
- Observe a dependency through its public API, not its private tables (such as graphile-worker's
  `_private_*`). Where unavoidable, keep the access in one helper naming the version checked.
- Typed boundaries apply to tests: parse `unknown` instead of casting it; in Kotlin no `!!` or
  unchecked `as`, in Swift no force-unwrap, `try!` or `as!` on values from outside the code's
  own types.
- SQL rules apply to tests: every `query` has a row type, and values are never interpolated
  into SQL or DDL, a test trigger body included.

## Other platforms

- `web/` runs every `*.test.ts` / `*.test.tsx` with Vitest.
- `mobile/` tests sit beside the code they test (`commonTest`, Android `src/test` and
  `src/androidTest`, Swift XCTest bundles, `AlldotsUITests`) and run through
  `mobile/scripts/verify`; the policy above applies except for the database and vitest rules.
  Which layer tests what is defined by the mobile skills.
