import CoreKit
import MacKit
@testable import MacShell
import XCTest

@MainActor
final class MacWindowModelTests: XCTestCase {

    func testPagesOpenedInTheTabMakeAHistoryAndAVisitAfterGoingBackReplacesWhatWasAhead() {
        let window = MacWindowModel(destination: .inbox)
        window.open(.habits)
        window.open(.habits)
        window.open(.recordings)
        XCTAssertEqual(window.history.map(\.context.destination), [.inbox, .habits, .recordings])
        window.goBack()
        XCTAssertTrue(window.canGoForward)
        window.open(.trash)
        XCTAssertEqual(window.history.map(\.context.destination), [.inbox, .habits, .trash])
        XCTAssertFalse(window.canGoForward)
    }

    func testALinkInThePeekStaysInThePeekAndALinkOutOfTheSempPanelOpensBesideIt() {
        let window = MacWindowModel(destination: .tasks())
        window.peekNavigation.open(.item(kind: .task, id: "t1"), .current)
        XCTAssertEqual(window.peek?.context.destination, .item(kind: .task, id: "t1"))
        window.panelNavigation.open(.project(id: "p1"), .current)
        XCTAssertEqual(window.current.context.destination, .project(id: "p1"))
        window.panelNavigation.open(.semp(.chats), .current)
        XCTAssertEqual(window.panel?.context.destination, .semp(.chats))
        window.peekNavigation.leave()
        XCTAssertNil(window.peek)
    }

    func testSettingsOpenInTheirWindowAndNeverInTheTab() {
        let window = MacWindowModel(destination: .inbox)
        var opened: [MacSettingsPage] = []
        window.openSettings = { opened.append($0) }
        window.open(.settings(.devices), .newTab)
        XCTAssertEqual(opened, [.devices])
        XCTAssertEqual(window.current.context.destination, .inbox)
    }
}
