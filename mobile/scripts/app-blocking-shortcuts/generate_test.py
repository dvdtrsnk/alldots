"""Checks the structure of the unsigned shortcuts without signing: `python3 -m unittest generate_test` in this folder."""
import unittest

import generate


class ShortcutStructureTests(unittest.TestCase):

    def test_both_carry_one_app_opened_trigger_without_apps(self):
        for shortcut in (generate.automatic(), generate.manual()):
            [trigger] = shortcut["WFWorkflowTriggers"]
            self.assertEqual(trigger["WFTriggerIdentifier"], "WFAppInFocusTrigger")
            self.assertEqual(trigger["WFTriggerSerializedParameters"], {"WFAppState": "opened"})
            self.assertRegex(trigger["WFTriggerUUID"], r"^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$")

    def test_the_triggers_are_stable_and_differ_between_the_shortcuts(self):
        first = generate.automatic()["WFWorkflowTriggers"][0]["WFTriggerUUID"]
        self.assertEqual(first, generate.automatic()["WFWorkflowTriggers"][0]["WFTriggerUUID"])
        self.assertNotEqual(first, generate.manual()["WFWorkflowTriggers"][0]["WFTriggerUUID"])

    def test_the_automatic_one_passes_the_current_app_to_the_intent(self):
        get_app, pause = generate.automatic()["WFWorkflowActions"]
        self.assertEqual(get_app["WFWorkflowActionIdentifier"], "is.workflow.actions.getcurrentapp")
        self.assertEqual(pause["WFWorkflowActionIdentifier"], "cz.alldots.app.PauseCurrentAppIntent")
        parameters = pause["WFWorkflowActionParameters"]
        self.assertEqual(
            parameters["AppIntentDescriptor"],
            {
                "TeamIdentifier": "Z9RF348FQB",
                "BundleIdentifier": "cz.alldots.app",
                "Name": "Alldots",
                "AppIntentIdentifier": "PauseCurrentAppIntent",
            },
        )
        self.assertIs(parameters["ShowWhenRun"], False)
        self.assertEqual(parameters["appName"]["WFSerializationType"], "WFTextTokenString")
        value = parameters["appName"]["Value"]
        self.assertEqual(value["string"], "\ufffc")
        attachment = value["attachmentsByRange"]["{0, 1}"]
        self.assertEqual(attachment["Type"], "ActionOutput")
        self.assertEqual(attachment["OutputName"], "Current App")
        self.assertEqual(attachment["OutputUUID"], get_app["WFWorkflowActionParameters"]["UUID"])
        self.assertNotEqual(parameters["UUID"], get_app["WFWorkflowActionParameters"]["UUID"])

    def test_the_manual_one_has_a_comment_and_empty_name_and_link_fields(self):
        comment, pause = generate.manual()["WFWorkflowActions"]
        self.assertEqual(comment["WFWorkflowActionIdentifier"], "is.workflow.actions.comment")
        text = comment["WFWorkflowActionParameters"]["WFCommentActionText"]
        self.assertIn("type the app's name", text)
        self.assertIn("napiš název aplikace", text)
        self.assertEqual(pause["WFWorkflowActionIdentifier"], "cz.alldots.app.PauseBeforeAppIntent")
        parameters = pause["WFWorkflowActionParameters"]
        self.assertEqual(parameters["appName"], "")
        self.assertEqual(parameters["appLink"], "")
        self.assertEqual(parameters["AppIntentDescriptor"]["AppIntentIdentifier"], "PauseBeforeAppIntent")


if __name__ == "__main__":
    unittest.main()
