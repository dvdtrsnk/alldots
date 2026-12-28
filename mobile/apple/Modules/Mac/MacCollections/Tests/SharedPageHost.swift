import AppKit
import MacKit
import SwiftUI
import XCTest

/// A view in a window of its own, read and pressed through its accessibility elements.
@MainActor
final class SharedPageHost {

    let window: NSWindow

    init(_ content: some View) {
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1100, height: 900), styleMask: .titled, backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: content)
        window.orderFrontRegardless()
    }

    func close() {
        window.contentView = nil
        window.close()
    }

    func nodes(of sheet: NSWindow? = nil) -> [AnyObject] {
        func walk(_ element: AnyObject) -> [AnyObject] {
            [element] + (element.accessibilityChildren?() ?? []).flatMap { walk($0 as AnyObject) }
        }
        return (sheet ?? window).contentView.map { walk($0) } ?? []
    }

    func identifiers() -> Set<String> { Set(nodes().compactMap { $0.accessibilityIdentifier?() }) }

    /// Every word an element is read with.
    func labels() -> [String] { nodes().compactMap { $0.accessibilityLabel?() } }

    func isMarked(_ name: String) -> Bool {
        labels().contains { label in
            label.contains(name) && ["Shared project", "Sdílený projekt"].contains { label.contains($0) }
        }
    }

    func buttons(in sheet: NSWindow? = nil) -> [AnyObject] {
        nodes(of: sheet).filter { $0.accessibilityRole?() == .button }
    }

    static func press(_ node: AnyObject) { _ = node.accessibilityPerformPress?() }

    func wait(_ holds: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async throws {
        for _ in 0..<300 where !holds() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds(), file: file, line: line)
    }
}
