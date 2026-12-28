#!/usr/bin/env bash
# Builds the Alldots iOS app or the Mac app in one of the two variants from a committed git ref and ships it.
#   prod  app.alldots          "Alldots"      api.alldots.app      debug menu behind a secret tap  -> TestFlight
#   dev   app.alldots.dev  "Alldots Dev"  api-dev.alldots.app  debug menu always visible      -> RoamRun OTA
#   mac       the Mac app, production variant  -> TestFlight
#   mac-dev   the Mac app, dev variant         -> a signed .zip in the thread storage, or the work dir without a thread
# Every step either prints PASS or stops the run with the tail of its log. Nothing in the source worktree changes.
#
# Usage: ship-app.sh <prod|dev|mac|mac-dev> [--ref <git-ref>] [--build <number>] [--repo <path>] [--no-upload] [--dry-run]
#   --ref        the commit to build (default HEAD); uncommitted changes are NOT included
#   --build      CFBundleVersion (default: prod, mac and mac-dev = minutes since 2026-01-01 UTC, always above the previous upload and within the Gradle Int range;
#                dev = highest build already on RoamRun for the dev bundle + 1)
#   --no-upload  prod and mac only: export the .ipa or .pkg and stop, without sending it to App Store Connect
#   --dry-run    stop after the project is generated (no archive, no upload)
set -euo pipefail

TEAM_ID="Z9RF348FQB"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"

target="${1:-}"
variant="prod"; bundle_id="app.alldots"; display="Alldots"
platform="ios"; scheme="Alldots"; destination="generic/platform=iOS"; package="ipa"
case "$target" in
  prod) ;;
  dev) ;;
  mac|mac-dev) platform="mac"; scheme="AlldotsMac"; destination="generic/platform=macOS"; package="pkg" ;;
  -h|--help) sed -n 2,15p "$0"; exit 0 ;;
  *) echo "usage: ship-app.sh <prod|dev|mac|mac-dev> [options]; see --help" >&2; exit 2 ;;
esac
[[ "$target" == *dev ]] && { variant="dev"; bundle_id="app.alldots.dev"; display="Alldots Dev"; }
shift

repo=""; ref="HEAD"; build=""; dry_run=0; upload=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --repo) repo="$2"; shift 2 ;;
    --ref) ref="$2"; shift 2 ;;
    --build) build="$2"; shift 2 ;;
    --no-upload) upload=0; shift ;;
    --dry-run) dry_run=1; shift ;;
    -h|--help) sed -n 2,15p "$0"; exit 0 ;;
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
[[ "$target" == "dev" ]] && tools+=(roamrun)
for tool in "${tools[@]}"; do command -v "$tool" >/dev/null || { echo "missing tool: $tool" >&2; exit 1; }; done
[[ -d "$DEVELOPER_DIR" ]] || { echo "Xcode not found at $DEVELOPER_DIR" >&2; exit 1; }
sha="$(git -C "$repo" rev-parse --verify "$ref^{commit}")"
if [[ -n "$(git -C "$repo" status --porcelain --untracked-files=no)" ]]; then
  echo "note: $repo has uncommitted changes; they are NOT in the build (building $sha)"
fi

if [[ -z "$build" ]]; then
  if [[ "$target" != "dev" ]]; then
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
echo "target $target ($bundle_id), commit $sha, build $build, work dir $work"

step "worktree"
run worktree git -C "$repo" worktree add --detach "$wt" "$sha"

step "version and signing"
python3 - "$wt/mobile" "$build" "$TEAM_ID" "$target" <<'PY'
import plistlib, re, sys, pathlib
root, build, team, target = pathlib.Path(sys.argv[1]), *sys.argv[2:]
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
if target == "mac-dev":
    # Associated Domains and Sign in with Apple need a provisioning profile that names each Mac; without them the app
    # starts on any Apple silicon Mac.
    entitlements = root / "apple/Projects/MacApp/Entitlements/AlldotsMac-Release.entitlements"
    claims = plistlib.loads(entitlements.read_bytes())
    for key in ("com.apple.developer.applesignin", "com.apple.developer.associated-domains"):
        del claims[key]
    entitlements.write_bytes(plistlib.dumps(claims))
elif target == "mac":
    # On macOS the default identity is ad hoc, which a provisioning profile refuses.
    sub("apple/Projects/MacApp/Project.swift", r'(\n(\s*)"PRODUCT_MODULE_NAME": [^\n]*\n)',
        rf'\1\2"CODE_SIGN_STYLE": "Automatic",\n\2"CODE_SIGN_IDENTITY": "Apple Development",\n\2"DEVELOPMENT_TEAM": "{team}",\n')
