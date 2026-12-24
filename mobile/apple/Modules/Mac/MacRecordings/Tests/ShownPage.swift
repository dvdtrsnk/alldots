import AppKit
import CoreKit
import MacKit
import SwiftUI
import XCTest

/// A page in a window, with a navigator that records where the page goes.
@MainActor
final class ShownPage {

    // MARK: - Properties
    let shell = RecordingMacNavigator()
    private let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 900, height: 600), styleMask: .titled, backing: .buffered, defer: false
    )

    // MARK: - Init
    init(_ page: AnyView?, placement: MacPagePlacement = .tab) throws {
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: try XCTUnwrap(page)
            .environment(\.macNavigator, shell.navigator)
            .environment(\.macPagePlacement, placement))
        window.orderFrontRegardless()
    }

    // MARK: - Methods
    /// Raises `effects` one after another and checks where the page went for each.
    func check<State, Action, Effect>(
        _ model: ScriptedScreenModel<State, Action, Effect>,
        _ effects: [(Effect, RecordingMacNavigator.Call)],
        file: StaticString = #filePath,
        line: UInt = #line
    ) async {
        await until { model.observations > 0 }
        for (index, (effect, call)) in effects.enumerated() {
            model.emit(effect)
            await until { self.shell.calls.count > index }
            XCTAssertEqual(shell.calls.dropFirst(index), [call], file: file, line: line)
        }
    }

    func until(_ condition: () -> Bool) async {
        for _ in 0..<300 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }

    /// Clicks the search field of the page.
    func startSearch() async throws -> NSSearchField {
        await until { (self.searchField?.bounds.width ?? 0) > 0 }
        let field = try XCTUnwrap(searchField)
        let middle = field.convert(NSPoint(x: field.bounds.midX, y: field.bounds.midY), to: nil)
        for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
            window.sendEvent(try XCTUnwrap(NSEvent.mouseEvent(
                with: type, location: middle, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1
            )))
        }
        await until { self.isTyping }
        // SwiftUI learns of a focus that AppKit gave only after the event.
        try await Task.sleep(for: .milliseconds(300))
        return field
    }

    var isTyping: Bool { window.firstResponder is NSText }

    private var searchField: NSSearchField? {
        func first(in view: NSView) -> NSSearchField? {
            (view as? NSSearchField) ?? view.subviews.lazy.compactMap { first(in: $0) }.first
        }
        return window.contentView.flatMap { first(in: $0) }
    }

    func close() {
        window.contentView = nil
        window.close()
    }
}
