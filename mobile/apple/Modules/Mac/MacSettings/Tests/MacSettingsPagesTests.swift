import AppKit
import MacKit
@testable import MacSettings
import SwiftUI
import XCTest

@MainActor
final class MacSettingsPagesTests: XCTestCase {

    func testTheAreaShowsTheTrashInATabAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacSettingsPages.view(for: .trash, models: models))
        XCTAssertNil(MacSettingsPages.view(for: .habits, models: models))
    }

    func testAPageOfTheWindowScrollsUnderItsHeaderAndRestsBelowIt() async throws {
        let host = NSHostingView(
            rootView: MacSettingsView(selection: .constant(.appearance), models: ScriptedScreenModelFactory())
        )
        host.sizingOptions = []
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 820, height: 580), styleMask: .borderless, backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.orderFrontRegardless()
        defer { window.close() }

        // The sidebar is the narrow one.
        var page: NSScrollView? { scrollViews(in: host).first { $0.frame.width > 300 } }
        for _ in 0..<300 where (page?.contentInsets.top ?? 0) == 0 { try await Task.sleep(for: .milliseconds(10)) }

        let shown = try XCTUnwrap(page)
        XCTAssertEqual(shown.convert(shown.bounds, to: nil).maxY, 580)
        XCTAssertEqual(shown.contentView.bounds.minY, -shown.contentInsets.top)
        XCTAssertGreaterThanOrEqual(shown.contentInsets.top, 36)
    }

    private func scrollViews(in view: NSView) -> [NSScrollView] {
        (view as? NSScrollView).map { [$0] } ?? view.subviews.flatMap(scrollViews)
    }
}
