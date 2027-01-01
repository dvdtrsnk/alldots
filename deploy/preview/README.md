# deploy/preview/

The preview manager of the Mac mini. One bb thread gets one backend and one database, reachable over the tailnet, so a
RoamRun build of the iOS app can be tried against the branch under work. It is a Node script with no dependencies of its
own (`preview.mjs`, helpers in `lib.mjs`). It runs only on the Mini.

```
node deploy/preview/preview.mjs up --thread <id> --worktree <path> [--no-build]
node deploy/preview/preview.mjs iteration --thread <id>
node deploy/preview/preview.mjs list
node deploy/preview/preview.mjs down --thread <id>
node deploy/preview/preview.mjs gc [--hours 6] [--dry-run]
node deploy/preview/preview.mjs install-gc [--hours 6]
```

## What `up` does

1. Takes the manager's lock, so previews are started one at a time.
2. Builds the backend of the worktree (`pnpm install --frozen-lockfile`, `pnpm run build`).
3. Starts the one persistent Postgres cluster of all previews on `127.0.0.1:54329` (the binaries of the
   `embedded-postgres` package, copied into the state directory, so the cluster survives the worktree).
4. Creates the thread's database, runs the baseline migrations, sets the runtime roles' passwords, seeds and verifies
   the tenancy. When the baseline migrations, the seed, a module manifest or a translation the seed writes into the
   database differs from what the database was made from, the database is created again, **with everything entered in it
   lost**, because a seeded database is never brought up to date. So is one whose making did not finish. Before the
   drop `up` names the changed files, or says that they are not known. Of a translation catalog only the keys the seed
   writes count: those under `seed.` and `journalWeeklyCleanup.task` (`isSeededKey` in `lib.mjs`; a seed that writes
   another catalog word adds its key there). Any other translation keeps the database.
5. Starts `services/alldots-api` on a free port from 4100 to 4199 as `alldots_data`, with `ALLDOTS_TENANT_SCOPE=strict`
   like production, and waits for `/healthz`. The AI gateway, the agents worker and the transcriber are not started;
   no mailbox is connected, so nothing syncs.
6. Creates the preview user through `POST /api/setup` (a 404 means the database already has one).
7. Publishes the backend with `tailscale serve --https=443 --set-path=/alldots-preview/<label>`, only on the tailnet. The tailnet access rules let a phone reach the Mini on a few ports only (443 among them), so previews share 443 and differ by path.
8. On the first run of a thread, gives it the label `T<n>` (a counter that is never reused) and renames the thread to
   `(0.1.0-T<n>-<slug>) Earlier title`.

It prints one JSON line: the thread, label, version (`0.1.0-T12-slug`), URL, the preview user's sign-in and the worktree.

## State

`~/Library/Application Support/alldots-preview/` (override with `ALLDOTS_PREVIEW_STATE_DIR`): `registry.json` (mode
0600, holds the passwords and tokens, and the digest of each file a database was made from), `pgbin/`, `pgdata/`, `files/<thread>/` and `logs/`. Nothing in it is read by the
repository's code.

## Retiring previews

`gc` retires the previews of threads archived at least `--hours` ago (6 by default) and of threads that no longer exist:
it stops the backend, removes its `tailscale serve` entry, drops its database and deletes its files. It asks `bb` for
exactly the threads in the registry and retires nothing when `bb` does not answer. `install-gc` installs the launchd job
`cz.alldots.preview-gc` that runs it hourly. `finish` retires nothing: the user can still try a merged branch.

## The app

A build made with `roamrun-build.sh --preview-json` is the dev variant (`app.alldots.dev`, never the production
`app.alldots`) and has `AlldotsPreviewServerURL`, `AlldotsPreviewLabel`,
`AlldotsPreviewIteration`, `AlldotsPreviewEmail` and `AlldotsPreviewPassword` in its Info.plist. With them the app
offers the `preview` deployment in its debug menu, starts on it (each new preview build forgets the choice of the
earlier one), signs the preview user in, and goes back to development, telling the user, when the preview does not
answer twice in a row. A normal build has none of the keys and none of this behaviour.

The preview user's password sits in the build's Info.plist. It is valid only in the preview databases on the tailnet,
which hold no real data.
