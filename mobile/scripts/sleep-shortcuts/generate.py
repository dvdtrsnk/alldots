#!/usr/bin/env python3
"""Builds the Apple Shortcuts bundled with the sleep triggers: one per code, each carrying a Notification
automation (app Alldots, message contains the code) and a comment where the person adds their own actions.

Shortcuts accepts only files signed by Apple and a changed byte breaks the signature, so the codes are fixed here and
the signed files are committed. Signing needs macOS 15 or later (`shortcuts sign`), no certificate of ours.

Usage: generate.py [output directory]   (default: the Sleep feature's Resources/Shortcuts)
"""
import plistlib
import random
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

BUNDLE_ID = "cz.alldots.app"
COUNT = 32
LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ"
DIGITS = "23456789"
DEFAULT_OUTPUT = Path(__file__).resolve().parents[2] / "apple/Modules/Features/Sleep/Resources/Shortcuts"


def codes() -> list[str]:
    """The codes of the bundle: `P8-4K` shaped, fixed by the seed so a rerun reproduces the same set."""
    rng = random.Random(20261208)
    result: set[str] = set()
    while len(result) < COUNT:
        result.add(rng.choice(LETTERS) + rng.choice(DIGITS) + "-" + rng.choice(DIGITS) + rng.choice(LETTERS))
    return sorted(result)


def workflow(code: str) -> dict:
    trigger = {
        "WFTriggerIdentifier": "WFNotificationTrigger",
        "WFTriggerUUID": str(uuid.uuid5(uuid.NAMESPACE_URL, f"alldots-sleep-trigger-{code}")).upper(),
        "WFTriggerSerializedParameters": {
            "Conditions": {
                "Value": {
                    "WFActionParameterFilterPrefix": 1,
                    "WFActionParameterFilterTemplates": [
                        {"Operator": 0, "Property": "Body", "Removable": True, "Values": {"Body": code}}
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
        "WFWorkflowActions": [comment],
        "WFWorkflowClientVersion": "2900",
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowIcon": {"WFWorkflowIconGlyphNumber": 59511, "WFWorkflowIconStartColor": 4282601983},
        "WFWorkflowTypes": [],
        "WFWorkflowInputContentItemClasses": [],
        "WFWorkflowTriggers": [trigger],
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
    output = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_OUTPUT
    output.mkdir(parents=True, exist_ok=True)
    for stale in output.glob("*.shortcut"):
        stale.unlink()
    with tempfile.TemporaryDirectory() as scratch:
        for code in codes():
            unsigned = Path(scratch) / f"{code}-unsigned.shortcut"
            signed = Path(scratch) / f"{code}.shortcut"
            with unsigned.open("wb") as handle:
                plistlib.dump(workflow(code), handle, fmt=plistlib.FMT_BINARY)
            sign(unsigned, signed)
            shutil.copyfile(signed, output / f"{code}.shortcut")
    print(f"{COUNT} shortcuts in {output}")


if __name__ == "__main__":
    main()
