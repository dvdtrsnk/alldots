#!/bin/bash
# Installs or updates the nightly pull of the production backups on the Mac mini, as the user whose
# ssh key may log in to the Docker host (deploy/docker/README.md, "Backups"). Run from a checkout.
set -euo pipefail
umask 077

readonly SRC="$(cd "$(dirname "$0")/.." && pwd)"
readonly TARGET="$HOME/Developer/Services/alldots-backup"
readonly LABEL=cz.alldots.backup-pull
readonly PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
# ~/Developer is on an external volume, which macOS denies to a script launchd starts itself. This
# signed app of the Mini holds that access and runs its arguments once the given path exists.
readonly LAUNCHER="$HOME/Applications/ServiceLauncher.app/Contents/MacOS/ServiceLauncher"

[[ -x "$LAUNCHER" ]] || {
  echo "ServiceLauncher.app is not installed" >&2
  exit 1
}

mkdir -p "$TARGET"
chmod 0700 "$TARGET"
install -m 0700 "$SRC/mini/alldots-backup-pull" "$SRC/host/alldots-backup-expired" "$TARGET/"

cat >"$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>$LAUNCHER</string><string>$TARGET</string>
    <string>/bin/bash</string><string>$TARGET/alldots-backup-pull</string>
  </array>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/$LABEL.log</string>
  <key>StartCalendarInterval</key><dict>
    <key>Hour</key><integer>4</integer><key>Minute</key><integer>30</integer>
  </dict>
</dict></plist>
PLIST
chmod 0644 "$PLIST"

launchctl bootout "gui/$UID/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$UID" "$PLIST"
echo "installed $LABEL"
