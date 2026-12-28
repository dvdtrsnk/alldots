import AppKit
import CoreKit
import MacKit
@testable import MacSettings
import SwiftUI
import XCTest

/// When Settings, About offers the choice of the server: always in the dev build, in the production build only after
/// seven clicks on the version.
@MainActor
final class AboutPageTests: XCTestCase {

    private let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 820, height: 580), styleMask: .borderless, backing: .buffered,
        defer: false
    )
    /// How often a page asked for the model of the server choice, which only that section does.
    private var sections = 0

    override func setUp() async throws { window.isReleasedWhenClosed = false }

    override func tearDown() async throws {
        window.contentView = nil
        window.close()
    }

    func testTheDevBuildOffersTheServerAtOnce() async throws {
        show(try access(.dev))
        try await wait { sections > 0 }
    }

    func testTheProductionBuildOffersTheServerAfterSevenClicksOnTheVersion() async throws {
        let version = try await versionPoint()
        let access = try access(.prod)
        sections = 0
        show(access)
        try await click(version, times: DebugMenuAccess.tapsToUnlock - 1)
        XCTAssertFalse(access.isAvailable, "Six clicks must not unlock the choice")
        XCTAssertEqual(sections, 0)
        try await click(version, times: 1)
        try await wait { access.isAvailable && sections > 0 }
    }
}

// MARK: - Helpers
private extension AboutPageTests {

    func access(_ variant: BuildVariant) throws -> DebugMenuAccess {
        let suite = "AboutPageTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        addTeardownBlock { UserDefaults().removePersistentDomain(forName: suite) }
        return DebugMenuAccess(variant: variant, preview: nil, defaults: defaults)
    }

    func show(_ access: DebugMenuAccess) {
        let models = ScriptedScreenModelFactory()
        models.serverEnvironment = { [weak self] in
            self?.sections += 1
            return ScriptedServerEnvironmentScreenModel(state: .init(selected: .production, isSwitching: false))
        }
        let host = NSHostingView(rootView: AboutPage(models: models, profile: ProfileState(), debugAccess: access))
        host.sizingOptions = []
        window.contentView = host
        window.orderFrontRegardless()
        host.layoutSubtreeIfNeeded()
    }

    /// Where the version is: the point of the column beside the icon at which seven clicks unlock a page of its own.
    /// The test host shows no accessibility tree to ask for the text's frame.
    func versionPoint() async throws -> NSPoint {
        let access = try access(.prod)
        show(access)
        for down in stride(from: CGFloat(20), to: 140, by: 6) {
            let point = NSPoint(x: 210, y: 580 - down)
            try await click(point, times: DebugMenuAccess.tapsToUnlock)
            if access.isAvailable { return point }
        }
        return try XCTUnwrap(nil, "No click on the page reached the version")
    }

    func click(_ point: NSPoint, times: Int) async throws {
        for _ in 0..<times {
            for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
                let event = try XCTUnwrap(NSEvent.mouseEvent(
                    with: type, location: point, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                    windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1
                ))
                window.sendEvent(event)
                try await Task.sleep(for: .milliseconds(10))
            }
        }
    }

    func wait(_ holds: () -> Bool) async throws {
        for _ in 0..<300 where !holds() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds())
    }
}
