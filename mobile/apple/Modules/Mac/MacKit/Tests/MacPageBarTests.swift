import AppKit
@testable import MacKit
import SwiftUI
import XCTest

@MainActor
final class MacPageBarTests: XCTestCase {

    private var shown: ShownView?
    private var clicked: [String] = []

    override func tearDown() async throws {
        shown?.close()
        shown = nil
    }

    func testAPageScrollsUnderTheBarsOrKeepsClearOfThem() async throws {
        let insets = NSEdgeInsets(top: 42, left: 240, bottom: 0, right: 0)
        let content = ScrollView([.horizontal, .vertical]) { Color.gray.frame(width: 2000, height: 2000) }

        let flowing = ShownView(content, size: CGSize(width: 600, height: 400), insets: insets)
        shown = flowing
        let under = try await flowing.scrollView()
        await flowing.until { under.contentInsets.left == 240 }
        XCTAssertEqual(under.convert(under.bounds, to: nil), CGRect(x: 0, y: 0, width: 600, height: 400))
        XCTAssertEqual(under.contentInsets.top, 42)
        flowing.close()

        let clear = ShownView(content.macKeepsClearOfBars(), size: CGSize(width: 600, height: 400), insets: insets)
        shown = clear
        let beside = try await clear.scrollView()
        await clear.until { beside.convert(beside.bounds, to: nil).minX == 241 }
        XCTAssertEqual(beside.convert(beside.bounds, to: nil), CGRect(x: 241, y: 0, width: 359, height: 357))
        XCTAssertEqual(beside.contentInsets.top, 0)
        XCTAssertEqual(beside.contentInsets.left, 0)
    }

    func testBarsStackAndInsetTheContent() async throws {
        let page = ScrollView { Color.gray.frame(height: 2000) }
            .macPageBar { Text(verbatim: "Second").frame(height: 30) }
            .macPageBar { Text(verbatim: "First").frame(height: 40) }
            .macBottomBar { Text(verbatim: "Last").frame(height: 50) }
        let view = ShownView(page, size: CGSize(width: 400, height: 400))
        shown = view
        let scroll = try await view.scrollView()
        await view.until { scroll.contentInsets.top == 70 }
        XCTAssertEqual(scroll.contentInsets.top, 70)
        XCTAssertEqual(scroll.contentInsets.bottom, 50)
    }

    func testAnEmptyPartOfABarTakesTheClickAndItsButtonsStillWork() async throws {
        let page = ClickRecorder { self.clicked.append("content") }
            .overlay { MacFloatingBar { Text(verbatim: "Bar").frame(width: 200) } }
            .macPageBar { bar("top") }
            .macBottomBar { bar("bottom") }
        let view = ShownView(page, size: CGSize(width: 400, height: 400))
        shown = view
        await view.until { view.host.fittingSize != .zero }
        try await Task.sleep(for: .milliseconds(200))

        // The middle of the bar at the top, of the one at the bottom and of the floating one.
        for middle in [20, 380, 200] { try await view.click(CGPoint(x: 260, y: middle)) }
        XCTAssertEqual(clicked, [])
        try await view.click(CGPoint(x: 20, y: 20))
        try await view.click(CGPoint(x: 20, y: 380))
        XCTAssertEqual(clicked, ["top", "bottom"])
        try await view.click(CGPoint(x: 260, y: 100))
        XCTAssertEqual(clicked, ["top", "bottom", "content"])
    }

    func testAFoldedPathHasNoBorderAroundItsMenu() async throws {
        let crumbs = ["One step", "Another step", "A third step"].map { MacCrumb($0) }
        let page = Color.white.macPage(title: "A title long enough", breadcrumb: crumbs).background(.white)
        let view = ShownView(page.environment(\.colorScheme, .light), size: CGSize(width: 240, height: 200))
        shown = view
        try await Task.sleep(for: .milliseconds(300))

        let picture = try XCTUnwrap(view.host.bitmapImageRepForCachingDisplay(in: view.host.bounds))
        view.host.cacheDisplay(in: view.host.bounds, to: picture)
        let scale = CGFloat(picture.pixelsWide) / view.host.bounds.width
        let middle = MacMetrics.pageHeaderHeight / 2
        func isPainted(from top: CGFloat, to bottom: CGFloat) -> Bool {
            (Int(top * scale)..<Int(bottom * scale)).contains { row in
                (0..<picture.pixelsWide).contains { column in
                    (picture.colorAt(x: column, y: row)?.usingColorSpace(.genericGray)?.whiteComponent ?? 1) < 0.99
                }
            }
        }
        XCTAssertTrue(isPainted(from: middle - 6, to: middle + 6), "the path shows")
        XCTAssertFalse(isPainted(from: middle - 11, to: middle - 8), "nothing is drawn above its line of text")
    }

    private func bar(_ name: String) -> some View {
        HStack(spacing: 0) {
            Button { self.clicked.append(name) } label: { Color.gray.frame(width: 40, height: 40) }
                .buttonStyle(.plain)
            Spacer()
        }
        .frame(height: 40)
    }
}

/// Content whose mouse is an `NSView`, as in the rows of the mail.
private struct ClickRecorder: NSViewRepresentable {

    let action: () -> Void

    func makeNSView(context: Context) -> RecorderView { RecorderView(action: action) }
    func updateNSView(_ view: RecorderView, context: Context) {}

    final class RecorderView: NSView {

        private let action: () -> Void

        init(action: @escaping () -> Void) {
            self.action = action
            super.init(frame: .zero)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { nil }

        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
        override func mouseDown(with event: NSEvent) { action() }
    }
}
