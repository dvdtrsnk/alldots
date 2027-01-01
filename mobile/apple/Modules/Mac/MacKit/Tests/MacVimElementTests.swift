@testable import MacKit
import XCTest

/// The spatial moves of the screen cursor, on frames in screen coordinates, where up is a greater `y`.
@MainActor
final class MacVimElementTests: XCTestCase {

    /// A sidebar row, a page with a row of two buttons over a wide one, and a far button at the top right.
    private let frames = [
        NSRect(x: 0, y: 300, width: 200, height: 30),
        NSRect(x: 300, y: 300, width: 100, height: 30),
        NSRect(x: 420, y: 300, width: 100, height: 30),
        NSRect(x: 300, y: 250, width: 500, height: 30),
        NSRect(x: 900, y: 500, width: 30, height: 30)
    ]

    func testMoves() {
        let cases: [(from: Int, direction: MacVimDirection, to: Int?)] = [
            (1, .right, 2), (2, .left, 1), (1, .left, 0), (1, .down, 3), (3, .up, 1), (0, .right, 1),
            (4, .left, nil), (3, .down, nil)
        ]
        for test in cases {
            XCTAssertEqual(
                MacVimElement.target(from: frames[test.from], test.direction, in: frames), test.to,
                "\(test.direction) from \(test.from)"
            )
        }
    }
}

// MARK: - The sides of the screen
extension MacVimElementTests {

    /// The diary keeps the days before and after beside the window: the cursor never goes there.
    func testAPageBesideTheWindowIsNotOnTheScreen() {
        let window = makeWindow()
        let beside = makeScroll(left: -400, documentWidth: 400)
        let note = NSTextView(frame: NSRect(x: 20, y: 100, width: 360, height: 100))
        beside.documentView?.addSubview(note)
        let shown = makeScroll(left: 0, documentWidth: 400)
        let field = NSTextView(frame: NSRect(x: 20, y: 100, width: 360, height: 100))
        shown.documentView?.addSubview(field)
        window.contentView?.addSubview(beside)
        window.contentView?.addSubview(shown)

        let found = MacVimElement.collect(in: window).compactMap(\.textInput)

        XCTAssertTrue(found.contains(field))
        XCTAssertFalse(found.contains(note))
    }

    /// What a table has to its side is reached, and scrolled into sight.
    func testTheCursorScrollsSidewaysToWhatItMovesOnto() {
        let window = makeWindow()
        let table = makeScroll(left: 0, documentWidth: 1_000)
        let first = NSTextField(frame: NSRect(x: 20, y: 100, width: 100, height: 24))
        let far = NSTextField(frame: NSRect(x: 700, y: 100, width: 100, height: 24))
        table.documentView?.addSubview(first)
        table.documentView?.addSubview(far)
        window.contentView?.addSubview(table)
        let screen = MacVimScreen()

        screen.select(around: window.convertToScreen(first.convert(first.bounds, to: nil)), in: window, moving: nil)
        XCTAssertTrue(screen.handle(MacVimKey("l"), in: window))

        XCTAssertTrue(screen.current?.textInput === far)
        XCTAssertGreaterThanOrEqual(table.contentView.bounds.maxX, far.frame.maxX)
    }

    private func makeWindow() -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(x: 100, y: 100, width: 400, height: 300), styleMask: [.titled], backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        return window
    }

    private func makeScroll(left: CGFloat, documentWidth: CGFloat) -> NSScrollView {
        let scroll = NSScrollView(frame: NSRect(x: left, y: 0, width: 400, height: 300))
        scroll.documentView = NSView(frame: NSRect(x: 0, y: 0, width: documentWidth, height: 300))
        return scroll
    }
}
