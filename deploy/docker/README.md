# deploy/docker/

The backend runs on one Debian host with Docker as two separate environments:

| Environment | URL                           | Compose project | Linux user     | API on the host   | Deployed from                      |
| ----------- | ----------------------------- | --------------- | -------------- | ----------------- | ---------------------------------- |
| prod        | `https://api.alldots.app`     | `alldots-prod`  | `alldots-prod` | `127.0.0.1:18080` | a `vMAJOR.MINOR.PATCH` release tag |
| dev         | `https://api-dev.alldots.app` | `alldots-dev`   | `alldots-dev`  | `127.0.0.1:18081` | every push to `develop`            |

Rules: [delivery-and-operations.md](../../docs/architecture/delivery-and-operations.md#deploy).
Each site serves `/api/*`, `/mcp` and `/healthz` and answers 404 for everything else; the web
client is not served from this host.

## Files

- `backend.Dockerfile` — the one backend image: every service of `backend/services` and the
  migration, seed and tenancy CLIs, built from `backend/` and `shared/`, with `ffmpeg` for
  transcription. The build ends with `backend/scripts/check-native-entrypoints.mjs`.
- `postgres.Dockerfile` — Postgres 16 with the Czech Hunspell dictionary installed as
  `cs_cz.dict`/`cs_cz.affix` in `tsearch_data`, which the baseline activates.
- `compose.yml` — one environment, interpolated from the project's non-secret
  `/srv/alldots/<env>/compose.env`. Installed on the host as
  `/usr/local/lib/alldots/compose.yml`; a deploy never uses a compose file from the uploaded source.
- `Caddyfile` — the shared reverse proxy: automatic TLS for both domains, HSTS, the request-body
  limits (16 MB, 2 GB for `POST /api/files` and `POST /api/spaces/<id>/api/files`), and no secret of
  a URL or header in the log: query strings, the token of a calendar feed address, `Referer`,
  `Location` and `X-Goog-Channel-Token` are removed from every line. Installed as
  `/etc/caddy/Caddyfile` for the host's `caddy.service`.
- `ship.sh` — deploys a commit or tag from a checkout and checks the result (below).
- `host/provision.sh` — idempotent host setup, run as root from a checkout.
- `host/alldots-deploy` — the root deploy helper (`/usr/local/sbin/alldots-deploy`).
- `host/alldots-ssh-entry` — the forced command of every deploy key.
- `host/alldots-egress`, `host/alldots-egress.service` — container egress rules.
- `host/alldots-backup`, `.service`, `.timer` — the nightly backup of prod; `host/alldots-backup-expired`
  is its retention rule and `host/alldots-restore-database` restores one (below).
- `mini/` — the nightly pull of the backups to the Mac mini.

## Separation

Everything an environment has is its own: compose project, the `db` and `edge` bridge networks
(`br-ad<env>-db`, `br-ad<env>-edge`), the Postgres volume `alldots-<env>_pgdata`, the data
directories `/srv/alldots/<env>/data/{files,mail-attachments}`, the secret files
`/srv/alldots/<env>/env/*.env` with independently generated values, the image repositories
`alldots-<env>/backend` and `alldots-<env>/postgres`, the uid its containers run as, and its deploy
keys. Only Caddy and the firewall are shared.

- Postgres sits on the `db` network only, which is `internal`: no route out of the host and none
  to anything but its own environment's network namespace and the one-shot `migrate` and
  `db-roles` containers. Nothing publishes the Postgres port.
- The `netns` container owns the environment's network namespace and runs nothing else; `api`,
  `ai-gateway`, `agents` and `transcribe` join it (`network_mode: service:netns`), so the gateway
  stays on `127.0.0.1:3002` as the services expect and is never published, and a service that
  crashes and restarts keeps the network of the others. Only the API port is published, on the host's
  loopback, for Caddy.
- `alldots-egress` rejects new connections from either `edge` bridge to `10/8`, `172.16/12`,
  `192.168/16`, `169.254/16` (cloud metadata) and `100.64/10`, which covers the other
  environment's networks. Tenants choose outbound targets (MCP, IMAP, SMTP, web push), so this is
  the host layer behind the in-code address checks; a server on a private address is unreachable.
- Backend containers run as the environment's uid with a read-only root filesystem, no
  capabilities and `no-new-privileges`; only `/tmp` (tmpfs) and the data directories are writable.
- ufw allows inbound 22, 80 and 443 only. Published ports are bound to `127.0.0.1`, so Docker's
  own forwarding never exposes them.
- There is no stdio MCP sandbox in this deployment: `ALLDOTS_MCP_LAUNCH_SOCKET` is unset, so a
  `stdio` MCP server is refused with `stdio_sandbox_unavailable`. HTTP MCP servers work.

## Secrets

`/srv/alldots/<env>/env/<group>.env` (`root:root 0600`, directory `0700`) uses the groups and
templates of [`deploy/shared/env/`](../shared/env/); compose loads them as root and each service
gets exactly the groups listed in `compose.yml`:

| Service      | Groups                                                           |
| ------------ | ---------------------------------------------------------------- |
| `api`        | `data-role`, `master-key`, `gateway-token`, `api`, `settings`    |
| `agents`     | `data-role`, `master-key`, `gateway-token`, `agents`, `settings` |
| `transcribe` | `data-role`, `gateway-token`, `settings`                         |
| `ai-gateway` | `side-role`, `gateway-token`, `ai-gateway`                       |
| `postgres`   | `postgres`                                                       |
| `migrate`    | `migrate`                                                        |
| `db-roles`   | `postgres`, `data-role`, `side-role`                             |

`provision.sh` writes a group file only when it does not exist, from its template, with fresh
random passwords, tokens and keys and the environment's `APP_BASE_URL`; it never prints or
overwrites a value. Paths inside the container (`FILES_STORAGE_DIR`, `MAIL_ATTACHMENTS_DIR`),
`PORT`, `LISTEN_HOST`, `TRUST_PROXY` and `APP_VERSION` are set by `compose.yml`.

Provider credentials are added by an operator editing the environment's files and deploying
again; nothing generates them. `ai-gateway` starts only when `ANTHROPIC_API_KEY`,
`OPENAI_API_KEY`, `DEEPINFRA_API_KEY` and `PYANNOTEAI_API_KEY` are all set in its
`ai-gateway.env` (its startup requires every one); without them AI features fail per request and
everything else works. Mail OAuth, external sign-in, SMTP, web push and APNs follow the comments
in `deploy/shared/env/api.env.example`; an empty value leaves that feature unavailable.

`/srv/alldots/<env>/env/bootstrap-user.env` (`EMAIL=`, `PASSWORD=`) is optional. When it exists,
every deploy calls `POST /api/setup` with the environment's `SETUP_TOKEN`, which creates that
first account on an empty database and is a no-op once any user exists.

## Deploying

A deploy is `git archive <label> backend shared deploy`, gzip'ed, sent on stdin to
`ssh alldots-<env>@<host> deploy <label>`. The key's forced command (`alldots-ssh-entry <env>`)
allows only `deploy <label>` and `status`, and runs `sudo alldots-deploy <env> …`; the sudoers
rule allows each deploy user exactly its own environment's two actions. A deploy key has no shell,
no forwarding and no other command. prod accepts only a `vMAJOR.MINOR.PATCH` label from a deploy
key; dev accepts a full commit SHA or a release tag.

`alldots-deploy <env> deploy <label>`, under a per-environment lock:

1. unpacks the archive (at most 256 MB) as the environment's user and builds
   `alldots-<env>/backend:<label>` and `alldots-<env>/postgres:<label>` on the host;
2. compares the SHA-256 of the baseline migrations with the one the database was created from.
   On a change, dev drops its database and data and starts from an empty one; prod refuses
   the deploy; never answer that with `reset-database`, which destroys the owner's data
   ([migrations-and-seeding.md](../../docs/architecture/migrations-and-seeding.md));
3. starts Postgres, runs `migrate` (migrations, queue schema, seed, tenancy verification as the
   owner role) and `db-roles` (the runtime roles' passwords);
4. starts the services with `APP_VERSION=<label>`, waits until every container runs and the api
   container is healthy, and requires `http://127.0.0.1:<port>/healthz` to answer 200;
5. records the deployed version in `compose.env`, creates the bootstrap account if configured, and
   keeps the three newest images per repository.

A failure in steps 1 and 2 changes nothing that runs (except dev's reset in step 2). A failure in
step 3 leaves the services on their previous image, with Postgres possibly restarted on the new
one; a failure in step 4 can leave the new containers starting. The next deploy replaces them.

`deploy/docker/ship.sh <env> <label> [ssh options]` does the upload, then requires
`status` to report `version: <label>` and `https://<domain>/healthz` to answer 200. GitHub
Actions runs it from [`deploy-development.yml`](../../.github/workflows/deploy-development.yml) on
every push to `develop` and from
[`deploy-production.yml`](../../.github/workflows/deploy-production.yml) on every release tag. From
a workstation with a deploy key:

```sh
deploy/docker/ship.sh dev "$(git rev-parse origin/develop)" -i ~/.ssh/alldots-dev-deploy
deploy/docker/ship.sh prod v1.2.3 -i ~/.ssh/alldots-prod-deploy
ssh -i ~/.ssh/alldots-dev-deploy alldots-dev@159.195.254.7 status
```

Rolling back is deploying the previous label again; the database is not touched, so it is safe
only when both labels have the same baseline.

## Operating the host (root)

- Provision or update host files: copy the repository's `deploy/` to the host and run
  `deploy/docker/host/provision.sh`. Deploy keys are `/srv/alldots/<env>/deploy-keys.pub`
  (one public key per line); `provision.sh` renders them into the root-owned
  `/var/lib/alldots-<env>/.ssh/authorized_keys` as
  `restrict,command="/usr/local/lib/alldots/alldots-ssh-entry <env>" <key>`.
- `alldots-deploy <env> status`, `alldots-deploy <env> reset-database` (drops the environment's
  database and data; root only; never on prod, which holds the owner's data).
- An operator running `alldots-deploy prod deploy <full-sha>` as root may deploy a commit to prod,
  for bringing up a host before a release can run on it.
- Logs: `journalctl -t alldots-<env>-api-1` (likewise `-agents-1`, `-transcribe-1`,
  `-ai-gateway-1`, `-postgres-1`), Caddy in `journalctl -u caddy`.

Not part of this deployment: a scheduled restore test, the dead-man ping and the stdio MCP
sandbox. Their systemd-era scripts are described in [`deploy/README.md`](../README.md) and do not
run on the Docker host.

## Backups

Only prod is backed up. `alldots-backup.timer` runs `alldots-backup` at 02:30 host time and writes
to `/var/backups/alldots/prod` (`root:root 0700`):

- `snapshots/<UTC stamp>/` — `database.dump` (custom format, without the rows of `tenant_keys`),
  `roles.sql` (roles without passwords), `files/`, `mail-attachments/`, `env/` with
  `CREDENTIALS_MASTER_KEY`, `compose.env`, `manifest.json` (deployed version, baseline hash) and
  `SHA256SUMS`. The newest of each of the last 14 days and 8 weeks that have one are kept;
  unchanged files are hard links between snapshots.
- `keys/<UTC stamp>/` — `tenant-keys.dump` and `tenant-deletions.ledger`; the newest of each
  of the last 7 days that have one are kept. They are apart
  because deleting a tenant's key is what makes its secrets unreadable
  ([tenancy-and-security.md](../../docs/architecture/tenancy-and-security.md#third-party-secrets)).
- `last-success` — stamp and version of the newest complete run.

A backup holds the deploy lock while it dumps and copies, so a deploy or `status` started in that
minute is refused and can be repeated. A failed run exits non-zero, shows in
`systemctl --failed` and `journalctl -u alldots-backup`, and leaves `last-success` unchanged. A
backup by hand is `systemctl start alldots-backup.service`.

The second copy is on the Mac mini, which pulls it; the host has no access to the Mini.
`mini/install.sh`, run there from a checkout, installs `alldots-backup-pull` into
`~/Developer/Services/alldots-backup/` (`0700`) and the launchd agent `cz.alldots.backup-pull`
(04:30, over ssh with the operator's root key). It verifies each `SHA256SUMS` and keeps 30 daily and
12 weekly snapshots and 7 daily keys. `pull.log` ends with `FAILED` after a failure, which includes
a host whose newest backup is older than 30 hours; `last-success` there is the newest stamp it holds.

Both copies contain every secret of prod in clear text: whoever can read them can read everything.

## Restoring

Run as root on the host, in one shell. The snapshot can be of any age; the keys
directory is always the newest one. Nothing here touches dev.

```sh
B=/var/backups/alldots/prod
SNAPSHOT="$B/snapshots/<stamp>"
KEYS="$(ls -d "$B"/keys/* | tail -n 1)"
prod() { docker compose -f /usr/local/lib/alldots/compose.yml -p alldots-prod --env-file /srv/alldots/prod/compose.env --profile ai "$@"; }
```

1. On a new host, or when the copy on the host is lost, copy the backup from the Mini to
   `/var/backups/alldots/prod` first (`rsync -a snapshots keys`, `chown -R root:root`). On a new host
   run `provision.sh`, then replace the generated secrets **before the first deploy**:
   `cp "$SNAPSHOT"/env/*.env /srv/alldots/prod/env/ && chmod 0600 /srv/alldots/prod/env/*.env`.
2. If `alldots-deploy prod status` does not report the `version` of `$SNAPSHOT/manifest.json`, deploy that
   label. When its baseline differs from the running one, the deploy is refused: stop and
   ask the owner, because going on means deleting the current database and files.
3. Stop the nightly backup and the services, restore the database and the files. A backup taken before
   step 5 would lack the later deletions and become the newest keys directory:

   ```sh
   systemctl stop alldots-backup.timer alldots-backup.service
   prod stop api agents transcribe ai-gateway
   alldots-restore-database alldots-prod-postgres-1 "$SNAPSHOT" "$KEYS"
   for d in files mail-attachments; do
     rsync -a --delete --chown=alldots-prod:alldots-prod "$SNAPSHOT/$d/" "/srv/alldots/prod/data/$d/"
   done
   ```

4. Check the ledger of deletions before it is replayed. The step works on a copy and leaves the one
   of the backup as it is:

   ```sh
   install -m 0644 "$KEYS/tenant-deletions.ledger" /tmp/alldots-deletions.ledger
   ```

   First ask which script wrote the ledger. The changed `alldots-backup` leaves out a space whose
   project went back to its owner for as long as that account exists; an older one always names it.
   Replaying such a space on a snapshot in which the project is still shared erases the project.
   - `$KEYS` was made after `provision.sh` brought the changed `alldots-backup` to the host that wrote
     it: run the statement below all the same. Rule 1 applies to every listed id; every other id stays
     in, listed or not, and no rule that takes an id out applies. Such a ledger names a returned space
     only once the account that got the project back is deleted. The project is then usually gone with
     it, but it can live with another owner, shared again after the return and handed over. Take no id
     out without the owner of the product: a project can also be handed over after the snapshot, come
     home to its new owner and be deleted with that person's account. The restored database still names
     the former owner, who is not in the ledger, and the project must be deleted all the same.
   - `$KEYS` was made before that: the ledger is an old one, and all three rules below apply.
   - You cannot tell: stop and ask the owner of the product.

   List the ids of the ledger that are a shared project in the restored database. The statement only
   reads:

   ```sh
   docker exec -i alldots-prod-postgres-1 sh -c \
     'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-psqlrc --set=ON_ERROR_STOP=1 --set=ledger="$1"' \
     sh "$(cat /tmp/alldots-deletions.ledger)" <<'SQL'
   SELECT s.id AS space, u.tenant_id AS owner_tenant,
          CASE WHEN u.tenant_id IS NULL THEN 'no active owner'
               WHEN u.tenant_id = ANY (l.ids) THEN 'in the ledger'
               ELSE 'not in the ledger' END AS owner
     FROM (SELECT string_to_array(:'ledger', E'\n')::uuid[] AS ids) AS l
     JOIN tenants s ON s.id = ANY (l.ids) AND s.kind = 'space' AND s.status IN ('active', 'suspended')
     JOIN space_profiles p ON p.tenant_id = s.id AND p.project_item_id IS NOT NULL
     LEFT JOIN tenant_memberships m ON m.tenant_id = s.id AND m.role = 'owner' AND m.state = 'active'
     LEFT JOIN users u ON u.id = m.user_id
    ORDER BY s.id;
   SQL
   ```

   For each listed `space` apply the first of these rules that fits:
   1. There is no active owner, or you cannot rule out that the project was handed over to another
      owner after the snapshot: stop and ask the owner of the product. This holds whether or not the
      ledger names the owner of the restored database, because the ids alone do not tell whose the
      project was in the end.
   2. `not in the ledger`: the owner's account was not deleted, so the project went home by a return.
      Take the id of the space out of the copy (`sed -i '/<space id>/d' /tmp/alldots-deletions.ledger`).
   3. `in the ledger`: the owner's account was deleted, and the space it still owned with it, or the
      project that had come home to it. The id stays.

5. Repeat the account deletions completed after the snapshot with the copy of step 4. A refused tenant
   stops here ([deploy/README.md](../README.md#re-applying-account-deletions-after-a-restore-issue-1078)):

   ```sh
   prod run --rm --no-deps -v /tmp/alldots-deletions.ledger:/ledger:ro api \
     sh -c 'DATABASE_URL="$ALLDOTS_API_DATABASE_URL" node packages/data/dist/tenancy/replayTenantDeletionsCli.js /ledger'
   ```

6. `prod up -d --wait` and `systemctl start alldots-backup.timer`, then `alldots-deploy prod status` and
   a sign-in.

A project whose sharing ended after the snapshot is shared again after the restore, as it was in the
snapshot and with the members of that time; its owner ends the sharing again. When it had been handed
over since the snapshot and the former owner's account was deleted, step 5 refuses that account as
`spaceOwned` and stops.

To prove a backup without touching prod, start a container of the same Postgres image without a
network or a published port, restore into it, compare, and remove it with its volume:

```sh
docker run -d --name alldots-restore-check --network none -e POSTGRES_USER=alldots_owner \
  -e POSTGRES_DB=alldots -e POSTGRES_HOST_AUTH_METHOD=trust \
  "$(docker inspect -f '{{.Config.Image}}' alldots-prod-postgres-1)" postgres -c max_locks_per_transaction=2048
alldots-restore-database alldots-restore-check "$SNAPSHOT" "$KEYS"
docker rm -f -v alldots-restore-check
```