else:
    sub("apple/Projects/App/Project.swift", r'(\n(\s*)"CODE_SIGN_ENTITLEMENTS\[sdk=iphone\*\]": [^\n]*\n)',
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
signing=(-allowProvisioningUpdates)
[[ "$target" == "mac-dev" ]] && signing=(CODE_SIGN_STYLE=Manual "CODE_SIGN_IDENTITY=Apple Development" "DEVELOPMENT_TEAM=$TEAM_ID"
  PROVISIONING_PROFILE_SPECIFIER= CODE_SIGN_INJECT_BASE_ENTITLEMENTS=NO)
run archive xcodebuild archive -workspace Alldots.xcworkspace -scheme "$scheme" -configuration Release \
  -destination "$destination" -archivePath "$work/Alldots.xcarchive" "${signing[@]}"

step "verify archive"
app="$(ls -d "$work"/Alldots.xcarchive/Products/Applications/*.app)"
info="$app/Info.plist"; [[ "$platform" == "mac" ]] && info="$app/Contents/Info.plist"
plist() { /usr/libexec/PlistBuddy -c "Print :$1" "$2"; }
got_id="$(plist CFBundleIdentifier "$info")"
got_build="$(plist CFBundleVersion "$info")"
got_name="$(plist CFBundleDisplayName "$info")"
got_variant="$(plist AlldotsVariant "$info")"
got_env="$(plist AlldotsDefaultServerEnvironment "$info")"
codesign -d --entitlements :- "$app" > "$work/entitlements.plist" 2>/dev/null
echo "bundle $got_id, build $got_build, variant $got_variant, name '$got_name', default backend '${got_env:-production}'"
want_env=""; [[ "$variant" == "dev" ]] && want_env="development"
[[ "$got_id" == "$bundle_id" && "$got_build" == "$build" && "$got_variant" == "$variant" && "$got_name" == "$display" \
   && "$got_env" == "$want_env" ]] \
  || { echo "FAIL verify archive: unexpected bundle, build, variant, name or backend" >&2; exit 1; }
if [[ "$platform" == "mac" ]]; then
  got_sandbox="$(plist com.apple.security.app-sandbox "$work/entitlements.plist")"
  got_encryption="$(plist ITSAppUsesNonExemptEncryption "$info")"
  got_microphone="$(plist NSMicrophoneUsageDescription "$info")"
  got_minimum="$(plist LSMinimumSystemVersion "$info")"
  got_archs="$(lipo -archs "$app/Contents/MacOS/$(plist CFBundleExecutable "$info")")"
  icon="$app/Contents/Resources/$(plist CFBundleIconFile "$info").icns"
  echo "sandbox $got_sandbox, non-exempt encryption $got_encryption, macOS $got_minimum, $got_archs, icon $(basename "$icon")"
  [[ "$got_sandbox" == "true" && "$got_encryption" == "false" && -n "$got_microphone" && "$got_archs" == "arm64" && -s "$icon" ]] \
    || { echo "FAIL verify archive: unexpected sandbox, encryption, usage description, architecture or icon" >&2; exit 1; }
else
  echo "archive aps $(plist aps-environment "$work/entitlements.plist") (export re-signs it)"
fi
echo "PASS verify archive"

if [[ "$target" == "mac-dev" ]]; then
  step "zip"
  run codesign-verify codesign --verify --deep --strict --verbose=2 "$app"
  named="$work/$display.app"
  ditto "$app" "$named"
  zip="${BB_THREAD_STORAGE:-$work}/Alldots-mac-dev-$build.zip"
  run zip ditto -c -k --keepParent "$named" "$zip"
  echo "DONE Alldots (mac-dev) build $build from $sha kept at $zip"
  exit 0
fi

if [[ "$target" != "dev" ]]; then
  step "export to App Store Connect"
  export_to="upload"; [[ $upload -eq 0 ]] && export_to="export"
  cat > "$work/export.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>method</key><string>app-store-connect</string>
<key>destination</key><string>$export_to</string>
<key>teamID</key><string>$TEAM_ID</string>
<key>signingStyle</key><string>automatic</string>
<key>uploadSymbols</key><true/>
<key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
PLIST
  run export env PATH="/usr/bin:$PATH" xcodebuild -exportArchive -archivePath "$work/Alldots.xcarchive" -exportPath "$work/export" \
    -exportOptionsPlist "$work/export.plist" -allowProvisioningUpdates
  if [[ $upload -eq 1 ]]; then
    echo "DONE Alldots ($target) build $build from $sha uploaded to App Store Connect; it shows in TestFlight after processing (about 5-30 minutes)"
  else
    cp "$work/export/Alldots.$package" "$work/Alldots-$target-$build.$package"
    echo "DONE Alldots ($target) build $build from $sha exported to $work/Alldots-$target-$build.$package (not uploaded)"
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
[[ "$code" == "200" ]] || { echo "FAIL OTA page answers $code: $ota_url (RoamRun is shared with other threads; ask before restarting it)" >&2; exit 1; }
echo "PASS OTA page $ota_url"
echo "DONE Alldots (dev) build $build from $sha published; ipa kept at $ipa"
