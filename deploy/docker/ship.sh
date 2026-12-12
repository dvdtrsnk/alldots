#!/bin/sh
# Deploys a commit or release tag of this repository to one environment and checks it:
#
#   deploy/docker/ship.sh <prod|dev> <label> [ssh options...]
#
# <label> is a full commit SHA (dev) or a vMAJOR.MINOR.PATCH tag (prod or dev). The script sends
# `git archive <label>` of backend/, shared/ and deploy/ to the environment's deploy user, whose
# forced command builds and starts it on the host (deploy/docker/README.md), then requires the
# host to report <label> as the running version and https://<domain>/healthz to answer 200.
# The ssh options select the deploy key, for example `-i ~/.ssh/alldots-dev-deploy`.
set -eu

[ $# -ge 2 ] || {
  echo "usage: deploy/docker/ship.sh <prod|dev> <label> [ssh options...]" >&2
  exit 64
}
env_name="$1"
label="$2"
shift 2
case "$env_name" in
  prod) domain=api.alldots.app ;;
  dev) domain=api-dev.alldots.app ;;
  *)
    echo "unknown environment: $env_name" >&2
    exit 64
    ;;
esac
target="alldots-$env_name@${ALLDOTS_DEPLOY_HOST:-159.195.254.7}"

git archive --format=tar.gz "$label" backend shared deploy |
  ssh -o BatchMode=yes "$@" "$target" deploy "$label"

ssh -o BatchMode=yes "$@" "$target" status </dev/null | tee /dev/stderr | grep -qx "version: $label" || {
  echo "$env_name does not report $label as its running version" >&2
  exit 1
}

attempt=0
until [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "https://$domain/healthz")" = 200 ]; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 10 ] || {
    echo "https://$domain/healthz did not answer 200" >&2
    exit 1
  }
  sleep 6
done
echo "https://$domain/healthz is healthy at $label"
