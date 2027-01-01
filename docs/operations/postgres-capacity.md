# PostgreSQL lock-table capacity

`max_locks_per_transaction=2048` is set with `command:` on the `postgres` service in
`deploy/docker/compose.yml` (and in the systemd-era `deploy/docker-compose.yml`) and on the restore test's disposable server in
`deploy/systemd/scripts/alldots-restore-test.sh` (`alldots-restore-test.test.sh` asserts the two
values are equal). `max_connections` stays at 100 and `max_prepared_transactions` at 0.

```
lock table total = max_locks_per_transaction × (max_connections + max_prepared_transactions)
```

`items` is one ordinary table (`backend/packages/data/src/db/migrations/0001_baseline.sql`), so a
statement on it locks the table and its five indexes whatever the number of tenants and
databases. No statement's lock count grows with the data; the widest transactions are the ones
that touch every tenant table once, such as the tenant export (`tenancy/tenantExportJob.ts`) and
the monthly restore test's row counts: every tenant table with its indexes.

2048 is headroom beyond what the schema needs: the image default of 64 (a 6,400-entry lock table
at 100 connections) also fits the widest transaction above.

## Shared-memory cost

Measured on PostgreSQL 16.15: `postgres -C shared_memory_size` reports 143 MB with the default
`max_locks_per_transaction=64` and 233 MB with 2048, so the setting costs about 90 MB of shared
memory.

## Connections of the API

`ALLDOTS_API_POOL_SIZE` (the `settings` group, 5 to 100, 10 when unset) is the most connections the request pool of
`alldots-api` opens. The listening connections of the sync server, of the tenant deactivation listener and of the
queue worker come out of it and are held, and requests and jobs share the rest; a request that finds none free waits
up to 10 s and then fails. `GET /api/sync/connect` and `POST /api/batch-read` read one tenant after the other, so
one of them holds at most one connection at a time, however many tenants it names.

The process holds further connections outside this pool: up to 4 of the read-aloud guard pool, and those of the
other services. All of them together have to stay under `max_connections`.

## Plans each connection keeps

The visibility conditions make Postgres plan a long reading statement for longer than it runs it, so every connection
of `createPool` sends a `SELECT` or `WITH` of 1,500 characters or more under a name and its plan is reused
(`backend/packages/data/src/db/planReuse.ts`). Postgres plans a named statement for its first five executions on a
connection and then decides whether one plan serves all. A connection names at most 100 statements and keeps them until
it closes. Two statements of the calendar timeline took about 330 KB together on PostgreSQL 18, so 100 such statements
are about 16 MB per connection. `SELECT * FROM pg_prepared_statements` shows those of the session that runs it.

## Watching use

```sql
SELECT count(*) FROM pg_locks;
```

## Operator step

`max_locks_per_transaction` is a postmaster-level setting: a changed value takes effect only when
the container is recreated.

1. Deploy the change to the environment (`deploy/docker/README.md`); the deploy recreates the
   `postgres` container with the new command.
2. Confirm the value on the host, using the container's own `POSTGRES_USER`:
   `docker exec alldots-<env>-postgres-1 sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SHOW max_locks_per_transaction"'`
   It must return the value in the compose file.
