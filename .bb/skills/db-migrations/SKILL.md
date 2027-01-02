---
name: db-migrations
description: "The schema baseline and what the seed stores are frozen, because production holds the owner's real data - what to do when an issue needs a change of the schema or of stored data (stop and ask the owner first). Plus the rules that always hold for a table or an index: every table declares its tenancy with RLS, unique keys lead with tenant_id, new unique indexes are checked against ON CONFLICT arbiters. Load this BEFORE planning any change of the schema, the seed or stored data. Triggers on: backend/packages/data/src/db/migrations/, ALTER TABLE, CREATE TABLE, DROP COLUMN, ADD COLUMN, NOT NULL, DEFAULT, CREATE INDEX, CREATE UNIQUE INDEX, CONSTRAINT, COMMENT ON TABLE, tenant_id, ROW LEVEL SECURITY, CREATE POLICY, a column type change, a rename, ON CONFLICT next to a new unique index, an index drop, the seed, and any wish to backfill or convert stored data. Skip only when the change touches no schema and no stored data shape."
---

# Migrations

Policy and mechanism: `docs/architecture/migrations-and-seeding.md`.

## The baseline is frozen

Production has held the owner's real data since 2026-12-28:

- `backend/packages/data/src/db/migrations/0001_baseline.sql` (comments
  included) and the data the seed and the module manifests store do not change.
  Production records the baseline's
  hash and refuses another one.
- Never run `alldots-deploy prod reset-database`: it destroys the data.
- An issue that cannot do without a change of the schema or of stored data:
  stop and ask the owner first. With consent, try the change on a copy restored
  from a backup, and back up the database and the files in full before the
  release that carries it.
- An index the owner agreed to is a new file `NNNN_<name>.sql` next to the
  baseline, listed in the `schemaCore` manifest; the next deploy applies it in
  place. Never edit a file an environment has applied.
- No mechanism for any other change exists; it is decided with the first one. Do
  not invent a migration framework.
- Dev, preview and test databases are made from the baseline and the later files.

## Always

These hold for a change the owner agreed to.

**Every table declares its tenancy** in the file that creates it:
`COMMENT ON TABLE <t> IS 'alldots:tenancy=tenant'` (or `global`, only for
identity-plane, admin-plane and operator tables without user content). A tenant
table gets `tenant_id`, RLS and both policies:

```sql
CREATE TABLE widgets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app_tenant_default() REFERENCES tenants(id),
  -- ... application columns follow, so the comma above is required
);
COMMENT ON TABLE widgets IS 'alldots:tenancy=tenant';
ALTER TABLE widgets ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON widgets AS RESTRICTIVE
  USING (tenant_id = (SELECT app_tenant_default()))
  WITH CHECK (tenant_id = (SELECT app_tenant_default()));
CREATE POLICY tenant_rows ON widgets AS PERMISSIVE
  USING (true) WITH CHECK (true);
```

- Every unique index, unique constraint or primary key on a tenant table leads
  with `tenant_id`, except a server-generated surrogate key or a key scoped by a
  same-tenant parent's server-generated id. Unique and foreign-key checks ignore
  RLS, so anything else is a cross-tenant existence oracle.
- Grants follow `docs/operations/database-roles.md`.

**Indexes change what existing statements do.** Before adding a unique index,
grep every `INSERT … ON CONFLICT` on the table: an arbiter absorbs conflicts
only on the index it names, any other raises `23505`. Before dropping or
reordering an index, find the queries that rely on its leading columns.
