import AppKit
@testable import MacShell
import SwiftUI
import XCTest

@MainActor
final class MacFindScannerTests: XCTestCase {

    func testTheSearchFindsTheTextOfAppKitViewsAndWhatSwiftUIDraws() async throws {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 400, height: 300), styleMask: [.titled], backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        defer { window.close() }
        let root = NSView(frame: NSRect(x: 0, y: 0, width: 400, height: 300))
        let drawn = NSHostingView(rootView: Text(verbatim: "Alpha drawn by SwiftUI"))
        drawn.frame = NSRect(x: 0, y: 200, width: 400, height: 40)
        let text = NSTextView(frame: NSRect(x: 0, y: 0, width: 400, height: 100))
        text.string = "alpha, and Álpha again"
        root.addSubview(drawn)
        root.addSubview(text)
        window.contentView = root
        window.orderFront(nil)
        try await Task.sleep(for: .milliseconds(100))
        let find = MacFindModel { root }
        defer { find.end() }
        for (query, count) in [("alpha", 3), ("SwiftUI", 1), ("omega", 0)] {
            find.query = query
            XCTAssertEqual(find.count, count, query)
        }
    }
}
