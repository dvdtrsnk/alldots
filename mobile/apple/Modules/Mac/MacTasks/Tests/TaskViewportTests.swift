import AppKit
import MacKit
@testable import MacTasks
import SwiftUI
import XCTest

/// What a drag sees of a list whose content scrolls under bars.
@MainActor
final class TaskViewportTests: XCTestCase {

    // MARK: - Properties
    /// A list of 2000 under bars of 80, which leave 400 of it to see.
    private func viewport(offset: CGFloat) -> TaskViewport {
        TaskViewport(ScrollGeometry(
            contentOffset: CGPoint(x: 0, y: offset - 80),
            contentSize: CGSize(width: 300, height: 2_000),
            contentInsets: EdgeInsets(top: 80, leading: 0, bottom: 0, trailing: 0),
            containerSize: CGSize(width: 300, height: 400)
        ))
    }

    // MARK: - Band
    func testTheBandsThatScrollBeginRightBelowTheBarsAndAtTheBottomOfThePage() {
        let list = viewport(offset: 500)
        for (place, step) in [(1, 491), (35, 491), (37, nil), (200, nil), (363, nil), (365, 509), (399, 509)] {
            let expected = step.map { CGFloat($0) }
            XCTAssertEqual(list.edgeStep(pointer: 500 + CGFloat(place)), expected, "\(place) below the bars")
        }
    }

    func testTheListStopsAtItsEnds() {
        XCTAssertNil(viewport(offset: 0).edgeStep(pointer: 10))
        XCTAssertEqual(viewport(offset: 4).edgeStep(pointer: 10), 0)
        XCTAssertEqual(viewport(offset: 1_595).edgeStep(pointer: 1_990), 1_600)
        XCTAssertNil(viewport(offset: 1_600).edgeStep(pointer: 1_990))
    }

    func testWhatIsUnderTheBarsIsNotShown() {
        let list = viewport(offset: 500)
        XCTAssertFalse(list.shows(499), "under the bars")
        XCTAssertTrue(list.shows(500))
        XCTAssertTrue(list.shows(900))
        XCTAssertFalse(list.shows(901))
    }

    // MARK: - In a page
    func testAScrolledListTellsWhatIsBetweenTheBars() async throws {
        let list = ScrolledList()
        let host = NSHostingView(rootView: ListPage(list: list))
        host.sizingOptions = []
        host.additionalSafeAreaInsets = NSEdgeInsets(top: 42, left: 0, bottom: 0, right: 0)
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 300, height: 482), styleMask: .borderless, backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.orderFrontRegardless()
        defer {
            window.contentView = nil
            window.close()
        }

        await until { list.viewport == TaskViewport(offset: 0, height: 400, contentHeight: 2_000) }
        XCTAssertEqual(list.viewport, TaskViewport(offset: 0, height: 400, contentHeight: 2_000))
        let next = try XCTUnwrap(list.viewport.edgeStep(pointer: 399))
        list.scroll.scrollTo(y: next)
        await until { list.viewport.offset == next }
        XCTAssertEqual(list.viewport.offset, next)
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<300 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }
}

// MARK: - Fixture
@MainActor
private final class ScrolledList: ObservableObject {

    @Published var scroll = ScrollPosition()
    @Published var viewport = TaskViewport()
}

private struct ListPage: View {

    @ObservedObject var list: ScrolledList

    var body: some View {
        ScrollView { Color.gray.frame(height: 2_000) }
            .scrollPosition($list.scroll)
            .onScrollGeometryChange(for: TaskViewport.self) { TaskViewport($0) } action: { list.viewport = $1 }
            .macPageBar { Color.clear.frame(height: 40) }
    }
}
