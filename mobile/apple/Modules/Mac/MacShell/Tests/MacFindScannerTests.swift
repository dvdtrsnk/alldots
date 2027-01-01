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

    func testWhatAPasswordFieldHidesIsNotFound() async throws {
        let secret = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 200, height: 24))
        secret.stringValue = "hunter2"
        let find = try await search([secret])
        defer { find.end() }
        find.query = "hunter"
        XCTAssertEqual(find.count, 0)
    }

    func testSteppingGoesThroughTheMatchesAndAroundTheEnds() async throws {
        let fields = (0..<3).map { index in
            let field = NSTextField(labelWithString: "alpha \(index)")
            field.frame = NSRect(x: 0, y: 200 - index * 40, width: 200, height: 24)
            return field
        }
        let find = try await search(fields)
        defer { find.end() }
        find.query = "alpha"
        XCTAssertEqual(find.current, 1)
        for (step, current) in [(1, 2), (1, 3), (1, 1), (-1, 3), (-1, 2)] {
            if step > 0 { find.next() } else { find.previous() }
            XCTAssertEqual(find.current, current)
        }
    }

    func testPastTheLastMatchThePageScrollsOnForMoreAndANewerSearchStopsThat() async throws {
        let document = Flipped(frame: NSRect(x: 0, y: 0, width: 400, height: 900))
        let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 400, height: 300))
        scroll.documentView = document
        let first = NSTextField(labelWithString: "alpha above")
        first.frame = NSRect(x: 0, y: 10, width: 200, height: 24)
        document.addSubview(first)
        let find = try await search([scroll])
        defer { find.end() }
        find.query = "alpha"
        // Laid out only after the search, as the rows of a long list are.
        let second = NSTextField(labelWithString: "alpha below")
        second.frame = NSRect(x: 0, y: 700, width: 200, height: 24)
        find.next()
        document.addSubview(second)
        try await Task.sleep(for: .milliseconds(800))
        XCTAssertEqual([find.count, find.current], [2, 2])

        scroll.contentView.scroll(to: .zero)
        find.query = "above"
        find.query = "alpha"
        second.removeFromSuperview()
        find.query = "alpha "
        find.next()
        find.query = "omega"
        let stopped = scroll.contentView.bounds.minY
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(scroll.contentView.bounds.minY, stopped)
        XCTAssertEqual(find.count, 0)
    }

    // MARK: - Helpers
    private final class Flipped: NSView {
        override var isFlipped: Bool { true }
    }

    private var window: NSWindow?

    override func tearDown() async throws {
        window?.close()
        window = nil
    }

    private func search(_ views: [NSView]) async throws -> MacFindModel {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 400, height: 300), styleMask: [.titled], backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        self.window = window
        let root = NSView(frame: NSRect(x: 0, y: 0, width: 400, height: 300))
        views.forEach(root.addSubview)
        window.contentView = root
        window.orderFront(nil)
        try await Task.sleep(for: .milliseconds(100))
        return MacFindModel { root }
    }
}
