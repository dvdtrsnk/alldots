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

    /// The AppKit views of `kind` in the page.
    func views<Kind: NSView>(_ kind: Kind.Type) -> [Kind] {
        func below(_ view: NSView) -> [Kind] { ((view as? Kind).map { [$0] } ?? []) + view.subviews.flatMap(below) }
        return window.contentView.map(below) ?? []
    }

    private var nodes: [AnyObject] {
        func walk(_ element: AnyObject) -> [AnyObject] {
            [element] + (element.accessibilityChildren?() ?? []).flatMap { walk($0 as AnyObject) }
        }
        return window.contentView.map { walk($0) } ?? []
    }

    func identifiers() -> Set<String> { Set(nodes.compactMap { $0.accessibilityIdentifier?() }) }

    /// Every word an element is read with.
    func labels() -> [String] {
        nodes.compactMap { $0 as? any NSAccessibilityProtocol }
            .flatMap { [$0.accessibilityLabel(), $0.accessibilityValue() as? String] }
            .compactMap { $0 }
    }

    func press(_ identifier: String) {
        for node in nodes where node.accessibilityIdentifier?() == identifier {
            _ = node.accessibilityPerformPress?()
        }
    }

    var sheet: NSWindow? { window.attachedSheet }

    /// The buttons of the alert or sheet on the page.
    var sheetButtons: [NSButton] {
        func below(_ view: NSView) -> [NSButton] {
            ((view as? NSButton).map { [$0] } ?? []) + view.subviews.flatMap(below)
        }
        return sheet?.contentView.map(below) ?? []
    }

    func close() {
        window.contentView = nil
        window.close()
    }
}
