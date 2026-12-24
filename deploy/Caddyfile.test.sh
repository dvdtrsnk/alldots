#!/usr/bin/env bash
# Hermetic behaviour test of the log filter in deploy/Caddyfile and deploy/docker/Caddyfile: the query string, the
# Referer and X-Goog-Channel-Token headers and the token of a calendar feed address, however its path is spelled, reach
# no line of the log, the error entry of a request whose api does not answer and the entry of a redirect to HTTPS
# included. Also tests how deploy/Caddyfile serves the association file, and the request-body limits of both files: a
# POST of more than 16 MB reaches the api whole at /api/files and at a space's /api/files; one to other paths of the
# space, or a PUT to its /api/files, does not.
set -euo pipefail

readonly REPOSITORY_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v caddy >/dev/null 2>&1; then
  echo "caddy is not on PATH; install it to run deploy/Caddyfile.test.sh" >&2
  exit 1
fi

readonly TEST_ROOT="$(mktemp -d)"
readonly LOG_FILE="$TEST_ROOT/caddy.log"
CADDY_PID=""
UPSTREAM_PID=""

cleanup() {
  if [[ -n "$CADDY_PID" ]]; then
    kill "$CADDY_PID" 2>/dev/null || true
    wait "$CADDY_PID" 2>/dev/null || true
  fi
  if [[ -n "$UPSTREAM_PID" ]]; then
    kill "$UPSTREAM_PID" 2>/dev/null || true
    wait "$UPSTREAM_PID" 2>/dev/null || true
  fi
  rm -rf "$TEST_ROOT"
}
trap cleanup EXIT

free_port() {
  python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()'
}

readonly PORT="$(free_port)"
readonly SECOND_PORT="$(free_port)"
# Nothing listens on it, so a proxied request is logged as an error too.
readonly CLOSED_PORT="$(free_port)"

# The Caddyfile $1 without the admin endpoint and with its upstreams on the closed port.
test_config() {
  awk '{ print } $0 == "{" && !done { print "\tadmin off"; done = 1 }' "$REPOSITORY_ROOT/$1" |
    sed -E "s/^([[:space:]]*reverse_proxy 127\.0\.0\.1:)[0-9]+$/\1$CLOSED_PORT/"
}

test_config deploy/Caddyfile > "$TEST_ROOT/Caddyfile"
test_config deploy/docker/Caddyfile |
  sed -e "s|^api\.alldots\.app {|http://127.0.0.1:$PORT {|" \
    -e "s|^api-dev\.alldots\.app {|http://127.0.0.1:$SECOND_PORT {|" > "$TEST_ROOT/Caddyfile.docker"

readonly SUFFIX="$(head -c 8 /dev/urandom | od -An -tx1 | tr -d ' \n')"
readonly QUERY_SECRET="QUERY-SECRET-$SUFFIX"
readonly REFERER_SECRET="REFERER-SECRET-$SUFFIX"
# As long as a real token: 32 random bytes in base64url, 43 characters.
readonly FEED_SECRET="$(head -c 32 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n')"
if [[ "${#FEED_SECRET}" -ne 43 ]]; then
  echo "FAIL: the feed token has ${#FEED_SECRET} characters, expected 43" >&2
  exit 1
fi
# The token with its 22nd character percent-encoded; each half is a part of the token no log may hold.
readonly FEED_SECRET_HEAD="${FEED_SECRET:0:21}"
readonly FEED_SECRET_TAIL="${FEED_SECRET:22}"
readonly ENCODED_FEED_SECRET="$FEED_SECRET_HEAD$(printf '%%%02X' "'${FEED_SECRET:21:1}")$FEED_SECRET_TAIL"
readonly SPACE_ID="0b7c1f52-6a0e-4d53-9c1e-3f1f7d0c9a11"
# Other spellings of a feed's path.
readonly FEED_PREFIXES=(
  "//api/calendar/feeds/"
  "/api//calendar/feeds/"
  "/API/calendar/feeds/"
  "/api/spaces/$SPACE_ID/api/calendar/feeds/"
)
readonly CHANNEL_SECRET="CHANNEL-SECRET-$SUFFIX"

