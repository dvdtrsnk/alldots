#!/usr/bin/env bash
# Idempotently prepares a Debian host with Docker and Caddy for the two Alldots environments
# (deploy/docker/README.md). Run as root from a checkout of this repository:
#
#   deploy/docker/host/provision.sh
#
# Per environment (prod, dev) it creates the deploy/service user `alldots-<env>`, the tree
# /srv/alldots/<env>, every secret group file that does not exist yet (fresh random values, never
# printed, never overwritten), and the deploy user's authorized_keys from
# /srv/alldots/<env>/deploy-keys.pub. It installs the deploy helpers, the compose file, the
# Caddyfile, the sudoers rule, the egress rules, the nightly backup of prod and the ufw policy
# (22/80/443 only).
set -euo pipefail
umask 077

[[ $EUID -eq 0 ]] || {
  echo "provision.sh must run as root" >&2
  exit 1
}

readonly SRC="$(cd "$(dirname "$0")/../.." && pwd)"
readonly TEMPLATES="$SRC/shared/env"
readonly LIB=/usr/local/lib/alldots
readonly GROUPS_ALL=(postgres migrate data-role side-role master-key gateway-token api agents settings ai-gateway)

command -v docker >/dev/null || { echo "Docker is not installed" >&2; exit 1; }
command -v caddy >/dev/null || { echo "Caddy is not installed" >&2; exit 1; }
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq jq ufw sudo curl rsync >/dev/null

install -d -m 0755 "$LIB"
install -m 0755 "$SRC/docker/host/alldots-deploy" /usr/local/sbin/alldots-deploy
install -m 0755 "$SRC/docker/host/alldots-egress" /usr/local/sbin/alldots-egress
install -m 0755 "$SRC/docker/host/alldots-backup" /usr/local/sbin/alldots-backup
install -m 0755 "$SRC/docker/host/alldots-restore-database" /usr/local/sbin/alldots-restore-database
install -m 0755 "$SRC/docker/host/alldots-backup-expired" "$LIB/alldots-backup-expired"
install -m 0755 "$SRC/docker/host/alldots-ssh-entry" "$LIB/alldots-ssh-entry"
install -m 0644 "$SRC/docker/compose.yml" "$LIB/compose.yml"

set_value() {
  # set_value <file> <key> <value>: replaces the key's line; the values used here hold no `|`.
  sed -i "s|^$2=.*|$2=$3|" "$1"
}

new_group_file() {
  # new_group_file <env> <group> <domain>: the template with fresh values, written only once.
  local env="$1" group="$2" domain="$3" file="/srv/alldots/$1/env/$2.env"
  [[ -f "$file" ]] && return 0
  install -m 0600 "$TEMPLATES/$group.env.example" "$file"
  case "$group" in
    postgres)
      set_value "$file" POSTGRES_USER alldots_owner
      set_value "$file" POSTGRES_PASSWORD "$(openssl rand -hex 32)"
      set_value "$file" POSTGRES_DB alldots
      ;;
    migrate)
      set_value "$file" ALLDOTS_MIGRATE_DATABASE_URL \
        "postgres://alldots_owner:$(sed -n 's/^POSTGRES_PASSWORD=//p' "/srv/alldots/$env/env/postgres.env")@postgres:5432/alldots"
      ;;
    data-role)
      local password
      password="$(openssl rand -hex 32)"
      set_value "$file" ALLDOTS_DATA_DB_PASSWORD "$password"
      set_value "$file" ALLDOTS_API_DATABASE_URL "postgres://alldots_data:$password@postgres:5432/alldots"
      ;;
    side-role)
      local password
      password="$(openssl rand -hex 32)"
      set_value "$file" ALLDOTS_SIDE_DB_PASSWORD "$password"
      set_value "$file" ALLDOTS_SIDE_DATABASE_URL "postgres://alldots_side:$password@postgres:5432/alldots"
      ;;
    master-key) set_value "$file" CREDENTIALS_MASTER_KEY "$(openssl rand -base64 32)" ;;
    gateway-token) set_value "$file" AI_GATEWAY_INTERNAL_TOKEN "$(openssl rand -hex 32)" ;;
    api)
      set_value "$file" SETUP_TOKEN "$(openssl rand -hex 32)"
      set_value "$file" APNS_PRIVATE_KEY_PATH ""
      set_value "$file" APP_BASE_URL "https://$domain"
      ;;
    agents)
      set_value "$file" AI_GATEWAY_BASE_URL http://127.0.0.1:3002/internal/pi
      set_value "$file" AGENT_MODEL claude-haiku-5-5
      ;;
    settings) ;;
    ai-gateway)
      # Model, rate card and caps only; the four provider keys stay empty until an operator adds
      # them, and alldots-deploy starts the gateway only once all four are set.
      set_value "$file" AI_GATEWAY_STRUCTURED_MODEL claude-haiku-5-5
      set_value "$file" AI_GATEWAY_STRUCTURED_INPUT_PRICE_PER_MTOK 0.1
      set_value "$file" AI_GATEWAY_STRUCTURED_OUTPUT_PRICE_PER_MTOK 0.5
      set_value "$file" AI_GATEWAY_PYANNOTE_PRICE_PER_AUDIO_HOUR 0.40
      set_value "$file" AI_GATEWAY_DEEPINFRA_PRICE_PER_AUDIO_HOUR 0.12
      set_value "$file" AI_GATEWAY_OPENAI_STT_PRICE_PER_AUDIO_HOUR 0.36
      set_value "$file" AI_GATEWAY_OPENAI_TTS_PRICE_PER_AUDIO_HOUR 0.90
      set_value "$file" AI_GLOBAL_DAILY_CAP_USD 5
      set_value "$file" AI_GLOBAL_MONTHLY_CAP_USD 50
      ;;
  esac
}

