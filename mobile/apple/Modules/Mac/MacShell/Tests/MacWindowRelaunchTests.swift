import CoreKit
import MacKit
@testable import MacShell
import XCTest

/// What a window keeps from one launch to the next.
@MainActor
final class MacWindowRelaunchTests: XCTestCase {

    func testAWindowComesBackFromItsSnapshot() throws {
        let window = window(.inbox)
        window.open(.project(id: "p"))
        window.current.context.describe(title: "Alldots", icon: MacPageIcon(symbol: "star"))
        window.newTab(.trash)
        window.togglePin(window.activeTabId)
        window.selectTab(number: 2)
        window.goBack()
        window.open(.item(kind: .task, id: "t"), .peek)
        let stored = try JSONEncoder().encode(window.snapshot)
        let back = MacWindowModel(shell: nil, snapshot: try JSONDecoder().decode(MacWindowSnapshot.self, from: stored))
        XCTAssertEqual(pages(back), [.trash, .inbox])
        XCTAssertEqual(back.activeIndex, 1)
        XCTAssertTrue(back.tabs[0].isPinned)
        XCTAssertEqual(back.activeTab.peek?.current.destination, .item(kind: .task, id: "t"))
        back.goForward()
        XCTAssertEqual(back.current.context.displayTitle, "Alldots")
    }

    func testAWindowAndAPeekThisBuildCannotReadCostNothingElse() throws {
        let json = #"""
        [{"tabs":"?"},{"tabs":[{"pages":[{"destination":{"inbox":{}}}],"index":0,"peek":{"madeUp":{}},
        "isPinned":false}],"active":0,"isSempOpen":false}]
        """#
        let windows = MacWindowSnapshot.windows(from: Data(json.utf8)).map { MacWindowModel(shell: nil, snapshot: $0) }
        XCTAssertEqual(windows.map(pages), [[.inbox]])
        XCTAssertNil(windows.first?.activeTab.peek)
        let stored = try XCTUnwrap(MacWindowSnapshot.data(of: windows.map(\.snapshot)))
        XCTAssertEqual(MacWindowSnapshot.windows(from: stored).count, 1)
    }

    func testAPageThisBuildCannotReadIsLeftOutOfARestoredTab() throws {
        let json = #"""
        {"tabs":[{"pages":[{"destination":{"inbox":{}}},{"destination":{"madeUp":{}}}],"index":1,"isPinned":false},
        {"pages":[{"destination":{"madeUp":{}}}],"index":0,"isPinned":false}],"active":1,"isSempOpen":false}
        """#
        let snapshot = try JSONDecoder().decode(MacWindowSnapshot.self, from: Data(json.utf8))
        XCTAssertEqual(pages(MacWindowModel(shell: nil, snapshot: snapshot)), [.inbox])
    }

    func testARestoredTabAndWindowStayWhereTheyWereWithoutWhatThisBuildCannotRead() throws {
        let lost = #"{"destination":{"madeUp":{}}}"#
        let json = """
        {"tabs":[{"pages":[\(lost)],"index":0,"isPinned":false},
        {"pages":[\(lost),{"destination":{"inbox":{}}},{"destination":{"habits":{}}}],"index":1,"isPinned":false},
        {"pages":[{"destination":{"trash":{}}}],"index":0,"isPinned":false}],"active":1,"isSempOpen":false}
        """
        let snapshot = try JSONDecoder().decode(MacWindowSnapshot.self, from: Data(json.utf8))
        let window = MacWindowModel(shell: nil, snapshot: snapshot)
        XCTAssertEqual(pages(window), [.inbox, .trash])
        XCTAssertEqual(window.current.destination, .inbox)
        XCTAssertEqual(history(window), [.inbox, .habits])
    }
}
