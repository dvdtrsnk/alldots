import AppKit
import CoreKit
import MacKit
@testable import MacShell
import SwiftUI
import XCTest

/// A test of what a whole window shows, on pages with nothing but a field to write in.
@MainActor
class MacShellViewTestCase: XCTestCase {

    private static let suite = "MacShellViewTestCase"
    let defaults = UserDefaults(suiteName: suite) ?? .standard
    let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 1500, height: 800),
        styleMask: [.titled, .fullSizeContentView],
        backing: .buffered, defer: false
    )
    /// The shell of the window that `show` made.
    private(set) var shell: MacShellModel?

    override func setUp() async throws { defaults.removePersistentDomain(forName: Self.suite) }

    override func tearDown() async throws {
        window.contentView = nil
        window.close()
    }

    // MARK: - Showing
    /// Pages with a field to write in, for Semp and for a task.
    private enum FieldPages: MacAreaPages {

        static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
            switch destination {
            case .semp, .item: AnyView(FieldPage())
            default: nil
            }
        }
    }

    private struct FieldPage: NSViewRepresentable {

        func makeNSView(context: Context) -> NSTextField { NSTextField() }

        func updateNSView(_ view: NSTextField, context: Context) {}
    }

    func show(_ script: (ScriptedScreenModelFactory) -> Void = { _ in }) async throws -> MacWindowModel {
        let models = ScriptedScreenModelFactory()
        script(models)
        let shell = MacShellModel(
            pages: MacPageFactory(models: models, areas: [FieldPages.self]),
            preferences: MacShellPreferences(defaults: defaults), defaults: defaults, signOut: {}
        )
        self.shell = shell
        let model = MacWindowModel(shell: shell, destination: .inbox)
        window.isReleasedWhenClosed = false
        let controller = NSHostingController(rootView: MacShellView(window: model, shell: shell))
        controller.sizingOptions = []
        window.contentViewController = controller
        window.setContentSize(NSSize(width: 1500, height: 800))
        window.orderFrontRegardless()
        try await settle()
        return model
    }

    var fields: [NSTextField] {
        views(in: window).compactMap { $0 as? NSTextField }.filter(\.isEditable)
    }

    /// Every view of the window, the last ones of each view first.
    func views(in window: NSWindow?) -> [NSView] {
        var waiting = window?.contentView.map { [$0] } ?? []
        var found: [NSView] = []
        while let view = waiting.popLast() {
            found.append(view)
            waiting += view.subviews
        }
        return found
    }

    @discardableResult
    func field() async throws -> NSTextField {
        try await wait { !fields.isEmpty }
        return try XCTUnwrap(fields.first)
    }

    func settle() async throws { try await Task.sleep(for: .milliseconds(150)) }

    /// Objective-C, which sees the other methods of a test case, cannot keep `holds` for a method that waits.
    @nonobjc
    func wait(_ holds: () -> Bool) async throws {
        for _ in 0..<300 where !holds() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds())
    }
}
