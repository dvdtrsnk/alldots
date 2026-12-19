#!/usr/bin/env bash
# Rewrites the bundled sleep trigger shortcuts so each one starts with the "Clear trigger notification" action of the
# app for its own code, and signs them again with Apple's shortcut signing (macOS only, `shortcuts sign`).
# ON.shortcut and OFF.shortcut are left as they are: they carry no trigger code.
set -euo pipefail

dir="$(cd "$(dirname "$0")/Resources/Shortcuts" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

for file in "$dir"/*.shortcut; do
  code="$(basename "$file" .shortcut)"
  [[ "$code" == "ON" || "$code" == "OFF" ]] && continue

  # The header of a signed shortcut names the key it was signed with.
  python3 - "$file" "$work/pub.pem" <<'PY'
import plistlib, struct, subprocess, sys
data = open(sys.argv[1], "rb").read()
size = struct.unpack("<I", data[8:12])[0]
chain = plistlib.loads(data[12:12 + size])["SigningCertificateChain"]
pem = subprocess.run(
    ["openssl", "x509", "-inform", "der", "-pubkey", "-noout"], input=chain[0], capture_output=True, check=True
).stdout
open(sys.argv[2], "wb").write(pem)
PY
  rm -rf "$work/aar" "$work/unpacked" && mkdir "$work/unpacked"
  aea decrypt -i "$file" -o "$work/aar" -sign-pub "$work/pub.pem"
  aa extract -i "$work/aar" -d "$work/unpacked"

  python3 - "$work/unpacked/Shortcut.wflow" "$work/$code.shortcut" "$code" <<'PY'
import plistlib, sys, uuid
path, out, code = sys.argv[1:]
workflow = plistlib.load(open(path, "rb"))
intent = "ClearTriggerNotificationIntent"
actions = [a for a in workflow["WFWorkflowActions"] if a["WFWorkflowActionIdentifier"] != f"cz.alldots.app.{intent}"]
actions.insert(0, {
    "WFWorkflowActionIdentifier": f"cz.alldots.app.{intent}",
    "WFWorkflowActionParameters": {
        "AppIntentDescriptor": {
            "AppIntentIdentifier": intent,
            "BundleIdentifier": "cz.alldots.app",
            "Name": "Alldots",
            "TeamIdentifier": "Z9RF348FQB",
        },
        "UUID": str(uuid.uuid4()).upper(),
        "code": code,
    },
})
workflow["WFWorkflowActions"] = actions
plistlib.dump(workflow, open(out, "wb"), fmt=plistlib.FMT_BINARY)
PY
  shortcuts sign --mode anyone --input "$work/$code.shortcut" --output "$work/$code.signed.shortcut"
  cp "$work/$code.signed.shortcut" "$file"
done