# A calendar app's poll of a feed and a Google webhook, to the site on port $1.
request_proxied_secrets() {
  local prefix token
  curl -s -o /dev/null "http://127.0.0.1:$1/api/calendar/feeds/$FEED_SECRET?x=$QUERY_SECRET"
  for prefix in "${FEED_PREFIXES[@]}"; do
    for token in "$FEED_SECRET" "$ENCODED_FEED_SECRET"; do
      curl -s -o /dev/null --path-as-is "http://127.0.0.1:$1$prefix$token?x=$QUERY_SECRET"
    done
  done
  curl -s -o /dev/null -X POST -H "X-Goog-Channel-Token: $CHANNEL_SECRET" \
    "http://127.0.0.1:$1/api/calendar/google/webhook"
}

assert_no_secret() {
  local secret
  for secret in "$QUERY_SECRET" "$REFERER_SECRET" "$FEED_SECRET_HEAD" "$FEED_SECRET_TAIL" "$CHANNEL_SECRET"; do
    if grep -qF -- "$secret" "$1"; then
      echo "FAIL: $secret reached the log" >&2
      exit 1
    fi
  done
}

# The log $1 holds no secret, an access and an error entry for both proxied requests of $2 sites, and the access entry
# of each other spelling of a feed's path, sent with the token and with the encoded one, with all but the token.
assert_log() {
  local uri
  assert_no_secret "$1"
  for uri in /api/calendar/feeds/ /api/calendar/google/webhook; do
    if [[ "$(grep -F "\"uri\":\"$uri\"" "$1" | grep -c '"logger":"http.log.access')" -ne "$2" ]] ||
      [[ "$(grep -F "\"uri\":\"$uri\"" "$1" | grep -c '"logger":"http.log.error')" -ne "$2" ]]; then
      echo "FAIL: expected $2 access and $2 error entries for $uri" >&2
      cat "$1" >&2
      exit 1
    fi
  done
  for uri in "${FEED_PREFIXES[@]}"; do
    if [[ "$(grep -F "\"uri\":\"$uri\"" "$1" | grep -c '"logger":"http.log.access')" -ne $((2 * $2)) ]]; then
      echo "FAIL: expected $((2 * $2)) access entries for $uri" >&2
      cat "$1" >&2
      exit 1
    fi
  done
}

mkdir -p "$TEST_ROOT/aasa-present" "$TEST_ROOT/aasa-absent"
readonly AASA_BODY='{"applinks":{"details":[{"appIDs":["TEAMTEST.test.bundle"]}]}}'
printf '%s\n' "$AASA_BODY" > "$TEST_ROOT/aasa-present/apple-app-site-association"

ALLDOTS_DOMAIN="http://127.0.0.1:$PORT" ALLDOTS_AASA_DIR="$TEST_ROOT/aasa-present" caddy run --config "$TEST_ROOT/Caddyfile" \
  --adapter caddyfile 2> "$LOG_FILE" &
CADDY_PID=$!

ready=0
for _ in $(seq 1 100); do
  if curl -s -o /dev/null "http://127.0.0.1:$PORT/"; then
    ready=1
    break
  fi
  sleep 0.1
done
if [[ "$ready" -ne 1 ]]; then
  echo "caddy did not answer on port $PORT within 10s" >&2
  cat "$LOG_FILE" >&2
  exit 1
fi

curl -s -o /dev/null \
  -H "Referer: http://127.0.0.1:$PORT/?page=setup&token=$REFERER_SECRET" \
  "http://127.0.0.1:$PORT/reset-password?token=$QUERY_SECRET"
request_proxied_secrets "$PORT"

AASA_URL="http://127.0.0.1:$PORT/.well-known/apple-app-site-association"
AASA_STATUS="$(curl -s -o "$TEST_ROOT/aasa.body" -D "$TEST_ROOT/aasa.headers" -w '%{http_code}' "$AASA_URL")"
if [[ "$AASA_STATUS" != "200" ]]; then
  echo "FAIL: association file answered $AASA_STATUS, expected 200" >&2
  exit 1
fi
if ! tr -d '\r' < "$TEST_ROOT/aasa.headers" | grep -qi '^content-type: application/json$'; then
  echo "FAIL: association file is not served as application/json" >&2
  cat "$TEST_ROOT/aasa.headers" >&2
  exit 1
fi
if [[ "$(cat "$TEST_ROOT/aasa.body")" != "$AASA_BODY" ]]; then
  echo "FAIL: association file body is not the rendered file" >&2
  exit 1
fi

kill "$CADDY_PID"
wait "$CADDY_PID" 2>/dev/null || true
CADDY_PID=""

# Second run without a rendered file: the path must be a 404, not the SPA fallback.
ALLDOTS_DOMAIN="http://127.0.0.1:$PORT" ALLDOTS_AASA_DIR="$TEST_ROOT/aasa-absent" caddy run \
  --config "$TEST_ROOT/Caddyfile" --adapter caddyfile 2> "$TEST_ROOT/caddy-absent.log" &
CADDY_PID=$!
ready=0
for _ in $(seq 1 100); do
  if curl -s -o /dev/null "http://127.0.0.1:$PORT/"; then
    ready=1
    break
  fi
  sleep 0.1
done
if [[ "$ready" -ne 1 ]]; then
  echo "caddy did not answer on port $PORT within 10s (no association file)" >&2
  exit 1
fi
ABSENT_STATUS="$(curl -s -o "$TEST_ROOT/aasa-absent.body" -w '%{http_code}' "$AASA_URL")"
if [[ "$ABSENT_STATUS" != "404" ]]; then
  echo "FAIL: missing association file answered $ABSENT_STATUS, expected 404" >&2
  exit 1
fi
if grep -qi '<html' "$TEST_ROOT/aasa-absent.body"; then
  echo "FAIL: missing association file answered the web app's HTML" >&2
  exit 1
fi
kill "$CADDY_PID"
wait "$CADDY_PID" 2>/dev/null || true
CADDY_PID=""

if ! grep -F '"method":"GET"' "$LOG_FILE" | grep -F '"uri":"/reset-password"' \
  | grep -q '"status"'; then
  echo "FAIL: no access entry with method GET, uri /reset-password and a status" >&2
  cat "$LOG_FILE" >&2
  exit 1
fi

assert_log "$LOG_FILE" 1

# The Docker host's file: the same requests to both of its sites.
readonly DOCKER_LOG_FILE="$TEST_ROOT/caddy-docker.log"
caddy run --config "$TEST_ROOT/Caddyfile.docker" --adapter caddyfile 2> "$DOCKER_LOG_FILE" &
CADDY_PID=$!
ready=0
for _ in $(seq 1 100); do
  if curl -s -o /dev/null "http://127.0.0.1:$PORT/" && curl -s -o /dev/null "http://127.0.0.1:$SECOND_PORT/"; then
    ready=1
    break
  fi
  sleep 0.1
done
if [[ "$ready" -ne 1 ]]; then
  echo "caddy did not answer with deploy/docker/Caddyfile within 10s" >&2
  cat "$DOCKER_LOG_FILE" >&2
  exit 1
fi
for site_port in "$PORT" "$SECOND_PORT"; do request_proxied_secrets "$site_port"; done
kill "$CADDY_PID"
wait "$CADDY_PID" 2>/dev/null || true
CADDY_PID=""
assert_log "$DOCKER_LOG_FILE" 2

# Both files with a domain as the site address, as deployed: a feed address opened over http is redirected to https.
redirect_config() {
  test_config "$1" | awk -v http="$PORT" -v https="$SECOND_PORT" '
    { print }
    $0 == "{" && !done { print "\thttp_port " http "\n\thttps_port " https "\n\tlocal_certs\n\tskip_install_trust"; done = 1 }'
}
for file in deploy/Caddyfile deploy/docker/Caddyfile; do
  redirect_config "$file" > "$TEST_ROOT/Caddyfile.redirect"
  REDIRECT_LOG_FILE="$TEST_ROOT/caddy-redirect.log"
  ALLDOTS_DOMAIN="api.alldots.app" ALLDOTS_AASA_DIR="$TEST_ROOT/aasa-absent" XDG_DATA_HOME="$TEST_ROOT/data" \
    XDG_CONFIG_HOME="$TEST_ROOT/config" caddy run --config "$TEST_ROOT/Caddyfile.redirect" --adapter caddyfile \
    2> "$REDIRECT_LOG_FILE" &
  CADDY_PID=$!
  REDIRECT_STATUS=""
  for _ in $(seq 1 100); do
    REDIRECT_STATUS="$(curl -s -o /dev/null -w '%{http_code}' -H "Host: api.alldots.app" \
      "http://127.0.0.1:$PORT/api/calendar/feeds/$FEED_SECRET?x=$QUERY_SECRET" || true)"
    if [[ "$REDIRECT_STATUS" != "000" ]]; then break; fi
    sleep 0.1
  done
  kill "$CADDY_PID"
  wait "$CADDY_PID" 2>/dev/null || true
  CADDY_PID=""
  if [[ "$REDIRECT_STATUS" != "308" ]] || ! grep -F '"uri":"/api/calendar/feeds/"' "$REDIRECT_LOG_FILE" | grep -q '"status":308'; then
    echo "FAIL: $file answered $REDIRECT_STATUS over http, expected a logged 308" >&2
    cat "$REDIRECT_LOG_FILE" >&2
    exit 1
  fi
  assert_no_secret "$REDIRECT_LOG_FILE"
done

# The body limits, against an upstream that reads each body, notes how many bytes of it arrived and answers the number.
# It serves one request at a time, so once it answers a request, those that reached it before are noted.
readonly UPSTREAM_PORT="$(free_port)"
readonly UPSTREAM_LOG_FILE="$TEST_ROOT/upstream.log"
cat > "$TEST_ROOT/upstream.py" <<'PYTHON'
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer


class Handler(BaseHTTPRequestHandler):
    timeout = 10

    def answer(self):
        length = int(self.headers.get("Content-Length", 0))
        received = 0
        try:
            while received < length:
                chunk = self.rfile.read1(min(length - received, 1 << 16))
                if not chunk:
                    break
                received += len(chunk)
        finally:
            with open(sys.argv[2], "a", encoding="utf-8") as log:
                log.write(f"{self.command} {self.path} {received}\n")
        body = str(received).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = do_PUT = answer


HTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
PYTHON
python3 "$TEST_ROOT/upstream.py" "$UPSTREAM_PORT" "$UPSTREAM_LOG_FILE" 2> "$TEST_ROOT/upstream.err" &
UPSTREAM_PID=$!

# Both are decimal megabytes, as Caddy reads `16MB`.
readonly LARGE_SIZE=17000000
readonly SMALL_SIZE=15000000
head -c "$LARGE_SIZE" /dev/zero > "$TEST_ROOT/large.body"
head -c "$SMALL_SIZE" /dev/zero > "$TEST_ROOT/small.body"

# Sends the body file $4 with method $2 to path $3 of the site on port $1; sets SENT_STATUS and SENT_ANSWER. Without
# `Expect`, because curl may otherwise report the 100 instead of the error that refuses the body.
send_body() {
  : > "$TEST_ROOT/answer"
  SENT_STATUS="$(curl -s -o "$TEST_ROOT/answer" -w '%{http_code}' --max-time 30 -X "$2" -H 'Expect:' --data-binary "@$4" \
    "http://127.0.0.1:$1$3" || true)"
  SENT_ANSWER="$(cat "$TEST_ROOT/answer")"
}

fail_limit() {
  echo "FAIL: $1" >&2
  cat "$UPSTREAM_LOG_FILE" "$TEST_ROOT/upstream.err" >&2
  exit 1
}

# A body of $5 bytes in the file $4 reaches the upstream whole.
assert_passes() {
  send_body "$1" "$2" "$3" "$4"
  if [[ "$SENT_STATUS" != "200" ]] || [[ "$SENT_ANSWER" != "$5" ]]; then
    fail_limit "$LIMIT_FILE: $2 of $5 bytes to $3 answered $SENT_STATUS, expected 200 with all bytes at the upstream"
  fi
}

# The large body is answered with an error and does not reach the upstream whole.
assert_refused() {
  : > "$UPSTREAM_LOG_FILE"
  send_body "$1" "$2" "$3" "$TEST_ROOT/large.body"
  if [[ ! "$SENT_STATUS" =~ ^[45] ]]; then
    fail_limit "$LIMIT_FILE: $2 of $LARGE_SIZE bytes to $3 answered $SENT_STATUS, expected an error"
  fi
  curl -s -o /dev/null --max-time 30 "http://127.0.0.1:$UPSTREAM_PORT/noted" || true
  if ! grep -qx "GET /noted 0" "$UPSTREAM_LOG_FILE" || grep -qx "$2 $3 $LARGE_SIZE" "$UPSTREAM_LOG_FILE"; then
    fail_limit "$LIMIT_FILE: $2 of $LARGE_SIZE bytes to $3 reached the upstream whole"
  fi
}

# Each of the $2 sites of the adapted config $1 has two limits, 2 GB for a set of requests and 16 MB for all others: a
# request that neither matcher takes has no limit at all.
assert_opposite_limits() {
  python3 - "$1" "$2" <<'PYTHON'
import json
import sys


def limits(node):
    if isinstance(node, list):
        return [limit for child in node for limit in limits(child)]
    if not isinstance(node, dict):
        return []
    own = [
        (handler["max_size"], node.get("match"))
        for handler in node.get("handle", [])
        if handler.get("handler") == "request_body"
    ]
    return own + [limit for child in node.values() for limit in limits(child)]


with open(sys.argv[1], encoding="utf-8") as config:
    found = limits(json.load(config))
large = [match for size, match in found if size == 2_000_000_000]
default = [match for size, match in found if size == 16_000_000]
sites = int(sys.argv[2])
if len(found) != 2 * sites or len(large) != sites or default != [[{"not": match}] for match in large]:
    sys.exit(f"the two limits are not each other's opposite: {found}")
PYTHON
}

readonly SPACE_PATH="/api/spaces/$SPACE_ID"
for file in Caddyfile Caddyfile.docker; do
  sed "s/127\.0\.0\.1:$CLOSED_PORT\$/127.0.0.1:$UPSTREAM_PORT/" "$TEST_ROOT/$file" > "$TEST_ROOT/$file.limits"
  if [[ "$file" == "Caddyfile" ]]; then
    LIMIT_FILE="deploy/Caddyfile"
    SITE_PORTS=("$PORT")
  else
    LIMIT_FILE="deploy/docker/Caddyfile"
    SITE_PORTS=("$PORT" "$SECOND_PORT")
  fi
  ALLDOTS_DOMAIN="http://127.0.0.1:$PORT" caddy adapt --config "$TEST_ROOT/$file.limits" --adapter caddyfile \
    > "$TEST_ROOT/$file.limits.json" 2> /dev/null
  if ! assert_opposite_limits "$TEST_ROOT/$file.limits.json" "${#SITE_PORTS[@]}"; then
    fail_limit "$LIMIT_FILE: a request has no body limit or the wrong one"
  fi
  LIMIT_LOG_FILE="$TEST_ROOT/$file.limits.log"
  ALLDOTS_DOMAIN="http://127.0.0.1:$PORT" ALLDOTS_AASA_DIR="$TEST_ROOT/aasa-absent" caddy run \
    --config "$TEST_ROOT/$file.limits" --adapter caddyfile 2> "$LIMIT_LOG_FILE" &
  CADDY_PID=$!
  for site_port in "${SITE_PORTS[@]}"; do
    ready=0
    for _ in $(seq 1 100); do
      if [[ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$site_port/healthz" || true)" == "200" ]]; then
        ready=1
        break
      fi
      sleep 0.1
    done
    if [[ "$ready" -ne 1 ]]; then
      echo "caddy did not reach the upstream with $LIMIT_FILE within 10s" >&2
      cat "$LIMIT_LOG_FILE" "$TEST_ROOT/upstream.err" >&2
      exit 1
    fi

    assert_passes "$site_port" POST /api/files "$TEST_ROOT/large.body" "$LARGE_SIZE"
    assert_passes "$site_port" POST "$SPACE_PATH/api/files" "$TEST_ROOT/large.body" "$LARGE_SIZE"
    assert_passes "$site_port" POST "$SPACE_PATH/api/items" "$TEST_ROOT/small.body" "$SMALL_SIZE"
    assert_refused "$site_port" POST /api/items
    assert_refused "$site_port" POST "$SPACE_PATH/api/items"
    assert_refused "$site_port" POST "$SPACE_PATH/api/files/x"
    assert_refused "$site_port" POST "$SPACE_PATH/x/api/files"
    assert_refused "$site_port" PUT "$SPACE_PATH/api/files"
  done
  kill "$CADDY_PID"
  wait "$CADDY_PID" 2>/dev/null || true
  CADDY_PID=""
done

echo "PASS: association file is 200 application/json, or 404 without it; the log of both Caddyfiles keeps method, path and status, and holds no query string, Referer, feed token in any spelling of its path or channel token, the redirect to HTTPS included; both take a POST over 16 MB whole at /api/files and at a space's /api/files, and refuse it at the space's other paths"
