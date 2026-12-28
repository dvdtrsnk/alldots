#if os(macOS)
import AccountFeature
import CoreKit
import SwiftUI
import XCTest

@testable import Alldots

/// The shortcut section of the App blocking settings in a real window: its two buttons ask the app for the file of
/// their shortcut, and the count of recognised apps is shown. macOS only, because only macOS lets a test find a
/// SwiftUI element by its identifier (`SceneWindow.accessibilityIdentifiers`).
final class AppBlockingSettingsSceneTests: XCTestCase {

    @MainActor
    func testTheTwoButtonsAskForTheirShortcutAndTheCountOfAppsIsShown() async throws {
        var asked: [AppBlockingShortcutKind] = []
        let model = ScriptedAppBlockingSettingsScreenModel(state: AppBlockingSettingsState(phase: .ready))
        let window = try SceneWindow(closedAfter: self)
        try await window.show(
            NavigationStack {
                AccountScreenFactory.appBlockingSettings(
                    recognisedApps: 748,
                    shortcutFile: { kind in
                        asked.append(kind)
                        return nil
                    },
                    makeModel: { model }
                )
            }
        )
        try await Task.sleep(for: .milliseconds(300))

        let identifiers = window.accessibilityIdentifiers
        for identifier in ["appBlocking.addShortcut", "appBlocking.addManualShortcut", "appBlocking.recognisedApps"] {
            XCTAssertTrue(identifiers.contains(identifier), "\(identifier) in \(identifiers.sorted())")
        }

        XCTAssertTrue(window.press("appBlocking.addShortcut"))
        XCTAssertTrue(window.press("appBlocking.addManualShortcut"))
        try await eventually { asked.count == 2 }
        XCTAssertEqual(asked, [.automatic, .manual])
        window.close()
    }
}
#endif
