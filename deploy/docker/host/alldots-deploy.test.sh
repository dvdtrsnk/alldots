#!/usr/bin/env bash
# Tests how alldots-deploy treats a prod database created from another baseline: it refuses, says not to
# reset, and touches neither the containers nor the data. Host commands are stand-ins, and the script
# runs against a temporary directory instead of /srv/alldots. Runs on Linux and macOS:
#   deploy/docker/host/alldots-deploy.test.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

fail() {
  echo "FAIL $1" >&2
  cat "$work/output" >&2
  exit 1
}

mkdir -p "$work/bin" "$work/srv/prod/"{env,state,build,data/files,data/mail-attachments}
sed "s#/srv/alldots/#$work/srv/#" "$here/alldots-deploy" >"$work/alldots-deploy"
touch "$work/srv/prod/env/ai-gateway.env" "$work/srv/prod/data/files/kept"

stub() {
  printf '#!/bin/sh\n%s\n' "$2" >"$work/bin/$1"
  chmod +x "$work/bin/$1"
}
stub docker "echo \"\$*\" >>'$work/docker.log'"
stub flock 'exit 0'
stub chown 'exit 0'
stub id 'echo 1000'
stub stat 'wc -c <"$3" | tr -d " "'
# The baseline alone hashes to aaaa; any other input, such as all migrations together, does not.
stub sha256sum 'if [ "$(cat)" = baseline ]; then echo "aaaa  -"; else echo "cccc  -"; fi'
stub runuser 'shift 3; exec "$@"'
stub tar "mkdir -p \"\$4/backend/packages/data/src/db/migrations\" \"\$4/shared\" \"\$4/deploy/docker\"
touch \"\$4/deploy/docker/backend.Dockerfile\"
echo baseline >\"\$4/backend/packages/data/src/db/migrations/0001_baseline.sql\"
echo index >\"\$4/backend/packages/data/src/db/migrations/0002_index.sql\""

deploy() {
  # deploy <recorded baseline hash>: the baseline of the uploaded source always hashes to aaaa.
  echo "$1" >"$work/srv/prod/state/baseline.sha256"
  : >"$work/docker.log"
  rc=0
  echo source | env -u SUDO_USER PATH="$work/bin:$PATH" \
    bash "$work/alldots-deploy" prod deploy v9.9.9 >"$work/output" 2>&1 || rc=$?
}

deploy bbbb
[[ $rc -eq 1 ]] || fail "another baseline: exit $rc, expected 1"
grep -q "do not reset it; the change needs the owner, see docs/architecture/migrations-and-seeding.md" "$work/output" ||
  fail "another baseline: the refusal does not say what to do"
! grep -q "reset-database" "$work/output" || fail "another baseline: the refusal names reset-database"
! grep -q "^compose" "$work/docker.log" || fail "another baseline: a container was touched"
[[ -f "$work/srv/prod/data/files/kept" ]] || fail "another baseline: a file was deleted"
echo "PASS another baseline is refused and nothing is touched"

stub curl 'printf 200'
deploy aaaa
[[ $rc -eq 0 ]] || fail "same baseline: exit $rc, expected 0"
grep -q "^compose .* migrate$" "$work/docker.log" || fail "same baseline: migrate did not run"
! grep -q "down --volumes" "$work/docker.log" || fail "same baseline: the database was removed"
[[ -f "$work/srv/prod/data/files/kept" ]] || fail "same baseline: a file was deleted"
echo "PASS the same baseline with a later migration is deployed and keeps the database"
