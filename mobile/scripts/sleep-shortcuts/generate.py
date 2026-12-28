#!/usr/bin/env python3
"""Builds the Apple Shortcuts bundled with the sleep triggers: one per code, each carrying a Notification
automation (app Alldots, message contains the code) and a comment where the person adds their own actions.

The notification text ends with the code in brackets and the trigger filters on that, so a short code cannot
match other text. Shortcuts accepts only files signed by Apple and a changed byte breaks the signature, so the
codes are fixed here and the signed files are committed. Signing needs macOS 15 or later (`shortcuts sign`), no
certificate of ours.

Two more shortcuts carry the Sleep mode: `ON` has the same Notification automation as a code, with the code `ON`,
and turns the Sleep Focus on; `OFF` has no trigger, turns it off and opens the app, and the app runs it by its name
when the alarm stops. Neither takes a place among the codes the person's triggers get.

Usage: generate.py [--presets-only] [output directory]   (default: the Sleep feature's Resources/Shortcuts)
`--presets-only` signs only `ON` and `OFF` and leaves the other files as they are, since a signature differs on each
run and the committed files need not change.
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
        if separator and key.strip() == name and value.strip():
            return value.strip()
    raise SystemExit(f"{PROJECT_PROPERTIES} has no {name}")


BUNDLE_ID = read_property("appleBundleId")
COUNT = 32
LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ"
DIGITS = "23456789"
DEFAULT_OUTPUT = Path(__file__).resolve().parents[2] / "apple/Modules/Features/Sleep/Resources/Shortcuts"


def codes() -> list[str]:
    """The codes of the bundle: a digit and a letter such as `2G`, the first `COUNT` of them."""
    return sorted(digit + letter for digit in DIGITS for letter in LETTERS)[:COUNT]


SLEEP_FOCUS = {"Identifier": "com.apple.sleep.sleep-mode", "DisplayString": "Sleep"}


def set_sleep_focus(enabled: bool) -> dict:
    return {
        "WFWorkflowActionIdentifier": "is.workflow.actions.dnd.set",
        "WFWorkflowActionParameters": {"Enabled": 1 if enabled else 0, "FocusModes": SLEEP_FOCUS},
    }


def open_app() -> dict:
    return {
        "WFWorkflowActionIdentifier": "is.workflow.actions.openapp",
        "WFWorkflowActionParameters": {
            "WFAppIdentifier": BUNDLE_ID,
            "WFSelectedApp": {"BundleIdentifier": BUNDLE_ID, "Name": "Alldots", "TeamIdentifier": "None"},
        },
    }


def workflow(code: str, actions: list[dict] | None = None) -> dict:
    trigger = {
        "WFTriggerIdentifier": "WFNotificationTrigger",
        "WFTriggerUUID": str(uuid.uuid5(uuid.NAMESPACE_URL, f"alldots-sleep-trigger-{code}")).upper(),
        "WFTriggerSerializedParameters": {
            "Conditions": {
                "Value": {
                    "WFActionParameterFilterPrefix": 1,
                    "WFActionParameterFilterTemplates": [
                        {"Operator": 0, "Property": "Body", "Removable": True, "Values": {"Body": f"({code})"}}
                    ],
                    "WFContentPredicateBoundedDate": False,
                },
                "WFSerializationType": "WFContentPredicateTableTemplate",
            },
            "SelectedApps": {"BundleIdentifier": BUNDLE_ID, "Name": "Alldots", "TeamIdentifier": "None"},
        },
    }
    comment = {
        "WFWorkflowActionIdentifier": "is.workflow.actions.comment",
        "WFWorkflowActionParameters": {
            "WFCommentActionText": f"Alldots {code}\nAdd your actions below this line.\nSem přidej své akce.",
        },
    }
    return {
        "WFWorkflowActions": actions if actions is not None else [comment],
        "WFWorkflowClientVersion": "2900",
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowIcon": {"WFWorkflowIconGlyphNumber": 59511, "WFWorkflowIconStartColor": 4282601983},
        "WFWorkflowTypes": [],
        "WFWorkflowInputContentItemClasses": [],
        "WFWorkflowTriggers": [trigger],
    }


def sleep_mode_off() -> dict:
    """The shortcut the app runs by name when the alarm stops: no trigger, turns the Focus off and opens the app."""
    return {
        "WFWorkflowActions": [set_sleep_focus(False), open_app()],
        "WFWorkflowClientVersion": "2900",
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowIcon": {"WFWorkflowIconGlyphNumber": 59511, "WFWorkflowIconStartColor": 4282601983},
        "WFWorkflowTypes": [],
        "WFWorkflowInputContentItemClasses": [],
        "WFWorkflowTriggers": [],
    }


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
    args = [argument for argument in sys.argv[1:] if not argument.startswith("--")]
    presets_only = "--presets-only" in sys.argv[1:]
    output = Path(args[0]) if args else DEFAULT_OUTPUT
    output.mkdir(parents=True, exist_ok=True)
    shortcuts = {
        "ON": workflow("ON", [set_sleep_focus(True)]),
        "OFF": sleep_mode_off(),
    }
    if not presets_only:
        for stale in output.glob("*.shortcut"):
            stale.unlink()
        shortcuts.update({code: workflow(code) for code in codes()})
    with tempfile.TemporaryDirectory() as scratch:
        for name, content in sorted(shortcuts.items()):
            unsigned = Path(scratch) / f"{name}-unsigned.shortcut"
            signed = Path(scratch) / f"{name}.shortcut"
            with unsigned.open("wb") as handle:
                plistlib.dump(content, handle, fmt=plistlib.FMT_BINARY)
            sign(unsigned, signed)
            shutil.copyfile(signed, output / f"{name}.shortcut")
    print(f"{len(shortcuts)} shortcuts in {output}")


if __name__ == "__main__":
    main()
