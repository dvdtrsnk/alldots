# Migrations

Rules: [migrations and seeding](../architecture/migrations-and-seeding.md). The schema is one frozen
baseline plus later files that add indexes, because production holds the owner's real data.

## What a deploy runs

`backend/packages/data/dist/db/runMigrationsCli.js` (source `src/db/runMigrationsCli.ts`) does two
things, as the migrating role:

1. `runMigrations` (`src/db/migrate.ts`) applies the files the database lacks in filename order, each in one
   transaction together with its `schema_migrations` row: all of them to an empty database, only the later
   ones to an existing one.
2. `installQueueSchema` (`src/db/queueSchema.ts`) installs graphile-worker's own schema and gives the
   runtime roles their grants on it; that schema does not exist before graphile-worker creates it, so
   its grants cannot live in a SQL file. Every queue runtime runs the same step at start.

The seed CLI runs next ([seeding](seeding.md)), then the tenancy verifier. Integration tests build
their database the same way (`src/testSupport/globalSetup.ts`).

## The baseline

`0001_baseline.sql` is the schema of a fresh database, except the indexes the later files add: roles, extensions, functions, text
search configurations, tables with their keys, indexes, triggers and grants, foreign keys,
row-level security policies, default privileges, and tenant zero with its default AI budget.

Every object belongs to the migrating role, except the cross-tenant router functions, which belong
to `alldots_router` ([database roles](database-roles.md)). The `alldots:tenancy=` table comments are
read by the deploy-time tenancy verifier (`src/db/tenancyInvariants.ts`).

## Changing the schema

`0001_baseline.sql` and the data the seed and the module manifests store do not change. A change that cannot do without it needs
the owner's consent first and then follows
[the rules](../architecture/migrations-and-seeding.md#one-frozen-baseline).

A deploy records the hash of `0001_baseline.sql` per environment; the later files are not part of it. When it differs, dev's database and data are
recreated and a prod deploy is refused. Never answer that with `alldots-deploy prod reset-database`,
which destroys production's data. Deploy a release with the recorded baseline.

## Rollback

A rollback deploys the previous release tag again (re-run `deploy-production.yml` on it) without
touching the database. An index a later file added stays and the older release ignores it. Nothing else keeps
the schema compatible with an older release, so a rollback
is safe only when the two releases have the same baseline; across a baseline change the prod
deploy refuses it. Otherwise the way forward is a fixed release with the baseline production has.
