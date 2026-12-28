#!/usr/bin/env python3
"""Builds the Apple Shortcuts bundled with App blocking and signs them: `AppBlockingAutomatic.shortcut` and
`AppBlockingManual.shortcut`.

Both carry the automation "App is opened" with no app chosen, since the person picks the apps after the import; the
switch "Run Immediately" is not part of a file either, so the app tells the person to turn it on.

- Automatic: "Get Current App" and Alldots' `PauseCurrentAppIntent`, which receives its name.
- Manual: Alldots' `PauseBeforeAppIntent` with empty name and link fields, for an app the app's catalog does not hold,
  after a comment that tells the person to fill them.

Shortcuts accepts only files signed by Apple and a changed byte breaks the signature, so the signed files are
committed and this script runs again only when their content changes. Signing needs macOS 15 or later
(`shortcuts sign`), no certificate of ours.

Usage: generate.py [output directory]   (default: the app's Resources/Shortcuts)
"""
import plistlib
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

PROJECT_PROPERTIES = Path(__file__).resolve().parents[2] / "gradle/project.properties"


def read_property(name: str) -> str:
    """The value of `name` in gradle/project.properties, where the identity of the app lives."""
    for line in PROJECT_PROPERTIES.read_text().splitlines():
        key, separator, value = line.partition("=")
        if separator and key.strip() == name:
            return value.strip()
    raise SystemExit(f"{PROJECT_PROPERTIES} has no {name}")


BUNDLE_ID = read_property("appleBundleId")
TEAM_ID = read_property("appleTeamId")
DEFAULT_OUTPUT = Path(__file__).resolve().parents[2] / "apple/Projects/App/Resources/Shortcuts"


def stable_uuid(name: str) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"alldots-app-blocking-{name}")).upper()


def trigger(kind: str) -> dict:
    """The automation "App is opened", without apps."""
    return {
        "WFTriggerIdentifier": "WFAppInFocusTrigger",
        "WFTriggerUUID": stable_uuid(f"trigger-{kind}"),
        "WFTriggerSerializedParameters": {"WFAppState": "opened"},
    }


def intent_descriptor(identifier: str) -> dict:
    return {
        "TeamIdentifier": TEAM_ID,
        "BundleIdentifier": BUNDLE_ID,
        "Name": "Alldots",
        "AppIntentIdentifier": identifier,
    }


def workflow(kind: str, actions: list[dict]) -> dict:
    return {
        "WFWorkflowActions": actions,
        "WFWorkflowClientVersion": "2900",
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowIcon": {"WFWorkflowIconGlyphNumber": 59511, "WFWorkflowIconStartColor": 4282601983},
        "WFWorkflowTypes": [],
        "WFWorkflowInputContentItemClasses": [],
        "WFWorkflowTriggers": [trigger(kind)],
    }


def automatic() -> dict:
    current_app = stable_uuid("automatic-current-app")
    return workflow(
        "automatic",
        [
            {
                "WFWorkflowActionIdentifier": "is.workflow.actions.getcurrentapp",
                "WFWorkflowActionParameters": {"UUID": current_app},
            },
            {
                "WFWorkflowActionIdentifier": f"{BUNDLE_ID}.PauseCurrentAppIntent",
                "WFWorkflowActionParameters": {
                    "UUID": stable_uuid("automatic-pause"),
                    "AppIntentDescriptor": intent_descriptor("PauseCurrentAppIntent"),
                    "ShowWhenRun": False,
                    "appName": {
                        "Value": {
                            "string": "\ufffc",
                            "attachmentsByRange": {
                                "{0, 1}": {"Type": "ActionOutput", "OutputUUID": current_app, "OutputName": "Current App"}
                            },
                        },
                        "WFSerializationType": "WFTextTokenString",
                    },
                },
            },
        ],
    )


def manual() -> dict:
    return workflow(
        "manual",
        [
            {
                "WFWorkflowActionIdentifier": "is.workflow.actions.comment",
                "WFWorkflowActionParameters": {
                    "WFCommentActionText": (
                        "Alldots: type the app's name and its link (such as instagram://) into the two fields "
                        "below, and choose the app this automation runs for.\n"
                        "Alldots: do dvou polí níže napiš název aplikace a její odkaz (například instagram://) "
                        "a vyber aplikaci, pro kterou se automatizace spustí."
                    ),
                },
            },
            {
                "WFWorkflowActionIdentifier": f"{BUNDLE_ID}.PauseBeforeAppIntent",
                "WFWorkflowActionParameters": {
                    "UUID": stable_uuid("manual-pause"),
                    "AppIntentDescriptor": intent_descriptor("PauseBeforeAppIntent"),
                    "ShowWhenRun": False,
                    "appName": "",
                    "appLink": "",
                },
            },
        ],
    )


def sign(unsigned: Path, signed: Path) -> None:
    """`anyone` mode is signed by an Apple service, which now and then answers with a transient error."""
    for attempt in range(5):
        result = subprocess.run(
            ["shortcuts", "sign", "--mode", "anyone", "-i", str(unsigned), "-o", str(signed)],
            capture_output=True,
            text=True,
        )
        if result.returncode == 0:
            return
        print(f"signing {unsigned.name} failed ({result.stdout.strip()} {result.stderr.strip()}), retrying", file=sys.stderr)
        time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"could not sign {unsigned.name}")


def main() -> None:
    output = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_OUTPUT
    output.mkdir(parents=True, exist_ok=True)
    shortcuts = {"AppBlockingAutomatic": automatic(), "AppBlockingManual": manual()}
    with tempfile.TemporaryDirectory() as scratch:
        for name, content in shortcuts.items():
            unsigned = Path(scratch) / f"{name}-unsigned.shortcut"
            signed = Path(scratch) / f"{name}.shortcut"
            with unsigned.open("wb") as handle:
                plistlib.dump(content, handle, fmt=plistlib.FMT_BINARY)
            sign(unsigned, signed)
            shutil.copyfile(signed, output / f"{name}.shortcut")
    print(f"{len(shortcuts)} shortcuts in {output}")


if __name__ == "__main__":
    main()
