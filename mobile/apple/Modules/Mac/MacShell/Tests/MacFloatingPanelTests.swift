import AppKit
import CoreKit
import MacKit
@testable import MacShell
import SwiftUI
import XCTest

/// The panel of the search over a window: how high it is, what its list shows and which clicks close it.
@MainActor
final class MacFloatingPanelTests: XCTestCase {

    // MARK: - Properties
    private static let suite = "MacFloatingPanelTests"
    private let defaults = UserDefaults(suiteName: suite) ?? .standard
    private let search = ScriptedSearchScreenModel(state: SearchState())
    private let window = NSWindow(contentRect: .zero, styleMask: [.borderless], backing: .buffered, defer: false)
    private var closes = 0

    override func setUp() async throws { defaults.removePersistentDomain(forName: Self.suite) }

    override func tearDown() async throws {
        window.contentView = nil
        window.close()
    }

    // MARK: - Height
    func testTheListIsAsHighAsItsRowsAndKeepsItsHeightWhileItWaits() async throws {
        try await show(NSSize(width: 1200, height: 900))
        XCTAssertEqual(try list().frame.height, 456, "The commands are more than fit")
        try await type("zz")
        search.publish(results(1))
        try await wait { try list().frame.height < 200 }
        search.publish(results(3))
        try await wait { try list().frame.height > 200 }
        try await settle()
        let height = try list().frame.height
        search.publish(SearchState(phase: .searching))
        try await settle()
        XCTAssertEqual(try list().frame.height, height)
        search.publish(results(1))
        try await wait { try list().frame.height < height }
    }

    func testInTheSmallestWindowThePanelKeepsClearOfItsEdge() async throws {
        try await show(NSSize(width: 900, height: 600))
        XCTAssertEqual(try listFrame().minY, 16, accuracy: 0.5)
        try await type("zz")
        search.publish(results(20))
        try await settle()
        XCTAssertEqual(try listFrame().minY, 16, accuracy: 0.5)
    }

    // MARK: - Arrows
    func testTheArrowsBringTheLastRowAboveTheActionsAndTheFirstWithItsHeading() async throws {
        let model = try await show(NSSize(width: 900, height: 600))
        try await type("zz")
        search.publish(results(20))
        try await settle()
        let top = try list().contentView.bounds.minY
        let views = try keys()
        views.handle?(.previous, [])
        try await wait { try list().contentView.bounds.minY > top + 100 }
        try await settle()
        let shown = try list()
        let end = try XCTUnwrap(shown.documentView).frame.maxY
        XCTAssertEqual(shown.contentView.bounds.maxY - end, 64, accuracy: 1)
        views.handle?(.next, [])
        try await wait { try abs(list().contentView.bounds.minY - top) < 1 }
        XCTAssertTrue(model.isSearching)
    }

    // MARK: - Clicks
    func testAClickBesideThePanelClosesItAndOneInItDoesNot() async throws {
        try await show(NSSize(width: 1200, height: 900))
        let list = try listFrame()
        // Between the hints and the actions, where rows go on beneath.
        try await click(NSPoint(x: list.midX, y: list.minY + 28))
        // Beside the magnifying glass.
        try await click(NSPoint(x: list.minX + 6, y: list.maxY + 30))
        XCTAssertEqual(closes, 0)
        try await click(NSPoint(x: list.minX - 40, y: list.midY))
        XCTAssertEqual(closes, 1)
    }

    func testTheActionsOpenTheSelectedRowAsReturnDoes() async throws {
        for (inset, tabs) in [(180.0, 1), (40.0, 2)] {
            let model = try await show(NSSize(width: 1200, height: 900))
            let list = try listFrame()
            try await click(NSPoint(x: list.maxX - inset, y: list.minY + 28))
            XCTAssertFalse(model.isSearching)
            XCTAssertEqual(model.tabs.count, tabs)
            XCTAssertEqual(model.current.destination, .inbox)
        }
    }

    // MARK: - Showing
    /// The search over a window that was on the inbox and is on the trash, so the first row is the inbox.
    @discardableResult
    private func show(_ size: NSSize) async throws -> MacWindowModel {
        let models = ScriptedScreenModelFactory()
        models.search = { [search] in search }
        let shell = MacShellModel(
            pages: MacPageFactory(models: models, areas: []),
            preferences: MacShellPreferences(defaults: defaults), defaults: defaults, signOut: {}
        )
        let model = MacWindowModel(shell: shell, destination: .inbox)
        model.open(.trash)
        model.showSearch()
        let panel = MacFloatingPanel(width: 720) { [weak self] in
            self?.closes += 1
        } content: {
            MacPalette(window: model, shell: shell)
        }
        window.isReleasedWhenClosed = false
        let controller = NSHostingController(rootView: panel)
        controller.sizingOptions = []
        window.contentViewController = controller
        window.setContentSize(size)
        window.orderFrontRegardless()
        try await settle()
        return model
    }

    private func results(_ count: Int) -> SearchState {
        SearchState(phase: .results, groups: [
            SearchGroup(type: .task, total: count, results: (0..<count).map { index in
                SearchResult(
                    key: "\(index)", itemId: "\(index)", threadId: nil, databaseKey: "tasks", title: "Task \(index)",
                    subtitle: [], snippet: nil, journalType: nil, journalPeriod: nil
                )
            })
        ])
    }

    // MARK: - Reading
    private func views<Found: NSView>(_ type: Found.Type) -> [Found] {
        var waiting = window.contentView.map { [$0] } ?? []
        var found: [Found] = []
        while let view = waiting.popLast() {
            if let view = view as? Found { found.append(view) }
            waiting += view.subviews
        }
        return found
    }

    private func list() throws -> NSScrollView {
        try XCTUnwrap(views(NSScrollView.self).max { $0.frame.height < $1.frame.height })
    }

    /// Where the list is in the window, which ends where the panel does.
    private func listFrame() throws -> NSRect {
        let list = try list()
        return list.convert(list.bounds, to: nil)
    }

    private func keys() throws -> MacPanelKeys.KeysView { try XCTUnwrap(views(MacPanelKeys.KeysView.self).first) }

    // MARK: - Acting
    private func type(_ text: String) async throws {
        let field = try XCTUnwrap(views(NSTextField.self).first(where: \.isEditable))
        try await wait { field.currentEditor() != nil }
        field.currentEditor()?.insertText(text)
        try await settle()
    }

    private func click(_ point: NSPoint) async throws {
        for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
            window.sendEvent(try XCTUnwrap(NSEvent.mouseEvent(
                with: type, location: point, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1
            )))
            try await Task.sleep(for: .milliseconds(50))
        }
        try await settle()
    }

    private func settle() async throws { try await Task.sleep(for: .milliseconds(350)) }

    private func wait(_ holds: () throws -> Bool) async throws {
        for _ in 0..<300 where try !holds() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(try holds())
    }
}
