#!/usr/bin/env bash
# Builds the Alldots iOS app from a committed git ref in one of its two variants and ships it.
#   prod  app.alldots          "Alldots"      api.alldots.app      debug menu behind a secret tap  -> TestFlight
#   dev   app.alldots.dev  "Alldots Dev"  api-dev.alldots.app  debug menu always visible      -> RoamRun OTA
# Every step either prints PASS or stops the run with the tail of its log. Nothing in the source worktree changes.
#
# Usage: ship-app.sh <prod|dev> [--ref <git-ref>] [--build <number>] [--repo <path>] [--no-upload] [--dry-run]
#   --ref        the commit to build (default HEAD); uncommitted changes are NOT included
#   --build      CFBundleVersion (default: prod = minutes since 2026-01-01 UTC, always above the previous upload and within the Gradle Int range;
#                dev = highest build already on RoamRun for the dev bundle + 1)
#   --no-upload  prod only: export the .ipa and stop, without sending it to App Store Connect
#   --dry-run    stop after the project is generated (no archive, no upload)
set -euo pipefail

TEAM_ID="Z9RF348FQB"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"

variant="${1:-}"
case "$variant" in
  prod) bundle_id="app.alldots"; display="Alldots" ;;
  dev) bundle_id="app.alldots.dev"; display="Alldots Dev" ;;
  -h|--help) sed -n 2,13p "$0"; exit 0 ;;
  *) echo "usage: ship-app.sh <prod|dev> [options]; see --help" >&2; exit 2 ;;
esac
shift

repo=""; ref="HEAD"; build=""; dry_run=0; upload=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --repo) repo="$2"; shift 2 ;;
    --ref) ref="$2"; shift 2 ;;
    --build) build="$2"; shift 2 ;;
    --no-upload) upload=0; shift ;;
    --dry-run) dry_run=1; shift ;;
    -h|--help) sed -n 2,13p "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[[ -z "$repo" ]] && repo="$(git rev-parse --show-toplevel)"

work="$(mktemp -d /tmp/alldots-ship.XXXXXX)"
logs="$work/logs"; mkdir -p "$logs"
wt="$work/src"

step() { echo "== $1"; }
run() { # run <name> <command...>: logs to $logs/<name>.log, prints the tail on failure
  local name="$1"; shift
  if ! "$@" > "$logs/$name.log" 2>&1; then
    echo "FAIL $name (log: $logs/$name.log)" >&2
    tail -40 "$logs/$name.log" >&2
    exit 1
  fi
  echo "PASS $name"
}
cleanup() { git -C "$repo" worktree remove --force "$wt" >/dev/null 2>&1 || true; }
trap cleanup EXIT

step "prerequisites"
tools=(xcodebuild python3 git)
[[ "$variant" == "dev" ]] && tools+=(roamrun)
for tool in "${tools[@]}"; do command -v "$tool" >/dev/null || { echo "missing tool: $tool" >&2; exit 1; }; done
[[ -d "$DEVELOPER_DIR" ]] || { echo "Xcode not found at $DEVELOPER_DIR" >&2; exit 1; }
sha="$(git -C "$repo" rev-parse --verify "$ref^{commit}")"
if [[ -n "$(git -C "$repo" status --porcelain --untracked-files=no)" ]]; then
  echo "note: $repo has uncommitted changes; they are NOT in the build (building $sha)"
fi

if [[ -z "$build" ]]; then
  if [[ "$variant" == "prod" ]]; then
    build="$(( ($(date -u +%s) - 1767225600) / 60 ))"
  else
    ota_dir="$HOME/Library/Application Support/RoamRun/ota/$bundle_id"
    last="$(python3 - "$ota_dir" <<'PY'
import json, glob, os, sys
builds = [int(json.load(open(m)).get("build", 0)) for m in glob.glob(os.path.join(sys.argv[1], "*", "meta.json"))]
print(max(builds) if builds else 0)
PY
)"
    build=$((last + 1))
  fi
fi
[[ "$build" =~ ^[0-9]+$ ]] || { echo "--build must be a number" >&2; exit 1; }
echo "variant $variant ($bundle_id), commit $sha, build $build, work dir $work"

step "worktree"
run worktree git -C "$repo" worktree add --detach "$wt" "$sha"

step "version and signing"
python3 - "$wt/mobile" "$build" "$TEAM_ID" <<'PY'
import re, sys, pathlib
root, build, team = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3]
def sub(path, pattern, repl):
    p = root / path
    s = p.read_text()
    new, n = re.subn(pattern, repl, s, count=1, flags=re.M)
    if n != 1:
        sys.exit(f"anchor not found in {path}: {pattern}")
    p.write_text(new)
sub("gradle/project.properties", r"^versionCode=\d+$", f"versionCode={build}")
sub("apple/Tuist/ProjectDescriptionHelpers/ProjectConfiguration.swift",
    r'public static let versionCode = "\d+"', f'public static let versionCode = "{build}"')
