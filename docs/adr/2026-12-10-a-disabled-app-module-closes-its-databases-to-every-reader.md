---
status: accepted
date: 2026-12-10
area: [backend, mobile]
supersedes: []
superseded-by: null
---

# A disabled app module closes its databases to every reader

## Context

The owner wants optional parts of Alldots, such as Books, Movies/TV and Recipes, to be switched off in Settings. A
switched-off part is not shown anywhere: no screen, no search result, no related list, and no agent (Semp, a project
agent, an `/mcp` client) can read it, write it or be told about it. Its data is never deleted; switching it back on
shows everything as it was. The choice is stored on the server so every client and every later platform follows it.
New accounts start with every optional part switched off.

This record calls such a part an **app module**. The word *module* alone already names a module-registry manifest
(`ModuleRegistry`, `*ModuleManifest.ts`), which is a code unit, not a user choice: the `library` manifest declares both
Books and Movies/TV, and the Transcripts database is declared by `systemDatabases` next to Projects, People and Events.
App modules therefore do not map onto manifests.

What existed when this was decided:

- `ModuleRegistry` takes an `ActiveModuleIdsSource`, but `fullModuleRegistry.ts` marks every manifest active, the
  registry is built once per service, and about ten call sites keep a snapshot of its projections for the life of the
  process. Custom routes, tasks and capabilities are projected once at startup. Generic item reads do not consult it.
- Per-database access for agents (`backend/packages/data/src/agentGrants/agentDatabaseAccess.ts`, described in
  `docs/architecture/agents-approvals-and-ai.md`, *Per-database grants*): one SQL expression decides `none`, `read` or
  `write` for an agent project or an external `/mcp` client, the point check locks its decision row `FOR SHARE` inside
  the guarded transaction, and every listing, relation expansion, aggregation and search path takes the list of
  unreadable databases. A person is passed as no reader at all, so human REST reads are not checked.
- Database flags that look reusable but are not: `archived_at` puts a database in the trash and purges it after the
  retention period; `sensitive` is monotonic by design and redaction of stored agent history relies on that;
  `systemActive=false` on a system project makes it deletable and searchable; `overview_hidden` only hides a row on the
  mobile Overview and hides no data.
- The schema is one baseline recreated on every deploy (`docs/architecture/migrations-and-seeding.md`), so there are no
  existing accounts to migrate.

Rejected:

- **Per-tenant activation in the module registry.** It would need a tenant-aware source behind every process-wide
  snapshot and startup projection, a split of the `library` manifest, Transcripts moved out of `systemDatabases`, and it
  would still not reach generic item reads.
- **A Postgres row-level-security policy that hides the rows.** It is the strongest guarantee, but the integrity work
  that must keep running on hidden data (cleanup hooks when a visible item is deleted, link rules, restore, purge,
  export) runs on the same roles and would stop seeing it.
- **Hiding on the clients only.** Agents, search, related lists and every client not yet written would still see the
  data.

## Decision

- **Catalog.** App modules are a constant catalog in backend code (`APP_MODULES`): each entry has a canonical camelCase
  key and the `owner_module_id` values of the databases it owns. The first entries are `books`, `movies` and
  `recipes`. Manifests and the module registry are not changed by this decision.
- **Storage.** `tenant_app_modules (tenant_id, module_key, enabled, updated_at)` holds one row per catalog key per
  tenant, under the same row-level security as every tenant table. Provisioning inserts every catalog key with
  `enabled = false`. A catalog key without a row counts as disabled, so the gate fails closed.
- **Who changes it.** Only a signed-in person, through `GET` and `PATCH /api/app-modules`. No agent tool, generic
  operation or `/mcp` tool exposes it, because switching an app module is a user preference, not data an agent proposes.
- **Closed databases.** A database whose `owner_module_id` belongs to a disabled app module is *closed*. The point check
  of a guarded read or write reads the tenant's app-module rows inside its transaction and locks them `FOR SHARE`. A
  `PATCH` that disables an app module updates a locked row and therefore waits for every transaction that passed the
  check. The lists that leave closed databases out of listings, relations and aggregations read without a lock: a
  transaction that has only read them is not waited for. Enabling may insert a missing row; a transaction that read
  the module as closed then returns nothing, which is the safe direction.
- **Every reader.** A closed database is `none` for every reader: an agent project, an external `/mcp` client and, new
  with this decision, the signed-in person. For agents the closure is decided before grants and before per-turn read
  allowances, so neither can open it. For the person, the generic reads take a person reader whose only closed
  databases are those of disabled app modules.
- **Nothing shows through.** Relation targets in a closed database are omitted, not returned as `{ id, hidden: true }`.
  Relation properties of open databases that point into a closed database are omitted from schemas and item values.
  Counts, related collections, facets, rollups and breadcrumbs leave closed data out.
- **Satellites.** Items of open databases that exist only for a disabled app module are hidden with it: the system
  project that owns a closed database, and an item of a Files or Inbox database whose live relation edges, at least
  one, all lead to items of closed databases. This is not transitive. An item that also links to visible data stays
  visible.
- **Writes.** A write the actor requested against a closed database is refused with 403 `app_module_disabled`, next to
  `database_archived`. Writes that hooks, link rules and cascades perform as a consequence of an allowed write are not
  refused, so integrity keeps holding while an app module is off.
- **Work in the background.** Work that a disabled app module would start does not start. Its heartbeats do not fire,
  the Inbox neither targets nor proposes into its databases, and its routes refuse. Work already running finishes and
  stores its result, which is hidden. Nothing of a closed database is purged from the trash while it is closed.
- **Semp history.** Free text already stored in conversations, run events and compaction checkpoints stays as it is.
  References to items of closed databases are omitted from the context the agent receives and from the message
  payloads clients receive.
- **Clients.** The server is the authority, so server-driven screens hide closed data without client changes. A client
  reads `/api/app-modules` only for its hard-coded entry points and for the Settings screen. A change publishes the
  tenant-wide realtime scope `appModules` after commit. A client reloads on it, and the Apple app also drops its
  offline answer cache. Mobile copy for app modules is localized natively from the typed key
  ([[2026-10-24-mobile-copy-localized-natively-from-typed-state]]), and the Settings screen is delivered Apple first
  ([[2026-11-15-apple-first-delivery-of-the-mobile-design]]).
- **No dependencies yet.** No app module depends on another; each depends only on core databases. No dependency
  mechanism is built until the first real dependency exists, and that dependency comes with its own record
  ([[2026-09-10-no-speculative-generality-beyond-issue-scope]]).

## Consequences

- Every new path that exposes database content to anyone, a person included, must take the closed databases or call the
  gate, or it is a leak. The human REST surface loses the property "not checked" that
  `docs/architecture/agents-approvals-and-ai.md` stated for it.
- After the deploy that ships this, every account, the owner's included, starts with Books, Movies/TV and Recipes
  switched off until they are switched on in Settings.
- A trashed item of a closed database whose retention passed while it was closed is purged on the first purge run after
  its app module is switched back on.
- Text about a disabled app module that Semp already wrote or read stays in that conversation's history, and an agent
  replaying that history sees it.
- `overview_hidden` stays a separate, cosmetic choice: hiding a row on the Overview does not disable an app module.
- Transcripts and Recordings become one app module, `transcripts`, in a later step; it touches calendar, journal,
  related lists, the Inbox, people's last contact and the transcription service. Health records, Sleep and the Finance
  placeholder are candidates after that. Journal cannot become an app module, because every Inbox item needs a Journal
  day.
