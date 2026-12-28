import AppKit
@testable import MacCollections
import XCTest

/// Quick Look aborts the app when a preview is closed at the wrong time, so each test passes by getting to its end.
@MainActor
final class QuickLookViewTests: XCTestCase {

    private let file = FileManager.default.temporaryDirectory.appending(path: "quick-look-\(UUID().uuidString).txt")

    override func setUp() async throws { try Data("Text".utf8).write(to: file) }

    override func tearDown() async throws { try FileManager.default.removeItem(at: file) }

    func testAPreviewEndsInItsWindowAndAfterItLeftIt() {
        for leavesFirst in [false, true] {
            let window = makeWindow()
            let view = QuickLookView.make(file)
            window.contentView?.addSubview(view)
            XCTAssertNotNil(view.window)
            if leavesFirst { view.removeFromSuperview() }
            QuickLookView.end(view)
            window.close()
        }
    }

    func testAPreviewEndsAfterItsWindowClosedAndWithoutAny() {
        let window = makeWindow()
        let view = QuickLookView.make(file)
        window.contentView?.addSubview(view)
        window.close()
        QuickLookView.end(view)
        QuickLookView.end(QuickLookView.make(file))
    }

    private func makeWindow() -> NSWindow {
        let frame = NSRect(x: 0, y: 0, width: 200, height: 200)
        let window = NSWindow(contentRect: frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        return window
    }
}