sub("apple/Projects/App/Project.swift",
    r'(\n(\s*)"CODE_SIGN_ENTITLEMENTS\[sdk=iphone\*\]": [^\n]*\n)',
    rf'\1\2"CODE_SIGN_STYLE": "Automatic",\n\2"DEVELOPMENT_TEAM": "{team}",\n')
print("PASS settings")
PY

# `tuist` on PATH may be the old tuistenv wrapper, which has no dependency `install`; the pinned version's own binary has.
cd "$wt/mobile/apple"
pinned="$(tr -d '[:space:]' < .tuist-version)"
tuist_bin="$HOME/.tuist/Versions/$pinned/tuist"
[[ -x "$tuist_bin" ]] || tuist_bin="$(command -v tuist)"
export TUIST_ALLDOTS_VARIANT="$variant"
run tuist-install "$tuist_bin" install
run tuist-generate "$tuist_bin" generate --no-open
[[ $dry_run -eq 1 ]] && { echo "dry run: stopping before the archive"; exit 0; }

step "archive"
run archive xcodebuild archive -workspace Alldots.xcworkspace -scheme Alldots -configuration Release \
  -destination generic/platform=iOS -archivePath "$work/Alldots.xcarchive" -allowProvisioningUpdates

step "verify archive"
app="$(ls -d "$work"/Alldots.xcarchive/Products/Applications/*.app)"
plist() { /usr/libexec/PlistBuddy -c "Print :$1" "$2"; }
got_id="$(plist CFBundleIdentifier "$app/Info.plist")"
got_build="$(plist CFBundleVersion "$app/Info.plist")"
got_variant="$(plist AlldotsVariant "$app/Info.plist")"
got_name="$(plist CFBundleDisplayName "$app/Info.plist")"
got_env="$(plist AlldotsDefaultServerEnvironment "$app/Info.plist")"
codesign -d --entitlements :- "$app" > "$work/entitlements.plist" 2>/dev/null
got_aps="$(plist aps-environment "$work/entitlements.plist")"
echo "bundle $got_id, build $got_build, variant $got_variant, name '$got_name', default backend '${got_env:-production}', archive aps $got_aps (export re-signs it)"
want_env=""; [[ "$variant" == "dev" ]] && want_env="development"
[[ "$got_id" == "$bundle_id" && "$got_build" == "$build" && "$got_variant" == "$variant" && "$got_name" == "$display" \
   && "$got_env" == "$want_env" ]] \
  || { echo "FAIL verify archive: unexpected bundle, build, variant, name or backend" >&2; exit 1; }
echo "PASS verify archive"

if [[ "$variant" == "prod" ]]; then
  step "export to App Store Connect"
  destination="upload"; [[ $upload -eq 0 ]] && destination="export"
  cat > "$work/export.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>method</key><string>app-store-connect</string>
<key>destination</key><string>$destination</string>
<key>teamID</key><string>$TEAM_ID</string>
<key>signingStyle</key><string>automatic</string>
<key>uploadSymbols</key><true/>
<key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
PLIST
  run export env PATH="/usr/bin:$PATH" xcodebuild -exportArchive -archivePath "$work/Alldots.xcarchive" -exportPath "$work/export" \
    -exportOptionsPlist "$work/export.plist" -allowProvisioningUpdates
  if [[ $upload -eq 1 ]]; then
    echo "DONE Alldots (prod) build $build from $sha uploaded to App Store Connect; it shows in TestFlight after processing (about 5-30 minutes)"
  else
    cp "$work/export/Alldots.ipa" "$work/Alldots-prod-$build.ipa"
    echo "DONE Alldots (prod) build $build from $sha exported to $work/Alldots-prod-$build.ipa (not uploaded)"
  fi
  exit 0
fi

step "export Ad Hoc"
cat > "$work/export.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>method</key><string>release-testing</string>
<key>teamID</key><string>$TEAM_ID</string>
<key>signingStyle</key><string>automatic</string>
</dict></plist>
PLIST
run export env PATH="/usr/bin:$PATH" xcodebuild -exportArchive -archivePath "$work/Alldots.xcarchive" -exportPath "$work/export" \
  -exportOptionsPlist "$work/export.plist" -allowProvisioningUpdates
ipa="$work/Alldots-dev-$build.ipa"
cp "$work/export/Alldots.ipa" "$ipa"

step "publish to RoamRun"
run roamrun-ota roamrun ota "$ipa"
cat "$logs/roamrun-ota.log"
ota_url="https://megumethods-mac-mini.taile37a99.ts.net:41443/"
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$ota_url" || true)"
if [[ "$code" != "200" ]]; then
  echo "OTA page answered $code; restarting RoamRun.app"
  osascript -e 'quit app "RoamRun"' >/dev/null 2>&1 || true
  sleep 3; open -a RoamRun; sleep 8
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$ota_url" || true)"
fi
[[ "$code" == "200" ]] || { echo "FAIL OTA page answers $code: $ota_url" >&2; exit 1; }
echo "PASS OTA page $ota_url"
echo "DONE Alldots (dev) build $build from $sha published; ipa kept at $ipa"
