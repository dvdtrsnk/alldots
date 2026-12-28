import AppKit
import CoreKit
import MacKit
@testable import MacSharing
import SwiftUI
import XCTest

/// The sharing sheet in a window of its own, read as VoiceOver reads it.
@MainActor
struct ShownSheet {

    let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 460, height: 540), styleMask: .borderless, backing: .buffered,
        defer: false
    )

    init(_ session: SharingSession, navigator: MacNavigator = MacNavigator()) {
        window.isReleasedWhenClosed = false
        let host = NSHostingView(
            rootView: MacSharingSheet(session: session).environment(\.macNavigator, navigator)
        )
        host.sizingOptions = []
        window.contentView = host
        window.orderFrontRegardless()
    }

    var identifiers: [String] { Self.nodes(of: window.contentView).compactMap { $0.accessibilityIdentifier?() } }

    /// Presses the element with `identifier`; false when there is none or it does not react.
    func press(_ identifier: String) -> Bool {
        let node = Self.nodes(of: window.contentView).first { $0.accessibilityIdentifier?() == identifier }
        return node?.accessibilityPerformPress?() ?? false
    }

    func close() {
        window.contentView = nil
        window.close()
    }

    private static func nodes(of element: Any?) -> [AnyObject] {
        guard let element else { return [] }
        let node = element as AnyObject
        let children = node.accessibilityChildren?() ?? []
        return [node] + children.flatMap { nodes(of: $0) }
    }
}

// MARK: - Waiting
extension XCTestCase {

    /// Returns once `holds`, or after three seconds, and asserts it.
    @MainActor
    func eventually(_ holds: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async throws {
        for _ in 0..<300 where !holds() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds(), file: file, line: line)
    }
}
