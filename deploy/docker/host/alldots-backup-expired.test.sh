#!/usr/bin/env bash
# Tests the retention rule the host and the Mac mini share. Runs on Linux and macOS:
#   deploy/docker/host/alldots-backup-expired.test.sh
set -euo pipefail
readonly EXPIRED="$(cd "$(dirname "$0")" && pwd)/alldots-backup-expired"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

check() {
  # check <name> <daily> <weekly> <expected kept names>
  local expired kept
  expired="$("$EXPIRED" "$work" "$2" "$3")"
  kept="$(ls -1 "$work" | grep -vxF -e "${expired:-none}" | tr '\n' ' ')"
  [[ "$kept" == "$4 " ]] || {
    echo "FAIL $1: kept '$kept', expected '$4 '" >&2
    exit 1
  }
  echo "PASS $1"
}

# 2026-12-28 is a Monday, 2026-12-27 the Sunday of the week before.
for stamp in 20261213 20261214 20261220 20261221 20261226 20261227 20261228 20261231 20270103 20270104; do
  mkdir "$work/${stamp}T013000Z"
done
mkdir "$work/20270104T120000Z"
check "newest of a day" 1 0 "20270104T120000Z"
check "last three days that have a backup" 3 0 "20261231T013000Z 20270103T013000Z 20270104T120000Z"
check "newest of each week, across the year" 0 4 \
  "20261220T013000Z 20261227T013000Z 20270103T013000Z 20270104T120000Z"
check "daily and weekly together" 2 3 "20261227T013000Z 20270103T013000Z 20270104T120000Z"
mkdir "$work/not-a-stamp"
check "an unknown name is never expired" 1 0 "20270104T120000Z not-a-stamp"