sudoers="$(mktemp)"
for env in prod dev; do
  case "$env" in
    prod) domain=api.alldots.app ;;
    dev) domain=api-dev.alldots.app ;;
  esac
  user="alldots-$env"
  home="/var/lib/$user"
  root="/srv/alldots/$env"

  # The deploy key logs in as this user, and the environment's containers run as its uid. A
  # shell is required for the forced command; `restrict,command=` leaves the key nothing else.
  id "$user" >/dev/null 2>&1 || useradd --system --user-group --home-dir "$home" --shell /bin/sh "$user"
  usermod -p '*' "$user"
  install -d -m 0755 -o root -g root "$home" "$home/.ssh"

  install -d -m 0711 -o root -g root /srv/alldots "$root"
  install -d -m 0700 -o root -g root "$root/env" "$root/state"
  install -d -m 0711 -o root -g root "$root/build"
  install -d -m 0711 -o root -g root "$root/data"
  install -d -m 0700 -o "$user" -g "$user" "$root/data/files" "$root/data/mail-attachments"

  for group in "${GROUPS_ALL[@]}"; do
    new_group_file "$env" "$group" "$domain"
  done
  chmod 0600 "$root"/env/*.env

  keys="$root/deploy-keys.pub"
  authorized="$(mktemp)"
  if [[ -f "$keys" ]]; then
    grep -E '^ssh-(ed25519|rsa) ' "$keys" | while read -r key; do
      printf 'restrict,command="%s %s" %s\n' "$LIB/alldots-ssh-entry" "$env" "$key"
    done >"$authorized"
  fi
  install -m 0644 -o root -g root "$authorized" "$home/.ssh/authorized_keys"
  rm -f "$authorized"

  printf '%s ALL=(root) NOPASSWD: /usr/local/sbin/alldots-deploy %s deploy *, /usr/local/sbin/alldots-deploy %s status\n' \
    "$user" "$env" "$env" >>"$sudoers"
done

visudo -cqf "$sudoers"
install -m 0440 -o root -g root "$sudoers" /etc/sudoers.d/alldots-deploy
rm -f "$sudoers"

install -m 0644 "$SRC/docker/Caddyfile" /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
systemctl enable caddy >/dev/null 2>&1
systemctl reload-or-restart caddy

install -m 0644 "$SRC/docker/host/alldots-egress.service" /etc/systemd/system/alldots-egress.service
systemctl daemon-reload
systemctl enable alldots-egress.service >/dev/null 2>&1
systemctl restart alldots-egress.service

install -m 0644 "$SRC/docker/host/alldots-backup.service" "$SRC/docker/host/alldots-backup.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now alldots-backup.timer >/dev/null 2>&1

ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
for port in 22 80 443; do ufw allow "$port/tcp" >/dev/null; done
ufw --force enable >/dev/null
echo "provisioned prod and dev"
