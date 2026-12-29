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

## Separation

Everything an environment has is its own: compose project, the `db` and `edge` bridge networks
(`br-ad<env>-db`, `br-ad<env>-edge`), the Postgres volume `alldots-<env>_pgdata`, the data
directories `/srv/alldots/<env>/data/{files,mail-attachments}`, the secret files
`/srv/alldots/<env>/env/*.env` with independently generated values, the image repositories
`alldots-<env>/backend` and `alldots-<env>/postgres`, the uid its containers run as, and its deploy
keys. Only Caddy and the firewall are shared.

- Postgres sits on the `db` network only, which is `internal`: no route out of the host and none
  to anything but its own environment's api container. Nothing publishes the Postgres port.
- The api container owns the environment's network namespace; `ai-gateway`, `agents` and
  `transcribe` join it (`network_mode: service:api`), so the gateway stays on `127.0.0.1:3002` as
  the services expect and is never published. Only the API port is published, on the host's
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

Not part of this deployment: backups, the restore test, the dead-man ping and the stdio MCP
sandbox. Their systemd-era scripts are described in [`deploy/README.md`](../README.md) and do not
run on the Docker host.
