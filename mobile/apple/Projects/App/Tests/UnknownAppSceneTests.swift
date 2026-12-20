import SwiftUI
import XCTest

@testable import Alldots

/// The unknown app screen in a real window: shown for the name it was asked for, with its buttons, and gone once
/// closed. Where a test can find SwiftUI elements by identifier (macOS) it also presses Close.
final class UnknownAppSceneTests: XCTestCase {

    private struct Host: View {
        @ObservedObject var presenter: UnknownAppPresenter

        var body: some View {
            Color.clear
                .modifier(UnknownAppPresentation(presenter: presenter, closePresented: {}))
                .environment(\.scenePhase, .active)
        }
    }

    @MainActor
    func testTheScreenShowsItsButtonsForTheNameTheIntentAskedForAndCloseEndsIt() async throws {
        let presenter = UnknownAppPresenter()
        let window = try SceneWindow(closedAfter: self)
        try await window.show(Host(presenter: presenter))
        XCTAssertFalse(window.presentsSheet, "Nothing is shown until an app is asked for")

        presenter.present(appName: "Stocks Pro")
        try await eventually { window.presentsSheet }
        try await Task.sleep(for: .milliseconds(500))

        XCTAssertNotNil(presenter.scene, "The active scene claimed the screen")
        #if os(macOS)
            let identifiers = window.accessibilityIdentifiers
            for identifier in [
                AppIdentifiers.unknownApp,
                AppIdentifiers.unknownAppName,
                AppIdentifiers.unknownAppAddShortcut,
                AppIdentifiers.unknownAppOpenShortcuts,
                AppIdentifiers.unknownAppClose
            ] {
                XCTAssertTrue(identifiers.contains(identifier), "\(identifier) in \(identifiers.sorted())")
            }
            XCTAssertTrue(window.press(AppIdentifiers.unknownAppClose))
        #else
            presenter.dismiss()
        #endif
        try await eventually { presenter.appName == nil && !window.presentsSheet }
        window.close()
    }
}
